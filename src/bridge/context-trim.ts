/**
 * ============================================================================
 * 上下文裁剪（旧楼层隐藏，仅对模型）— src/bridge/context-trim.ts
 * ----------------------------------------------------------------------------
 * 语义（owner 定案）：隐藏 = **只对主模型隐藏，用户界面仍看得到**。
 * 实现（Investigator 取证 docs/17）：
 *   首选酒馆 `/hide id-id` 逐楼隐藏（失败回退 `setChatMessages is_hidden`）。
 *
 * 约束（R1/R2/时序乙）：
 *   - 只在 MESSAGE_SENT 同步回调里调用（不进 await 链）；
 *   - 绝不隐藏锚点消息本身（id === anchorId 直接跳过）；
 *   - 全程 try/catch，任何失败都跳过（返回 reason），永不抛错。
 * ============================================================================
 */

/** 最小宿主能力（结构化注入，不依赖 TavernHelper 全量类型）。 */
export interface TrimHost {
  getChatMessages?: (
    range: unknown,
    options?: { role?: string; hide_state?: string },
  ) => Array<{ message_id: number; role?: string; is_hidden?: boolean; message?: string }>;
  setChatMessages?: (
    messages: Array<{ message_id: number; is_hidden?: boolean; extra?: Record<string, unknown> }>,
    options?: { refresh?: 'none' | 'affected' | 'all' },
  ) => void;
  triggerSlash?: (command: string) => unknown;
  log?: (msg: string) => void;
}

export interface TrimResult {
  attempted: number;
  hidden: number;
  skipped: boolean;
  reason: string;
}

/**
 * 纯函数：算出应隐藏的旧楼层 id（只做集合运算，不碰宿主）。
 * 规则：只隐藏 id < anchorId - keepRounds + 1 的楼层；锚点本身永不隐藏。
 */
export function computeHideTargets(
  allIds: readonly number[],
  anchorId: number | null,
  keepRounds: number,
): number[] {
  if (anchorId === null || anchorId === undefined || anchorId < 0) return [];
  const keep = Math.floor(keepRounds);
  if (!Number.isFinite(keep) || keep < 1) return [];
  const cutoff = anchorId - keep + 1;
  const out: number[] = [];
  for (const id of allIds) {
    if (!Number.isInteger(id) || id < 0) continue;
    if (id === anchorId) continue; // 绝不隐藏锚点本身
    if (id < cutoff) out.push(id);
  }
  return out;
}

/**
 * 隐藏过远旧楼层（同步、无 await）。永不抛错。
 * 顺序：先逐楼试 `/hide id-id`（fire-and-forget，不等结果），
 * 再一次性 `setChatMessages(is_hidden)` 兜底。任一步失败都继续/跳过。
 */
export function hideOldFloors(
  host: TrimHost | null | undefined,
  anchorId: number | null,
  keepRounds: number,
): TrimResult {
  if (anchorId === null || anchorId === undefined || anchorId < 0) {
    return { attempted: 0, hidden: 0, skipped: true, reason: 'no-anchor' };
  }
  const keep = Math.floor(keepRounds);
  if (!Number.isFinite(keep) || keep < 1) {
    return { attempted: 0, hidden: 0, skipped: true, reason: 'disabled-or-invalid' };
  }
  if (!host) {
    return { attempted: 0, hidden: 0, skipped: true, reason: 'no-host' };
  }
  // 先确认有隐藏手段（slash 或 setChatMessages），都没有则直接跳过
  const canHide =
    typeof host.triggerSlash === 'function' || typeof host.setChatMessages === 'function';
  if (!canHide) {
    return { attempted: 0, hidden: 0, skipped: true, reason: 'no-hide-api' };
  }
  // 1) 取候选 id 列表（只读 chat 数组；失败则跳过整步）
  let ids: number[] = [];
  try {
    const cutoff = anchorId - keep + 1;
    const res = host.getChatMessages?.(`0-${Math.max(0, cutoff - 1)}`, { hide_state: 'all' } as never);
    if (Array.isArray(res)) {
      for (const m of res) {
        if (typeof m?.message_id === 'number') ids.push(m.message_id);
      }
    }
  } catch {
    return { attempted: 0, hidden: 0, skipped: true, reason: 'list-failed' };
  }
  const targets = computeHideTargets(ids, anchorId, keep);
  if (targets.length === 0) {
    return { attempted: 0, hidden: 0, skipped: true, reason: 'none-older' };
  }

  let attempted = 0;
  // 2) 首选 /hide（fire-and-forget，不进 await 链）
  if (typeof host.triggerSlash === 'function') {
    for (const id of targets) {
      try {
        attempted += 1;
        const r = (host.triggerSlash as (cmd: string) => unknown).call(host, `/hide ${id}-${id}`);
        if (r && typeof (r as Promise<unknown>).catch === 'function') {
          (r as Promise<unknown>).catch(() => undefined);
        }
      } catch {
        /* 单条失败继续下一条 */
      }
    }
  }
  // 3) 兜底 setChatMessages is_hidden（批量一次，refresh:'none' 不打断渲染）
  if (typeof host.setChatMessages === 'function') {
    try {
      host.setChatMessages(
        targets.map((id) => ({ message_id: id, is_hidden: true })),
        { refresh: 'none' },
      );
      return { attempted: targets.length, hidden: targets.length, skipped: false, reason: 'ok' };
    } catch {
      // 兜底也失败：/hide 已尽力 fire-and-forget，按 attempted 计
      return {
        attempted,
        hidden: 0,
        skipped: true,
        reason: 'set-failed',
      };
    }
  }
  if (attempted > 0) {
    return { attempted, hidden: attempted, skipped: false, reason: 'slash-only' };
  }
  return { attempted: 0, hidden: 0, skipped: true, reason: 'no-hide-api' };
}
