/**
 * ============================================================================
 * 生成前提示词拦截器 — src/bridge/interceptor.ts
 * ----------------------------------------------------------------------------
 * 教训（docs/07 §十）：TavernHelper.eventOn 不存在；事件 API 是父窗口/window 的
 * **全局函数** eventOn（狐神抚预设实证：getFn(e) => D?.[e] || window?.[e]）。
 * 修正：一律经 src/bridge/events.ts 的 registerEvent 挂载（取全局 eventOn + tavern_events）。
 * 挂点（按 owner「点发送那一刻就能收到」要求，最前端优先）：
 *   - MESSAGE_SENT：用户点发送、消息创建后触发（最前端，先拦截）
 *   - CHAT_COMPLETION_PROMPT_READY / GENERATE_AFTER_DATA：提示词组装后（可改消息数组）
 *   - GENERATION_AFTER_COMMANDS：生成前观测
 * 铁律：全程只走酒馆助手体系（AGENTS.md §2.5）；失败放行原输入，不阻塞主模型。
 * ============================================================================
 */

import { registerEvent, EVENTS } from './events';

/** 单条发送消息（SendingMessage 的最小子集）。 */
export interface SendingMessageLike {
  role?: string;
  content?: string;
  name?: string;
  is_user?: boolean;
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
 * 安装提示词拦截器（多事件冗余挂载 + 探针）。
 * @param th 酒馆助手（仅用于读取消息/楼层等能力；事件注册走全局 eventOn）
 * @param handler 清洗处理器
 * @param log 日志
 * @param onProbe 探针回调（UI 计数）
 */
export function installPromptInterceptors(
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

  const record = (event: string, detail: string): void => {
    const rec: ProbeRecord = { event, at: Date.now(), detail };
    records.push(rec);
    if (records.length > 50) records.shift();
    log(`[Storyteller][探针] ${event} 触发：${detail}`);
    onProbe?.(rec);
  };

  const attach = (eventName: string, listener: (...args: unknown[]) => void): void => {
    const ret = registerEvent(eventName, listener);
    if (ret) {
      stops.push(() => {
        try {
          ret.stop();
        } catch {
          /* ignore */
        }
      });
      attached.push(eventName);
      log(`[Storyteller] 已挂事件 ${eventName}`);
    } else {
      log(`[Storyteller] 挂事件 ${eventName} 失败（无全局 eventOn）`);
    }
  };

  /** 核心：改写消息数组里的最后一条用户消息。 */
  const cleanseMessageArray = async (arr: unknown, eventName: string): Promise<void> => {
    if (!Array.isArray(arr) || arr.length === 0) return;
    const list = arr as SendingMessageLike[];
    const idx = findLastUserIndex(list);
    if (idx < 0) {
      record(eventName, `消息数组 ${list.length} 条，未找到用户消息`);
      return;
    }
    const raw = typeof list[idx].content === 'string' ? (list[idx].content as string) : '';
    if (shouldSkipCleanse(raw)) return;
    if (inFlight) {
      log('[Storyteller] 已有清洗在进行，跳过本次（防递归）');
      return;
    }

    inFlight = true;
    try {
      record(eventName, `找到用户消息（${raw.length} 字）`);
      lastHit = eventName;
      const outcome = await handler(raw, eventName);
      if (outcome.cleansed && outcome.finalInput && outcome.finalInput !== raw) {
        list[idx].content = outcome.finalInput;
        record(eventName, `已改写用户消息 → ${outcome.finalInput.length} 字`);
      } else {
        record(eventName, `未改写（${outcome.error ?? '直通原输入'}）`);
      }
    } catch (err) {
      record(eventName, `处理异常，放行原输入：${String(err)}`);
    } finally {
      inFlight = false;
    }
  };

  // ① MESSAGE_SENT：用户点发送、消息创建后触发 —— **仅记录发送意图**。
  //   依据 docs/08 + Linger 裁定：此时提示词还没组装，改 chat 数组后 ST 会重新组装，时序不可靠；
  //   且 getChatMessages(-1) 拿到的可能是上一条。改写一律交给 ②③（拿到消息数组原地改）。
  attach(EVENTS.MESSAGE_SENT, (...args) => {
    const id = typeof args[0] === 'number' ? (args[0] as number) : null;
    // 消息已入数组，从宿主读最后一条用户消息文本
    let raw: string | null = null;
    try {
      const last = th.getChatMessages?.(-1);
      if (Array.isArray(last) && last.length > 0) {
        const msg = last[last.length - 1];
        if (msg && typeof msg.message === 'string') raw = msg.message;
      }
    } catch {
      /* ignore */
    }
    record(EVENTS.MESSAGE_SENT, raw ? `发送 id=${String(id)}，读到消息 ${raw.length} 字` : `发送 id=${String(id)}，未读到文本`);
    if (raw && !shouldSkipCleanse(raw) && !inFlight) {
      inFlight = true;
      lastHit = EVENTS.MESSAGE_SENT;
      void handler(raw, EVENTS.MESSAGE_SENT)
        .then((outcome) => {
          if (outcome.cleansed && outcome.finalInput && outcome.finalInput !== raw) {
            // MESSAGE_SENT 时消息可能已入 chat 数组，尝试改写显示层（retrieveDisplayedMessage 之外）；
            // 主要改写交给 ②③（拿到消息数组原地改），此处负责触发清洗与 UI。
            record(EVENTS.MESSAGE_SENT, `清洗完成 → ${outcome.finalInput.length} 字`);
          } else {
            record(EVENTS.MESSAGE_SENT, `未改写（${outcome.error ?? '直通'}）`);
          }
        })
        .catch((err) => record(EVENTS.MESSAGE_SENT, `异常 ${String(err)}`))
        .finally(() => {
          inFlight = false;
        });
    }
  });

  // ② 聊天补全提示词就绪 —— **改写点候选 A：可改消息数组**（event_data.chat: SendingMessage[]）。
  attach(EVENTS.CHAT_COMPLETION_PROMPT_READY, (payload) => {
    const data = payload as { chat?: unknown; dryRun?: boolean } | null;
    if (!data || data.dryRun) return;
    void cleanseMessageArray(data.chat, EVENTS.CHAT_COMPLETION_PROMPT_READY);
  });

  // ③ 数据组装后 —— **改写点候选 B：生成前含 prompt 数组**（generate_data.prompt: SendingMessage[]）。
  //   改写点 = ② / ③ 二选一（Linger 裁定；③ 候选优先，宿主更接近实际送入 LLM 的数组）。
  attach(EVENTS.GENERATE_AFTER_DATA, (payload) => {
    const data = payload as { prompt?: unknown; dry_run?: boolean } | null;
    if (!data || data.dry_run) return;
    void cleanseMessageArray(data.prompt, EVENTS.GENERATE_AFTER_DATA);
  });

  // ④ 命令后生成前（观测）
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
