import { describe, expect, it, vi } from 'vitest';
import { computeHideTargets, hideOldFloors } from './context-trim';

/** 上下文裁剪单测：纯判定 + 永不抛错 + 绝不隐藏锚点。 */

describe('computeHideTargets — 纯集合运算', () => {
  it('只隐藏 cutoff 之前的楼层（keep 5, anchor 10 → 藏 <6）', () => {
    expect(computeHideTargets([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 10, 5)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('绝不隐藏锚点本身', () => {
    const targets = computeHideTargets([8, 9, 10], 10, 5);
    expect(targets).not.toContain(10);
  });

  it('无锚点 / keep 非法 → 空', () => {
    expect(computeHideTargets([1, 2, 3], null, 5)).toEqual([]);
    expect(computeHideTargets([1, 2, 3], 10, 0)).toEqual([]);
    expect(computeHideTargets([1, 2, 3], 10, Number.NaN)).toEqual([]);
  });

  it('忽略非整数/负数 id', () => {
    expect(computeHideTargets([1.5, -1, 2, 10], 10, 5)).toEqual([2]);
  });
});

describe('hideOldFloors — 同步、不抛错、锚点豁免', () => {
  const msgs = (ids: number[]) => ids.map((message_id) => ({ message_id, role: 'user' as const }));

  it('默认关闭场景由调用方决定（keep<=0 直接跳过）', () => {
    const r = hideOldFloors({ getChatMessages: () => msgs([1, 2]) }, 5, 0);
    expect(r.skipped).toBe(true);
    expect(r.hidden).toBe(0);
  });

  it('无锚点直接跳过（不猜）', () => {
    const setChatMessages = vi.fn();
    const r = hideOldFloors({ getChatMessages: () => msgs([1, 2]), setChatMessages }, null, 5);
    expect(r.skipped).toBe(true);
    expect(setChatMessages).not.toHaveBeenCalled();
  });

  it('旧楼层被打 is_system 标记、锚点不受影响（形态 A：一次性批量）', () => {
    const setChatMessages = vi.fn();
    const host = {
      getChatMessages: () => msgs([0, 1, 2, 3, 4, 5, 6, 7]),
      setChatMessages,
    };
    const r = hideOldFloors(host, 7, 3);
    // keep 3 → cutoff = 7-3+1 = 5 → 藏 [0..4]
    expect(r.skipped).toBe(false);
    expect(setChatMessages).toHaveBeenCalledTimes(1);
    const arg = setChatMessages.mock.calls[0][0] as Array<{ message_id: number; is_system?: boolean }>;
    expect(arg.every((m) => m.is_system === true)).toBe(true);
    const ids = arg.map((m) => m.message_id);
    expect(ids).toEqual([0, 1, 2, 3, 4]);
    expect(ids).not.toContain(7);
  });

  it('host 缺失对应 API → 跳过不抛错', () => {
    expect(() => hideOldFloors({}, 7, 3)).not.toThrow();
    const r = hideOldFloors({}, 7, 3);
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe('no-hide-api');
  });

  it('getChatMessages 抛错 → 跳过不抛错', () => {
    const setChatMessages = vi.fn();
    const r = hideOldFloors(
      {
        getChatMessages: () => {
          throw new Error('宿主炸了');
        },
        setChatMessages,
      },
      7,
      3,
    );
    expect(r.skipped).toBe(true);
    expect(r.reason).toBe('list-failed');
    expect(setChatMessages).not.toHaveBeenCalled();
  });

  it('setChatMessages 抛错 → 回退 /hide，不抛到调用方（R2）', () => {
    const triggerSlash = vi.fn(() => Promise.resolve());
    const host = {
      getChatMessages: () => msgs([0, 1, 7]),
      setChatMessages: () => {
        throw new Error('写炸了');
      },
      triggerSlash,
    };
    let r: ReturnType<typeof hideOldFloors> | undefined;
    expect(() => {
      r = hideOldFloors(host, 7, 3);
    }).not.toThrow();
    expect(r!.skipped).toBe(false);
    expect(r!.reason).toBe('slash-fallback');
    expect(triggerSlash).toHaveBeenCalledTimes(2);
  });

  it('triggerSlash 存在时逐楼尝试且不等结果（fire-and-forget）', () => {
    const triggerSlash = vi.fn(() => Promise.resolve());
    const host = {
      getChatMessages: () => msgs([0, 1, 7]),
      triggerSlash,
    };
    const r = hideOldFloors(host, 7, 3);
    // cutoff = 7-3+1 = 5 → 目标 [0,1]
    expect(triggerSlash).toHaveBeenCalledTimes(2);
    expect(triggerSlash).toHaveBeenCalledWith('/hide 0-0');
    expect(r.skipped).toBe(false);
  });
});
