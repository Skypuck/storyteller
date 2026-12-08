import { describe, expect, it } from 'vitest';
import { retrieveRecall, scoreCandidate } from './retriever';
const cands = [
  { table: 'world_info' as const, rowId: 'w1', wikiRef: 'e1', text: 'u7834u5e99u57ceu5916u7684u7834u5e99u90aa' },
  { table: 'character_profiles' as const, rowId: 'c1', wikiRef: 'p1', text: 'u963fu780cu4fddu62a4u5546u961f' },
  { table: 'resource_inventory' as const, rowId: 'r1', wikiRef: 'e1', text: 'u91d1u75aeu836fu52692' },
];
describe('scoreCandidate - deterministic overlap', () => {
  it('matching chars score > 0, unrelated ~ low', () => {
    expect(scoreCandidate('u7834u5e99u90aa', cands[0].text)).toBeGreaterThan(0);
  });
  it('empty returns 0', () => {
    expect(scoreCandidate('', 'abc')).toBe(0);
    expect(scoreCandidate('abc', '')).toBe(0);
  });
});
describe('retrieveRecall - TopN + budget', () => {
  it('recalls relevant row first', () => {
    const hits = retrieveRecall(cands, { rawInput: 'u7834u5e99u90aa', topN: 3, maxChars: 800 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].rowId).toBe('w1');
  });
  it('topN limits results', () => {
    const hits = retrieveRecall(cands, { rawInput: 'u5546u961fu7834u5e99u836fu5546u961fu83dcu836fu6298u957f', topN: 1, maxChars: 800 });
    expect(hits.length).toBeLessThanOrEqual(1);
  });
  it('maxChars budget enforced', () => {
    const big = [
      { table: 'story_tracker' as const, rowId: 't1', wikiRef: 'e1', text: 'u4e8b'.repeat(600) },
      { table: 'story_tracker' as const, rowId: 't2', wikiRef: 'e1', text: 'u4e8b'.repeat(600) },
    ];
    const hits = retrieveRecall(big, { rawInput: 'u4e8b', topN: 2, maxChars: 800 });
    const total = hits.reduce((n, h) => n + h.snippet.length, 0);
    expect(total).toBeLessThanOrEqual(801);
  });
  it('no match returns [] (R2 passthrough)', () => {
    const hits = retrieveRecall([{ table: 'world_info' as const, rowId: 'w9', wikiRef: 'e9', text: 'qqqqzzzz' }], { rawInput: 'u7834u5e99', topN: 3, maxChars: 800 });
    expect(hits).toEqual([]);
  });
  it('bad query throws (caller treats as no-recall)', () => {
    expect(() => retrieveRecall(cands, { rawInput: '', topN: 3, maxChars: 800 })).toThrow();
  });
});

describe('retrieveDualTrack - tables + wikis two paths', () => {
  it('picks table and wiki hits separately', async () => {
    const m = await import('./retriever');
    const tables = [
      { table: 'world_info' as const, rowId: 'w1', wikiRef: 'e1', text: 'qingzhou破庙夜战' },
      { table: 'resource_inventory' as const, rowId: 'r1', wikiRef: 'e1', text: 'jinchuang药2' },
    ];
    const wikis = [
      { table: 'world_info' as const, rowId: 'x1', wikiRef: 'e1', text: 'pozhan夜战击退shan贼' },
    ];
    const res = m.retrieveDualTrack(tables, wikis, { rawInput: 'pozhan夜战', tableTopN: 4, wikiTopN: 2, maxChars: 800 });
    expect(res.tables.length).toBeGreaterThan(0);
    expect(res.wikis.length).toBeGreaterThan(0);
  });
  it('over-budget trims wikis first, tables preserved', async () => {
    const m = await import('./retriever');
    const tables = [{ table: 'world_info' as const, rowId: 'w1', wikiRef: 'e1', text: 'hardstate' }];
    const wikis = [
      { table: 'world_info' as const, rowId: 'x1', wikiRef: 'e1', text: 'hardstate' + 'w'.repeat(600) },
      { table: 'world_info' as const, rowId: 'x2', wikiRef: 'e1', text: 'hardstate' + 'v'.repeat(600) },
    ];
    const res = m.retrieveDualTrack(tables, wikis, { rawInput: 'hardstate', tableTopN: 4, wikiTopN: 2, maxChars: 300 });
    expect(res.tables.length).toBe(1);
    const total = [...res.tables, ...res.wikis].reduce((n, h) => n + h.snippet.length, 0);
    expect(total).toBeLessThanOrEqual(301);
  });
  it('formatRecallContext puts tables first', async () => {
    const m = await import('./retriever');
    const out = m.formatRecallContext({
      tables: [{ table: 'world_info', rowId: 'w1', wikiRef: 'e1', snippet: 's1', score: 2 }],
      wikis: [{ table: 'world_info', rowId: 'x1', wikiRef: 'e1', snippet: 's2', score: 9 }],
    });
    expect(out[0]).toContain('w1');
    expect(out[1]).toContain('e1');
  });
  it('empty both paths returns empty lists', async () => {
    const m = await import('./retriever');
    const res = m.retrieveDualTrack([], [], { rawInput: 'abc', tableTopN: 4, wikiTopN: 2, maxChars: 800 });
    expect(res).toEqual({ tables: [], wikis: [] });
  });
});

describe('embedding selector helpers (M2 rework-3)', () => {
  it('normalizeEmbeddingModel: unknown/legacy falls back to empty', async () => {
    const m = await import('./retriever');
    expect(m.normalizeEmbeddingModel('bge-m3')).toBe('');
    expect(m.normalizeEmbeddingModel('')).toBe('');
    expect(m.normalizeEmbeddingModel('host-default')).toBe('host-default');
    expect(m.normalizeEmbeddingModel('custom')).toBe('custom');
  });
  it('effectiveCustomModel: only custom+non-empty name passes through', async () => {
    const m = await import('./retriever');
    expect(m.effectiveCustomModel('custom', 'my-model')).toBe('my-model');
    expect(m.effectiveCustomModel('custom', '  ')).toBe(null);
    expect(m.effectiveCustomModel('', 'my-model')).toBe(null);
    expect(m.effectiveCustomModel('host-default', 'my-model')).toBe(null);
  });
});
