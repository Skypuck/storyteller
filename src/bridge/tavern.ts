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

/** chat 消息（getChatMessages 返回结构，docs/08 实证）。 */
export interface ChatMessageLike {
  message_id: number;
  name?: string;
  role?: string;
  is_hidden?: boolean;
  message: string;
}

/** getChatMessages 的筛选选项（@types/function/chat_message.d.ts）。 */
export interface GetChatMessagesOptions {
  role?: 'system' | 'assistant' | 'user';
  hide_state?: 'all' | 'hidden' | 'unhidden';
  include_swipes?: boolean;
}

/** 酒馆助手对外暴露的能力子集（与官方 @types/function/index.d.ts 对齐）。 */
export interface TavernHelperLike {
  // chat_message（docs/08：玩家原话的唯一可靠来源；第二参为筛选选项）
  readonly getChatMessages: (
    range: unknown,
    options?: GetChatMessagesOptions,
  ) => ChatMessageLike[];
  /** 写消息（R3 持久化 + 上下文裁剪用：extra 跟随楼层；is_system 把楼层标为系统消息，组装提示词时过滤、界面仍可见）。 */
  readonly setChatMessages?: (
    messages: Array<{ message_id: number; is_hidden?: boolean; is_system?: boolean; extra?: Record<string, unknown> }>,
    options?: { refresh?: 'none' | 'affected' | 'all' },
  ) => void;
  readonly getLastMessageId: () => number;
  // displayed_message
  readonly retrieveDisplayedMessage: (message_id: number) =>
    | { append?: (html: unknown) => unknown }
    | null;
  // inject
  readonly injectPrompts: (prompts: unknown[], options?: { once?: boolean }) => { uninject?: () => void };
  readonly uninjectPrompts: (ids: string[]) => void;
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

/** 事件名常量（与酒馆助手 tavern_events 对齐；注册请走 src/bridge/events.ts）。 */
export const TAVERN_EVENTS = {
  MESSAGE_SENT: 'message_sent',
  MESSAGE_RECEIVED: 'message_received',
  USER_MESSAGE_RENDERED: 'user_message_rendered',
  GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
} as const;
