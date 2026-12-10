import { describe, expect, it } from 'vitest';
import { buildRecallContext } from './recall-service';
import type { RecallCandidate } from '../plugins/memory-system/retriever';

const tables: RecallCandidate[] = [
  { table: 'world_info', rowId: 'w1', wikiRef: '事件_001', text: '青州城外破庙夜战' },
];
const deps = {
  loadStructured: async () => tables,
  loadRecentRounds: async () => [{ round: 1, userText: '撬门', aiText: '门开了', summaryText: '撬门成功' }],
};
const baseCfg = {
  enabled: true,
  tableTopN: 4,
  wikiTopN: 2,
  maxChars: 800,
  vector: { url: '', apiKey: '', model: '', enabled: false },
};

describe('recall-service 编排', () => {
  it('关闭/空输入返回 []（调用方直通）', async () => {
    expect(await buildRecallContext('hi', { ...baseCfg, enabled: false }, deps)).toEqual([]);
    expect(await buildRecallContext('  ', baseCfg, deps)).toEqual([]);
  });
  it('确定性双轨召回返回上下文', async () => {
    const ctx = await buildRecallContext('破庙夜战', baseCfg, deps);
    expect(ctx.length).toBeGreaterThan(0);
    expect(ctx[0]).toContain('w1');
  });
  it('向量失败回退确定性（不抛）', async () => {
    const ctx = await buildRecallContext(
      '破庙夜战',
      { ...baseCfg, vector: { url: 'https://gw.example/emb', apiKey: '', model: 'm', enabled: true } },
      { ...deps, embed: async () => null },
    );
    expect(ctx.length).toBeGreaterThan(0);
  });
  it('向量成功时重排（w1 相关仍在列）', async () => {
    const ctx = await buildRecallContext(
      '破庙夜战',
      { ...baseCfg, vector: { url: 'https://gw.example/emb', apiKey: '', model: 'm', enabled: true } },
      {
        ...deps,
        embed: async (_e, input) => input.map((s, i) => (i === 0 ? [1, 0] : s.includes('破庙') ? [1, 0] : [0, 1])),
      },
    );
    expect(ctx.join('')).toContain('w1');
  });
  it('依赖抛错返回 []（绝不阻塞清洗）', async () => {
    const ctx = await buildRecallContext('hi', baseCfg, {
      loadStructured: async () => {
        throw new Error('db down');
      },
      loadRecentRounds: async () => {
        throw new Error('db down');
      },
    });
    expect(ctx).toEqual([]);
  });
  it('缓存命中即免网络（embed 不被调用）', async () => {
    let embedCalls = 0;
    const ctx = await buildRecallContext(
      '破庙夜战',
      { ...baseCfg, vector: { url: 'https://gw.example/emb', apiKey: '', model: 'm', enabled: true } },
      {
        ...deps,
        embed: async () => {
          embedCalls++;
          return null;
        },
        getCachedVector: async () => [1, 0],
      },
    );
    expect(embedCalls).toBe(0);
    expect(ctx.length).toBeGreaterThan(0);
  });
  it('embedding 慢于 5s 独立超时即回退确定性（不拖清洗）', async () => {
    const ctx = await buildRecallContext(
      '破庙夜战',
      { ...baseCfg, vector: { url: 'https://gw.example/emb', apiKey: '', model: 'm', enabled: true } },
      {
        ...deps,
        embed: () => new Promise(() => undefined), // 永不返回
        getCachedVector: async () => null,
      },
    );
    expect(ctx.length).toBeGreaterThan(0);
  }, 8000);
});
