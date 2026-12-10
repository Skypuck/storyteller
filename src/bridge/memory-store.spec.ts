import { describe, expect, it } from 'vitest';
import Dexie from 'dexie';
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
  it('countStructured 读库内真实条数，回滚后随之变小', async () => {
    const s = createMemoryStore();
    expect(await s.countStructured()).toEqual({ rows: 0, wikis: 0 });
    await s.saveStructured(assembleRoundWrite(1, [row('keep'), row('gone')], [wiki('h1')]));
    expect(await s.countStructured()).toEqual({ rows: 2, wikis: 1 });
    await s.saveStructured(assembleRoundWrite(2, [row('keep')], [wiki('h2')], 1));
    // row('keep') 同 id 覆盖不增加；'gone' 与 h1 被回滚删除。
    expect(await s.countStructured()).toEqual({ rows: 1, wikis: 1 });
  });
});

// 以下用 fake-indexeddb 走真实 Dexie 路径（真机 IDB 语义）。
describe('memory-store 升级迁移（Dexie 真库）', () => {
  it('v1 旧库升到 v2：schema 对齐、旧记录 round=0 不参与回滚', async () => {
    const { indexedDB, IDBKeyRange } = await import('fake-indexeddb');
    const g = globalThis as unknown as Record<string, unknown>;
    const prev = { indexedDB: g['indexedDB'], IDBKeyRange: g['IDBKeyRange'] };
    g['indexedDB'] = indexedDB;
    g['IDBKeyRange'] = IDBKeyRange;
    // Dexie 在模块加载时捕获全局依赖，这里同步覆盖它自己的引用。
    const deps = Dexie.dependencies as unknown as { indexedDB: unknown; IDBKeyRange: unknown };
    const prevDeps = { indexedDB: deps.indexedDB, IDBKeyRange: deps.IDBKeyRange };
    deps.indexedDB = indexedDB;
    deps.IDBKeyRange = IDBKeyRange;
    const name = `storyteller-migration-test-${Date.now()}-${Math.random()}`;
    try {
      // 造一个 v1 旧库（旧 schema：wikis 无 round 索引、无 vecs 表）。
      const legacy = new Dexie(name, { indexedDB, IDBKeyRange });
      legacy.version(1).stores({ rounds: '++id, round', wikis: 'heading', rows: 'id' });
      await legacy.table('rounds').add({ round: 1, userText: 'u', aiText: 'a', summaryText: 's', at: 1 });
      await legacy.table('rows').put({ id: 'old-row', row: row('old-row'), round: undefined });
      await legacy.table('wikis').put({ heading: 'old-wiki', entry: wiki('old-wiki'), round: undefined });
      legacy.close();

      // 用 v2 打开的 store 读旧库：迁移补齐 round=0，新表可用。
      const s = createMemoryStore({ dbName: name });
      const cands = await s.loadStructuredCandidates();
      expect(cands.some((c) => c.rowId === 'old-row')).toBe(true);
      expect(cands.some((c) => c.wikiRef === 'old-wiki')).toBe(true);
      // 回滚第 1 轮不能误删无 round 的旧记录。
      await s.saveStructured(assembleRoundWrite(2, [row('new-row')], [wiki('h2')], 1));
      const after = await s.loadStructuredCandidates();
      const ids = after.map((c) => c.rowId);
      expect(ids).toContain('old-row');
      expect(ids).toContain('old-wiki');
      expect(ids).toContain('new-row');
      // vecs 表在 v2 才存在，可写可读。
      await s.putVectorCache('k', [1, 2]);
      expect(await s.getVectorCache('k')).toEqual([1, 2]);
    } finally {
      deps.indexedDB = prevDeps.indexedDB;
      deps.IDBKeyRange = prevDeps.IDBKeyRange;
      g['indexedDB'] = prev.indexedDB;
      g['IDBKeyRange'] = prev.IDBKeyRange;
    }
  });
});

