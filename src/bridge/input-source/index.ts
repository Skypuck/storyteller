/**
 * ============================================================================
 * P1 输入捕获源 — src/bridge/input-source/index.ts
 * ----------------------------------------------------------------------------
 * 拆分方案（docs/11 §二 P1）：回答唯一问题 —— **本轮玩家原话是什么、来源是什么**。
 * 实现 docs/08 三级取法 + 锚点单调性校验。
 *
 * 依赖注入（docs/11 §四）：只通过注入的 `getChatMessages` 读，**不直接 import TavernHelper**。
 * 核心判定（选哪条、单调性）是纯函数，可 vitest 直接测。
 *
 * 契约（docs/11 §三）：
 *   输入：MessageSentAnchor | null（MESSAGE_SENT 给的 chat_id）
 *   输出：CapturedInput { text, source: 'anchor'|'latest-user'|'none', messageId }
 *   降级：三级全空 → source:'none'（Orchestrator 直通原输入，自检显示「未取到」）。
 * ============================================================================
 */

/** MESSAGE_SENT 给的锚点（chat 数组下标）。 */
export interface MessageSentAnchor {
  chatId: number;
  at: number;
}

/** 捕获结果。 */
export interface CapturedInput {
  text: string;
  source: 'anchor' | 'latest-user' | 'none';
  messageId: number | null;
}

/** chat 消息（getChatMessages 返回结构，docs/08 实证）。 */
export interface ChatMessageLike {
  message_id: number;
  name?: string;
  role?: string;
  is_hidden?: boolean;
  message: string;
}

/** 读 chat 的能力（注入，便于单测 mock）。 */
export type GetChatMessagesFn = (
  range: unknown,
  options?: { role?: 'system' | 'assistant' | 'user'; hide_state?: 'all' | 'hidden' | 'unhidden' },
) => ChatMessageLike[];

/** 输入捕获端口。 */
export interface InputSourcePort {
  /** 捕获本轮玩家原话。 */
  capture(anchor: MessageSentAnchor | null): CapturedInput;
}

/**
 * 创建输入捕获端口。
 * 三级取法（docs/08）：
 *   一级 MESSAGE_SENT 锚点 chat_id（需过 message_id 单调性校验，防 swipe/regenerate 陈旧锚点）
 *   二级 getChatMessages(-1, {role:'user', hide_state:'unhidden'}) 最新用户楼
 *   三级 都没有 → source:'none'
 */
export function createInputSource(getChatMessages: GetChatMessagesFn): InputSourcePort {
  return {
    capture(anchor: MessageSentAnchor | null): CapturedInput {
      try {
        // 先取最新用户楼（既是二级取法，也用作锚点单调性基准）
        const latestList = getChatMessages(-1, { role: 'user', hide_state: 'unhidden' });
        const latestMsg =
          Array.isArray(latestList) && latestList.length > 0 ? latestList[latestList.length - 1] : null;
        const latestId = latestMsg ? latestMsg.message_id : -1;

        // 一级：锚点 chat_id，需通过单调性校验（锚点不旧于最新用户楼）
        if (anchor && anchor.chatId >= 0) {
          const byId = getChatMessages(anchor.chatId, { role: 'user', hide_state: 'unhidden' });
          if (Array.isArray(byId) && byId.length > 0) {
            const anchorId = byId[0].message_id;
            const t = typeof byId[0].message === 'string' ? byId[0].message.trim() : '';
            if (t.length > 0 && (latestId < 0 || anchorId >= latestId)) {
              return { text: t, source: 'anchor', messageId: anchorId };
            }
          }
        }

        // 二级：最新用户楼
        if (latestMsg && typeof latestMsg.message === 'string' && latestMsg.message.trim().length > 0) {
          return { text: latestMsg.message.trim(), source: 'latest-user', messageId: latestMsg.message_id };
        }
        return { text: '', source: 'none', messageId: null };
      } catch {
        return { text: '', source: 'none', messageId: null };
      }
    },
  };
}

/** 来源的人类可读标签（自检区显示）。 */
export function describeSource(cap: CapturedInput, anchorChatId: number | null): string {
  if (cap.source === 'anchor') return `MESSAGE_SENT 锚点 #${anchorChatId ?? '?'}`;
  if (cap.source === 'latest-user') return `最新用户楼 #${cap.messageId ?? '?'}`;
  return '未取到';
}
