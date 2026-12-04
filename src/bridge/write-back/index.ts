/**
 * ============================================================================
 * P5 写回端口 — src/bridge/write-back/index.ts
 * ----------------------------------------------------------------------------
 * 拆分方案（docs/11 §二 P5）：职责单一 —— 把清洗后的裁定文本写回提示词数组的目标条。
 *
 * **纯函数、零依赖**（docs/11 §四）：本文件不得 import 任何 DOM / window /
 * TavernHelper / eventSource / SillyTavern。可被 vitest 直接测，无宿主依赖。
 *
 * 契约（docs/11 §三）：
 *   输入：{ chat: SendingMessage[]; rawInput: string; writeBackText: string }
 *   输出：WriteBackResult { written, hitIndex, hitPreview? }
 *   降级：未定位到目标 → written:false（Orchestrator 直通 + 自检标注），绝不猜、绝不乱改。
 *
 * 定位策略（docs/08 B）：不能用内容全等 —— chat 原始 mes 会经用户正则 / 文件内容 /
 * reasoning 追加才进 prompt 数组。改为「倒数第一条 role:user 且文本含原话前 10 字」。
 * ============================================================================
 */

/** 单条发送消息（SendingMessage 的最小子集；prompt 数组用 {role, content}，chat 数组用 {is_user, mes}）。 */
export interface SendingMessageLike {
  role?: string;
  content?: string;
  mes?: string;
  name?: string;
  is_user?: boolean;
}

/** 写回结果。 */
export interface WriteBackResult {
  /** 是否真的写入了。 */
  written: boolean;
  /** 命中的下标（-1 = 未定位）。 */
  hitIndex: number;
  /** 命中条原文本前若干字（诊断用）。 */
  hitPreview?: string;
}

/** 写回定位前缀长度默认值（真实值来自配置层 `writeBack.prefixLen`，此处仅为纯函数默认参数）。 */
export const DEFAULT_WRITE_BACK_PREFIX_LEN = 10;

/** 取消息文本：content ?? mes（兼容 prompt / chat 两种数组形态）。 */
export function messageText(m: SendingMessageLike): string {
  return typeof m.content === 'string' && m.content.length > 0
    ? m.content
    : typeof m.mes === 'string'
      ? m.mes
      : '';
}

/** 写回消息文本：content 与 mes 都写（两形态都生效）。 */
export function setMessageText(m: SendingMessageLike, text: string): void {
  if ('content' in m) m.content = text;
  if ('mes' in m) m.mes = text;
}

/**
 * 定位写回目标（docs/08 B，不能用内容全等）：
 * 从后往前找第一条 role==='user' 且文本包含「原话前 10 字」的消息。
 * 未命中返回 -1（调用方直通并在自检标注）。
 */
export function findWriteBackIndex(
  list: readonly SendingMessageLike[],
  rawInput: string,
  prefixLen: number = DEFAULT_WRITE_BACK_PREFIX_LEN,
): number {
  const prefix = rawInput.trim().slice(0, prefixLen);
  if (prefix.length === 0) return -1;
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (!m) continue;
    if (m.role !== 'user' && m.is_user !== true) continue;
    const text = messageText(m);
    if (text.includes(prefix)) return i;
  }
  return -1;
}

/**
 * 写回（端口实现）：定位 + 原地改写。纯函数式副作用（只改传入数组元素）。
 * @returns WriteBackResult（written=false 时调用方直通）
 */
export function writeBack(
  chat: readonly SendingMessageLike[],
  rawInput: string,
  writeBackText: string,
  prefixLen: number = DEFAULT_WRITE_BACK_PREFIX_LEN,
): WriteBackResult {
  const hitIndex = findWriteBackIndex(chat, rawInput, prefixLen);
  if (hitIndex < 0) return { written: false, hitIndex: -1 };
  const target = chat[hitIndex];
  const hitPreview = messageText(target).slice(0, 20);
  setMessageText(target, writeBackText);
  return { written: true, hitIndex, hitPreview };
}
