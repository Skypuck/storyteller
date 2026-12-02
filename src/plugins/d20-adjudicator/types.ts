import { z } from 'zod';
import {
  AdvantageStateSchema,
  DifficultyLevel,
  DifficultyLevelSchema,
  ExpressionTypeSchema,
  ForcedOutcomeSchema,
} from '../../kernel/types';

/**
 * ============================================================================
 * D20 裁决插件契约 — src/plugins/d20-adjudicator/types.ts
 * ----------------------------------------------------------------------------
 * 本文件只承载「D20 裁决插件」自己的契约：
 *   1. 难度提取器（DifficultyExtractor）——为未来「把用户自然语言表述清洗为
 *      难度等级」预留的标准适配点（owner 指示 ①）。MVP 阶段由
 *      FixedDifficultyExtractor 固定返回 standard + DC=12；
 *      后续里程碑由轻量 LLM 提取器插件实现同一接口，接入内核的
 *      on_user_input / on_extract_difficulty 钩子即可替换。
 *   2. 提取输出兜底默认值（外部 LLM 输出不可信 → 必须有解析失败兜底）。
 * ============================================================================
 */

/** 难度提取器输出：把自然语言表述清洗为结构化掷骰参数。 */
export const DifficultyExtractionSchema = z.object({
  expressionType: ExpressionTypeSchema,
  targetDC: z.number().int().min(1).max(20),
  advantageState: AdvantageStateSchema,
  forcedOutcome: ForcedOutcomeSchema,
});
export type DifficultyExtraction = z.infer<typeof DifficultyExtractionSchema>;

/** 标准难度提取器契约（未来轻量 LLM 清洗插件也实现此接口）。 */
export interface DifficultyExtractor {
  readonly id: string;
  /** 纯函数式清洗；实现方必须保证任何输入都不抛异常、都返回合法结果。 */
  extract(rawInput: string): DifficultyExtraction;
}

/** 提取失败/无法解析时的兜底默认值：标准难度 + DC=12 + 常规掷骰。 */
export const FALLBACK_DIFFICULTY_EXTRACTION: DifficultyExtraction = Object.freeze({
  expressionType: 'uncertain',
  targetDC: 12,
  advantageState: 'normal',
  forcedOutcome: 'none',
});

/** 三档难度数值与其标签（供状态栏/注入模板使用）。 */
export const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  0: '休闲',
  1: '标准',
  2: '铁人',
};
