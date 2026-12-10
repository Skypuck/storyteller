import { describe, expect, it } from 'vitest';
import { fetchEmbeddings, type FetchLike } from './vector-client';

const cfg = { url: 'https://gw.example/emb', apiKey: 'k', model: 'm', enabled: true };

const okFetch: FetchLike = async () => ({ ok: true, json: async () => ({ data: [{ embedding: [1, 0] }] }) });

describe('vector-client 网关形态', () => {
  it('未启用/缺 url/模型/空输入返回 null（回退确定性）', async () => {
    expect(await fetchEmbeddings({ ...cfg, enabled: false }, ['hi'], { fetchImpl: okFetch })).toBeNull();
    expect(await fetchEmbeddings({ ...cfg, url: '' }, ['hi'], { fetchImpl: okFetch })).toBeNull();
    expect(await fetchEmbeddings({ ...cfg, model: '' }, ['hi'], { fetchImpl: okFetch })).toBeNull();
    expect(await fetchEmbeddings(cfg, ['  '], { fetchImpl: okFetch })).toBeNull();
  });
  it('成功返回向量；POST 体为 {model, input}', async () => {
    let body = '';
    const f: FetchLike = async (_u, init) => {
      body = init.body;
      return { ok: true, json: async () => ({ data: [{ embedding: [0, 1] }] }) };
    };
    const vecs = await fetchEmbeddings(cfg, ['hi'], { fetchImpl: f });
    expect(vecs).toEqual([[0, 1]]);
    expect(JSON.parse(body)).toMatchObject({ model: 'm', input: ['hi'] });
  });
  it('空 key 不带 Authorization；有 key 才带', async () => {
    let auth: string | undefined = 'unset';
    const f: FetchLike = async (_u, init) => {
      auth = init.headers['Authorization'];
      return { ok: true, json: async () => ({ data: [{ embedding: [1] }] }) };
    };
    await fetchEmbeddings({ ...cfg, apiKey: '' }, ['hi'], { fetchImpl: f });
    expect(auth).toBeUndefined();
    await fetchEmbeddings(cfg, ['hi'], { fetchImpl: f });
    expect(auth).toBe('Bearer k');
  });
  it('非 200 / 异常 / 超时返回 null', async () => {
    const bad: FetchLike = async () => ({ ok: false, json: async () => ({}) });
    expect(await fetchEmbeddings(cfg, ['hi'], { fetchImpl: bad })).toBeNull();
    const boom: FetchLike = async () => {
      throw new Error('net down');
    };
    expect(await fetchEmbeddings(cfg, ['hi'], { fetchImpl: boom })).toBeNull();
    const hanging: FetchLike = ((_u, init) =>
      new Promise((_res, _rej) => {
        init.signal?.addEventListener('abort', () => _rej(new Error('aborted')));
      })) as FetchLike;
    expect(await fetchEmbeddings(cfg, ['hi'], { fetchImpl: hanging, timeoutMs: 20 })).toBeNull();
  });
});
