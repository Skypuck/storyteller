import { describe, expect, it } from 'vitest';
import { createMemoryStore, rowToCandidateText } from './memory-store';
import { assembleRoundWrite } from '../plugins/memory-system/store';
import type { MemoryTableRow } from '../plugins/memory-system/types';
import type { WikiEntry } from '../plugins/memory-system/types';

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

describe('memory-store 双写（内存回退）', () => {
  it('logRound 自增 round 并可取回（双写 Wiki 同落）', async () => {
    const s = createMemoryStore();
    const r1 = await s.logRound('我想撬门', '门开了', '撬门成功');
    const r2 = await s.logRound('继续走', '进院了', '进入院子');
    expect(r1).toBe(1);
    expect(r2).toBe(2);
    const recent = await s.getRecentRounds(5);
    expect(recent.length).toBe(2);
    expect(recent[0]?.summaryText).toBe('撬门成功');
  });
  it('saveStructured + loadStructuredCandidates 可召回（含 Wiki）', async () => {
    const s = createMemoryStore();
    const w = assembleRoundWrite(1, [row('w1')], [wiki('事件_001')]);
    expect(await s.saveStructured(w)).not.toBeNull();
    const cands = await s.loadStructuredCandidates();
    expect(cands.some((c) => c.rowId === 'w1')).toBe(true);
    expect(cands.some((c) => c.wikiRef === '事件_001')).toBe(true);
  });
  it('非法载荷 saveStructured 返回 false（不抛）', async () => {
    const s = createMemoryStore();
    expect(await s.saveStructured({ round: 0, rows: [], wikis: [] } as never)).toBeNull();
  });
  it('supersededRound 真回滚：被替代轮条目删除，未覆盖的保留', async () => {
    const s = createMemoryStore();
    await s.saveStructured(assembleRoundWrite(1, [row('keep'), row('gone')], [wiki('h1')]));
    await s.saveStructured(assembleRoundWrite(2, [row('keep')], [wiki('h2')], 1));
    const cands = await s.loadStructuredCandidates();
    const ids = cands.map((c) => c.rowId);
    expect(ids).toContain('keep');
    expect(ids).toContain('h2');
    expect(ids).not.toContain('gone');
    expect(ids).not.toContain('h1');
  });
  it('rowToCandidateText 按表取关键字段', () => {
    expect(rowToCandidateText(row('w1'))).toContain('破庙');
  });
  it('向量缓存可写可读（vecs 表/内存回退对齐）', async () => {
    const s = createMemoryStore();
    expect(await s.getVectorCache('m|hi')).toBeNull();
    await s.putVectorCache('m|hi', [0.5, 0.25]);
    expect(await s.getVectorCache('m|hi')).toEqual([0.5, 0.25]);
  });
});
