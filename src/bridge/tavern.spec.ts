import { describe, expect, it } from 'vitest';
import { getTavernHelper, requireTavernHelper, TAVERN_EVENTS } from './tavern';

/** 酒馆助手薄层单元测试 — 纯逻辑（fake global，无 DOM）。 */

function fakeTH() {
  return {
    getChatMessages: () => [],
    getLastMessageId: () => 0,
    retrieveDisplayedMessage: () => null,
    injectPrompts: () => ({ uninject: () => undefined }),
    uninjectPrompts: () => undefined,
    eventOn: () => ({ stop: () => undefined }),
  };
}

function withTH(): void {
  (globalThis as Record<string, unknown>)['TavernHelper'] = fakeTH();
}
function withoutTH(): void {
  delete (globalThis as Record<string, unknown>)['TavernHelper'];
}

describe('getTavernHelper — 检测助手', () => {
  it('有助手返回其实例', () => {
    withTH();
    expect(getTavernHelper()).not.toBeNull();
  });

  it('无助手返回 null（不抛异常）', () => {
    withoutTH();
    expect(getTavernHelper()).toBeNull();
  });
});

describe('requireTavernHelper — 缺失拦截', () => {
  it('无助手抛可读错误（主依赖前提）', () => {
    withoutTH();
    expect(() => requireTavernHelper()).toThrow(/酒馆助手/);
  });

  it('有助手返回实例', () => {
    withTH();
    expect(requireTavernHelper()).not.toBeNull();
  });
});

describe('TAVERN_EVENTS — 事件名常量', () => {
  it('含楼层渲染完成事件（面板锚点主事件）', () => {
    expect(TAVERN_EVENTS.USER_MESSAGE_RENDERED).toBe('user_message_rendered');
    expect(TAVERN_EVENTS.MESSAGE_SENT).toBe('message_sent');
  });
});
