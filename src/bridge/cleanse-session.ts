/**
 * ============================================================================
 * 内核的桥接适配层 — src/bridge/cleanse-session.ts
 * ----------------------------------------------------------------------------
 * 拆分/落位后（docs/14 形态③）：**清洗链的逻辑已归内核** `src/kernel/refine-prompt.ts`
 * （`refinePrompt`：推理 → 小会话 → 修剪 → 工具链 → 产出有效提示词）。
 *
 * 本文件只负责 「bridge → 内核」的适配：
 *   1. 把酒馆助手对象 `th` 与全局回落取器包装成内核的 `KernelDeps`（最小能力接口）；
 *   2. 对外保留原有 `runCleansingSession` 签名与返回结构（行为零变化，避免动活路径）；
 *   3. 错误统一为 `CleanseError`（带 generateRaw 来源，供自检区显示）。
 *
 * **不再包含**提示词组装 / JSON 解析 / 掷骰 / 写回文本生成 —— 这些全在内核里。
 * ============================================================================
 */

import { CleansedJudgment } from '../pipeline/types';
import { DiceRequest } from '../kernel/types';
import type { D20Rules } from '../plugins/d20-adjudicator/d20';
import { rollD20 } from '../plugins/d20-adjudicator/d20';
import {
  refinePrompt,
  RefineError,
  type GenerateRawCapable,
  type GenerateRawSource,
} from '../kernel';
import { TavernHelperLike } from './tavern';
import { getGlobalFn } from './events';

/** 向后兼容：旧代码引用的 generateRaw 配置子集（实现已在内核侧）。 */
export type { GenerateRawConfigLike } from '../kernel';
export type { GenerateRawSource } from '../kernel';

/** 助手能力形参（保留旧名，调用方零改动）。 */
export type TavernHelperWithGenerate = TavernHelperLike;

export interface CleanseSessionOptions {
  /** 全局难度档（会话可建议，但以此为准，便于 UI 设置生效）。 */
  difficulty: 0 | 1 | 2;
  /** 全局目标 DC（会话产出合法时以会话 DC 为准，否则用此兜底）。 */
  targetDC: number;
  /** 可选轻量模型 / 自定义模型（配置 `cleanse.model` 非空时由调用方构造）。 */
  customApi?: Record<string, unknown>;
  /** 超时毫秒数（由调用方从配置 `cleanse.timeoutMs` 传入）。 */
  timeoutMs?: number;
  /** 裁决规则（由调用方从配置 `d20.*` 传入）。 */
  d20Rules?: D20Rules;
  /** 清洗会话携带的历史条数（配置 `cleanse.maxChatHistory`）。 */
  maxChatHistory?: number | 'all';
  /** 会话温度（配置 `cleanse.temperature`）。 */
  temperature?: number | null;
  /** 优劣势兜底（配置 `d20.advantageRule`）：仅当判定未给出有效值时使用。 */
  defaultAdvantageState?: 'normal' | 'advantage' | 'disadvantage';
  /** recall (optional, passthrough to kernel). */
  recallContext?: string[];
  /** summary context (optional, same chain as recall). */
  summaryContext?: string[];
}

/** 清洗会话产出（保持旧结构，调用方零改动）。 */
export interface CleanseOutcome {
  judgment: CleansedJudgment;
  request: DiceRequest;
  diceResult: ReturnType<typeof rollD20>;
  writeBackText: string;
  generateRawSource: GenerateRawSource;
}

/** 清洗会话错误：携带 generateRaw 来源（供自检区回填）。 */
export class CleanseError extends Error {
  readonly generateRawSource: GenerateRawSource;
  constructor(message: string, generateRawSource: GenerateRawSource) {
    super(message);
    this.name = 'CleanseError';
    this.generateRawSource = generateRawSource;
  }
}

/** 向后兼容：取 generateRaw（旧导出；实现已上移到内核 generate-capable）。 */
export { resolveGenerateRawFn as resolveGenerateRaw } from '../kernel/generate-capable';

/** 向后兼容：JSON 容错提取（实现已上移到内核使用的 pipeline/parse）。 */
export { extractJsonObject } from '../pipeline/parse';

/** 向后兼容：默认超时（现由配置层单一来源提供）。 */
export const CLEANSE_TIMEOUT_MS = 15000;

/**
 * 运行一次独立清洗会话 —— **委托内核**（行为与落位前完全一致）。
 * 失败（无 generateRaw / 超时 / 非 JSON / Zod 不通过）抛 CleanseError → 调用方直通原输入。
 */
export async function runCleansingSession(
  th: TavernHelperWithGenerate,
  rawInput: string,
  options: CleanseSessionOptions,
): Promise<CleanseOutcome> {
  const deps: GenerateRawCapable & { getGlobalFn: (name: string) => unknown } = {
    // 只把「最小能力」暴露给内核（结构化满足；内核看不到 TavernHelper 的其它成员）
    generateRaw:
      typeof th.generateRaw === 'function'
        ? (cfg) => th.generateRaw!(cfg)
        : undefined,
    getGlobalFn,
  };

  try {
    const refined = await refinePrompt(
      rawInput,
      {
        difficulty: options.difficulty,
        targetDC: options.targetDC,
        timeoutMs: options.timeoutMs ?? 15000,
        d20Rules: options.d20Rules,
        defaultAdvantageState: options.defaultAdvantageState,
        maxChatHistory: options.maxChatHistory,
        recallContext: options.recallContext,
        summaryContext: options.summaryContext,
        temperature: options.temperature,
        customApi: options.customApi,
      },
      deps,
    );
    return {
      judgment: refined.judgment,
      request: refined.request,
      diceResult: refined.diceResult,
      writeBackText: refined.writeBackText,
      generateRawSource: refined.generateRawSource,
    };
  } catch (err) {
    if (err instanceof RefineError) {
      throw new CleanseError(err.message, err.generateRawSource);
    }
    throw new CleanseError(err instanceof Error ? err.message : String(err), 'missing');
  }
}
