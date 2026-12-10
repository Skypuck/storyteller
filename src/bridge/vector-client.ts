/**
 * 向量网关客户端（M2 三合一）— src/bridge/vector-client.ts
 * 收口所有对外 embedding HTTP；形状抄 Investigator 冻结的网关形态：
 * POST endpoint JSON {model, input:string[]}，鉴权仅 Authorization: Bearer（可空），
 * 超时 VECTOR_TIMEOUT_MS（owner 拍 15s），失败一律返回 null（R2 回退确定性）。
 * 本文件在 bridge 层（允许 fetch）；纯排序逻辑仍在 plugins/vector.ts。
 */
import { VECTOR_TIMEOUT_MS, type VectorEndpoint } from '../plugins/memory-system/types';
import { normalizeVectors } from '../plugins/memory-system/vector';

/** 最小 fetch 结构（便于单测注入假实现，不依赖全局 fetch 类型）。 */
export interface FetchLike {
  (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }): Promise<{
    ok: boolean;
    json(): Promise<unknown>;
  }>;
}

export interface VectorClientOptions {
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

function defaultFetch(): FetchLike | null {
  const f = (globalThis as { fetch?: unknown }).fetch;
  if (typeof f !== 'function') return null;
  return (f as FetchLike).bind(globalThis);
}

export async function fetchEmbeddings(
  endpoint: VectorEndpoint,
  input: string[],
  options: VectorClientOptions = {},
): Promise<number[][] | null> {
  const url = endpoint.url.trim();
  const model = endpoint.model.trim();
  const cleaned = input
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter((s) => s.length > 0)
    .map((s) => (s.length > 2000 ? s.slice(0, 2000) : s))
    .slice(0, 64);
  if (!endpoint.enabled || url.length === 0 || model.length === 0 || cleaned.length === 0) return null;
  const fetchImpl = options.fetchImpl ?? defaultFetch();
  if (!fetchImpl) return null;
  const timeoutMs = options.timeoutMs ?? VECTOR_TIMEOUT_MS;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const key = endpoint.apiKey.trim();
    if (key.length > 0) headers['Authorization'] = `Bearer ${endpoint.apiKey}`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, input: cleaned }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    return normalizeVectors(data);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
