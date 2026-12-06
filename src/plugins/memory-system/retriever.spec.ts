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
