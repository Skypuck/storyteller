import {
  AdvantageState,
  CritType,
  DiceRequest,
  DiceResult,
  DiceResultSchema,
} from '../../kernel/types';

/**
 * ============================================================================
 * D20 纯函数掷骰器 — src/plugins/d20-adjudicator/d20.ts
 * ----------------------------------------------------------------------------
 * 纯代码确定性规则结算，无任何 DOM / 酒馆全局依赖（微内核纯净红线）。
 * 规则依据（docs/02-MODULES-SPEC.md 模块 B 三档难度权限矩阵）：
 *   - 铁人(2)：无论确定性/非确定性、忽略 forcedOutcome，一律掷骰；
 *   - 休闲(0)：确定性表达默认大成功（Nat 20）；非确定性表达优势掷骰（2d20 取高）
 *               且从不触发自然 1 大失败；允许改写任意世界状态；
 *   - 标准(1)：确定性表达默认大成功；非确定性表达按优劣势正常掷骰；
 *               仅放行白名单状态改写；
 *   - 优势 2d20 取高 / 劣势 2d20 取低 / 常规 1d20；
 *   - success = finalRoll >= targetDC；delta = |finalRoll - targetDC|（0-20 量级）。
 * RNG 可注入（默认 Math.random），便于单元测试构造确定性用例。
 * ============================================================================
 */

/** 随机源：返回 [0, 1) 的伪随机数。 */
export type Rng = () => number;

/** 供测试注入的确定性 RNG 辅助：把给定掷骰序列转换为 rng() 返回值序列。 */
export function sequenceRng(rolls: readonly number[]): Rng {
  let i = 0;
  return () => {
    const roll = rolls[i % rolls.length];
    i += 1;
    return (roll - 0.5) / 20;
  };
}

function rollD20Once(rng: Rng): number {
  return Math.floor(rng() * 20) + 1;
}

function collectRolls(advantage: AdvantageState, rng: Rng): readonly number[] {
  if (advantage === 'normal') {
    return [rollD20Once(rng)];
  }
  return [rollD20Once(rng), rollD20Once(rng)];
}

/**
 * 裁决规则配置（阈值与开关来自配置层，逻辑保持在纯函数内）。
 * 默认值 = 现有三档权限矩阵（不传则行为与之前完全一致）。
 */
export interface D20Rules {
  /** 自然 20 是否视为大成功（crit_success）/ 普通（normal）。 */
  nat20: 'crit_success' | 'normal';
  /** 自然 1 是否视为大失败（crit_fail）/ 普通（normal）。 */
  nat1: 'crit_fail' | 'normal';
  /** 休闲档非确定性表达是否免疫自然 1 大失败。 */
  leisureImmuneNat1: boolean;
  /** 优势/劣势默认修正规则（adv 时 2d20 取高/低；normal 则单 d20）。 */
  advantageRule: 'normal' | 'advantage' | 'disadvantage';
}

/** 默认规则（与现有行为等价）。 */
export const DEFAULT_D20_RULES: D20Rules = Object.freeze({
  nat20: 'crit_success',
  nat1: 'crit_fail',
  leisureImmuneNat1: true,
  advantageRule: 'normal',
});

interface RollOptions {
  /** 休闲档非确定性表达免疫自然 1 大失败。 */
  ignoreNat1Crit: boolean;
  /** 规则配置（阈值/开关）。 */
  rules: D20Rules;
}

function rollRaw(targetDC: number, advantage: AdvantageState, rng: Rng, opts: RollOptions): DiceResult {
  const rolls = collectRolls(advantage, rng);
  const finalRoll = advantage === 'disadvantage' ? Math.min(...rolls) : Math.max(...rolls);
  const success = finalRoll >= targetDC;
  const delta = Math.min(Math.abs(finalRoll - targetDC), 20);

  let critType: CritType = 'none';
  // 规则来自配置：nat20 / nat1 各自可关（normal = 不视为大成功/大失败）
  if (finalRoll === 20 && opts.rules.nat20 === 'crit_success') {
    critType = 'nat20';
  } else if (finalRoll === 1 && opts.rules.nat1 === 'crit_fail' && !opts.ignoreNat1Crit) {
    critType = 'nat1';
  }

  return DiceResultSchema.parse({ success, delta, finalRoll, critType });
}

/**
 * 主入口：按三档难度权限矩阵结算一次 D20 检定。
 * 输出恒为合法 DiceResult（Zod 校验后返回），绝不抛异常。
 * @param rules 规则配置（默认 DEFAULT_D20_RULES，与历史行为一致）；运行时由配置层注入。
 */
export function rollD20(request: DiceRequest, rng: Rng = Math.random, rules: D20Rules = DEFAULT_D20_RULES): DiceResult {
  const { difficulty, targetDC, advantageState, forcedOutcome, expressionType } = request;

  // 铁人(2)：强制掷骰，忽略确定性表达与 forcedOutcome。
  if (difficulty === 2) {
    return rollRaw(targetDC, advantageState, rng, { ignoreNat1Crit: false, rules });
  }

  // 休闲(0)/标准(1)：确定性表达默认视作大成功（Nat 20）。
  if (expressionType === 'deterministic') {
    return DiceResultSchema.parse({
      success: true,
      delta: Math.min(Math.abs(20 - targetDC), 20),
      finalRoll: 20,
      critType: rules.nat20 === 'crit_success' ? 'nat20' : 'none',
    });
  }

  // 非铁人档：forcedOutcome 信号生效。
  if (forcedOutcome === 'auto_success') {
    return DiceResultSchema.parse({
      success: true,
      delta: Math.min(Math.abs(20 - targetDC), 20),
      finalRoll: 20,
      critType: 'none',
    });
  }
  if (forcedOutcome === 'auto_fail') {
    return DiceResultSchema.parse({
      success: false,
      delta: Math.min(Math.abs(1 - targetDC), 20),
      finalRoll: 1,
      critType: 'none',
    });
  }

  // 休闲(0)非确定性表达：一律优势掷骰（2d20 取高），且免疫自然 1 大失败。
  if (difficulty === 0) {
    return rollRaw(targetDC, 'advantage', rng, {
      ignoreNat1Crit: rules.leisureImmuneNat1,
      rules,
    });
  }

  // 标准(1)非确定性表达：按优劣势状态正常结算。
  return rollRaw(targetDC, advantageState, rng, { ignoreNat1Crit: false, rules });
}
