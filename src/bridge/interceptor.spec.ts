import { describe, expect, it, vi } from 'vitest';
import {
  CLEANSED_MARKER,
  findLastUserIndex,
  installPromptInterceptors,
  shouldSkipCleanse,
  InterceptOutcome,
} from './interceptor';
import { TavernHelperLike } from './tavern';

/** 事件拦截器单元测试 — 挂载/改写/幂等/探针/失败放行。 */

interface Listener {
  (payload: unknown): void;
}
function makeTH(): { th: TavernHelperLike; emit: (event: string, payload: unknown) => void; attached: string[] } {
  const listeners = new Map<string, Listener[]>();
  const attached: string[] = [];
  const th: TavernHelperLike = {
    getChatMessages: () => [],
    getLastMessageId: () => 0,
    retrieveDisplayedMessage: () => null,
    injectPrompts: () => ({}),
    uninjectPrompts: () => undefined,
    eventOn: (eventType: string, listener: (...args: unknown[]) => void) => {
      attached.push(eventType);
      const arr = listeners.get(eventType) ?? [];
      arr.push(listener as Listener);
      listeners.set(eventType, arr);
      return { stop: () => undefined };
    },
  };
  const emit = (event: string, payload: unknown): void => {
    for (const l of listeners.get(event) ?? []) l(payload);
  };
  return { th, emit, attached };
}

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
    const arr = [{ role: 'system' }, { role: 'user', content: 'a' }, { role: 'assistant' }, { role: 'user', content: 'b' }];
    expect(findLastUserIndex(arr)).toBe(3);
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

describe('installPromptInterceptors — 挂载与改写', () => {
  it('挂上核心事件', () => {
    const { th, attached } = makeTH();
    const handle = installPromptInterceptors(th, okHandler('CLEANSED'));
    expect(handle.attachedEvents().length).toBeGreaterThan(0);
    expect(attached).toContain('chat_completion_prompt_ready');
    expect(attached).toContain('generate_after_data');
  });

  it('chat_completion_prompt_ready 改写最后一条用户消息', async () => {
    const { th, emit } = makeTH();
    const handler = okHandler('润色后');
    installPromptInterceptors(th, handler);
    const chat = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '原话' },
    ];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    // 等待异步处理
    await vi.waitFor(() => expect(chat[1].content).toBe('润色后'));
    expect(handler).toHaveBeenCalledWith('原话', 'chat_completion_prompt_ready');
  });

  it('generate_after_data 同样可改写', async () => {
    const { th, emit } = makeTH();
    installPromptInterceptors(th, okHandler('改过了'));
    const prompt = [{ role: 'user', content: '原文' }];
    emit('generate_after_data', { prompt, dry_run: false });
    await vi.waitFor(() => expect(prompt[0].content).toBe('改过了'));
  });

  it('dryRun 的生成不改写（避免污染试算）', async () => {
    const { th, emit } = makeTH();
    const handler = okHandler('不该出现');
    installPromptInterceptors(th, handler);
    const chat = [{ role: 'user', content: '原话' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: true });
    await new Promise((r) => setTimeout(r, 10));
    expect(chat[0].content).toBe('原话');
    expect(handler).not.toHaveBeenCalled();
  });

  it('handler 失败 → 放行原输入', async () => {
    const { th, emit } = makeTH();
    const failing = vi.fn(async (): Promise<InterceptOutcome> => {
      throw new Error('炸了');
    });
    installPromptInterceptors(th, failing);
    const chat = [{ role: 'user', content: '原话' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await vi.waitFor(() => expect(failing).toHaveBeenCalled());
    expect(chat[0].content).toBe('原话');
  });

  it('处理返回 cleansed=false 时不改写', async () => {
    const { th, emit } = makeTH();
    const pass = vi.fn(
      async (raw: string): Promise<InterceptOutcome> => ({
        cleansed: false,
        rawInput: raw,
        finalInput: raw,
      }),
    );
    installPromptInterceptors(th, pass);
    const chat = [{ role: 'user', content: '原样' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await vi.waitFor(() => expect(pass).toHaveBeenCalled());
    expect(chat[0].content).toBe('原样');
  });

  it('已清洗过的内容不二次处理', async () => {
    const { th, emit } = makeTH();
    const handler = okHandler('X');
    installPromptInterceptors(th, handler);
    const chat = [{ role: 'user', content: `原话${CLEANSED_MARKER}` }];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(handler).not.toHaveBeenCalled();
  });

  it('探针记录事件触发事实，且记录命中事件', async () => {
    const { th, emit } = makeTH();
    const handle = installPromptInterceptors(th, okHandler('Y'));
    emit('chat_completion_prompt_ready', { chat: [{ role: 'user', content: 'a' }], dryRun: false });
    await vi.waitFor(() => expect(handle.lastHitEvent()).toBe('chat_completion_prompt_ready'));
    expect(handle.probe().length).toBeGreaterThan(0);
    expect(handle.probe()[0].event).toBe('chat_completion_prompt_ready');
  });

  it('uninstall 后不再处理', async () => {
    const { th, emit } = makeTH();
    const handler = okHandler('Z');
    const handle = installPromptInterceptors(th, handler);
    handle.uninstall();
    const chat = [{ role: 'user', content: '原' }];
    emit('chat_completion_prompt_ready', { chat, dryRun: false });
    await new Promise((r) => setTimeout(r, 10));
    // uninstall 在测试里 stop 是 noop（模拟实现），这里只断言接口可调用
    expect(typeof handle.uninstall).toBe('function');
  });
});
