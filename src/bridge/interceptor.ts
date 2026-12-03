/**
 * ============================================================================
 * 生成前提示词拦截器 — src/bridge/interceptor.ts
 * ----------------------------------------------------------------------------
 * 教训（docs/07 §九）：酒馆正常聊天发送**不走** TavernHelper.generateRaw，
 * 所以包装 generateRaw 永远收不到主发送 —— 实测圆点恒灰。
 * 正确做法：挂酒馆助手的 tavern_events，在**提示词组装完成后**改写用户消息内容：
 *   - CHAT_COMPLETION_PROMPT_READY：event_data.chat（SendingMessage[]，可改）
 *   - GENERATE_AFTER_DATA：generate_data.prompt（SendingMessage[]，可改）
 *   - GENERATE_AFTER_COMBINE_PROMPTS：result.prompt（合并后字符串，兜底替换）
 * 三者同时挂、谁先触发谁生效（同一轮用 inFlight 去重），并记录探针事实（哪个真触发）。
 * 铁律（AGENTS.md §2.5）：全程只走酒馆助手 API，不读原生酒馆实现。
 * 失败一律放行原输入，绝不阻塞主模型。
 * 本文件属 bridge 层。
 * ============================================================================
 */

import { TavernHelperLike } from './tavern';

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

/** 探针记录：某个生成相关事件是否真的触发过。 */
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
  /** 探针记录（哪些事件真触发过、最近一次命中详情）。 */
  probe: () => ProbeRecord[];
  /** 最近一次命中的事件名（未命中为 null）。 */
  lastHitEvent: () => string | null;
}

/** 事件名（与酒馆助手 @types/iframe/event.d.ts 的 tavern_events 对齐）。 */
const EV = {
  CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
  GENERATE_AFTER_DATA: 'generate_after_data',
  GENERATE_AFTER_COMBINE_PROMPTS: 'generate_after_combine_prompts',
  GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
} as const;

/** 我们写回的文本里带的标记，用于避免二次清洗（幂等）。 */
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
  if (t.includes(CLEANSED_MARKER)) return true; // 已清洗过，防二次
  return false;
}

/**
 * 安装提示词拦截器（多事件冗余挂载 + 探针）。
 * @param th 酒馆助手
 * @param handler 清洗处理器
 * @param log 日志输出（默认 console.debug）
 */
export function installPromptInterceptors(
  th: TavernHelperLike,
  handler: CleanseHandler,
  log: (msg: string) => void = () => undefined,
  onProbe?: ProbeListener,
): PromptInterceptHandle {
  const records: ProbeRecord[] = [];
  const attached: string[] = [];
  const stops: Array<() => void> = [];
  let inFlight = false;
  let lastHit: string | null = null;

  // 探针：记录事件触发事实（不做改写，仅观测）。
  const record = (event: string, detail: string): void => {
    const rec: ProbeRecord = { event, at: Date.now(), detail };
    records.push(rec);
    if (records.length > 50) records.shift();
    log(`[Storyteller][探针] ${event} 触发：${detail}`);
    onProbe?.(rec);
  };

  const attach = (eventName: string, listener: (payload: unknown) => void): void => {
    if (typeof th.eventOn !== 'function') return;
    try {
      const ret = th.eventOn(eventName, listener as (m?: unknown) => void);
      stops.push(() => {
        try {
          ret?.stop?.();
        } catch {
          /* ignore */
        }
      });
      attached.push(eventName);
      log(`[Storyteller] 已挂事件 ${eventName}`);
    } catch (err) {
      log(`[Storyteller] 挂事件 ${eventName} 失败：${String(err)}`);
    }
  };

  /**
   * 核心：改写消息数组里的最后一条用户消息。
   * 数组元素在宿主侧是同一对象引用，原地改 content 即可生效。
   */
  const cleanseMessageArray = async (
    arr: unknown,
    eventName: string,
  ): Promise<void> => {
    if (!Array.isArray(arr) || arr.length === 0) return;
    const list = arr as SendingMessageLike[];
    const idx = findLastUserIndex(list);
    if (idx < 0) return;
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

  // ① 聊天补全提示词就绪（chat completion，最常见路径）
  attach(EV.CHAT_COMPLETION_PROMPT_READY, (payload) => {
    const data = payload as { chat?: unknown; dryRun?: boolean } | null;
    if (!data || data.dryRun) return;
    void cleanseMessageArray(data.chat, EV.CHAT_COMPLETION_PROMPT_READY);
  });

  // ② 数据组装后（生成前，含 prompt 数组）
  attach(EV.GENERATE_AFTER_DATA, (payload) => {
    const data = payload as { prompt?: unknown; dry_run?: boolean } | null;
    if (!data || data.dry_run) return;
    void cleanseMessageArray(data.prompt, EV.GENERATE_AFTER_DATA);
  });

  // ③ 提示词合并后（字符串兜底：把原话子串替换为清洗文本）
  attach(EV.GENERATE_AFTER_COMBINE_PROMPTS, (payload) => {
    const data = payload as { prompt?: unknown; dryRun?: boolean } | null;
    if (!data || data.dryRun || typeof data.prompt !== 'string') return;
    const promptText = data.prompt as string;
    if (inFlight) return;
    // 从提示词里找最后一段用户内容：用「我们已知的上一条用户消息」不可靠，
    // 这里只做观测；真正的改写交给 ①②（拿到结构化消息数组）。
    record(EV.GENERATE_AFTER_COMBINE_PROMPTS, `合并后提示词 ${promptText.length} 字`);
  });

  // ④ 命令后生成前：观测（确认发送链路时间点）
  attach(EV.GENERATION_AFTER_COMMANDS, (payload) => {
    const option = payload as { quiet_prompt?: unknown } | null;
    const quiet = typeof option?.quiet_prompt === 'string' ? (option.quiet_prompt as string) : '';
    record(EV.GENERATION_AFTER_COMMANDS, quiet ? `quiet_prompt ${quiet.length} 字` : '无 quiet_prompt');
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
