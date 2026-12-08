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
  it('empty model skips LLM, concat injects, generateRaw untouched', async () => {
    const m = await import('./summary-injector');
    const generateRaw = vi.fn(async () => 'SHOULD NOT BE CALLED');
    const seen: unknown[] = [];
    const injectPrompts = vi.fn((p: unknown) => { seen.push(p); return {}; });
    const r = await m.runSummarySession({ injectPrompts, generateRaw }, { rawInput: 'hello', aiText: 'hi' }, { model: '' });
    expect(r.injected).toBe(true);
    expect(generateRaw).not.toHaveBeenCalled();
    expect(JSON.stringify(seen)).toContain('hello');
  });
  it('model set + LLM ok injects digest', async () => {
    const m = await import('./summary-injector');
    const generateRaw = vi.fn(async () => 'digest-ajistack');
    const seen: unknown[] = [];
    const injectPrompts = vi.fn((p: unknown) => { seen.push(p); return {}; });
    const r = await m.runSummarySession({ injectPrompts, generateRaw }, { rawInput: 'hello', aiText: 'hi' }, { model: 'light' });
    expect(r.injected).toBe(true);
    expect(generateRaw).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(seen)).toContain('ajistack');
  });
  it('LLM throws falls back to concat, never rejects', async () => {
    const m = await import('./summary-injector');
    const generateRaw = vi.fn(async () => { throw new Error('down'); });
    const seen: unknown[] = [];
    const injectPrompts = vi.fn((p: unknown) => { seen.push(p); return {}; });
    const r = await m.runSummarySession({ injectPrompts, generateRaw }, { rawInput: 'hello', aiText: 'hi' }, { model: 'light' });
    expect(r.injected).toBe(true);
    expect(JSON.stringify(seen)).toContain('hello');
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
