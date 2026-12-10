/**
 * ============================================================================
 * 新内核 · 语义入口 — src/kernel/refine-prompt.ts
 * ----------------------------------------------------------------------------
 * owner 定义（2026-12-05）：「**内核的意义在于实现小会话通过一定的推理和工具链调用
 * 修剪并回复有效的提示词**。」
 *
 * 本文件就是这句话在代码里的唯一对应物：
 *   推理（buildCleanseUserPrompt + 清洗系统提示词）
 *   → 小会话（deps.generateRaw 静默独立会话）
 *   → 修剪（parseJudgment：容错 JSON + Zod 约束）
 *   → 工具链（rollD20：纯代码确定性结算）
 *   → 产出有效提示词（composeCleansedUserInput）
 *
 * **纯净性**：本目录不 import bridge、不碰 DOM/window/酒馆 API；
 * 唯一宿主能力 generateRaw 由 KernelDeps 注入（见 generate-capable.ts）。
 *
 * **不新增逻辑**：五步全是既有实现（prompts/cleanse、pipeline/parse、
 * plugins/d20-adjudicator、prompts/cleanse.compose），本文件只按序串联。
 * ============================================================================
 */

import { CleansedJudgment } from '../pipeline/types';
import { parseJudgment } from '../pipeline/parse';
import { DiceRequest, DiceResult, DifficultyLevel } from './types';
import { rollD20, D20Rules, DEFAULT_D20_RULES } from '../plugins/d20-adjudicator/d20';
import {
  CLEANSE_SYSTEM_PROMPT,
  buildCleanseUserPrompt,
  composeCleansedUserInput,
} from '../prompts/cleanse';
import { GenerateRawCapable, GenerateRawConfigLike, GenerateRawSource, resolveGenerateRawFn } from './generate-capable';

/** 清洗系统提示词经由内核转出（调用方可覆盖）。 */
export { CLEANSE_SYSTEM_PROMPT };

/** 难度标签（产出提示词里的人类可读档位）。 */
const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

/** 内核依赖：唯一的宿主能力（静默小会话）+ 可选全局回落取器。 */
export interface KernelDeps extends GenerateRawCapable {
  /** 全局 generateRaw 回落（宿主侧提供；内核不直接读 window）。 */
  getGlobalFn?: (name: string) => unknown;
}

/** 修剪参数（全部来自配置层，由调用方传入）。 */
export interface RefineParams {
  /** 难度档（0 休闲 / 1 标准 / 2 铁人）。 */
  difficulty: DifficultyLevel;
  /** 兜底目标 DC（清洗判定给出合法 targetDC 时以判定为准）。 */
  targetDC: number;
  /** 小会话超时（毫秒）。超时即抛错，由调用方直通原输入。 */
  timeoutMs: number;
  /** 裁决规则（配置 d20.*）。 */
  d20Rules?: D20Rules;
  /** 优劣势兜底（配置 d20.advantageRule）：仅当判定未给出有效值时使用。 */
  defaultAdvantageState?: 'normal' | 'advantage' | 'disadvantage';
  /** 小会话携带历史条数（配置 cleanse.maxChatHistory）。 */
  maxChatHistory?: number | 'all';
  /** 小会话温度（配置 cleanse.temperature；undefined/null = 跟模型默认）。 */
  temperature?: number | null;
  /** 自定义模型 api（配置 cleanse.model 非空时由调用方构造）。 */
  customApi?: Record<string, unknown>;
  /** 召回上下文（可选，双轨召回 TopN 文本；缺省=老单输入直通）。 */
  recallContext?: string[];
  /** 历史总结（可选，与召回同链；缺省不注入）。 */
  summaryContext?: string[];
}

/** 内核产物：修剪后的判定 + 工具链结果 + 有效提示词。 */
export interface RefinedPrompt {
  /** 修剪后的结构化判定（parse + Zod 的产物）。 */
  judgment: CleansedJudgment;
  /** 喂给掷骰器的请求。 */
  request: DiceRequest;
  /** 工具链结果（D20）。 */
  diceResult: DiceResult;
  /** 产出的有效提示词（将写回主模型的文本）。 */
  writeBackText: string;
  /** 诊断：实际使用的 generateRaw 来源。 */
  generateRawSource: GenerateRawSource;
}

/** 内核错误（带 generateRaw 来源，供自检区显示）。 */
export class RefineError extends Error {
  readonly generateRawSource: GenerateRawSource;
  constructor(message: string, generateRawSource: GenerateRawSource) {
    super(message);
    this.name = 'RefineError';
    this.generateRawSource = generateRawSource;
  }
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

/**
 * **内核唯一入口**：小会话 + 推理 + 工具链 → 修剪并产出有效提示词。
 *
 * 失败（无 generateRaw / 超时 / 非 JSON / Zod 不通过）一律抛 RefineError，
 * 由调用方直通原输入（R2：绝不阻塞主模型）。
 */
export async function refinePrompt(
  rawInput: string,
  params: RefineParams,
  deps: KernelDeps,
): Promise<RefinedPrompt> {
  // ① 取宿主能力（成员优先 → 全局回落 → 缺失即抛）
  const resolved = resolveGenerateRawFn(deps, deps.getGlobalFn);
  if (!resolved.fn) {
    throw new RefineError('未找到 generateRaw（成员与全局均无），无法运行内核小会话。', resolved.source);
  }

  // ② 推理 + 小会话：组装清洗提示词，跑静默独立会话
  const config: GenerateRawConfigLike = {
    user_input: buildCleanseUserPrompt(rawInput, params.recallContext),
    should_silence: true,
    should_stream: false,
    max_chat_history: params.maxChatHistory ?? 0,
    ordered_prompts: [
      { role: 'system', content: CLEANSE_SYSTEM_PROMPT },
      { role: 'user', content: buildCleanseUserPrompt(rawInput, params.recallContext) },
    ],
  };
  if (params.customApi) config.custom_api = params.customApi;
  if (typeof params.temperature === 'number') config.temperature = params.temperature;

  let raw: unknown;
  try {
    raw = await withTimeout(resolved.fn(config), params.timeoutMs);
  } catch (err) {
    throw new RefineError(
      `内核小会话失败：${err instanceof Error ? err.message : String(err)}`,
      resolved.source,
    );
  }
  const text = typeof raw === 'string' ? raw : String(raw ?? '');

  // ③ 修剪：容错 JSON + Zod 约束（失败即抛，不猜）
  let judgment: CleansedJudgment;
  try {
    judgment = parseJudgment(text, params.difficulty);
  } catch (err) {
    throw new RefineError(err instanceof Error ? err.message : String(err), resolved.source);
  }

  // ④ 工具链：判定产出优先，配置仅兜底（Linger 裁定）
  const judgedAdvantage =
    judgment.advantageState === 'normal' ||
    judgment.advantageState === 'advantage' ||
    judgment.advantageState === 'disadvantage'
      ? judgment.advantageState
      : (params.defaultAdvantageState ?? 'normal');
  const request: DiceRequest = {
    difficulty: params.difficulty,
    targetDC: judgment.targetDC,
    advantageState: judgedAdvantage,
    forcedOutcome: judgment.forcedOutcome,
    expressionType: judgment.expressionType,
  };
  const diceResult = rollD20(request, undefined, params.d20Rules ?? DEFAULT_D20_RULES);

  // ⑤ 产出有效提示词
  const writeBackText = composeCleansedUserInput({
    cleansedText: judgment.cleansedText,
    actionDescription: judgment.actionDescription,
    difficultyLabel: DIFFICULTY_LABELS[params.difficulty],
    targetDC: request.targetDC,
    finalRoll: diceResult.finalRoll,
    success: diceResult.success,
    delta: diceResult.delta,
    critType: diceResult.critType,
    summaryContext: params.summaryContext,
  });

  return { judgment, request, diceResult, writeBackText, generateRawSource: resolved.source };
}
