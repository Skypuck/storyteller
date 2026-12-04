import { describe, expect, it, vi } from 'vitest';
import { createInputSource, describeSource, type ChatMessageLike, type GetChatMessagesFn } from './index';

/** P1 输入捕获单测（纯判定 + 注入 getChatMessages，docs/11 S3）。 */

/** 构造 getChatMessages mock：按 range/id 返回不同楼。 */
function makeGetChat(chat: ChatMessageLike[]): GetChatMessagesFn {
  return (range) => {
    if (range === -1) {
      // 最新用户楼（模拟过滤 role=user + unhidden）
      return chat.filter((m) => m.role === 'user' && !m.is_hidden).slice(-1);
    }
    if (typeof range === 'number') {
      const m = chat[range];
      return m && m.role === 'user' && !m.is_hidden ? [m] : [];
    }
    return [];
  };
}

const CHAT: ChatMessageLike[] = [
  { message_id: 0, role: 'user', message: '第一句' },
  { message_id: 1, role: 'assistant', message: '回复' },
  { message_id: 2, role: 'user', message: '第二句新话' },
];

describe('createInputSource — 三级取法', () => {
  it('一级：锚点有效（不旧于最新用户楼）→ 用锚点', () => {
    const port = createInputSource(makeGetChat(CHAT));
    const cap = port.capture({ chatId: 2, at: Date.now() });
    expect(cap.source).toBe('anchor');
    expect(cap.text).toBe('第二句新话');
    expect(cap.messageId).toBe(2);
  });

  it('陈旧锚点被单调性校验弃用 → 走二级最新用户楼', () => {
    const port = createInputSource(makeGetChat(CHAT));
    // 锚点指向 id=0 的旧楼，但最新用户楼是 id=2
    const cap = port.capture({ chatId: 0, at: Date.now() });
    expect(cap.source).toBe('latest-user');
    expect(cap.text).toBe('第二句新话');
  });

  it('无锚点 → 走二级最新用户楼', () => {
    const port = createInputSource(makeGetChat(CHAT));
    const cap = port.capture(null);
    expect(cap.source).toBe('latest-user');
    expect(cap.text).toBe('第二句新话');
  });

  it('无用户楼 → source none（直通）', () => {
    const port = createInputSource(makeGetChat([{ message_id: 0, role: 'assistant', message: '只有 AI' }]));
    const cap = port.capture(null);
    expect(cap.source).toBe('none');
    expect(cap.text).toBe('');
  });

  it('getChatMessages 抛错 → source none（不崩）', () => {
    const port = createInputSource(() => {
      throw new Error('酒馆炸了');
    });
    const cap = port.capture(null);
    expect(cap.source).toBe('none');
  });

  it('隐藏消息不被取到（hide_state 过滤）', () => {
    const port = createInputSource(
      makeGetChat([
        { message_id: 0, role: 'user', message: '隐藏的', is_hidden: true },
        { message_id: 1, role: 'user', message: '可见的' },
      ]),
    );
    expect(port.capture(null).text).toBe('可见的');
  });

  it('锚点指向非用户楼 → 回落二级', () => {
    const port = createInputSource(makeGetChat(CHAT));
    const cap = port.capture({ chatId: 1, at: Date.now() }); // id=1 是 assistant
    expect(cap.source).toBe('latest-user');
  });
});

describe('describeSource — 来源标签', () => {
  it('锚点 / 最新楼 / 未取到', () => {
    expect(describeSource({ text: 'a', source: 'anchor', messageId: 3 }, 3)).toContain('锚点 #3');
    expect(describeSource({ text: 'a', source: 'latest-user', messageId: 5 }, null)).toContain('最新用户楼 #5');
    expect(describeSource({ text: '', source: 'none', messageId: null }, null)).toBe('未取到');
  });
});

// 注：宿主 API 零依赖由 Reviewer 的机械审计点（grep import 断言）覆盖，不在单测里读源码
// （项目未引入 @types/node，避免为一条断言增加构建依赖）。
