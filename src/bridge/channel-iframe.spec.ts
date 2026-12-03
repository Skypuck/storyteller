import { afterEach, describe, expect, it, vi } from 'vitest';
import { createIframeEventChannel } from './channel-iframe';

/**
 * iframe 事件通道单元测试 — preferLast 接线（eventMakeLast 优先）+ 回退 eventOn。
 * 环境：Node 无真实 iframe，用 vi.stubGlobal 模拟 iframe 全局 eventOn / eventMakeLast。
 */

function stubGlobals(opts: { makeLast?: boolean } = {}): {
  eventOnCalls: Array<[string, unknown]>;
  makeLastCalls: Array<[string, unknown]>;
} {
  const eventOnCalls: Array<[string, unknown]> = [];
  const makeLastCalls: Array<[string, unknown]> = [];
  const eventOn = (ev: string, cb: (...a: unknown[]) => void): void => {
    eventOnCalls.push([ev, cb]);
  };
  vi.stubGlobal('eventOn', eventOn);
  if (opts.makeLast) {
    vi.stubGlobal('eventMakeLast', (ev: string, cb: (...a: unknown[]) => void): void => {
      makeLastCalls.push([ev, cb]);
    });
  } else {
    vi.stubGlobal('eventMakeLast', undefined);
  }
  return { eventOnCalls, makeLastCalls };
}

describe('createIframeEventChannel — preferLast 接线', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('preferLast=true 时优先用 eventMakeLast（而非普通 eventOn）', () => {
    const { makeLastCalls, eventOnCalls } = stubGlobals({ makeLast: true });
    const channel = createIframeEventChannel();
    const ok = channel.on('chat_completion_prompt_ready', () => undefined, { preferLast: true });
    expect(ok).toBe(true);
    expect(makeLastCalls.length).toBe(1);
    expect(makeLastCalls[0][0]).toBe('chat_completion_prompt_ready');
    expect(eventOnCalls.length).toBe(0);
  });

  it('preferLast=true 但 eventMakeLast 不存在 → 回退普通 eventOn（不降级失败）', () => {
    const { eventOnCalls, makeLastCalls } = stubGlobals({ makeLast: false });
    const channel = createIframeEventChannel();
    const ok = channel.on('generate_after_data', () => undefined, { preferLast: true });
    expect(ok).toBe(true);
    expect(eventOnCalls.length).toBe(1);
    expect(eventOnCalls[0][0]).toBe('generate_after_data');
    expect(makeLastCalls.length).toBe(0);
  });

  it('preferLast=false / 缺省时用普通 eventOn', () => {
    const { eventOnCalls } = stubGlobals({ makeLast: true });
    const channel = createIframeEventChannel();
    channel.on('message_sent', () => undefined);
    expect(eventOnCalls.length).toBe(1);
    expect(eventOnCalls[0][0]).toBe('message_sent');
  });

  it('eventOn 与 eventMakeLast 都不存在 → on 返回 false', () => {
    vi.stubGlobal('eventOn', undefined);
    vi.stubGlobal('eventMakeLast', undefined);
    const channel = createIframeEventChannel();
    expect(channel.on('x', () => undefined)).toBe(false);
    expect(channel.isAvailable()).toBe(false);
  });
});
