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
    let raw = '';
    if (anchorId !== null && anchorId >= 0) {
      try {
        const byId = get(anchorId, { role: 'user', hide_state: 'unhidden' });
        const m = Array.isArray(byId) ? byId[0] : null;
        if (m && typeof m.message === 'string') raw = m.message.trim();
      } catch {
        /* ignore */
      }
    }
    if (!raw) {
      try {
        const latest = get(-1, { role: 'user', hide_state: 'unhidden' });
        const m = Array.isArray(latest) && latest.length > 0 ? latest[latest.length - 1] : null;
        if (m && typeof m.message === 'string') raw = m.message.trim();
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
  /** 固定走预设槽位（与写回的 eventData.chat 原地改写区分）。 */
  via: 'preset';
  /** 注入文本预览（诊断用）。 */
  preview?: string;
  /** 未注入原因（诊断用）。 */
  reason?: string;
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
  if (raw.length === 0 && ai.length === 0) {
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
export function formatSummaryStatus(inputs: SummaryInputs, result: SummaryInjectResult): string {
  const rawLen = inputs.rawInput.trim().length;
  const aiLen = inputs.aiText.trim().length;
  if (result.injected) {
    const prev = result.preview ? ` · ${result.preview.slice(0, 20)}` : '';
    return `已注入总结 ${rawLen}+${aiLen}字${prev}`;
  }
  const reason = result.reason ?? 'unknown';
  if (reason === 'empty-input') return `跳过：缺输入（用户原话${rawLen}字/AI回复${aiLen}字）`;
  if (reason === 'no-inject-api') return `跳过：无注入API（用户原话${rawLen}字/AI回复${aiLen}字）`;
  return `跳过：${reason}（用户原话${rawLen}字/AI回复${aiLen}字）`;
}
export const SUMMARY_TIMEOUT_MS = 15000;
export const SUMMARY_DIGEST_MAX = 200;
export const SummaryDigestSchema = z.string().min(1).max(500);
export interface SummarySessionOptions {
  slotId?: string;
  model?: string;
  timeoutMs?: number;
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
  if (raw.length === 0 && ai.length === 0) {
    return { injected: false, via: 'preset', reason: 'empty-input' };
  }
  const fallback = (): SummaryInjectResult =>
    injectSummary(host, { rawInput: raw, aiText: ai }, { slotId: options.slotId });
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
    return injectSummaryText(host, digest, { slotId: options.slotId });
  } catch {
    return fallback();
  }
}
