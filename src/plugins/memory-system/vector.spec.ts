import { describe, expect, it } from 'vitest';
import { buildVectorRequest, cosine, isVectorEnabled, normalizeVectors, rankByVector } from './vector';
import { VectorEndpointSchema } from './types';

const cfg = { url: 'https://api.example/v1/embeddings', apiKey: 'k', model: 'm', enabled: true };

describe('vector 纯形状', () => {
  it('端点 schema：全空合法（=关闭向量）', () => {
    expect(() => VectorEndpointSchema.parse({ url: '', apiKey: '', model: '', enabled: false })).not.toThrow();
  });
  it('未启用/缺 url/模型返回 null（回退确定性）', () => {
    expect(isVectorEnabled({ ...cfg, enabled: false })).toBe(false);
    expect(buildVectorRequest({ ...cfg, enabled: false }, ['a'])).toBeNull();
    expect(buildVectorRequest({ ...cfg, url: '' }, ['a'])).toBeNull();
    expect(buildVectorRequest(cfg, ['  '])).toBeNull();
  });
  it('空 key 不带 apiKey，非空透传', () => {
    expect(buildVectorRequest({ ...cfg, apiKey: '' }, ['hi'].slice(0))?.apiKey).toBeUndefined();
    expect(buildVectorRequest(cfg, ['hi'])?.apiKey).toBe('k');
  });
  it('normalizeVectors 兼容 data/embeddings 两种', () => {
    expect(normalizeVectors({ data: [{ embedding: [1, 0] }, { embedding: [0, 1] }] })).toEqual([[1, 0], [0, 1]]);
    expect(normalizeVectors({ embeddings: [[1, 1]] })).toEqual([[1, 1]]);
    expect(normalizeVectors({ data: [] })).toBeNull();
    expect(normalizeVectors({})).toBeNull();
  });
  it('cosine + rankByVector 排序', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    const ids = rankByVector([1, 0], [
      { id: 'b', vec: [0, 1] },
      { id: 'a', vec: [1, 0] },
    ]);
    expect(ids).toEqual(['a', 'b']);
  });
});
