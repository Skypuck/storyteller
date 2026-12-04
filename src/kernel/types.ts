import { z } from 'zod';

/**
 * ============================================================================
 * 内核契约（Kernel Contracts）— src/kernel/types.ts
 * ----------------------------------------------------------------------------
 * 落位后（docs/14 形态③）本文件只保留**仍被使用**的契约：
 *   ① 难度等级（三档）
 *   ② D20 掷骰契约（DiceRequest / DiceResult / 优劣势 / 表述类型 / 暴击类型）
 *
 * 已删除（旧 EngineKernel 时代的孤儿，零使用方，随旧内核一并移除）：
 *   世界状态（WorldState/WorldInfo/CharacterProfile/ResourceInventory/StoryTracker）、
 *   快照（SnapshotEntry）、引擎上下文（EngineContext/TurnInput/TurnResult）、
 *   插件生命周期契约（IPlugin/PluginMeta/HookName/HookFn/HOOK_RESULT_SCHEMAS/
 *   UserInputExtraction/PacingCheckResult/StoryEvent 等）。
 *
 * 插件专属契约（难度提取器）见 src/plugins/d20-adjudicator/types.ts；
 * 适配层契约（桥接配置、状态栏状态）见 src/bridge/types.ts。
 * 所有跨模块边界数据一律经 Zod 校验，类型由 Schema 推断（z.infer），全程无 any。
 * ============================================================================
 */

/* ----------------------------------------------------------------------------
 * ① 难度等级（三档权限矩阵）：0-休闲 / 1-标准 / 2-铁人
 * -------------------------------------------------------------------------- */
export const DifficultyLevelSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type DifficultyLevel = z.infer<typeof DifficultyLevelSchema>;

export const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  0: '休闲',
  1: '标准',
  2: '铁人',
};

/* ----------------------------------------------------------------------------
 * ② D20 掷骰契约
 * -------------------------------------------------------------------------- */
export const AdvantageStateSchema = z.enum(['normal', 'advantage', 'disadvantage']);
export type AdvantageState = z.infer<typeof AdvantageStateSchema>;

export const ForcedOutcomeSchema = z.enum(['none', 'auto_success', 'auto_fail']);
export type ForcedOutcome = z.infer<typeof ForcedOutcomeSchema>;

/** 表述类型：确定性表达（默认视作大成功） vs 非确定性表达（走掷骰）。 */
export const ExpressionTypeSchema = z.enum(['deterministic', 'uncertain']);
export type ExpressionType = z.infer<typeof ExpressionTypeSchema>;

export const CritTypeSchema = z.enum(['none', 'nat20', 'nat1']);
export type CritType = z.infer<typeof CritTypeSchema>;

/** 掷骰请求：契约在规格书 02 模块 B 基础上扩展了 expressionType（见 DECISIONS.md）。 */
export const DiceRequestSchema = z.object({
  difficulty: DifficultyLevelSchema,
  targetDC: z.number().int().min(1).max(20),
  advantageState: AdvantageStateSchema,
  forcedOutcome: ForcedOutcomeSchema,
  expressionType: ExpressionTypeSchema,
});
export type DiceRequest = z.infer<typeof DiceRequestSchema>;

/** 掷骰结果：success / delta(0-20 量级) / finalRoll / critType。 */
export const DiceResultSchema = z.object({
  success: z.boolean(),
  delta: z.number().int().min(0).max(20),
  finalRoll: z.number().int().min(1).max(20),
  critType: CritTypeSchema,
});
export type DiceResult = z.infer<typeof DiceResultSchema>;
