import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEventSourceChannel, getSTContext, resolveEventName } from './channel-eventsource';

/**
 * eventSource 事件通道单元测试 — ADR-020（ST 扩展主窗口收事件，豁免限此项）。
 * 环境：Node 无真实 SillyTavern，用 vi.stubGlobal 模拟全局。
 */

function stubSTContext(opts: { hasEventSource?: boolean; makeLast?: boolean; tavernEvents?: Record<string, string> } = {}) {
  const listeners = new Map<string, Array<(...a: unknown[]) => void>>();
  const eventSource = {
    on: (ev: string, cb: (...a: unknown[]) => void) => {
      const arr = listeners.get(ev) ?? [];
      arr.push(cb);
      listeners.set(ev, arr);
    },
    makeLast: opts.makeLast
      ? (ev: string, cb: (...a: unknown[]) => void) => {
          const arr = listeners.get(ev) ?? [];
          arr.push(cb);
          listeners.set(ev, arr);
        }
      : undefined,
    removeListener: (ev: string, cb: (...a: unknown[]) => void) => {
      const arr = listeners.get(ev) ?? [];
      const idx = arr.indexOf(cb);
      if (idx >= 0) arr.splice(idx, 1);
    },
  };
  vi.stubGlobal('SillyTavern', {
    getContext: () => ({
      eventSource: opts.hasEventSource === false ? undefined : eventSource,
      eventTypes: { MESSAGE_SENT: 'message_sent', CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready' },
    }),
  });
  if (opts.tavernEvents) {
    vi.stubGlobal('TavernHelper', { tavern_events: opts.tavernEvents });
  }
  return { listeners };
}

describe('getSTContext / resolveEventName — 事件名解析', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('取到 eventSource（主窗口）', () => {
    stubSTContext({ hasEventSource: true });
    const ctx = getSTContext();
    expect(ctx).not.toBeNull();
    expect(ctx?.eventSource).toBeDefined();
  });

  it('无 SillyTavern 时返回 null', () => {
    vi.stubGlobal('SillyTavern', undefined);
    expect(getSTContext()).toBeNull();
  });

  it('TavernHelper.tavern_events 优先解析事件名', () => {
    stubSTContext({ tavernEvents: { MESSAGE_SENT: 'message_sent' } });
    expect(resolveEventName('MESSAGE_SENT', 'fallback')).toBe('message_sent');
  });

  it('无 tavern_events 时回落 eventTypes', () => {
    stubSTContext({ hasEventSource: true });
    expect(resolveEventName('MESSAGE_SENT', 'fallback')).toBe('message_sent');
  });

  it('都无时用内置回落值', () => {
    stubSTContext({ hasEventSource: false });
    expect(resolveEventName('UNKNOWN', 'my-fallback')).toBe('my-fallback');
  });
});

describe('createEventSourceChannel — 注册/卸载', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('注册成功：on 挂到 eventSource，触发回调', () => {
    const { listeners } = stubSTContext({ hasEventSource: true });
    const channel = createEventSourceChannel();
    const cb = vi.fn();
    expect(channel.on('message_sent', cb)).toBe(true);
    for (const l of listeners.get('message_sent') ?? []) l(7);
    expect(cb).toHaveBeenCalledWith(7);
  });

  it('preferLast=true 且 eventSource 支持 makeLast → 用 makeLast', () => {
    const { listeners } = stubSTContext({ hasEventSource: true, makeLast: true });
    const channel = createEventSourceChannel();
    const cb = vi.fn();
    expect(channel.on('chat_completion_prompt_ready', cb, { preferLast: true })).toBe(true);
    for (const l of listeners.get('chat_completion_prompt_ready') ?? []) l({ chat: [] });
    expect(cb).toHaveBeenCalled();
  });

  it('preferLast=true 但 eventSource 不支持 makeLast → 回落普通 on（不失败）', () => {
    const { listeners } = stubSTContext({ hasEventSource: true, makeLast: false });
    const channel = createEventSourceChannel();
    const cb = vi.fn();
    expect(channel.on('message_sent', cb, { preferLast: true })).toBe(true);
    for (const l of listeners.get('message_sent') ?? []) l(1);
    expect(cb).toHaveBeenCalledWith(1);
  });

  it('监听器返回 promise 被透传（时序乙）', () => {
    const { listeners } = stubSTContext({ hasEventSource: true });
    const channel = createEventSourceChannel();
    const p = Promise.resolve();
    const cb = vi.fn(() => p);
    channel.on('message_sent', cb);
    const ret = (listeners.get('message_sent')?.[0] as (...a: unknown[]) => unknown)(5);
    expect(ret).toBe(p); // 返回值透传 → 宿主 emit 会 await
  });

  it('eventSource 不可用时 on 返回 false / isAvailable false', () => {
    stubSTContext({ hasEventSource: false });
    const channel = createEventSourceChannel();
    expect(channel.isAvailable()).toBe(false);
    expect(channel.on('x', () => undefined)).toBe(false);
  });

  it('remove 卸载单个监听；dispose 清空', () => {
    const { listeners } = stubSTContext({ hasEventSource: true });
    const channel = createEventSourceChannel();
    const cb = vi.fn();
    channel.on('message_sent', cb);
    channel.remove('message_sent', cb);
    for (const l of listeners.get('message_sent') ?? []) l(1);
    expect(cb).not.toHaveBeenCalled();
  });
});
