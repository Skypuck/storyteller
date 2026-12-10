import { z } from 'zod';
import { SUMMARY_COMPRESS_SYSTEM, buildSummaryCompressPrompt } from '../prompts/summary';
import type { TavernHelperLike } from './tavern';
/**
 * ============================================================================
 * 总结注入（无损先行）— src/bridge/summary-injector.ts
 * ----------------------------------------------------------------------------
 * 职责：把「本轮用户原话 + 本轮 AI 回复」组装成总结文本，经**预设槽位**
 * （TavernHelper.injectPrompts）注入，供后续轮次的主模型参考。
 *
 * 与主链写回的关系（docs/11 §2.5 / 时序乙）：
 *   - 写回改的是 `eventData.chat` 数组原地内容（PROMPT_READY，preferLast）；
 *   - 本模块只调 `injectPrompts`（独立提示词槽位），**绝不触碰 eventData.chat**；
 *   - 两者目标不同 → 无论挂载顺序如何都不会互相覆盖。
 *
 * 安全：本模块永不抛错（失败返回 {injected:false} + reason），调用方无需 try/catch
 * 即可放在非 await 链路上（R2：绝不卡住主链）。
 * ============================================================================
 */

/** 最小宿主能力：只需 injectPrompts（结构化类型，调用方传入 th 即可）。 */
export interface SummaryHost {
  injectPrompts?: TavernHelperLike['injectPrompts'];
}

/** 读楼层能力（结构化注入，不依赖 TavernHelper 全量类型）。 */
export interface SummaryChatHost {
  getChatMessages?: TavernHelperLike['getChatMessages'];
}

/** 总结输入对：本轮用户原话 + 本轮 AI 回复（缺一段即跳过，不猜）。 */
export interface SummaryInputs {
  rawInput: string;
  aiText: string;
}

/**
 * 取总结输入（纯读 chat 数组，不改任何东西，永不抛错）。
 *   用户原话：锚点 chat_id 精确取 → 取不到则最新用户楼；
 *   AI 回复：最新 assistant 楼（非隐藏）。
 */
export function readSummaryInputs(
  host: SummaryChatHost | null | undefined,
  anchorId: number | null,
): SummaryInputs {
  try {
    if (!host || typeof host.getChatMessages !== 'function') return { rawInput: '', aiText: '' };
    const get = host.getChatMessages.bind(host);
    // 用户原话三级取数（禁止 0+N）：① 锚点 id（unhidden→all）
    // ② 最新用户楼 unhidden ③ 最新用户楼 all（楼层可能被 hide 但内容仍在）。
    const pickUser = (arr: unknown): string => {
      const list = Array.isArray(arr) ? arr : [];
      const m = list.length > 0 ? list[list.length - 1] : null;
      const msg = m !== null && typeof m === 'object' && 'message' in (m as Record<string, unknown>) ? (m as { message?: unknown }).message : null;
      return typeof msg === 'string' ? msg.trim() : '';
    };
    let raw = '';
    if (anchorId !== null && anchorId >= 0) {
      try {
        raw = pickUser(get(anchorId, { role: 'user', hide_state: 'unhidden' }));
      } catch {
        /* ignore */
      }
      if (!raw) {
        try {
          raw = pickUser(get(anchorId, { role: 'user', hide_state: 'all' } as never));
        } catch {
          /* ignore */
        }
      }
    }
    if (!raw) {
      try {
        raw = pickUser(get(-1, { role: 'user', hide_state: 'unhidden' }));
      } catch {
        /* ignore */
      }
    }
    if (!raw) {
      try {
        raw = pickUser(get(-1, { role: 'user', hide_state: 'all' }));
      } catch {
        /* ignore */
      }
    }
    let ai = '';
    try {
      const last = get(-1, { role: 'assistant', hide_state: 'unhidden' });
      const m = Array.isArray(last) && last.length > 0 ? last[last.length - 1] : null;
      if (m && typeof m.message === 'string') ai = m.message.trim();
    } catch {
      /* ignore */
    }
    return { rawInput: raw, aiText: ai };
  } catch {
    return { rawInput: '', aiText: '' };
  }
}

/** 注入输入：用户原话 + AI 回复必填；其余诊断字段可选。 */
export interface SummaryInput {
  rawInput: string;
  aiText: string;
  messageId?: number | null;
  createdAt?: number;
  source?: 'user+ai';
}

/** 总结块：完整形态（messageId/createdAt/source 必填，用于诊断与持久化）。 */
export interface SummaryBlock extends SummaryInput {
  messageId: number | null;
  createdAt: number;
  source: 'user+ai';
}

/** 注入结果。 */
export interface SummaryInjectResult {
  injected: boolean;
  /** 'preset' = 写独立槽位；'chain' = 交回调用方并入同一组装链（不再占槽位）。 */
  via: 'preset' | 'chain';
  /** 注入文本预览（诊断用）。 */
  preview?: string;
  /** 未注入原因（诊断用）。 */
  reason?: string;
  /** deliver='return' 时交回的总结文本（走同一组装链，不占独立槽位）。 */
  text?: string;
}

/** 预设槽位 id（固定，幂等覆盖而非堆叠）。 */
export const SUMMARY_SLOT_ID = 'storyteller-summary';

/**
 * 组装总结文本（纯函数，可单测）。
 * 格式固定：标题行 + 用户段 + AI 段，便于后续按行解析/回查。
 */
export function buildSummaryText(block: Pick<SummaryBlock, 'rawInput' | 'aiText'>): string {
  const raw = block.rawInput.trim();
  const ai = block.aiText.trim();
  return `【过往要点】\n用户：${raw}\nAI：${ai}`;
}

/**
 * 注入总结到预设槽位。永不抛错（失败返回 injected:false）。
 * 空输入（两段都空）直接跳过，不调宿主。
 */
export function injectSummaryText(
  host: SummaryHost | null | undefined,
  text: string,
  options?: { slotId?: string },
): SummaryInjectResult {
  const t = typeof text === 'string' ? text.trim() : '';
  if (t.length === 0) {
    return { injected: false, via: 'preset', reason: 'empty-input' };
  }
  if (!host || typeof host.injectPrompts !== 'function') {
    return { injected: false, via: 'preset', reason: 'no-inject-api' };
  }
  try {
    host.injectPrompts(
      [{ id: options?.slotId ?? SUMMARY_SLOT_ID, role: 'system', content: t }],
      { once: false },
    );
    return { injected: true, via: 'preset', preview: t.slice(0, 40) };
  } catch (err) {
    return { injected: false, via: 'preset', reason: err instanceof Error ? err.message : String(err) };
  }
}
export function injectSummary(
  host: SummaryHost | null | undefined,
  block: SummaryInput,
  options?: { slotId?: string },
): SummaryInjectResult {
  const raw = typeof block.rawInput === 'string' ? block.rawInput.trim() : '';
  const ai = typeof block.aiText === 'string' ? block.aiText.trim() : '';
  // both-required：任一侧为空即跳过，禁止 0+N 注入（owner 实测要求）。
  if (raw.length === 0 || ai.length === 0) {
    return { injected: false, via: 'preset', reason: 'empty-input' };
  }
  if (!host || typeof host.injectPrompts !== 'function') {
    return { injected: false, via: 'preset', reason: 'no-inject-api' };
  }
  return injectSummaryText(host, buildSummaryText({ rawInput: raw, aiText: ai }), options);
}

/**
 * 总结状态行（纯函数，可单测，fix 2）——
 * 把跳过原因结构化，自检区一行可见。
 * - 已注入：“已注入总结 12+18字”（后续可带锚点号）
 * - 跳过：“跳过：缺XX（用户原话N字/AI回复M字）”
 */
export interface CachedUserInput {
  text: string;
  messageId: number | null;
}

export function resolveSummaryInputsWithCache(
  host: SummaryChatHost | null | undefined,
  cached: CachedUserInput | null | undefined,
): SummaryInputs {
  const base = readSummaryInputs(host, cached && typeof cached.messageId === 'number' ? cached.messageId : null);
  let raw = base.rawInput;
  if (!raw && cached && cached.text.trim().length > 0) {
    raw = cached.text.trim().slice(0, 2000);
  }
  return { rawInput: raw, aiText: base.aiText };
}

export function summaryRoundKey(
  cached: CachedUserInput | null | undefined,
  fallbackRaw: string,
): string {
  if (cached && typeof cached.messageId === 'number' && cached.messageId >= 0) {
    return 'id:' + String(cached.messageId);
  }
  const s = (cached && cached.text ? cached.text : fallbackRaw).trim().slice(0, 80);
  return 'text:' + s;
}

export interface AssistantRead {
  text: string;
  via: 'id-unhidden' | 'id-all' | 'last-unhidden' | 'last-all' | 'none';
}

export function isAssistantRole(role: unknown): boolean {
  return role === 'assistant';
}

export function readAssistantText(
  host: SummaryChatHost | null | undefined,
  assistantId: number | null,
): AssistantRead {
  try {
    if (!host || typeof host.getChatMessages !== 'function') return { text: '', via: 'none' };
    const get = host.getChatMessages.bind(host);
    const pick = (arr: unknown): string => {
      const list = Array.isArray(arr) ? arr : [];
      const m = list.length > 0 ? list[list.length - 1] : null;
      const msg = m !== null && typeof m === 'object' && 'message' in (m as Record<string, unknown>) ? (m as { message?: unknown }).message : null;
      return typeof msg === 'string' ? msg.trim() : '';
    };
    if (typeof assistantId === 'number' && assistantId >= 0) {
      try {
        const one = get(assistantId, { role: 'assistant', hide_state: 'unhidden', include_swipes: true } as never);
        const s = pick(one);
        if (s.length > 0) return { text: s, via: 'id-unhidden' };
      } catch { /* ignore */ }
      try {
        const oneAll = get(assistantId, { include_swipes: true } as never);
        const s2 = pick(oneAll);
        if (s2.length > 0) return { text: s2, via: 'id-all' };
      } catch { /* ignore */ }
    }
    try {
      const last = get(-1, { role: 'assistant', hide_state: 'unhidden' });
      const s3 = pick(last);
      if (s3.length > 0) return { text: s3, via: 'last-unhidden' };
    } catch { /* ignore */ }
    try {
      const lastAll = get(-1, { role: 'assistant', hide_state: 'all' });
      const s4 = pick(lastAll);
      if (s4.length > 0) return { text: s4, via: 'last-all' };
    } catch { /* ignore */ }
    return { text: '', via: 'none' };
  } catch {
    return { text: '', via: 'none' };
  }
}

export interface RoundSummaryInputs {
  inputs: SummaryInputs;
  aiVia: AssistantRead['via'];
}

export function resolveSummaryInputsForRound(
  host: SummaryChatHost | null | undefined,
  cached: CachedUserInput | null | undefined,
  assistantId: number | null,
): RoundSummaryInputs {
  let raw = cached && cached.text.trim().length > 0 ? cached.text.trim().slice(0, 2000) : '';
  if (!raw) {
    try {
      const base = readSummaryInputs(host, cached && typeof cached.messageId === 'number' ? cached.messageId : null);
      raw = base.rawInput;
    } catch { /* ignore */ }
  }
  const ai = readAssistantText(host, assistantId);
  return { inputs: { rawInput: raw, aiText: ai.text }, aiVia: ai.via };
}

export function formatSummaryStatus(inputs: SummaryInputs, result: SummaryInjectResult, options?: { previewChars?: number; diag?: string }): string {
  const n = options && typeof options.previewChars === 'number' && options.previewChars > 4 ? Math.floor(options.previewChars) : 40;
  const rawLen = inputs.rawInput.trim().length;
  const aiLen = inputs.aiText.trim().length;
  const src = '(\u6765\u6e90\uff1a\u7528\u6237\u697c+AI\u56de\u590d)';
  if (result.injected) {
    const full = result.preview ? result.preview.slice(0, n) : '';
    const prev = full ? ` \u9884\u89c8\u201c${full}${result.preview && result.preview.length > n ? '\u2026' : ''}\u201d` : '';
    const viaLabel = result.via === 'chain' ? '\uff08\u5df2\u4ea4\u56de\u7ec4\u88c5\u94fe\uff09' : '\uff08\u9884\u8bbe\u69fd\u4f4d\uff09';
    return `\u5df2\u6ce8\u5165\u603b\u7ed3 ${rawLen}+${aiLen}\u5b57${src}${viaLabel}${prev}`;
  }
  const reason = result.reason ?? 'unknown';
  const diag = options && typeof options.diag === 'string' && options.diag.length > 0 ? `\uff08\u53d6\u6570\uff1a${options.diag}\uff09` : '';
  if (reason === 'empty-input') return `\u8df3\u8fc7\uff1a\u7f3a\u8f93\u5165\uff08\u7528\u6237\u539f\u8bdd${rawLen}\u5b57/AI\u56de\u590d${aiLen}\u5b57\uff09${src}${diag}`;
  if (reason === 'no-inject-api') return `\u8df3\u8fc7\uff1a\u65e0\u6ce8\u5165API\uff08\u7528\u6237\u539f\u8bdd${rawLen}\u5b57/AI\u56de\u590d${aiLen}\u5b57\uff09${src}${diag}`;
  return `\u8df3\u8fc7\uff1a${reason}\uff08\u7528\u6237\u539f\u8bdd${rawLen}\u5b57/AI\u56de\u590d${aiLen}\u5b57\uff09${src}${diag}`;
}
export const SUMMARY_TIMEOUT_MS = 15000;
export const SUMMARY_DIGEST_MAX = 200;
export const SummaryDigestSchema = z.string().min(1).max(500);
export interface SummarySessionOptions {
  slotId?: string;
  model?: string;
  timeoutMs?: number;
  /**
   * 交付方式：
   * - 'return'（默认，生产路径）：不占槽位，把总结文本交回调用方，并入同一提示词组装链；
   * - 'preset'：仅兼容/测试用的旧行为，写独立 injectPrompts 槽位，必须显式传才生效。
   */
  deliver?: 'preset' | 'return';
}
export interface SummaryGenerateHost {
  generateRaw?: (config: unknown) => Promise<unknown>;
}
function summaryWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('summary timeout')), timeoutMs);
  });
  const raced = Promise.race([promise, timeout]);
  void raced.then(
    () => { if (timer) clearTimeout(timer); },
    () => { if (timer) clearTimeout(timer); },
  );
  return raced as Promise<T>;
}
export async function runSummarySession(
  host: (SummaryHost & SummaryGenerateHost) | null | undefined,
  inputs: SummaryInputs,
  options: SummarySessionOptions = {},
): Promise<SummaryInjectResult> {
  const raw = inputs.rawInput.trim();
  const ai = inputs.aiText.trim();
  // both-required：任一侧为空即跳过，禁止 0+N（owner 实测要求）。
  if (raw.length === 0 || ai.length === 0) {
    return { injected: false, via: 'preset', reason: 'empty-input' };
  }
  // 默认 return：生产路径永不落回独立槽位，旧槽位只能显式 deliver='preset' 才写。
  const deliver = options.deliver ?? 'return';
  const fallback = (): SummaryInjectResult => {
    if (deliver === 'return') {
      const text = buildSummaryText({ rawInput: raw, aiText: ai });
      return { injected: true, via: 'chain', text, preview: text.slice(0, 40) };
    }
    return injectSummary(host, { rawInput: raw, aiText: ai }, { slotId: options.slotId });
  };
  const model = (options.model ?? '').trim();
  if (model.length === 0) return fallback();
  const gen = (host as SummaryGenerateHost | null | undefined)?.generateRaw;
  if (typeof gen !== 'function') return fallback();
  try {
    const userPrompt = buildSummaryCompressPrompt(raw, ai);
    const cfg = {
      user_input: userPrompt,
      should_silence: true,
      should_stream: false,
      max_chat_history: 0,
      ordered_prompts: [
        { role: 'system', content: SUMMARY_COMPRESS_SYSTEM },
        { role: 'user', content: userPrompt },
      ],
      custom_api: { model },
    };
    const out = await summaryWithTimeout(Promise.resolve().then(() => gen(cfg)), options.timeoutMs ?? SUMMARY_TIMEOUT_MS);
    const text = typeof out === 'string' ? out.trim() : String(out ?? '').trim();
    const parsed = SummaryDigestSchema.safeParse(text);
    if (!parsed.success) return fallback();
    const digest = parsed.data.length > SUMMARY_DIGEST_MAX
      ? parsed.data.slice(0, SUMMARY_DIGEST_MAX - 1).trimEnd() + '...'
      : parsed.data;
    if (deliver === 'return') {
      return { injected: true, via: 'chain', text: digest, preview: digest.slice(0, 40) };
    }
    return injectSummaryText(host, digest, { slotId: options.slotId });
  } catch {
    return fallback();
  }
}
