/**
 * 向量纯形状（M2 三合一第一批）— src/plugins/memory-system/vector.ts
 * 纯函数：无 fetch / 无 Dexie / 无 window。网络 POST 在 bridge/vector-client.ts 做，
 * 这里只定请求形状、兼容归一与余弦排序，供单测与后续 bridge 复用。
 * 网关形状（Investigator 冻结）：POST endpoint JSON {model, input:string[]}，
 * 鉴权仅 Authorization: Bearer key（可空），失败回退确定性（R2）。
 */
import { VectorEndpoint, VectorRequest } from './types';

/** 向量是否可用（总开关 + URL + 模型名三者齐才开） */
export function isVectorEnabled(cfg: VectorEndpoint): boolean {
  if (!cfg.enabled) return false;
  return cfg.url.trim().length > 0 && cfg.model.trim().length > 0;
}

/**
 * 组装向量请求（纯形状）。
 * 输入清洗：trim 去空、单条 2000 字截断、最多 64 条；无有效输入返回 null（调用方回退确定性）。
 * 未启用或缺 URL/模型返回 null。
 */
export function buildVectorRequest(cfg: VectorEndpoint, input: string[]): VectorRequest | null {
  if (!isVectorEnabled(cfg)) return null;
  const cleaned = input
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter((s) => s.length > 0)
    .map((s) => (s.length > 2000 ? s.slice(0, 2000) : s))
    .slice(0, 64);
  if (cleaned.length === 0) return null;
  const req: VectorRequest = {
    endpoint: cfg.url.trim(),
    model: cfg.model.trim(),
    input: cleaned,
  };
  const key = cfg.apiKey.trim();
  return key.length > 0 ? { ...req, apiKey: cfg.apiKey } : req;
}

/**
 * 兼容归一网关返回（龙血网关 63-74 行兼容口径）：
 * 支持 {data:[{embedding}]}/{data:[[..]]}/{embeddings:[[..]]}/{data:{...}} 等，
 * 取出 number[][]；非法返回 null（调用方回退确定性）。
 */
export function normalizeVectors(raw: unknown): number[][] | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const cand: unknown =
    (o as { data?: unknown }).data ?? (o as { embeddings?: unknown }).embeddings ?? null;
  if (!Array.isArray(cand) || cand.length === 0) return null;
  const out: number[][] = [];
  for (const item of cand) {
    if (Array.isArray(item) && item.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      out.push(item as number[]);
      continue;
    }
    if (item !== null && typeof item === 'object') {
      const emb = (item as Record<string, unknown>).embedding;
      if (Array.isArray(emb) && emb.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        out.push(emb as number[]);
        continue;
      }
    }
    return null;
  }
  return out.length > 0 ? out : null;
}

/** 余弦相似度（等长非空；非法返回 0，不抛） */
export function cosine(a: number[], b: number[]): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** 按向量相似度排序 doc id（降序；稳定：分数相同按 id 升序） */
export function rankByVector(query: number[], docs: Array<{ id: string; vec: number[] }>): string[] {
  return docs
    .map((d) => ({ id: d.id, s: cosine(query, d.vec) }))
    .sort((x, y) => (y.s - x.s) || (x.id < y.id ? -1 : 1))
    .map((x) => x.id);
}
