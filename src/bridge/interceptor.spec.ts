import { describe, expect, it, vi } from 'vitest';
import {
  CLEANSED_MARKER,
  findLastUserIndex,
  installPromptInterceptors,
  shouldSkipCleanse,
  InterceptOutcome,
} from './interceptor';
import { getGlobalFn, registerEvent } from './events';
import type { EventChannel, EventHandler } from './channel-types';

/**
 * 事件拦截器单元测试 — 通道 B（eventSource）+ 时序乙（await 清洗）。
 * 模拟一个「async emit、逐条 await 监听器」的 eventSource（Investigator 实证：
 * ST public/lib/eventemitter.js 的 emit 是 async，`await listeners[i].apply(...)`）。
 */

/** 模拟 EventChannel：注册 + async emit（逐条 await 监听器返回值）。 */
function stubChannel(): TestChannel {
  const listeners = new Map<string, Array<EventHandler>>();
  const channel: EventChannel = {
    kind: 'iframe-eventOn',
    isAvailable: () => true,
    describe: () => '测试 stub iframe eventOn',
    on(eventName: string, handler: EventHandler): boolean {
      const arr = listeners.get(eventName) ?? [];
      arr.push(handler);
      listeners.set(eventName, arr);
      return true;
    },
    remove(eventName: string, handler: EventHandler): boolean {
      const arr = listeners.get(eventName) ?? [];
      const idx = arr.indexOf(handler);
      if (idx < 0) return false;
      arr.splice(idx, 1);
      return true;
    },
    dispose: () => listeners.clear(),
  };
  return {
    ...channel,
    // 测试辅助：emit（async，逐条 await）
    emit: async (event: string, ...args: unknown[]): Promise<void> => {
      for (const l of listeners.get(event) ?? []) await l(...args);
    },
  };
}

// EventChannel 类型没有 emit，测试用扩展
type TestChannel = EventChannel & { emit: (event: string, ...args: unknown[]) => Promise<void> };

const thMock = { getChatMessages: () => [{ message: '我尝试撬门', role: 'user' }] };

function okHandler(finalInput: string) {
  return vi.fn(
    async (raw: string, ev: string): Promise<InterceptOutcome> => ({
      cleansed: true,
      rawInput: raw,
      finalInput,
      sourceEvent: ev,
    }),
  );
}

describe('findLastUserIndex / shouldSkipCleanse', () => {
  it('找到最后一条用户消息', () => {
    expect(findLastUserIndex([{ role: 'system' }, { role: 'user', content: 'a' }, { role: 'assistant' }, { role: 'user', content: 'b' }])).toBe(3);
  });

  it('支持 is_user 标记', () => {
    expect(findLastUserIndex([{ role: 'system' }, { is_user: true, content: 'x' }])).toBe(1);
  });

  it('无用户消息返回 -1', () => {
    expect(findLastUserIndex([{ role: 'system' }, { role: 'assistant' }])).toBe(-1);
  });

  it('空内容或已清洗过的跳过', () => {
    expect(shouldSkipCleanse('   ')).toBe(true);
    expect(shouldSkipCleanse(`x${CLEANSED_MARKER}y`)).toBe(true);
    expect(shouldSkipCleanse('正常输入')).toBe(false);
  });
});

describe('getGlobalFn / registerEvent — 保留兼容探测', () => {
  it('从 window 取到全局 eventOn（助手 iframe 形态仍可用）', () => {
    const fn = () => undefined;
    vi.stubGlobal('eventOn', fn);
    expect(getGlobalFn('eventOn')).toBe(fn);
    vi.unstubAllGlobals();
  });

  it('无全局 eventOn 时 registerEvent 返回 null（扩展主窗口事实）', () => {
    vi.stubGlobal('eventOn', undefined);
    expect(registerEvent('message_sent', () => undefined)).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('installPromptInterceptors — 方案 A（iframe eventOn）挂载与改写', () => {
  it('挂上核心事件（MESSAGE_SENT / CHAT_COMPLETION_PROMPT_READY / GENERATE_AFTER_DATA / GENERATION_AFTER_COMMANDS）', () => {
    const channel = stubChannel();
    const handle = installPromptInterceptors(channel, okHandler('X'));
    const attached = handle.attachedEvents();
    expect(attached).toContain('message_sent');
    expect(attached).toContain('chat_completion_prompt_ready');
    expect(attached).toContain('generate_after_data');
    expect(attached).toContain('GENERATION_AFTER_COMMANDS');
  });

  it('chat_completion_prompt_ready（首选改写点）改写最后一条用户消息，且 emit await 等到完成', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('润色后');
    installPromptInterceptors(channel, handler);
    const chat = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '原话' },
    ];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(chat[1].content).toBe('润色后');
    expect(handler).toHaveBeenCalledWith('原话', 'chat_completion_prompt_ready');
  });

  it('generate_after_data（备选改写点）同样可改写', async () => {
    const channel = stubChannel() as TestChannel;
    installPromptInterceptors(channel, okHandler('改过了'));
    const prompt = [{ role: 'user', content: '原文' }];
    await channel.emit('generate_after_data', { prompt, dry_run: false });
    expect(prompt[0].content).toBe('改过了');
  });

  it('dryRun 的生成不改写（避免污染试算）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('不该出现');
    installPromptInterceptors(channel, handler);
    const chat = [{ role: 'user', content: '原话' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: true });
    expect(chat[0].content).toBe('原话');
    expect(handler).not.toHaveBeenCalled();
  });

  it('MESSAGE_SENT 仅记录发送意图，不触发清洗（不是改写点）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('润色');
    const handle = installPromptInterceptors(channel, handler);
    await channel.emit('message_sent', 5);
    expect(handle.lastHitEvent()).toBe('message_sent');
    // 记录发送意图（读到 id），但不调用清洗 handler
    expect(handler).not.toHaveBeenCalled();
  });

  it('监听器返回 promise 且被 emit await（时序乙）', async () => {
    const channel = stubChannel() as TestChannel;
    let resolved = false;
    const slowHandler = vi.fn(async (): Promise<InterceptOutcome> => {
      await new Promise((r) => setTimeout(r, 10));
      resolved = true;
      return { cleansed: true, rawInput: 'a', finalInput: 'b', sourceEvent: 'x' };
    });
    installPromptInterceptors(channel, slowHandler);
    const chat = [{ role: 'user', content: '原' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(resolved).toBe(true);
    expect(chat[0].content).toBe('b');
  });

  it('handler 失败 → 放行原输入（resolve，不 reject 挂住发送链）', async () => {
    const channel = stubChannel() as TestChannel;
    const failing = vi.fn(async (): Promise<InterceptOutcome> => {
      throw new Error('炸了');
    });
    installPromptInterceptors(channel, failing);
    const chat = [{ role: 'user', content: '原话' }];
    // emit 必须正常 resolve（监听器内部 catch 兜底，不 reject）
    await expect(channel.emit('chat_completion_prompt_ready', { chat, dryRun: false })).resolves.toBeUndefined();
    expect(chat[0].content).toBe('原话');
  });

  it('处理返回 cleansed=false 时不改写', async () => {
    const channel = stubChannel() as TestChannel;
    const pass = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: false,
        rawInput: raw,
        finalInput: raw,
      }),
    );
    installPromptInterceptors(channel, pass);
    const chat = [{ role: 'user', content: '原样' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(chat[0].content).toBe('原样');
  });

  it('消息数组异常也 resolve（放行原输入）', async () => {
    const channel = stubChannel() as TestChannel;
    const handle = installPromptInterceptors(channel, okHandler('Y'));
    await expect(channel.emit('chat_completion_prompt_ready', { chat: 'not-an-array', dryRun: false })).resolves.toBeUndefined();
    expect(handle.lastHitEvent()).toBe('chat_completion_prompt_ready');
  });

  it('探针记录事件触发事实，且记录命中事件', async () => {
    const channel = stubChannel() as TestChannel;
    const handle = installPromptInterceptors(channel, okHandler('Y'));
    await channel.emit('chat_completion_prompt_ready', { chat: [{ role: 'user', content: 'a' }], dryRun: false });
    expect(handle.lastHitEvent()).toBe('chat_completion_prompt_ready');
    expect(handle.probe().length).toBeGreaterThan(0);
    expect(handle.probe()[0].event).toBe('chat_completion_prompt_ready');
  });

  it('uninstall 后不再处理', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('Z');
    const handle = installPromptInterceptors(channel, handler);
    handle.uninstall();
    const chat = [{ role: 'user', content: '原' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(chat[0].content).toBe('原');
  });
});
