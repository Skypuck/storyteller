/**
 * ============================================================================
 * 事件通道契约 — src/bridge/channel-types.ts
 * ----------------------------------------------------------------------------
 * 依据：docs/08-API-FACTS-TAVERNHELPER.md + docs/09-ARCHITECTURE-AUDIT.md
 *      + owner 2026-12-05 **最终**澄清（ADR-020，取代 ADR-018/019）：
 *      ST 扩展安装通道 + 酒馆助手实现效果，两者都要。
 *
 * 现行实现：channel-eventsource.ts（ST 扩展主窗口，eventSource 收事件，ADR-020 豁免限此项）；
 * channel-iframe.ts 已作废（方案 A，ADR-019 被取代），仅留档不引用。
 * 本契约把「注册/卸载/自述」收口，让 interceptor.ts 与 main.ts 不关心底层通道。
 *
 * 时序事实（Investigator 实证，ST 1.19.1，仍有效）：
 *   事件源 emit 是 async、逐条 await 监听器（`await listeners[i].apply(...)`）
 *   → 监听器**返回 promise 即被等到**（时序方案「乙」）。
 *   public/script.js L4037：`await emit(CHAT_COMPLETION_PROMPT_READY, eventData)` 之后
 *   直接 `prompt = eventData.chat` → 这是最干净的改写点。
 * ============================================================================
 */

/** 事件回调：**返回 promise 会被宿主 await**（时序方案乙的关键）。 */
export type EventHandler = (...args: unknown[]) => void | Promise<void>;

/** 注册选项。 */
export interface OnOptions {
  /**
   * 是否要求成为该事件的**最后一个**监听器（`makeLast`）。
   * 改写类事件必须最后执行，否则后续监听器可能覆盖我们的改写。
   */
  preferLast?: boolean;
}

/** 事件通道。 */
export interface EventChannel {
  /** 通道类型（自检区显示）。 */
  readonly kind: 'iframe-eventOn' | 'st-eventSource';
  /** 当前环境是否可用（决定能否注册）。 */
  isAvailable(): boolean;
  /** 人类可读描述（自检区显示：事件源：XXX）。 */
  describe(): string;
  /** 注册一个事件；成功返回 true。监听器返回 promise 时宿主会等（时序乙）。 */
  on(eventName: string, handler: EventHandler, options?: OnOptions): boolean;
  /** 移除一个已注册监听；返回是否真的移除。 */
  remove(eventName: string, handler: EventHandler): boolean;
  /** 卸载全部监听。 */
  dispose(): void;
}

/** 事件名常量（docs/08 第二节，官方枚举原值；大小写混用是事实）。 */
export const CHANNEL_EVENTS = {
  MESSAGE_SENT: 'message_sent',
  MESSAGE_RECEIVED: 'message_received',
  USER_MESSAGE_RENDERED: 'user_message_rendered',
  GENERATE_AFTER_DATA: 'generate_after_data',
  CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
  GENERATE_AFTER_COMBINE_PROMPTS: 'generate_after_combine_prompts',
  GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
  GENERATION_STARTED: 'generation_started',
  GENERATION_ENDED: 'generation_ended',
} as const;
