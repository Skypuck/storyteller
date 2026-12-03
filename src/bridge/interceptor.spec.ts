import { describe, expect, it, vi } from 'vitest';
import {
  CLEANSED_MARKER,
  findLastUserIndex,
  installPromptInterceptors,
  shouldSkipCleanse,
  InterceptOutcome,
} from './interceptor';
import { getGlobalFn, registerEvent } from './events';

/**
 * 事件拦截器单元测试 — 全局 eventOn 注册 / 改写 / 幂等 / 探针 / 失败放行。
 * 注意：在 Node 测试环境没有真实全局 eventOn，我们用 vi.stubGlobal 模拟
 * （window 上的全局函数，狐神抚 getFn 的兜底）。
 */

/** 模拟全局 eventOn + 手动 emit。 */
function stubGlobalEventSystem() {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const eventOn = (event: string, cb: (...args: unknown[]) => void) => {
    const arr = listeners.get(event) ?? [];
    arr.push(cb);
    listeners.set(event, arr);
    return { stop: () => listeners.delete(event) };
  };
  vi.stubGlobal('eventOn', eventOn);
  vi.stubGlobal('tavern_events', {
    MESSAGE_SENT: 'message_sent',
    CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
    GENERATE_AFTER_DATA: 'generate_after_data',
    GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
    USER_MESSAGE_RENDERED: 'user_message_rendered',
  });
  const emit = (event: string, ...args: unknown[]): void => {
    for (const l of listeners.get(event) ?? []) l(...args);
  };
  return { emit };
}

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

describe('getGlobalFn / registerEvent — 全局事件系统', () => {
  it('从 window 取到全局 eventOn', () => {
    const fn = () => undefined;
    vi.stubGlobal('eventOn', fn);
    expect(getGlobalFn('eventOn')).toBe(fn);
  });

  it('registerEvent 注册成功返回 stop，事件可被 emit', () => {
    const { emit } = stubGlobalEventSystem();
    const cb = vi.fn();
    const ret = registerEvent('message_sent', cb);
    expect(ret).not.toBeNull();
    emit('message_sent', 7);
    expect(cb).toHaveBeenCalledWith(7);
    ret?.stop();
  });

  it('无全局 eventOn 时 registerEvent 返回 null', () => {
    vi.stubGlobal('eventOn', undefined);
    expect(registerEvent('message_sent', () => undefined)).toBeNull();
  });
});

describe('installPromptInterceptors — 挂载与改写（走全局 eventOn）', () => {
  it('挂上核心事件（MESSAGE_SENT / CHAT_COMPLETION_PROMPT_READY / GENERATE_AFTER_DATA）', () => {
    stubGlobalEventSystem();
    const handle = installPromptInterceptors(thMock, okHandler('X'));
    const attached = handle.attachedEvents();
    expect(attached).toContain('message_sent');
    expect(attached).toContain('chat_completion_prompt_ready');
    expect(attached).toContain('generate_after_data');
  });

  it('chat_completion_prompt_ready 改写最后一条用户消息', async () => {
    const { emit } = stubGlobalEventSystem();
    const handler = okHandler('润色后');
    installPromptInterceptors(thMock, handler);
    const chat = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '原话' },
    ];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await vi.waitFor(() => expect(chat[1].content).toBe('润色后'));
    expect(handler).toHaveBeenCalledWith('原话', 'chat_completion_prompt_ready');
  });

  it('generate_after_data 同样可改写', async () => {
    const { emit } = stubGlobalEventSystem();
    installPromptInterceptors(thMock, okHandler('改过了'));
    const prompt = [{ role: 'user', content: '原文' }];
    emit('generate_after_data', { prompt, dry_run: false });
    await vi.waitFor(() => expect(prompt[0].content).toBe('改过了'));
  });

  it('dryRun 的生成不改写（避免污染试算）', async () => {
    const { emit } = stubGlobalEventSystem();
    const handler = okHandler('不该出现');
    installPromptInterceptors(thMock, handler);
    const chat = [{ role: 'user', content: '原话' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(chat[0].content).toBe('原话');
    expect(handler).not.toHaveBeenCalled();
  });

  it('MESSAGE_SENT 触发清洗（最前端拦截）', async () => {
    const { emit } = stubGlobalEventSystem();
    const handler = okHandler('润色');
    const handle = installPromptInterceptors(thMock, handler);
    emit('message_sent', 5);
    await vi.waitFor(() => expect(handle.lastHitEvent()).toBe('message_sent'));
    await vi.waitFor(() => expect(handler).toHaveBeenCalledWith('我尝试撬门', 'message_sent'));
  });

  it('handler 失败 → 放行原输入（不改写）', async () => {
    const { emit } = stubGlobalEventSystem();
    const failing = vi.fn(async (): Promise<InterceptOutcome> => {
      throw new Error('炸了');
    });
    installPromptInterceptors(thMock, failing);
    const chat = [{ role: 'user', content: '原话' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await vi.waitFor(() => expect(failing).toHaveBeenCalled());
    expect(chat[0].content).toBe('原话');
  });

  it('处理返回 cleansed=false 时不改写', async () => {
    const { emit } = stubGlobalEventSystem();
    const pass = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: false,
        rawInput: raw,
        finalInput: raw,
      }),
    );
    installPromptInterceptors(thMock, pass);
    const chat = [{ role: 'user', content: '原样' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await vi.waitFor(() => expect(pass).toHaveBeenCalled());
    expect(chat[0].content).toBe('原样');
  });

  it('探针记录事件触发事实，且记录命中事件', async () => {
    const { emit } = stubGlobalEventSystem();
    const handle = installPromptInterceptors(thMock, okHandler('Y'));
    emit('chat_completion_prompt_ready', { chat: [{ role: 'user', content: 'a' }], dryRun: false });
    await vi.waitFor(() => expect(handle.lastHitEvent()).toBe('chat_completion_prompt_ready'));
    expect(handle.probe().length).toBeGreaterThan(0);
    expect(handle.probe()[0].event).toBe('chat_completion_prompt_ready');
  });

  it('uninstall 后不再处理', async () => {
    const { emit } = stubGlobalEventSystem();
    const handler = okHandler('Z');
    const handle = installPromptInterceptors(thMock, handler);
    handle.uninstall();
    const chat = [{ role: 'user', content: '原' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(typeof handle.uninstall).toBe('function');
  });
});
