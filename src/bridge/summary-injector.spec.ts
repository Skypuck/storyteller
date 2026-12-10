import { describe, expect, it, vi } from 'vitest';
import { buildSummaryText, injectSummary, SUMMARY_SLOT_ID } from './summary-injector';

/** 总结注入单测：双输入组装 + 预设槽位注入 + 永不抛错（R2）。 */

describe('buildSummaryText — 用户原话 + AI 回复都要进总结', () => {
  it('同时包含两段文本（缺一不可的证据）', () => {
    const text = buildSummaryText({ rawInput: '我想撬门', aiText: '门开了' });
    expect(text).toContain('我想撬门');
    expect(text).toContain('门开了');
    expect(text).toContain('用户：');
    expect(text).toContain('AI：');
  });

  it('纯函数：同输入同输出，无副作用', () => {
    const a = buildSummaryText({ rawInput: 'a', aiText: 'b' });
    const b = buildSummaryText({ rawInput: 'a', aiText: 'b' });
    expect(a).toBe(b);
  });
});

describe('injectSummary — 只走预设槽位，不碰 eventData.chat', () => {
  it('调用 injectPrompts 一次，槽位 id 固定（幂等覆盖）', () => {
    let got: unknown;
    const injectPrompts = vi.fn((p: unknown) => {
      got = p;
      return {};
    });
    const r = injectSummary({ injectPrompts }, { rawInput: '我想撬门', aiText: '门开了' });
    expect(r.injected).toBe(true);
    expect(r.via).toBe('preset');
    expect(injectPrompts).toHaveBeenCalledTimes(1);
    const prompts = got as Array<{ id: string; content: string }>;
    expect(prompts[0].id).toBe(SUMMARY_SLOT_ID);
    // 注入文本含两段输入
    expect(prompts[0].content).toContain('我想撬门');
    expect(prompts[0].content).toContain('门开了');
  });

  it('不改传入的 chat 数组（与写回通道天然不打架）', () => {
    const injectPrompts = vi.fn(() => ({}));
    const chat = [{ role: 'user', content: '原话' }];
    const before = JSON.stringify(chat);
    injectSummary({ injectPrompts }, { rawInput: '原话', aiText: '回复' });
    expect(JSON.stringify(chat)).toBe(before);
  });

  it('两段都空 → 跳过且不调宿主', () => {
    const injectPrompts = vi.fn(() => ({}));
    const r = injectSummary({ injectPrompts }, { rawInput: '  ', aiText: '' });
    expect(r.injected).toBe(false);
    expect(r.reason).toBe('empty-input');
    expect(injectPrompts).not.toHaveBeenCalled();
  });

  it('无 injectPrompts → 返回失败不抛错（R2）', () => {
    expect(() => injectSummary({}, { rawInput: 'a', aiText: 'b' })).not.toThrow();
    expect(() => injectSummary(null, { rawInput: 'a', aiText: 'b' })).not.toThrow();
    const r = injectSummary({}, { rawInput: 'a', aiText: 'b' });
    expect(r.injected).toBe(false);
    expect(r.reason).toBe('no-inject-api');
  });

  it('宿主抛错 → 吞掉并返回失败（绝不卡住主链）', () => {
    const injectPrompts = vi.fn(() => {
      throw new Error('宿主炸了');
    });
    const r = injectSummary({ injectPrompts }, { rawInput: 'a', aiText: 'b' });
    expect(r.injected).toBe(false);
    expect(r.reason).toContain('宿主炸了');
  });
});

describe('formatSummaryStatus - summary status line (fix 2)', () => {
  it('injected shows char counts', async () => {
    const m = await import('./summary-injector');
    const s = m.formatSummaryStatus({ rawInput: 'hello world!', aiText: 'ok reply' }, { injected: true, via: 'preset', preview: 'abc' });
    expect(s).toContain('12+8');
  });
  it('empty-input shows skip with counts', async () => {
    const m = await import('./summary-injector');
    const s = m.formatSummaryStatus({ rawInput: '', aiText: '' }, { injected: false, via: 'preset', reason: 'empty-input' });
    expect(s).toContain('0');
  });
  it('no-inject-api shows skip', async () => {
    const m = await import('./summary-injector');
    const s = m.formatSummaryStatus({ rawInput: 'ab', aiText: '' }, { injected: false, via: 'preset', reason: 'no-inject-api' });
    expect(s).toContain('2');
  });
});
describe('runSummarySession - one-shot compress with R2 fallback', () => {
  it('empty model skips LLM, concat returns to chain, generateRaw untouched', async () => {
    const m = await import('./summary-injector');
    const generateRaw = vi.fn(async () => 'SHOULD NOT BE CALLED');
    const seen: unknown[] = [];
    const injectPrompts = vi.fn((p: unknown) => { seen.push(p); return {}; });
    const r = await m.runSummarySession({ injectPrompts, generateRaw }, { rawInput: 'hello', aiText: 'hi' }, { model: '' });
    expect(r.injected).toBe(true);
    expect(generateRaw).not.toHaveBeenCalled();
    // 默认 deliver='return'：不写独立槽位，交回组装链。
    expect(injectPrompts).not.toHaveBeenCalled();
    expect(r.via).toBe('chain');
    expect(r.text ?? '').toContain('hello');
  });
  it('model set + LLM ok returns digest to chain', async () => {
    const m = await import('./summary-injector');
    const generateRaw = vi.fn(async () => 'digest-ajistack');
    const seen: unknown[] = [];
    const injectPrompts = vi.fn((p: unknown) => { seen.push(p); return {}; });
    const r = await m.runSummarySession({ injectPrompts, generateRaw }, { rawInput: 'hello', aiText: 'hi' }, { model: 'light' });
    expect(r.injected).toBe(true);
    expect(generateRaw).toHaveBeenCalledTimes(1);
    expect(injectPrompts).not.toHaveBeenCalled();
    expect(r.text ?? '').toContain('ajistack');
  });
  it('LLM throws falls back to concat on chain, never rejects', async () => {
    const m = await import('./summary-injector');
    const generateRaw = vi.fn(async () => { throw new Error('down'); });
    const seen: unknown[] = [];
    const injectPrompts = vi.fn((p: unknown) => { seen.push(p); return {}; });
    const r = await m.runSummarySession({ injectPrompts, generateRaw }, { rawInput: 'hello', aiText: 'hi' }, { model: 'light' });
    expect(r.injected).toBe(true);
    expect(injectPrompts).not.toHaveBeenCalled();
    expect(r.text ?? '').toContain('hello');
  });
});


describe('resolveSummaryInputsWithCache + summaryRoundKey (m2 rework-4)', () => {
  it('cached raw fills anchor miss', async () => {
    const m = await import('./summary-injector');
    const host = { getChatMessages: () => [] as never };
    const r2 = m.resolveSummaryInputsWithCache(host, { text: 'hello cached', messageId: 7 });
    expect(r2.rawInput).toBe('hello cached');
  });
  it('round key dedups by messageId', async () => {
    const m = await import('./summary-injector');
    expect(m.summaryRoundKey({ text: 'a', messageId: 6 }, '')).toBe('id:6');
    expect(m.summaryRoundKey(null, 'abc')).toBe('text:abc');
  });
  it('injected line keeps counts and adds preview', async () => {
    const m = await import('./summary-injector');
    const s = m.formatSummaryStatus({ rawInput: 'hello world!', aiText: 'ok reply' }, { injected: true, via: 'preset', preview: '0123456789'.repeat(6) }, { previewChars: 10 });
    expect(s).toContain('12+8');
    expect(s).toContain('0123456789');
  });
});


describe('readAssistantText + resolveForRound + diag (m2 rework-5)', () => {
  it('by-id unhidden hit', async () => {
    const m = await import('./summary-injector');
    const host = { getChatMessages: (id: unknown) => [{ message_id: 12, role: 'assistant', message: 'ai hello' }] as never };
    const r2 = m.readAssistantText(host, 12);
    expect(r2.text).toBe('ai hello');
    expect(r2.via).toBe('id-unhidden');
  });
  it('by-id all fallback when unhidden filtered', async () => {
    const m = await import('./summary-injector');
    const host = { getChatMessages: (id: unknown, o?: { hide_state?: string }) => (o && o.hide_state === 'unhidden' ? [] : [{ message_id: 12, role: 'assistant', message: 'hidden ai' }]) as never };
    const r2 = m.readAssistantText(host, 12);
    expect(r2.text).toBe('hidden ai');
    expect(r2.via).toBe('id-all');
  });
  it('last fallback and none', async () => {
    const m = await import('./summary-injector');
    const host = { getChatMessages: (id: unknown, o?: { hide_state?: string }) => (id === -1 && (!o || o.hide_state === 'unhidden') ? [] : id === -1 ? [{ message_id: 9, role: 'assistant', message: 'last ai' }] : []) as never };
    expect(m.readAssistantText(host, null).via).toBe('last-all');
    expect(m.readAssistantText({ getChatMessages: () => [] as never }, null).via).toBe('none');
  });
  it('round resolver uses cache raw + by-id ai', async () => {
    const m = await import('./summary-injector');
    const host = { getChatMessages: (id: unknown) => (id === 12 ? [{ message_id: 12, role: 'assistant', message: 'ai word' }] : []) as never };
    const r2 = m.resolveSummaryInputsForRound(host, { text: 'user words here', messageId: 7 }, 12);
    expect(r2.inputs.rawInput).toBe('user words here');
    expect(r2.inputs.aiText).toBe('ai word');
  });
  it('isAssistantRole guards received', async () => {
    const m = await import('./summary-injector');
    expect(m.isAssistantRole('assistant')).toBe(true);
    expect(m.isAssistantRole('user')).toBe(false);
  });
  it('skip line carries diag, success line has no diag tag', async () => {
    const m = await import('./summary-injector');
    const skip = m.formatSummaryStatus({ rawInput: '', aiText: '' }, { injected: false, via: 'preset', reason: 'empty-input' }, { previewChars: 40, diag: 'id-all id=12' });
    expect(skip).toContain('id=12');
    const ok = m.formatSummaryStatus({ rawInput: 'hi', aiText: 'yo' }, { injected: true, via: 'preset', preview: 'abc' });
    expect(ok).toContain('2+2');
  });
  it('both-required: 0+N 决不注入（injectSummary）', async () => {
    const m = await import('./summary-injector');
    let called = 0;
    const host = { injectPrompts: () => { called++; return {}; } };
    expect(m.injectSummary(host, { rawInput: '', aiText: 'ai only' }).injected).toBe(false);
    expect(m.injectSummary(host, { rawInput: 'user only', aiText: '' }).injected).toBe(false);
    expect(called).toBe(0);
    expect(m.injectSummary(host, { rawInput: 'u', aiText: 'a' }).injected).toBe(true);
  });
  it('both-required: runSummarySession 缺一侧直接跳过', async () => {
    const m = await import('./summary-injector');
    const r = await m.runSummarySession({}, { rawInput: '', aiText: 'ai only' }, { model: 'm' });
    expect(r.injected).toBe(false);
    expect(r.reason).toBe('empty-input');
  });
  it('用户侧三级取数：unhidden 无则退 all', async () => {
    const m = await import('./summary-injector');
    const host = {
      getChatMessages: (id: unknown, o?: { hide_state?: string }) =>
        (o && o.hide_state === 'unhidden' ? [] : [{ message_id: 3, role: 'user', message: 'hidden user' }]) as never,
    };
    expect(m.readSummaryInputs(host, 3).rawInput).toBe('hidden user');
  });
  it('deliver=return：交回总结文本，不写独立槽位（item 3）', async () => {
    const m = await import('./summary-injector');
    let called = 0;
    const host = { injectPrompts: () => { called++; return {}; } };
    const r = await m.runSummarySession(host, { rawInput: '我想撬门', aiText: '门开了' }, { deliver: 'return' });
    expect(r.injected).toBe(true);
    expect(r.text ?? '').toContain('我想撬门');
    expect(called).toBe(0);
  });
  it('deliver=preset 显式传才写独立槽位（仅兼容/测试）', async () => {
    const m = await import('./summary-injector');
    let called = 0;
    const host = { injectPrompts: () => { called++; return {}; } };
    const r = await m.runSummarySession(host, { rawInput: '我想撬门', aiText: '门开了' }, { deliver: 'preset', model: '' });
    expect(r.injected).toBe(true);
    expect(r.via).toBe('preset');
    expect(called).toBe(1);
  });
});
