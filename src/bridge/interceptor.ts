/**
 * ============================================================================
 * 生成前提示词拦截器 — src/bridge/interceptor.ts
 * ----------------------------------------------------------------------------
 * **owner 2026-12-05 最终澄清：ST 扩展安装 + 酒馆助手实现效果（ADR-020）**：
 *   - 安装：ST 扩展通道（manifest.json + 根 index.js）。
 *   - 事件：`SillyTavern.getContext().eventSource.on(...)`（唯一需原生 eventSource 的部分，
 *     ADR-020 明示豁免限「收发送事件」；事件名可用 TavernHelper.tavern_events / eventTypes）。
 *   - 挂载点（Linger/Reviewer 口径）：
 *     · MESSAGE_SENT：**只记录发送意图**（提示词未组装、时序不可靠），不是改写点。
 *     · CHAT_COMPLETION_PROMPT_READY：**首选改写点**（宿主 emit 后直接采用 eventData.chat）。
 *     · GENERATE_AFTER_DATA：备选改写点（generate_data.prompt 数组）。
 *     · GENERATION_AFTER_COMMANDS：仅观测。
 *   - 时序（Investigator 实证 ST 1.19.1）：eventSource.emit 是 async、逐条 await 监听器
 *     → **监听器必须 return promise**（不能 void），宿主才会等到改写完成。
 *   - **硬约束：监听器/cleanseMessageArray 必须始终 resolve**（绝不 reject 撒手），
 *     否则 `await emit(...)` 永久挂起，用户卡在「正在生成」。清洗 8s 硬超时兜底，
 *     超时/失败一律 resolve 回原输入（放行，不阻塞主模型）。
 * 效果层一律走酒馆助手（AGENTS.md §2.5 + ADR-020 豁免限事件一项）。
 * ============================================================================
 */

import { EVENTS } from './events';
import type { EventChannel } from './channel-types';

/** 单条发送消息（SendingMessage 的最小子集）。
 * ST 消息结构：prompt 数组用 `{role, content}`；chat 数组用 `{name, is_user, mes}`。
 * 两形态都兼容：读取 content ?? mes，写回两边都写。 */
export interface SendingMessageLike {
  role?: string;
  content?: string;
  /** ST chat 消息文本字段（chat 数组形态，如 PROMPT_READY 的 eventData.chat）。 */
  mes?: string;
  name?: string;
  is_user?: boolean;
}

/** 取消息文本：content ?? mes（兼容 prompt/chat 两种数组形态）。 */
export function messageText(m: SendingMessageLike): string {
  return typeof m.content === 'string' && m.content.length > 0 ? m.content : (typeof m.mes === 'string' ? m.mes : '');
}

/** 写回消息文本：content 与 mes 都写（两形态都生效）。 */
export function setMessageText(m: SendingMessageLike, text: string): void {
  if ('content' in m) m.content = text;
  if ('mes' in m) m.mes = text;
}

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
}

/** 我们写回的文本里带的标记，避免二次清洗（幂等）。 */
export const CLEANSED_MARKER = '【已完成的裁定（必须遵守，不得改写结局）】';

/** 从消息数组里找最后一条用户消息的下标。 */
export function findLastUserIndex(chat: readonly SendingMessageLike[]): number {
  for (let i = chat.length - 1; i >= 0; i--) {
    const m = chat[i];
    if (!m) continue;
    if (m.role === 'user' || m.is_user === true) return i;
  }
  return -1;
}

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
 * @param th 酒馆助手（用于 raw 为空时 getChatMessages(-1) 兜底读最新用户文本）
 * @param handler 清洗处理器
 * @param log 日志
 * @param onProbe 探针回调（UI 计数）
 */
export function installPromptInterceptors(
  channel: EventChannel,
  th: { getChatMessages?: (range: unknown) => Array<{ message?: string; role?: string }> },
  handler: CleanseHandler,
  log: (msg: string) => void = () => undefined,
  onProbe?: ProbeListener,
): PromptInterceptHandle {
  const records: ProbeRecord[] = [];
  const attached: string[] = [];
  const stops: Array<() => void> = [];
  let inFlight = false;
  let lastHit: string | null = null;
  /**
   * 本回合已处理过的原话集合（防「首选 + 备选」双事件对同一消息洗两次）。
   * 不依赖改写后的标记：两个事件可能给不同的数组（一个从 chat 重建、一个给 prompt），
   * 备选拿到的原话不带标记，仅靠 CLEANSED_MARKER 拦不住 → 用原话本身做幂等键。
   * 由 MESSAGE_SENT（新一回合举行）重置。
   */
  const handledRaws = new Set<string>();

  const record = (event: string, detail: string): void => {
    const rec: ProbeRecord = { event, at: Date.now(), detail };
    records.push(rec);
    if (records.length > 50) records.shift();
    lastHit = event;
    log(`[Storyteller][探针] ${event} 触发：${detail}`);
    onProbe?.(rec);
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
   * 核心：改写消息数组里的最后一条用户消息。
   * **必须始终 resolve**（绝不 reject）——ST 的 await emit() 会等监听器返回的 promise；
   * 任何失败路径都记录后 resolve 回原输入，绝不挂住发送链（Reviewer 验收第 4 条）。
   */
  const cleanseMessageArray = async (arr: unknown, eventName: string): Promise<void> => {
    try {
      if (!Array.isArray(arr) || arr.length === 0) {
        record(eventName, `消息数组不是数组或为空，跳过`);
        return;
      }
      const list = arr as SendingMessageLike[];
      const idx = findLastUserIndex(list);
      let raw = idx >= 0 ? messageText(list[idx]) : '';
      // 兜底：数组里用户消息文本为空/取不到时，用 getChatMessages(-1) 读最新用户消息（刚发的）。
      if (raw.trim().length === 0) {
        try {
          const last = th.getChatMessages?.(-1);
          if (Array.isArray(last) && last.length > 0) {
            const msg = last[last.length - 1];
            if (msg && typeof msg.message === 'string' && msg.message.trim().length > 0) {
              raw = msg.message;
            }
          }
        } catch {
          /* ignore */
        }
      }
      if (idx < 0 && raw.trim().length === 0) {
        record(eventName, `消息数组 ${list.length} 条，未找到用户消息`);
        return;
      }
      if (idx < 0) {
        record(eventName, `消息数组 ${list.length} 条，未找到用户消息，用最新消息兜底`);
      }
      if (shouldSkipCleanse(raw)) return;
      // 幂等：本回合已对这句原话洗过（可能是首选事件洗的）→ 备选直接跳过，
      // 不重复调 LLM、不重复改写（Linger 留意 1）。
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
        record(eventName, `找到用户消息（${raw.length} 字）`);
        const outcome = await handler(raw, eventName);
        if (outcome.cleansed && outcome.finalInput && outcome.finalInput !== raw) {
          if (idx >= 0) {
            setMessageText(list[idx], outcome.finalInput);
            handledRaws.add(raw);
            // 防御集合无限增长：只保留最近 20 条
            if (handledRaws.size > 20) {
              const oldest = handledRaws.values().next().value;
              if (typeof oldest === 'string') handledRaws.delete(oldest);
            }
            record(eventName, `已改写用户消息 → ${outcome.finalInput.length} 字`);
          } else {
            // 兜底取到的消息不在数组里（idx<0）：无法原地改写，仅记录清洗结果。
            record(eventName, `清洗完成但未在数组定位到用户消息，无法原地改写（兜底 ${outcome.finalInput.length} 字）`);
          }
        } else {
          record(eventName, `未改写（${outcome.error ?? '直通原输入'}）`);
        }
      } catch (err) {
        record(eventName, `处理异常，放行原输入：${String(err)}`);
      } finally {
        inFlight = false;
      }
    } catch (err) {
      // 防御：连数组结构都异常时也 resolve（放行原输入）
      record(eventName, `消息数组异常，放行原输入：${String(err)}`);
    }
  };

  // ① MESSAGE_SENT：用户点发送、消息创建后触发 —— **仅记录发送意图**（不改写）。
  //   依据 docs/08 + Linger 裁定：此时提示词未组装、时序不可靠；getChatMessages(-1) 可能拿到上一条。
  //   此监听器是同步的（不返回 promise），只做记录，不参与时序乙。
  attach(EVENTS.MESSAGE_SENT, (...args) => {
    const id = typeof args[0] === 'number' ? (args[0] as number) : null;
    // 新一回合：清空幂等集合（上一回合的原话不应阻止本回合清洗）。
    handledRaws.clear();
    record(EVENTS.MESSAGE_SENT, `发送意图 id=${String(id ?? '(未知)')}`);
  });

  // ② 聊天补全提示词就绪 —— **首选改写点**（宿主 emit 后直接采用 eventData.chat）。
  //   返回 promise（await 清洗），宿主会等；8s 硬超时兜底，绝不挂住发送链。
  attach(
    EVENTS.CHAT_COMPLETION_PROMPT_READY,
    (payload) => {
      const data = payload as { chat?: unknown; dryRun?: boolean } | null;
      if (!data || data.dryRun) return;
      return cleanseMessageArray(data.chat, EVENTS.CHAT_COMPLETION_PROMPT_READY);
    },
    { preferLast: true },
  );

  // ③ 数据组装后 —— 备选改写点（generate_data.prompt: SendingMessage[]）。
  //   保留理由（docs 说明）：部分宿主/版本可能在 PROMPT_READY 后重新组装数组；
  //   ③ 更接近实际送入 LLM 的数组。同样返回 promise + 硬超时。
  attach(
    EVENTS.GENERATE_AFTER_DATA,
    (payload) => {
      const data = payload as { prompt?: unknown; dry_run?: boolean } | null;
      if (!data || data.dry_run) return;
      return cleanseMessageArray(data.prompt, EVENTS.GENERATE_AFTER_DATA);
    },
    { preferLast: true },
  );

  // ④ 命令后生成前（观测；不返回 promise）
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
  };
}
