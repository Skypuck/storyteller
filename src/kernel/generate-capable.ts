/**
 * ============================================================================
 * 新内核 · 最小宿主能力接口 — src/kernel/generate-capable.ts
 * ----------------------------------------------------------------------------
 * 内核纯净性（AGENTS.md §2.1 + docs/14）：**本目录严禁 import bridge 层、DOM、酒馆全局 API**。
 * 但「小会话」必须靠宿主能力跑 LLM —— 因此把这项能力收成**最小接口**，
 * 由桥接层注入（结构化类型天然满足），内核只依赖本文件。
 *
 * 这解决了「cleanse-session 原类型来自 bridge/tavern.ts」的越界问题（Linger 裁定方案 A）。
 * ============================================================================
 */

/** generateRaw 的最小配置子集（与官方 @types/function/generate.d.ts 对齐）。 */
export interface GenerateRawConfigLike {
  user_input?: string;
  should_silence?: boolean;
  should_stream?: boolean;
  max_chat_history?: 'all' | number;
  ordered_prompts?: Array<string | { role: 'system' | 'user' | 'assistant'; content: string }>;
  custom_api?: Record<string, unknown>;
  temperature?: number;
}

/** 内核需要的唯一宿主能力：静默独立小会话。 */
export interface GenerateRawCapable {
  generateRaw?: (config: GenerateRawConfigLike) => Promise<unknown>;
}

/** generateRaw 来源（自检区显示：成员 / 全局回落 / 缺失）。 */
export type GenerateRawSource = 'tavernHelper' | 'global' | 'missing';

/** 全局函数获取器（由宿主侧提供；内核不直接读 window）。 */
export type GlobalFnGetter = (name: string) => unknown;

/**
 * 取 generateRaw：优先对象成员，取不到回落全局函数（由注入的 getter 提供）。
 * 纯函数，无副作用。
 */
export function resolveGenerateRawFn(
  host: GenerateRawCapable,
  getGlobalFn?: GlobalFnGetter,
): { fn: ((c: GenerateRawConfigLike) => Promise<unknown>) | null; source: GenerateRawSource } {
  if (typeof host.generateRaw === 'function') {
    return { fn: host.generateRaw.bind(host), source: 'tavernHelper' };
  }
  const g = getGlobalFn?.('generateRaw');
  if (typeof g === 'function') {
    return { fn: (g as (c: GenerateRawConfigLike) => Promise<unknown>).bind(null), source: 'global' };
  }
  return { fn: null, source: 'missing' };
}
