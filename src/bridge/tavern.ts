/**
 * ============================================================================
 * 酒馆助手薄层（TavernHelper thin layer）— src/bridge/tavern.ts
 * ----------------------------------------------------------------------------
 * 方向纠正（owner）：主依赖 = 酒馆助手（JS-Slash-Runner / TavernHelper），
 * 不做原生酒馆兼容、不设降级分支。前提写进文档：用户必须安装酒馆助手。
 * 本文件只做两件事：
 *   1. `getTavernHelper()`：读 window.TavernHelper（缺失返回 null，由调用方提示）；
 *   2. `requireTavernHelper()`：缺失时抛错并给可读提示（启动即拦，不静默）。
 * 其余逻辑直接调 TavernHelper API（eventOn / injectPrompts / retrieveDisplayedMessage…）。
 * 本文件属于 bridge 层，允许 DOM / 酒馆全局；kernel / plugins 不动。
 * ============================================================================
 */

/** 酒馆助手对外暴露的能力子集（与官方 @types/function/index.d.ts 对齐）。 */
export interface TavernHelperLike {
  // chat_message
  readonly getChatMessages: (range: unknown) => Array<{ message_id: number; role: string; message: string }>;
  readonly getLastMessageId: () => number;
  // displayed_message
  readonly retrieveDisplayedMessage: (message_id: number) =>
    | { append?: (html: unknown) => unknown }
    | null;
  // inject
  readonly injectPrompts: (prompts: unknown[], options?: { once?: boolean }) => { uninject?: () => void };
  readonly uninjectPrompts: (ids: string[]) => void;
  // events
  readonly eventOn: (
    eventType: string,
    listener: (...args: unknown[]) => void,
  ) => { stop?: () => void };
  // generate（独立清洗会话需要；可选，缺失时会话抛错由调用方放行）
  readonly generateRaw?: (config: unknown) => Promise<unknown>;
  readonly generate?: (config: unknown) => Promise<unknown>;
  // extensions（检测助手自身）
  readonly getTavernHelperExtensionId?: () => string;
}

/** 读取 window.TavernHelper；缺失返回 null。 */
export function getTavernHelper(): TavernHelperLike | null {
  try {
    const g = globalThis as Record<string, unknown>;
    const th = g['TavernHelper'] as TavernHelperLike | null | undefined;
    return th ?? null;
  } catch {
    return null;
  }
}

/** 缺失时抛错（启动即拦），给出可读提示。 */
export function requireTavernHelper(): TavernHelperLike {
  const th = getTavernHelper();
  if (!th) {
    throw new Error(
      '未检测到酒馆助手（JS-Slash-Runner / TavernHelper）。' +
      'Storyteller 必须依赖酒馆助手运行，请先安装并启用酒馆助手后重试。',
    );
  }
  return th;
}

/** 事件名常量（与官方 @types/iframe/event.d.ts 对齐）。 */
export const TAVERN_EVENTS = {
  MESSAGE_SENT: 'message_sent',
  MESSAGE_RECEIVED: 'message_received',
  USER_MESSAGE_RENDERED: 'user_message_rendered',
  GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
} as const;
