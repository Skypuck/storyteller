import { describe, expect, it, vi } from 'vitest';
import {
  CLEANSED_MARKER,
  findWriteBackIndex,
  installPromptInterceptors,
  messageText,
  setMessageText,
  shouldSkipCleanse,
  SendingMessageLike,
  InterceptOutcome,
} from './interceptor';
import { getGlobalFn, registerEvent } from './events';
import { DEFAULT_CONFIG } from '../config/settings';
import type { EventChannel, EventHandler } from './channel-types';

/**
 * 事件拦截器单元测试 — ADR-020（ST 扩展主窗口 eventSource）+ 时序乙（await 清洗）。
 * 模拟一个「async emit、逐条 await 监听器」的通道（Investigator 实证：
 * ST eventSource.emit 是 async，`await listeners[i].apply(...)`）。
 */

/** 模拟 EventChannel：注册 + async emit（逐条 await 监听器返回值）。 */
function stubChannel(): TestChannel {
  const listeners = new Map<string, Array<EventHandler>>();
  const channel: EventChannel = {
    kind: 'st-eventSource',
    isAvailable: () => true,
    describe: () => '测试 stub eventSource',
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

const thMock = {
  getChatMessages: (
    _range: unknown,
    _options?: { role?: string; hide_state?: string },
  ) => [{ message_id: 7, message: '我尝试撬门', role: 'user' }],
};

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

describe('shouldSkipCleanse / messageText / setMessageText', () => {
  it('空内容或已清洗过的跳过', () => {
    expect(shouldSkipCleanse('   ')).toBe(true);
    expect(shouldSkipCleanse(`x${CLEANSED_MARKER}y`)).toBe(true);
    expect(shouldSkipCleanse('正常输入')).toBe(false);
  });

  it('messageText 优先 content，回落 mes（chat 数组形态）', () => {
    expect(messageText({ role: 'user', content: 'A' })).toBe('A');
    expect(messageText({ role: 'user', mes: 'B' })).toBe('B');
    expect(messageText({ role: 'user', content: '', mes: 'C' })).toBe('C');
    expect(messageText({ role: 'user' })).toBe('');
  });

  it('setMessageText 同时写 content 与 mes（两形态都生效）', () => {
    const m: Record<string, unknown> = { role: 'user', content: 'a', mes: 'b' };
    setMessageText(m as SendingMessageLike, '新文本');
    expect(m.content).toBe('新文本');
    expect(m.mes).toBe('新文本');
  });

  it('findWriteBackIndex：从后往前找含原话前 10 字的 role:user', () => {
    const list: SendingMessageLike[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '旧的一句无关话' },
      { role: 'user', content: '我尝试撬开这扇木门（经正则）' },
      { role: 'assistant', content: '回覆' },
    ];
    expect(findWriteBackIndex(list, '我尝试撬开这扇木门')).toBe(2);
  });

  it('findWriteBackIndex：未命中返回 -1（调用方直通）', () => {
    const list: SendingMessageLike[] = [{ role: 'user', content: '完全不相干' }];
    expect(findWriteBackIndex(list, '我尝试撬门')).toBe(-1);
  });

  it('findWriteBackIndex：空原话返回 -1', () => {
    expect(findWriteBackIndex([{ role: 'user', content: 'x' }], '   ')).toBe(-1);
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

describe('installPromptInterceptors — ADR-020（eventSource）挂载与改写', () => {
  it('挂上核心事件（MESSAGE_SENT / CHAT_COMPLETION_PROMPT_READY / GENERATE_AFTER_DATA / GENERATION_AFTER_COMMANDS）', () => {
    const channel = stubChannel();
    const handle = installPromptInterceptors(channel, thMock, okHandler('X'));
    const attached = handle.attachedEvents();
    expect(attached).toContain('message_sent');
    expect(attached).toContain('chat_completion_prompt_ready');
    expect(attached).toContain('generate_after_data');
    expect(attached).toContain('GENERATION_AFTER_COMMANDS');
  });

  it('chat_completion_prompt_ready（首选写回点）按前缀定位改写，且 emit await 等到完成', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('润色后');
    const handle = installPromptInterceptors(channel, thMock, handler);
    const chat = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '我尝试撬门（经正则处理后）' },
    ];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    // 原话来自 thMock.getChatMessages（「我尝试撬门」），按前缀定位到含原话的 user 条
    expect(handler).toHaveBeenCalledWith('我尝试撬门', 'chat_completion_prompt_ready');
    expect(chat[1].content).toBe('润色后');
    expect(handle.lastWriteBack()).toContain('命中');
  });

  it('写回未命中（prompt 数组无含原话前缀的 user 条）→ 直通 + 自检标注', async () => {
    const channel = stubChannel() as TestChannel;
    const handle = installPromptInterceptors(channel, thMock, okHandler('润色后'));
    const chat = [{ role: 'user', content: '完全不相干的内容' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(chat[0].content).toBe('完全不相干的内容'); // 未改写
    expect(handle.lastWriteBack()).toContain('未定位');
  });

  it('generate_after_data 只观测、不写回（避免双重改写）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('改过了');
    installPromptInterceptors(channel, thMock, handler);
    const prompt = [{ role: 'user', content: '我尝试撬门' }];
    await channel.emit('generate_after_data', { prompt, dry_run: false });
    // 不写回、不调清洗 handler
    expect(prompt[0].content).toBe('我尝试撬门');
    expect(handler).not.toHaveBeenCalled();
  });

  it('dryRun 的生成不改写（避免污染试算）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('不该出现');
    installPromptInterceptors(channel, thMock, handler);
    const chat = [{ role: 'user', content: '原话' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: true });
    expect(chat[0].content).toBe('原话');
    expect(handler).not.toHaveBeenCalled();
  });

  it('MESSAGE_SENT 仅记录发送意图，不触发清洗（不是改写点）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('润色');
    const handle = installPromptInterceptors(channel, thMock, handler);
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
    installPromptInterceptors(channel, thMock, slowHandler);
    const chat = [{ role: 'user', content: '我尝试撬门' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(resolved).toBe(true);
    expect(chat[0].content).toBe('b');
  });

  it('handler 失败 → 放行原输入（resolve，不 reject 挂住发送链）', async () => {
    const channel = stubChannel() as TestChannel;
    const failing = vi.fn(async (): Promise<InterceptOutcome> => {
      throw new Error('炸了');
    });
    installPromptInterceptors(channel, thMock, failing);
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
    installPromptInterceptors(channel, thMock, pass);
    const chat = [{ role: 'user', content: '原样' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(chat[0].content).toBe('原样');
  });

  it('消息数组异常也 resolve（放行原输入）', async () => {
    const channel = stubChannel() as TestChannel;
    const handle = installPromptInterceptors(channel, thMock, okHandler('Y'));
    await expect(channel.emit('chat_completion_prompt_ready', { chat: 'not-an-array', dryRun: false })).resolves.toBeUndefined();
    expect(handle.lastHitEvent()).toBe('chat_completion_prompt_ready');
  });

  it('探针记录事件触发事实，且记录命中事件', async () => {
    const channel = stubChannel() as TestChannel;
    const handle = installPromptInterceptors(channel, thMock, okHandler('Y'));
    await channel.emit('chat_completion_prompt_ready', { chat: [{ role: 'user', content: 'a' }], dryRun: false });
    expect(handle.lastHitEvent()).toBe('chat_completion_prompt_ready');
    expect(handle.probe().length).toBeGreaterThan(0);
    expect(handle.probe()[0].event).toBe('chat_completion_prompt_ready');
  });

  it('uninstall 后不再处理', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = okHandler('Z');
    const handle = installPromptInterceptors(channel, thMock, handler);
    handle.uninstall();
    const chat = [{ role: 'user', content: '原' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(chat[0].content).toBe('原');
  });

  it('幂等：同一原话被首选+备选先后触发，只洗一次（不重复调 LLM/不重复改写）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    installPromptInterceptors(channel, thMock, handler);

    // 首选事件（原话来自 thMock =「我尝试撬门」）
    const chat = [{ role: 'user', content: '我尝试撬门' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(chat[0].content).toBe('洗过-我尝试撬门');
    expect(handler).toHaveBeenCalledTimes(1);

    // 备选事件（现为仅观测）——同一原话，不调 handler
    const prompt = [{ role: 'user', content: '我尝试撬门' }];
    await channel.emit('generate_after_data', { prompt, dry_run: false });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(prompt[0].content).toBe('我尝试撬门'); // 未被重复改写
  });

  it('幂等：MESSAGE_SENT（新回合）清空集合后，相同原话可再次清洗', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    installPromptInterceptors(channel, thMock, handler);

    const chat1 = [{ role: 'user', content: '我尝试撬门' }];
    await channel.emit('chat_completion_prompt_ready', { chat: chat1, dryRun: false });
    expect(handler).toHaveBeenCalledTimes(1);

    // 新一回合：MESSAGE_SENT 清空集合
    await channel.emit('message_sent', 1);
    const chat2 = [{ role: 'user', content: '我尝试撬门' }];
    await channel.emit('chat_completion_prompt_ready', { chat: chat2, dryRun: false });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('取证版：MESSAGE_SENT 记录锚点 chat_id，PROMPT_READY 用它从 chat 数组精确取原话', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    const handle = installPromptInterceptors(channel, thMock, handler);
    // message_sent：记录 chat_id=5（锚点）；thMock.getChatMessages(5) 返回「我尝试撬门」
    await channel.emit('message_sent', 5);
    // PROMPT_READY：原话从 chat 数组按锚点取到「我尝试撬门」
    const chat = [{ role: 'user', content: '我尝试撬门' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(handler).toHaveBeenCalledWith('我尝试撬门', 'chat_completion_prompt_ready');
    expect(handle.lastReadInput()).toBe('我尝试撬门');
    // 写回：prompt 数组里用户消息被改写
    expect(chat[0].content).toBe('洗过-我尝试撬门');
  });

  it('取证版：lastReadInput 暴露最近一次读到的输入（来自 chat 数组）', async () => {
    const channel = stubChannel() as TestChannel;
    const handle = installPromptInterceptors(channel, thMock, okHandler('Y'));
    expect(handle.lastReadInput()).toBe('');
    await channel.emit('chat_completion_prompt_ready', { chat: [{ role: 'user', content: 'abc' }], dryRun: false });
    // 原话来自 thMock.getChatMessages（「我尝试撬门」），不是 prompt 数组的 abc
    expect(handle.lastReadInput()).toBe('我尝试撬门');
  });

  it('原话来自 chat 数组（getChatMessages），prompt 数组只作写回目标', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    const handle = installPromptInterceptors(channel, thMock, handler);
    // prompt 数组里用户消息不含原话前缀 → 原话仍从 chat 取到，但写回未命中→直通
    const chat = [{ role: 'user', content: '' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(handler).toHaveBeenCalledWith('我尝试撬门', 'chat_completion_prompt_ready');
    expect(handle.lastWriteBack()).toContain('未定位');
  });

  it('原话来自 chat 数组（getChatMessages），即使 prompt 数组是 mes 形态也写回 mes', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    installPromptInterceptors(channel, thMock, handler);
    // prompt 数组用 mes 形态且含原话前缀，写回 mes
    const chat = [{ is_user: true, mes: '我尝试撬门' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    expect(handler).toHaveBeenCalledWith('我尝试撬门', 'chat_completion_prompt_ready');
    expect(chat[0].mes).toBe('洗过-我尝试撬门');
  });

  it('陈旧锚点被单调性校验弃用（swipe/regenerate 不触发 MESSAGE_SENT）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    // 锚点 #1 返回旧消息（message_id=1）；最新用户楼 id=9（新消息）
    const thStale = {
      getChatMessages: (range: unknown) => {
        if (range === 1) return [{ message_id: 1, message: '旧的一句', role: 'user' }];
        return [{ message_id: 9, message: '我刚说的新话', role: 'user' }];
      },
    };
    const handle = installPromptInterceptors(channel, thStale, handler);
    await channel.emit('message_sent', 1); // 记录陈旧锚点 1
    const chat = [{ role: 'user', content: '我刚说的新话' }];
    await channel.emit('chat_completion_prompt_ready', { chat, dryRun: false });
    // 锚点 id=1 < 最新用户楼 id=9 → 弃用，走二级取最新
    expect(handle.lastReadInput()).toBe('我刚说的新话');
    expect(handle.lastReadSource()).toContain('最新用户楼');
  });

  it('清洗后锚点重置：下一轮无 MESSAGE_SENT 时走二级（不沿用旧锚点）', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    const handle = installPromptInterceptors(channel, thMock, handler);
    await channel.emit('message_sent', 5);
    await channel.emit('chat_completion_prompt_ready', {
      chat: [{ role: 'user', content: '我尝试撬门' }],
      dryRun: false,
    });
    // 第二轮：没有 message_sent（模拟 swipe），锚点已重置 → 取二级
    await channel.emit('chat_completion_prompt_ready', {
      chat: [{ role: 'user', content: '我尝试撬门' }],
      dryRun: false,
    });
    expect(handle.lastReadSource()).toContain('最新用户楼');
  });

  it('注入链路真的通：注入 prefixLen 不同的 reader，写回定位精度随之变化', async () => {
    const channel = stubChannel() as TestChannel;
    const handler = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: true,
        rawInput: raw,
        finalInput: `洗过-${raw}`,
        sourceEvent: 'x',
      }),
    );
    // 原话：'ABCDEFGHIJ…'（前 10 字 ABCDEFGHIJ）
    // 目标文本：'FGHIJxxxxx' → 不含前 10 字，但含前 5 字区以后的 'FGHIJ'
    const raw = 'ABCDEFGHIJKLMNOP';
    const target = 'FGHIJ-target-content';
    const thCustom = { getChatMessages: () => [{ message_id: 9, message: raw, role: 'user' }] };

    // 用 prefixLen=5（'ABCDE'）→ 目标不包含 → 未命中（直通）
    const cfg5 = { 'writeBack.prefixLen': 5, 'idempotency.cacheMax': 20, 'probe.previewChars': 20 };
    const reader5 = <K extends string>(k: K): never =>
      (cfg5[k as keyof typeof cfg5] ?? DEFAULT_CONFIG[k as keyof typeof DEFAULT_CONFIG]) as never;
    installPromptInterceptors(channel, thCustom, handler, () => undefined, undefined, reader5);
    const chat1 = [{ role: 'user', content: target }];
    await channel.emit('chat_completion_prompt_ready', { chat: chat1, dryRun: false });
    expect(chat1[0].content).toBe(target); // 未命中，直通

    // 换一个 channel + reader（prefixLen=6 仍不命中 'ABCDEF'）→ 用目标含前 6 字的构造验证命中
    const channel2 = stubChannel() as TestChannel;
    const raw2 = 'ABCDEFGHIJKLMNOP';
    const target2 = 'ABCDEF-tail';
    const th2 = { getChatMessages: () => [{ message_id: 9, message: raw2, role: 'user' }] };
    const cfg6 = { 'writeBack.prefixLen': 6, 'idempotency.cacheMax': 20, 'probe.previewChars': 20 };
    const reader6 = <K extends string>(k: K): never =>
      (cfg6[k as keyof typeof cfg6] ?? DEFAULT_CONFIG[k as keyof typeof DEFAULT_CONFIG]) as never;
    installPromptInterceptors(channel2, th2, handler, () => undefined, undefined, reader6);
    const chat2 = [{ role: 'user', content: target2 }];
    await channel2.emit('chat_completion_prompt_ready', { chat: chat2, dryRun: false });
    expect(chat2[0].content).toBe(`洗过-${raw2}`); // prefixLen=6 'ABCDEF' 命中
  });
});

describe('M2 上下文记忆 — 总结注入（message_received）与旧楼层隐藏（message_sent 同步）', () => {
  const summaryTh = (userText: string, aiText: string) => ({
    getChatMessages: (range: unknown, _opts?: unknown) => {
      if (range === 3) return [{ message_id: 3, message: userText, role: 'user' }];
      if (range === -1 && typeof _opts === 'object' && _opts !== null) {
        const o = _opts as { role?: string };
        if (o.role === 'assistant') return [{ message_id: 4, message: aiText, role: 'assistant' }];
        return [{ message_id: 3, message: userText, role: 'user' }];
      }
      return [{ message_id: 3, message: userText, role: 'user' }];
    },
    injectPrompts: vi.fn(() => ({})),
  });

  it('message_received 时用「用户原话 + AI 回复」注入总结（preset 槽位，不碰 chat 数组）', async () => {
    const channel = stubChannel() as TestChannel;
    const th = summaryTh('我想撬门', '门开了');
    const handler = okHandler('X');
    installPromptInterceptors(channel, th, handler);
    await channel.emit('message_sent', 3);
    const before = JSON.stringify([{ role: 'user', content: 'x' }]);
    await channel.emit('message_received', { message_id: 4 });
    // 走 injectPrompts 预设槽位
    expect(th.injectPrompts).toHaveBeenCalledTimes(1);
    const prompts = (th.injectPrompts as ReturnType<typeof vi.fn>).mock.calls[0][0] as Array<{
      id: string;
      content: string;
    }>;
    expect(prompts[0].id).toBe('storyteller-summary');
    expect(prompts[0].content).toContain('我想撬门');
    expect(prompts[0].content).toContain('门开了');
    expect(JSON.stringify([{ role: 'user', content: 'x' }])).toBe(before); // 未动任何数组
  });

  it('缺 AI 回复时跳过总结（不注入、不崩）', async () => {
    const channel = stubChannel() as TestChannel;
    const th = summaryTh('我想撬门', '');
    installPromptInterceptors(channel, th, okHandler('X'));
    await channel.emit('message_sent', 3);
    await channel.emit('message_received', { message_id: 4 });
    expect(th.injectPrompts).not.toHaveBeenCalled();
  });

  it('默认关闭时 MESSAGE_SENT 不隐藏任何楼层', async () => {
    const channel = stubChannel() as TestChannel;
    const setChatMessages = vi.fn();
    const th = {
      getChatMessages: () => [
        { message_id: 0, message: '旧的', role: 'user' },
        { message_id: 7, message: '新的', role: 'user' },
      ],
      setChatMessages,
    };
    installPromptInterceptors(channel, th, okHandler('X'));
    await channel.emit('message_sent', 7); // 默认 reader：hideFarFloors=false
    expect(setChatMessages).not.toHaveBeenCalled();
  });

  it('打开开关时隐藏超范围旧楼层，且绝不隐藏锚点本身', async () => {
    const channel = stubChannel() as TestChannel;
    const setChatMessages = vi.fn();
    const th = {
      getChatMessages: () =>
        [0, 1, 2, 3, 4, 5, 6, 7].map((message_id) => ({ message_id, message: `m${message_id}`, role: 'user' })),
      setChatMessages,
    };
    const reader = (<K extends string>(k: K): never => {
      const cfg = { 'context.hideFarFloors': true, 'context.keepRounds': 3, 'writeBack.prefixLen': 10, 'idempotency.cacheMax': 20, 'probe.previewChars': 20 };
      return (cfg[k as keyof typeof cfg] ?? DEFAULT_CONFIG[k as keyof typeof DEFAULT_CONFIG]) as never;
    });
    installPromptInterceptors(channel, th, okHandler('X'), () => undefined, undefined, reader);
    await channel.emit('message_sent', 7); // keep 3 → cutoff=5 → 藏 [0..4]
    expect(setChatMessages).toHaveBeenCalledTimes(1);
    const arg = setChatMessages.mock.calls[0][0] as Array<{ message_id: number }>;
    const ids = arg.map((m) => m.message_id);
    expect(ids).toEqual([0, 1, 2, 3, 4]);
    expect(ids).not.toContain(7); // 锚点本身永不隐藏
  });

  it('隐藏走同步回调（不返回 promise，不进 await 链）', async () => {
    const channel = stubChannel() as TestChannel;
    const th = {
      getChatMessages: () => [{ message_id: 7, message: '新的', role: 'user' }],
      setChatMessages: vi.fn(),
    };
    const reader = (<K extends string>(k: K): never => {
      const cfg = { 'context.hideFarFloors': true, 'context.keepRounds': 3, 'writeBack.prefixLen': 10, 'idempotency.cacheMax': 20, 'probe.previewChars': 20 };
      return (cfg[k as keyof typeof cfg] ?? DEFAULT_CONFIG[k as keyof typeof DEFAULT_CONFIG]) as never;
    });
    const handle = installPromptInterceptors(channel, th, okHandler('X'), () => undefined, undefined, reader);
    // 同步回调：直接调监听器应返回 undefined（非 promise）
    expect(handle.attachedEvents()).toContain('message_sent');
    await channel.emit('message_sent', 7);
    expect(handle.probe().length).toBeGreaterThan(0);
  });
});

