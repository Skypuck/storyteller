/**
 * ============================================================================
 * 【骨架】事件通道契约 — src/bridge/channel-types.ts
 * ----------------------------------------------------------------------------
 * 状态：骨架，等 owner 拍板选型（方式 A / B）后由 main.ts 二选一接线。
 * 依据：docs/08-API-FACTS-TAVERNHELPER.md + docs/09-ARCHITECTURE-AUDIT.md §三.1
 *
 * 两种实现：
 *   - 方式 A：channel-iframe.ts（助手脚本形态，全局 eventOn）→ 完全符合 AGENTS.md §2.5
 *   - 方式 B：channel-eventsource.ts（ST 扩展形态，SillyTavern.getContext().eventSource）
 *             → 需 ADR 明示「事实妥协」，龙血玄黄插件模式同款
 * 本契约把「注册/卸载/自述」收口，让 interceptor.ts 与 main.ts 不关心底层通道。
 * ============================================================================
 */

/** 事件回调（各事件签名不同，统一收 unknown[]，由上层按事件名解释）。 */
export type EventHandler = (...args: unknown[]) => void;

/** 事件通道。 */
export interface EventChannel {
  /** 通道类型（自检区显示）。 */
  readonly kind: 'iframe-eventOn' | 'st-eventSource';
  /** 当前环境是否可用（决定能否注册）。 */
  isAvailable(): boolean;
  /** 人类可读描述（自检区显示：事件源：XXX）。 */
  describe(): string;
  /** 注册一个事件；成功返回 true。 */
  on(eventName: string, handler: EventHandler): boolean;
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
