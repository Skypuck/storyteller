/**
 * ============================================================================
 * 生成前提示词拦截器 — src/bridge/interceptor.ts
 * ----------------------------------------------------------------------------
 * **owner 2026-12-05 最终澄清：ST 扩展安装 + 酒馆助手实现效果（ADR-020）**：
 *   - 安装：ST 扩展通道（manifest.json + 根 index.js）。
 *   - 事件：`SillyTavern.getContext().eventSource.on(...)`（唯一需原生 eventSource 的部分，
 *     ADR-020 明示豁免限「收发送事件」；事件名可用 TavernHelper.tavern_events / eventTypes）。
 *   - 挂载点（Linger/Reviewer 口径，docs/08 最终版）：
 *     · MESSAGE_SENT：**只记录发送意图 + 锚点 chat_id**（不是改写点）。
 *     · CHAT_COMPLETION_PROMPT_READY：**唯一写回点**（宿主 emit 后直接采用 eventData.chat）。
 *     · GENERATE_AFTER_DATA：**仅观测**（晚于 PROMPT_READY、改同批数据副本，写回会双重改写）。
 *     · GENERATION_AFTER_COMMANDS：仅观测。
 *   - **玩家原话取法（docs/08 铁律）**：`generate_data.prompt` **禁止**用来取玩家输入（只有
 *     `{role, content}`，玩家本句与注入模板结构同构、无字段可区分）；必须走 chat 数组
 *     `getChatMessages` + MESSAGE_SENT 的 chat_id 锚点（三级取法，见 fetchUserInput）。
 *   - 时序（Investigator 实证 ST 1.19.1）：eventSource.emit 是 async、逐条 await 监听器
 *     → **监听器必须 return promise**（不能 void），宿主才会等到改写完成。
 *   - **硬约束：监听器/cleanseMessageArray 必须始终 resolve**（绝不 reject 撒手），
 *     否则 `await emit(...)` 永久挂起，用户卡在「正在生成」。清洗 15s 硬超时兜底，
 *     超时/失败一律 resolve 回原输入（放行，不阻塞主模型）。
 * 效果层一律走酒馆助手（AGENTS.md §2.5 + ADR-020 豁免限事件一项）。
 * ============================================================================
 */

import { EVENTS } from './events';
import type { EventChannel } from './channel-types';
import { DEFAULT_CONFIG, type StorytellerConfig } from '../config/settings';
import { hideOldFloors } from './context-trim';
import { injectSummary, readSummaryInputs } from './summary-injector';
import {
  findWriteBackIndex,
  messageText,
  setMessageText,
  DEFAULT_WRITE_BACK_PREFIX_LEN,
  type SendingMessageLike,
} from './write-back';

// S1（docs/11）：写回相关实现已抽到 src/bridge/write-back/，此处 re-export 保持向后兼容。
export { findWriteBackIndex, messageText, setMessageText, DEFAULT_WRITE_BACK_PREFIX_LEN as WRITE_BACK_PREFIX_LEN };
export type { SendingMessageLike };

/** 配置读取器（注入 ConfigPort.get；默认读 DEFAULT_CONFIG，便于单测）。 */
export type ConfigReader = <K extends keyof StorytellerConfig>(key: K) => StorytellerConfig[K];

export const defaultConfigReader: ConfigReader = (key) => DEFAULT_CONFIG[key];

/** 拦截结果（供 UI 展示与写回）。 */
export interface InterceptOutcome {
  /** 是否真的改写了提示词。 */
  cleansed: boolean;
  /** 原输入。 */
  rawInput: string;
  /** 写回主模型的文本（cleansed=false 时为原输入）。 */
  finalInput: string;
  /** 失败原因（cleansed=false 且有错时）。 */
  error?: string;
  /** 命中的事件名（诊断用）。 */
  sourceEvent?: string;
}

/** 清洗处理器：给原输入，返回结果（失败须自行兜底）。 */
export type CleanseHandler = (rawInput: string, sourceEvent: string) => Promise<InterceptOutcome>;

/** 探针记录。 */
export interface ProbeRecord {
  event: string;
  at: number;
  detail: string;
}

/** 探针回调：每次事件触发时通知（供 UI 计数/摘要）。 */
export type ProbeListener = (record: ProbeRecord) => void;

export interface PromptInterceptHandle {
  /** 卸载所有监听。 */
  uninstall: () => void;
  /** 已成功挂上的事件名列表。 */
  attachedEvents: () => string[];
  /** 探针记录。 */
  probe: () => ProbeRecord[];
  /** 最近一次命中的事件名（未命中为 null）。 */
  lastHitEvent: () => string | null;
  /** 最近一次清洗实际读到的用户输入（取证：自检区/楼层条目可见）。 */
  lastReadInput: () => string;
  /** 最近一次读入的来源标注（「MESSAGE_SENT 锚点 #id」/「最新用户楼」/「未取到」）。 */
  lastReadSource: () => string;
  /** 最近一次写回状态（命中 / 未定位已直通）。 */
  lastWriteBack: () => string;
}

/** 我们写回的文本里带的标记，避免二次清洗（幂等）。 */
export const CLEANSED_MARKER = '【已完成的裁定（必须遵守，不得改写结局）】';

/** 是否需要跳过（空内容 / 内部生成 / 已清洗过）。 */
export function shouldSkipCleanse(text: string): boolean {
  const t = text.trim();
  if (t.length === 0) return true;
  if (t.includes(CLEANSED_MARKER)) return true;
  return false;
}

/**
 * 安装提示词拦截器（ADR-020：eventSource 收事件，时序乙：await 清洗）。
 * @param channel 事件通道（createEventSourceChannel()）
 * @param th 酒馆助手（取玩家原话：getChatMessages 带 role/hide_state 筛选；MESSAGE_SENT 锚点）
 * @param handler 清洗处理器
 * @param log 日志
 * @param onProbe 探针回调（UI 计数）
 * @param config 配置读取（默认用 DEFAULT_CONFIG；真实运行时由 main 注入 ConfigPort）
 */
export function installPromptInterceptors(
  channel: EventChannel,
  th: {
    getChatMessages: (
      range: unknown,
      options?: { role?: 'system' | 'assistant' | 'user'; hide_state?: 'all' | 'hidden' | 'unhidden' },
    ) => Array<{ message_id: number; name?: string; role?: string; is_hidden?: boolean; message: string }>;
  },
  /** 清洗处理器。传了 orchestrator 时可省略（P0 只转发给编排器，不会用到它）。 */
  handler: CleanseHandler | null,
  log: (msg: string) => void = () => undefined,
  onProbe?: ProbeListener,
  config: ConfigReader = defaultConfigReader,
  /** S5（docs/11）：可选编排器。传入时 PROMPT_READY 交给它（P0 只转发，不自己洗）；
   * 不传时退回内置清洗逻辑（向后兼容/测试）。 */
  orchestrator?: {
    setAnchor(chatId: number): void;
    handlePromptReady(payload: { chat: unknown[]; dryRun: boolean }): Promise<void>;
  },
): PromptInterceptHandle {
  const records: ProbeRecord[] = [];
  const attached: string[] = [];
  const stops: Array<() => void> = [];
  let inFlight = false;
  let lastHit: string | null = null;
  /**
   * 本回合已处理过的原话集合（防「首选 + 备选」双事件对同一消息洗两次）。
   * 由 MESSAGE_SENT（新一回合）重置。
   */
  const handledRaws = new Set<string>();
  /**
   * 最近一次 MESSAGE_SENT 回调给的 chat_id（docs/08：消息在 chat 数组的下标，最可靠锚点）。
   * 生成前事件用它从 chat 数组精确取玩家本轮原话。
   */
  let lastSentChatId = -1;
  /** 最近一次实际送洗的输入（取证可见）。 */
  let lastReadInputText = '';
  /** 最近一次读入来源（取证可见）。 */
  let lastReadSourceText = '';
  /** 最近一次写回状态（取证可见：「命中 #id」/「未定位到写回目标，已直通」）。 */
  let lastWriteBackStatus = '';

  /** 数组结构摘要（取证：owner 一眼看到实际结构）。 */
  const arrayShape = (arr: unknown): string => {
    if (!Array.isArray(arr)) return '不是数组';
    if (arr.length === 0) return '空数组';
    const items = arr.slice(0, 8).map((m, i) => {
      const msg = (m ?? {}) as Record<string, unknown>;
      const keys = Object.keys(msg).slice(0, 8).join(',');
      const role = typeof msg.role === 'string' ? msg.role : '';
      const isUser = msg.is_user === true ? 'U' : '';
      const contentLen = typeof msg.content === 'string' ? msg.content.length : (msg.content === undefined ? '-' : '?');
      const mesLen = typeof msg.mes === 'string' ? msg.mes.length : (msg.mes === undefined ? '-' : '?');
      return `#${i}{${keys}|role=${role}${isUser}|content=${contentLen}|mes=${mesLen}}`;
    });
    return `共${arr.length}条 [${items.join(' ')}]${arr.length > 8 ? ' …' : ''}`;
  };

  const record = (event: string, detail: string): void => {
    const rec: ProbeRecord = { event, at: Date.now(), detail };
    records.push(rec);
    if (records.length > 50) records.shift();
    lastHit = event;
    log(`[Storyteller][探针] ${event} 触发：${detail}`);
    onProbe?.(rec);
  };

  /**
   * 取玩家本轮原话（docs/08 三级取法，唯一可靠来源 = ST chat 数组）：
   *   一级：MESSAGE_SENT 锚点 chat_id（精确取这条，ST 直接告诉你下标）；
   *   二级：getChatMessages(-1, {role:'user', hide_state:'unhidden'}) 最新用户楼；
   *   三级：都没有 → 返回 ''（调用方直通不阻塞）。
   * 排除预设注入模板：模板在 prompt 数组（role:user 无法区分），chat 数组带 role/hide_state，
   * 且注入的「叙述者/系统」消息不会出现在过滤后的 role==='user' 结果里。
   *
   * 防跨轮陈旧锚点（Reviewer 观察点 2）：swipe / regenerate / continue 不触发 MESSAGE_SENT，
   * 会沿用上轮锚点 → 取到旧消息。所以锚点要经「message_id 单调性校验」：
   * 锚点楼的 message_id 必须 ≥ 当前最新用户楼的 message_id，否则废弃锚点走二级。
   */
  const fetchUserInput = (): { text: string; source: string } => {
    try {
      // 先取最新用户楼（既是二级取法，也用作锚点单调性基准）
      const latestList = th.getChatMessages(-1, { role: 'user', hide_state: 'unhidden' });
      const latestMsg =
        Array.isArray(latestList) && latestList.length > 0 ? latestList[latestList.length - 1] : null;
      const latestId = latestMsg ? latestMsg.message_id : -1;

      // 一级：MESSAGE_SENT 锚点 chat_id，需通过单调性校验（锚点不旧于最新用户楼）
      if (lastSentChatId >= 0) {
        const byId = th.getChatMessages(lastSentChatId, { role: 'user', hide_state: 'unhidden' });
        if (Array.isArray(byId) && byId.length > 0 && typeof byId[0].message === 'string') {
          const anchorId = byId[0].message_id;
          const t = byId[0].message.trim();
          // 单调性：锚点 message_id 必须 ≥ 最新用户楼（否则是陈旧锚点，弃用走二级）
          if (t.length > 0 && (latestId < 0 || anchorId >= latestId)) {
            return { text: t, source: `MESSAGE_SENT 锚点 #${lastSentChatId}` };
          }
          if (t.length > 0) {
            record('anchor', `锚点 #${lastSentChatId}(id=${anchorId}) 旧于最新用户楼(id=${latestId})，弃用走二级`);
          }
        }
      }
      // 二级：最新用户楼
      if (latestMsg && typeof latestMsg.message === 'string' && latestMsg.message.trim().length > 0) {
        return { text: latestMsg.message.trim(), source: `最新用户楼 #${latestMsg.message_id}` };
      }
      return { text: '', source: '未取到' };
    } catch {
      return { text: '', source: '未取到（异常）' };
    }
  };

  const attach = (eventName: string, listener: (...args: unknown[]) => void | Promise<void>, options?: { preferLast?: boolean }): void => {
    const ok = channel.on(eventName, listener, options);
    if (ok) {
      stops.push(() => {
        try {
          channel.remove(eventName, listener);
        } catch {
          /* ignore */
        }
      });
      attached.push(eventName);
      log(`[Storyteller] 已挂事件 ${eventName}（${channel.describe()}）`);
    } else {
      log(`[Storyteller] 挂事件 ${eventName} 失败（${channel.describe()} 不可用）`);
    }
  };

  /**
   * 核心：取玩家原话（chat 数组三级取法）→ 清洗 → 写回 prompt 数组里的用户消息。
   * **必须始终 resolve**（绝不 reject）——ST 的 await emit() 会等监听器返回的 promise；
   * 任何失败路径都记录后 resolve 回原输入，绝不挂住发送链（Reviewer 验收第 4 条）。
   * docs/08：prompt 数组里没有玩家原话（只有 role/content，注入模板也标 role:user）；
   * 唯一可靠来源是 ST chat 数组。
   */
  const cleanseMessageArray = async (arr: unknown, eventName: string): Promise<void> => {
    try {
      const shape = arrayShape(arr);
      const { text: raw, source } = fetchUserInput();
      if (raw.trim().length === 0) {
        record(eventName, `chat 数组未取到玩家原话（${source}）；prompt 数组 ${shape}；直通不阻塞`);
        return;
      }
      lastReadInputText = raw;
      lastReadSourceText = source;
      const previewChars = config('probe.previewChars');
      record(eventName, `玩家原话取自 ${source}：『${raw.slice(0, previewChars)}${raw.length > previewChars ? '…' : ''}』（${raw.length} 字）；prompt 数组 ${shape}`);
      if (shouldSkipCleanse(raw)) return;
      // 幂等：本回合已对这句原话洗过（可能是首选事件洗的）→ 备选直接跳过。
      if (handledRaws.has(raw)) {
        record(eventName, `同一原话本回合已清洗过，跳过（幂等）`);
        return;
      }
      if (inFlight) {
        log('[Storyteller] 已有清洗在进行，跳过本次（防递归）');
        return;
      }

      inFlight = true;
      try {
        if (!handler) {
          record(eventName, '无清洗处理器（未注入 orchestrator 也未提供 handler），直通');
          return;
        }
        const outcome = await handler(raw, eventName);
        if (outcome.cleansed && outcome.finalInput && outcome.finalInput !== raw) {
          // 写回定位（docs/08 B）：不能用内容全等（chat 原始 mes 会经用户正则、文件内容、
          // reasoning 追加才进 prompt 数组）→ 按「倒数第一条 role:user 且 content 含原话前 10 字」定位。
          const list = Array.isArray(arr) ? (arr as SendingMessageLike[]) : [];
          const writeIdx = findWriteBackIndex(list, raw, config('writeBack.prefixLen'));
          if (writeIdx >= 0) {
            setMessageText(list[writeIdx], outcome.finalInput);
            handledRaws.add(raw);
            // 防御集合无限增长：只保留最近 N 条（N 来自配置 idempotency.cacheMax）
            const cacheMax = config('idempotency.cacheMax');
            if (handledRaws.size > cacheMax) {
              const oldest = handledRaws.values().next().value;
              if (typeof oldest === 'string') handledRaws.delete(oldest);
            }
            lastWriteBackStatus = `命中 #${writeIdx}（已改写 ${outcome.finalInput.length} 字）`;
            record(eventName, `已改写 prompt 数组 #${writeIdx} → ${outcome.finalInput.length} 字`);
          } else {
            // 未定位到写回目标 → 直通（不猜、不乱改），自检标注。
            lastWriteBackStatus = '未定位到写回目标，已直通';
            record(eventName, `未定位到写回目标（原话前 10 字无 role:user 命中），已直通`);
          }
        } else {
          lastWriteBackStatus = `未改写（${outcome.error ?? '直通原输入'}）`;
          record(eventName, `未改写（${outcome.error ?? '直通原输入'}）`);
        }
      } catch (err) {
        record(eventName, `处理异常，放行原输入：${String(err)}`);
      } finally {
        inFlight = false;
        // Reviewer 观察点 2：本轮用完即弃锚点，避免 swipe / regenerate / continue（不触发
        // MESSAGE_SENT）沿用陈旧锚点取到旧消息；下轮强制走二级（最新用户楼）。
        lastSentChatId = -1;
      }
    } catch (err) {
      // 防御：连结构都异常时也 resolve（放行原输入）
      record(eventName, `处理异常，放行原输入：${String(err)}`);
    }
  };

  // ① MESSAGE_SENT：用户点发送、消息创建后触发 —— **读取并缓存用户输入 + 记录发送意图**（不改写）。
  //   依据 docs/08 + Linger 取证版：PROMPT_READY 时 chat 数组可能还没有用户消息（实测拿不到），
  //   所以在 MESSAGE_SENT（消息已入 chat）时读 getChatMessages(-1) 缓存，PROMPT_READY 用缓存兜底。
  //   此监听器是同步的（不返回 promise），不参与时序乙。
  attach(EVENTS.MESSAGE_SENT, (...args) => {
    const id = typeof args[0] === 'number' ? (args[0] as number) : null;
    // 新一回合：清空幂等集合（上一回合的原话不应阻止本回合清洗）。
    handledRaws.clear();
    // docs/08：MESSAGE_SENT 回调参数 = chat_id（消息在 chat 数组的下标，最可靠锚点）；
    // 生成前事件用它从 chat 数组精确取这条玩家原话。
    lastSentChatId = id ?? -1;
    // S5：有编排器时同步告知锚点（P0 只转发，编排器自己管捕获）。
    if (orchestrator) orchestrator.setAnchor(lastSentChatId);
    // 上下文裁剪（M2）：开关默认关；打开时隐藏超范围旧楼层。
    // 同步执行、不进 await 链；try/catch 包住，失败跳过（R2）；绝不隐藏锚点本身。
    try {
      if (config('context.hideFarFloors') === true) {
        const keep = config('context.keepRounds');
        const trimHost = th as unknown as Parameters<typeof hideOldFloors>[0];
        const r = hideOldFloors(trimHost, lastSentChatId, typeof keep === 'number' ? keep : 5);
        if (!r.skipped) {
          record(EVENTS.MESSAGE_SENT, `上下文裁剪：已隐藏 ${r.hidden} 条旧楼层（保留最近 ${typeof keep === 'number' ? keep : 5} 轮）`);
        }
      }
    } catch {
      /* 隐藏失败直接跳过，不影响主链 */
    }
    record(
      EVENTS.MESSAGE_SENT,
      id !== null
        ? `发送意图 chat_id=${String(id)}（已记录锚点，生成前用它取原话）`
        : '发送意图（未拿到 chat_id，走最新用户楼回落）',
    );
  });

  // ② 聊天补全提示词就绪 —— **首选改写点**（宿主 emit 后直接采用 eventData.chat）。
  //   返回 promise（await 清洗），宿主会等；15s 硬超时兜底，绝不挂住发送链。
  attach(
    EVENTS.CHAT_COMPLETION_PROMPT_READY,
    (payload) => {
      const data = payload as { chat?: unknown; dryRun?: boolean } | null;
      if (!data || data.dryRun) return;
      // S5：有编排器则交给它（P0 只转发；**必须 return promise**，时序乙）；
      // 否则退回内置逻辑（向后兼容）。
      if (orchestrator) {
        record(EVENTS.CHAT_COMPLETION_PROMPT_READY, 'P0-' + 'forward:' + arrayShape(data.chat));
        return orchestrator.handlePromptReady({ chat: data.chat as unknown[], dryRun: false });
      }
      return cleanseMessageArray(data.chat, EVENTS.CHAT_COMPLETION_PROMPT_READY);
    },
    { preferLast: true },
  );

  // ③ 数据组装后 —— **仅观测**（docs/08 重大修正：它晚于 PROMPT_READY、改的是同批数据的副本，
  //   再写回会造成双重改写 → 不写回，只记录）。
  attach(EVENTS.GENERATE_AFTER_DATA, (payload) => {
    const data = payload as { prompt?: unknown; dry_run?: boolean } | null;
    if (!data || data.dry_run) return;
    record(EVENTS.GENERATE_AFTER_DATA, `观测（不写回）：prompt 数组 ${arrayShape(data.prompt)}`);
  });

  // ④ AI 回复到达 —— **总结注入（无损先行）**：用「本轮用户原话 + 本轮 AI 回复」组总结，
  //   经 injectPrompts 预设槽位注入（与 PROMPT_READY 的 eventData.chat 原地改写是两条通道，
  //   目标不同 → 无论挂载顺序如何都不会互相覆盖）。
  //   同步执行、不返回 promise（不进 await 链）；try/catch 包住，失败跳过（R2）。
  attach(EVENTS.MESSAGE_RECEIVED, () => {
    try {
      const chatHost = th as unknown as Parameters<typeof readSummaryInputs>[0];
      const { rawInput, aiText } = readSummaryInputs(chatHost, lastSentChatId);
      if (!rawInput || !aiText) {
        record(EVENTS.MESSAGE_RECEIVED, '缺少用户原文或 AI 回复，跳过总结');
        return;
      }
      const summaryHost = th as unknown as Parameters<typeof injectSummary>[0];
      const r = injectSummary(
        summaryHost,
        { messageId: lastSentChatId, rawInput, aiText, createdAt: Date.now(), source: 'user+ai' },
      );
      record(
        EVENTS.MESSAGE_RECEIVED,
        r.injected
          ? `已注入总结（preset 槽位「storyteller-summary」）：『${rawInput.slice(0, 12)}…』+『${aiText.slice(0, 12)}…』`
          : `总结未注入（${r.reason ?? '未知'}）`,
      );
    } catch (err) {
      record(EVENTS.MESSAGE_RECEIVED, `总结注入异常，已跳过：${String(err)}`);
    }
  });

  // ⑤ 命令后生成前（观测；不返回 promise）
  attach(EVENTS.GENERATION_AFTER_COMMANDS, (payload) => {
    const option = payload as { quiet_prompt?: unknown } | null;
    const quiet = typeof option?.quiet_prompt === 'string' ? (option.quiet_prompt as string) : '';
    record(EVENTS.GENERATION_AFTER_COMMANDS, quiet ? `quiet_prompt ${quiet.length} 字` : '无 quiet_prompt');
  });

  return {
    uninstall: () => {
      for (const stop of stops) stop();
    },
    attachedEvents: () => [...attached],
    probe: () => [...records],
    lastHitEvent: () => lastHit,
    lastReadInput: () => lastReadInputText,
    lastReadSource: () => lastReadSourceText,
    lastWriteBack: () => lastWriteBackStatus,
  };
}


