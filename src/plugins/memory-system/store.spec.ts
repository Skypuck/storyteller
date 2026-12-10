import { describe, expect, it } from 'vitest';
import { assembleRoundWrite, mergeRows, mergeWikis, parseDualWrite, summarizeWrite } from './store';
import type { MemoryTableRow } from './types';
import type { WikiEntry } from './types';

const row = (id: string): MemoryTableRow =>
  ({
    id,
    round: 1,
    date: '三月初五',
    period: '黄昏',
    dayNight: '昼',
    region: '青州城外',
    scene: '破庙',
    areas: ['正殿'],
    alertState: '戒备',
    sceneLock: false,
    wikiRef: '事件_001',
    updatedRound: 1,
  }) as unknown as MemoryTableRow;

const wiki = (heading: string): WikiEntry => ({
  heading,
  time: '三月初五黄昏',
  place: '破庙',
  actors: ['主角'],
  facts: '击退山贼',
  entities: [],
});

describe('store 双写组装', () => {
  it('合法载荷组装通过并汇总计数', () => {
    const w = assembleRoundWrite(2, [row('w1')], [wiki('事件_001')], 1);
    expect(w.round).toBe(2);
    expect(w.supersededRound).toBe(1);
    const s = summarizeWrite(w);
    expect(s).toMatchObject({ round: 2, tableCount: 1, wikiCount: 1, supersededRound: 1 });
  });
  it('非法轮次抛错（调用方按 R2 跳过）', () => {
    expect(() => assembleRoundWrite(0, [], [])).toThrow();
  });
  it('同 id 覆盖，不同 id 合并', () => {
    const merged = mergeRows([row('a'), row('b')], [row('b')]);
    expect(merged.length).toBe(2);
    const wm = mergeWikis([wiki('h1')], [wiki('h1'), wiki('h2')]);
    expect(wm.length).toBe(2);
  });
  it('parseDualWrite 消费 LLM JSON（tracker + wiki）', () => {
    const raw = '```json\n' + JSON.stringify({
      tracker: { questName: '护送商队', roundSummary: '击退山贼', entities: ['阿砚'] },
      wiki: { heading: '事件_003', facts: '庙外击退山贼' },
    }) + '\n```';
    const w = parseDualWrite(raw, 3, 2);
    expect(w).not.toBeNull();
    expect(w?.round).toBe(3);
    expect(w?.supersededRound).toBe(2);
    expect(w?.rows.length).toBe(1);
    expect(w?.wikis[0]?.facts).toContain('山贼');
  });
  it('parseDualWrite 空/垃圾返回 null', () => {
    expect(parseDualWrite('', 1)).toBeNull();
    expect(parseDualWrite('not json', 1)).toBeNull();
    expect(parseDualWrite('{}', 1)).toBeNull();
  });
});
