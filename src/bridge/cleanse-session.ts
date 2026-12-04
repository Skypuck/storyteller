import {
  CleansedJudgment,
  CleansedJudgmentFromLlmSchema,
  CleansedJudgmentSchema,
} from '../pipeline/types';
import { DiceRequest, DifficultyLevel } from '../kernel/types';
import { rollD20 } from '../plugins/d20-adjudicator/d20';
import type { D20Rules } from '../plugins/d20-adjudicator/d20';
import {
  CLEANSE_SYSTEM_PROMPT,
  buildCleanseUserPrompt,
  composeCleansedUserInput,
} from '../prompts/cleanse';
import { TavernHelperLike } from './tavern';
import { getGlobalFn } from './events';
import { DEFAULT_CONFIG } from '../config/settings';

/**
 * ============================================================================
 * 独立清洗会话 — src/bridge/cleanse-session.ts
 * ----------------------------------------------------------------------------
 * 架构要求（owner）：用户发送后、主模型生成前，用一个「独立会话」完成清洗：
 *   读取说明 → 初步处理（调 LLM）→ 调用系统工具链（D20 掷骰）→ 返回结果。
 * 机制（对标龙血玄黄·剧情推进 / 狐忆）：
 *   1. 用 TavernHelper.generateRaw 跑静默轻量会话（should_silence、无聊天历史）；
 *   2. 严格 Zod 校验输出（结构化判定字段），解析失败 → 抛错，由调用方放行原输入；
 *   3. 直接调 rollD20 掷骰（清洗输出喂给掷骰器，owner 拍板 ②）；
 *   4. 组装写回文本（清洗文本 + 已定裁决）交还调用方，写回 options.user_input。
 * 速度优先：无历史、静默、输出短 JSON；超时/失败绝不阻塞主模型。
 * 本文件属 bridge 层（可调 TavernHelper），但清洗纯逻辑复用 kernel/plugins。
 * ============================================================================
 */

/**
 * 清洗会话默认超时（毫秒）。**真实值来自配置层 `cleanse.timeoutMs`**（默认 15000）。
 * 保留本常量仅为向后兼容（旧代码/测试引用）；运行时一律经 options.timeoutMs 或
 * ConfigPort.get('cleanse.timeoutMs') 注入，**不在此写死数字语义**。
 */
export const CLEANSE_TIMEOUT_MS = DEFAULT_CONFIG['cleanse.timeoutMs'];

/** generateRaw 的最小配置子集（与官方 @types/function/generate.d.ts 对齐）。 */
export interface GenerateRawConfigLike {
  user_input?: string;
  should_silence?: boolean;
  should_stream?: boolean;
  max_chat_history?: 'all' | number;
  ordered_prompts?: Array<string | { role: 'system' | 'user' | 'assistant'; content: string }>;
  custom_api?: Record<string, unknown>;
}

/** 扩展的助手能力：清洗会话需要 generateRaw（与基础接口同一形参类型，调用处再窄化）。 */
export type TavernHelperWithGenerate = TavernHelperLike;

export interface CleanseSessionOptions {
  /** 全局难度档（会话可建议，但以此为准，便于 UI 设置生效）。 */
  difficulty: DifficultyLevel;
  /** 全局目标 DC（会话产出合法时以会话 DC 为准，否则用此兜底）。 */
  targetDC: number;
  /** 可选轻量模型（owner 拍板 ①：默认当前主连接，可换轻量模型）。 */
  customApi?: Record<string, unknown>;
  /** 超时毫秒数（由调用方从配置 `cleanse.timeoutMs` 传入；不传则用配置默认常量）。 */
  timeoutMs?: number;
  /** 裁决规则（由调用方从配置 `d20.*` 传入；不传则用 DEFAULT_D20_RULES）。 */
  d20Rules?: D20Rules;
}

/** 清洗会话产出：判定 + 请求 + 掷骰结果 + 写回文本。 */
export interface CleanseOutcome {
  /** 清洗会话产出的结构化判定（成功时有值）。 */
  judgment: CleansedJudgment;
  /** 喂给掷骰器的请求（已 Zod 校验）。 */
  request: DiceRequest;
  /** 掷骰结果。 */
  diceResult: ReturnType<typeof rollD20>;
  /** 写回主模型的最终文本（清洗文本 + 已定裁决）。 */
  writeBackText: string;
  /** generateRaw 取自哪（TavernHelper 成员 / 全局 / 缺失），供自检区显示。 */
  generateRawSource: GenerateRawSource;
}

const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

/** 从 LLM 原始输出中提取 JSON（容忍 ```json 代码块与前后杂字）。 */
export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  // 去掉 ```json ... ``` 围栏
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const attempt = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const direct = attempt(fenced);
  if (direct !== undefined) return direct;
  // 退化：截取第一个 { 到最后一个 }
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return attempt(fenced.slice(start, end + 1));
  }
  return undefined;
}

/** 带超时的 Promise 包装（超时抛错，由调用方放行原输入）。 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`清洗会话超时（${timeoutMs}ms）`)), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 清洗子会话用的 generateRaw 来源（自检区显示）。 */
export type GenerateRawSource = 'tavernHelper' | 'global' | 'missing';

/** 清洗会话错误：携带 generateRaw 来源，供调用方回填自检区。 */
export class CleanseError extends Error {
  /** generateRaw 来源（自检区显示）。 */
  readonly generateRawSource: GenerateRawSource;
  constructor(message: string, generateRawSource: GenerateRawSource) {
    super(message);
    this.name = 'CleanseError';
    this.generateRawSource = generateRawSource;
  }
}

/** 取 generateRaw：优先 TavernHelper 对象成员（真实存在，两模式都有），取不到回落全局（iframe 模式）。 */
export function resolveGenerateRaw(
  th: TavernHelperWithGenerate,
): { fn: ((c: GenerateRawConfigLike) => Promise<unknown>) | null; source: GenerateRawSource } {
  if (typeof th.generateRaw === 'function') {
    return { fn: th.generateRaw.bind(th), source: 'tavernHelper' };
  }
  const g = getGlobalFn('generateRaw') as ((c: GenerateRawConfigLike) => Promise<unknown>) | undefined;
  if (typeof g === 'function') {
    return { fn: g.bind(null), source: 'global' };
  }
  return { fn: null, source: 'missing' };
}

/**
 * 运行一次独立清洗会话。
 * 失败（无 generateRaw / 超时 / 非 JSON / Zod 不通过）一律抛错 → 调用方放行原输入。
 */
export async function runCleansingSession(
  th: TavernHelperWithGenerate,
  rawInput: string,
  options: CleanseSessionOptions,
): Promise<CleanseOutcome> {
  // Linger 裁定 + docs/08 最终版：TavernHelper.generateRaw 是真实成员，优先对象成员；
  // 方式 A（iframe）全局 generateRaw 可能也有，作回落。来源写进 outcome 供自检区显示。
  const resolved = resolveGenerateRaw(th);
  if (!resolved.fn) {
    throw new CleanseError(
      '未找到 generateRaw（TavernHelper 成员与全局均无），无法运行独立清洗会话。',
      resolved.source,
    );
  }
  const callGenerate = resolved.fn;

  const config: GenerateRawConfigLike = {
    user_input: buildCleanseUserPrompt(rawInput),
    should_silence: true,
    should_stream: false,
    max_chat_history: 0,
    ordered_prompts: [
      { role: 'system', content: CLEANSE_SYSTEM_PROMPT },
      { role: 'user', content: buildCleanseUserPrompt(rawInput) },
    ],
  };
  if (options.customApi) config.custom_api = options.customApi;

  const timeoutMs = options.timeoutMs ?? CLEANSE_TIMEOUT_MS;
  let raw: unknown;
  try {
    raw = await withTimeout(callGenerate(config), timeoutMs);
  } catch (err) {
    throw new CleanseError(
      `清洗会话失败：${err instanceof Error ? err.message : String(err)}`,
      resolved.source,
    );
  }
  const text = typeof raw === 'string' ? raw : String(raw ?? '');

  // 解析 + Zod 校验（外部 LLM 输出不可信 → 失败即抛，不猜）。
  const parsed = extractJsonObject(text);
  if (parsed === undefined) {
    throw new CleanseError('清洗会话输出不是合法 JSON。', resolved.source);
  }
  // LLM 只产出判定信息（difficulty 由全局设置注入）。
  const fromLlm = CleansedJudgmentFromLlmSchema.parse(parsed);
  const judgment: CleansedJudgment = CleansedJudgmentSchema.parse({
    ...fromLlm,
    difficulty: options.difficulty,
  });

  // 喂给掷骰器（owner 拍板 ②：清洗结果必须能直接进 D20）。
  // 难度以全局设置为准（保证 UI 设置生效），其余来自清洗判定。
  const request: DiceRequest = {
    difficulty: options.difficulty,
    targetDC: judgment.targetDC,
    advantageState: judgment.advantageState,
    forcedOutcome: judgment.forcedOutcome,
    expressionType: judgment.expressionType,
  };
  const diceResult = rollD20(request, undefined, options.d20Rules);

  const writeBackText = composeCleansedUserInput({
    cleansedText: judgment.cleansedText,
    actionDescription: judgment.actionDescription,
    difficultyLabel: DIFFICULTY_LABELS[options.difficulty],
    targetDC: request.targetDC,
    finalRoll: diceResult.finalRoll,
    success: diceResult.success,
    delta: diceResult.delta,
    critType: diceResult.critType,
  });

  return { judgment, request, diceResult, writeBackText, generateRawSource: resolved.source };
}
