/**
 * ============================================================================
 * 上下文裁剪（旧楼层隐藏，仅对模型）— src/bridge/context-trim.ts
 * ----------------------------------------------------------------------------
 * 语义（owner 定案 + Investigator 附节核实）：隐藏 = **藏提示词不藏界面**。
 * 实现 = **is_system 标记**：打标后组装提示词时过滤、界面仍可见（仅头像置灰）；
 * 参数为消息号或起止闭区间（与 /hide id-id 调用约定一致）。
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
    messages: Array<{ message_id: number; is_system?: boolean; extra?: Record<string, unknown> }>,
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
 * 形态 A（默认）：一次性 `setChatMessages(is_system)` 批量打标（改动最小）；
 * 失败回退逐楼 `/hide id-id`（fire-and-forget，不等结果）。任一步失败都继续/跳过。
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
  // 首选：一次性 setChatMessages 打 is_system 标记（形态 A；refresh:'none' 不打断渲染）
  if (typeof host.setChatMessages === 'function') {
    try {
      host.setChatMessages(
        targets.map((id) => ({ message_id: id, is_system: true })),
        { refresh: 'none' },
      );
      return { attempted: targets.length, hidden: targets.length, skipped: false, reason: 'ok' };
    } catch {
      // 打标失败 → 回退逐楼 /hide（fire-and-forget）
    }
  }
  // 回退：逐楼 /hide（fire-and-forget，不等结果）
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
    if (attempted > 0) {
      return { attempted, hidden: attempted, skipped: false, reason: 'slash-fallback' };
    }
  }
  return { attempted, hidden: 0, skipped: true, reason: 'no-hide-api' };
}
