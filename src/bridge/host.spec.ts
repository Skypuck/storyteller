import { describe, expect, it } from 'vitest';
import {
  EMPTY_HOST_CAPABILITIES,
  NATIVE_EVENT_PRIORITY,
  HostCapabilities,
  probeHostCapabilities,
  readLastUserMessage,
  waitForHostReady,
} from './host';

/**
 * 宿主探测单元测试 — 纯逻辑（注入 fake global / controllable read，无 DOM）。
 */

function caps(overrides: Partial<HostCapabilities>): HostCapabilities {
  return { ...EMPTY_HOST_CAPABILITIES, eventTypeKeys: [], ...overrides };
}

describe('probeHostCapabilities — 空宿主', () => {
  it('空对象返回全 false', () => {
    expect(probeHostCapabilities({})).toEqual(EMPTY_HOST_CAPABILITIES);
  });

  it('getContext 抛异常按未就绪处理（不抛到调用方）', () => {
    const g = {
      SillyTavern: {
        getContext: () => {
          throw new Error('not ready');
        },
      },
    };
    expect(probeHostCapabilities(g)).toEqual({
      ...EMPTY_HOST_CAPABILITIES,
      hasSillyTavern: true,
      hasGetContext: true,
    });
  });
});

describe('probeHostCapabilities — 就绪宿主', () => {
  function readyGlobal(withTH: boolean): Record<string, unknown> {
    const ctx = {
      extensionSettings: {},
      eventSource: { on: () => undefined },
      eventTypes: { MESSAGE_SENT: 'message_sent', MESSAGE_RECEIVED: 'message_received' },
      saveSettingsDebounced: () => undefined,
    };
    const g: Record<string, unknown> = {
      SillyTavern: { getContext: () => ctx },
    };
    if (withTH) g['TavernHelper'] = { eventOn: () => undefined };
    return g;
  }

  it('核心字段齐备 + TavernHelper → 全 true 且枚举事件键', () => {
    const result = probeHostCapabilities(readyGlobal(true));
    expect(result.hasSillyTavern).toBe(true);
    expect(result.hasGetContext).toBe(true);
    expect(result.hasExtensionSettings).toBe(true);
    expect(result.hasEventSource).toBe(true);
    expect(result.hasSaveFn).toBe(true);
    expect(result.hasTavernHelperEventOn).toBe(true);
    expect(result.eventTypeKeys).toEqual(['MESSAGE_SENT', 'MESSAGE_RECEIVED']);
  });

  it('缺 TavernHelper → 仅 TH 为 false（原生兼容模式可启动）', () => {
    const result = probeHostCapabilities(readyGlobal(false));
    expect(result.hasTavernHelperEventOn).toBe(false);
    expect(result.hasEventSource).toBe(true);
  });
});

describe('waitForHostReady — 就绪判定', () => {
  it('首轮即就绪 → 立刻返回，不等待', async () => {
    const full = caps({
      hasSillyTavern: true,
      hasGetContext: true,
      hasExtensionSettings: true,
      hasEventSource: true,
      hasSaveFn: true,
      hasTavernHelperEventOn: true,
    });
    let reads = 0;
    const result = await waitForHostReady({
      read: () => {
        reads += 1;
        return full;
      },
      sleep: () => Promise.resolve(),
    });
    expect(result).toBe(full);
    expect(reads).toBe(1);
  });

  it('核心就绪但 TH 缺席 → 宽限后返回（graceMs 可注入，无需等 5 秒）', async () => {
    const core = caps({
      hasSillyTavern: true,
      hasGetContext: true,
      hasExtensionSettings: true,
      hasEventSource: true,
      hasSaveFn: true,
      hasTavernHelperEventOn: false,
    });
    const logs: string[] = [];
    const result = await waitForHostReady({
      read: () => core,
      graceMs: 0,
      intervalMs: 1,
      sleep: () => Promise.resolve(),
      log: (m) => logs.push(m),
    });
    expect(result.hasEventSource).toBe(true);
    expect(logs.some((m) => m.includes('原生兼容模式'))).toBe(true);
  });

  it('宿主始终不可用 → 超时返回最后探测（timeoutMs 可注入）', async () => {
    const result = await waitForHostReady({
      read: () => EMPTY_HOST_CAPABILITIES,
      timeoutMs: 5,
      intervalMs: 1,
      sleep: () => Promise.resolve(),
    });
    expect(result).toEqual(EMPTY_HOST_CAPABILITIES);
  });
});

describe('readLastUserMessage — 聊天读取', () => {
  it('取到最后一条用户消息', () => {
    const ctx = {
      chat: [
        { is_user: true, mes: '第一句' },
        { is_user: false, mes: 'AI 回复' },
        { is_user: true, mes: '第二句' },
      ],
    };
    expect(readLastUserMessage(ctx)).toBe('第二句');
  });

  it('非法输入一律返回 null（不抛异常）', () => {
    expect(readLastUserMessage(null)).toBeNull();
    expect(readLastUserMessage({})).toBeNull();
    expect(readLastUserMessage({ chat: 'nope' })).toBeNull();
    expect(readLastUserMessage({ chat: [{ is_user: false, mes: 'ai' }] })).toBeNull();
  });

  it('NATIVE_EVENT_PRIORITY 非空（含 MESSAGE_SENT 优先）', () => {
    expect(NATIVE_EVENT_PRIORITY.length).toBeGreaterThan(0);
    expect(NATIVE_EVENT_PRIORITY[0]).toBe('MESSAGE_SENT');
  });
});
