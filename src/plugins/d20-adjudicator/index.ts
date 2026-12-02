import { DiceRequest, DiceResult, EngineContext, HookFn, IPlugin } from '../../kernel/types';
import { rollD20 } from './d20';
import { FALLBACK_DIFFICULTY_EXTRACTION } from './types';

/**
 * ============================================================================
 * D20 裁决插件入口 — src/plugins/d20-adjudicator/index.ts
 * ----------------------------------------------------------------------------
 * 以标准 IPlugin 接口挂载 on_dice_roll 钩子到微内核：
 *   - 纯函数掷骰器 rollD20() 承担三档难度/优劣势/自然 1/20 结算；
 *   - 对外部 DiceRequest 先做兜底归一（非法输入 → 标准难度 + DC=12 的 FALLBACK），
 *     保证任何输入都不让内核拿到未校验状态（外部输出不可信铁律）。
 * 难度提取器（DifficultyExtractor）在 MVP 阶段为固定实现（standard + DC=12），
 * 由 bridge/main.ts 装配；后续里程碑替换为轻量 LLM 清洗实现即可，本插件无感知。
 * ============================================================================
 */

function normalizeDiceRequest(input: unknown): DiceRequest {
  // 兜底默认：标准难度 + DC=12 + 常规掷骰 + 非确定性表达。
  const fallback: DiceRequest = {
    difficulty: FALLBACK_DIFFICULTY_EXTRACTION.expressionType === 'uncertain' ? 1 : 1,
    targetDC: FALLBACK_DIFFICULTY_EXTRACTION.targetDC,
    advantageState: FALLBACK_DIFFICULTY_EXTRACTION.advantageState,
    forcedOutcome: FALLBACK_DIFFICULTY_EXTRACTION.forcedOutcome,
    expressionType: FALLBACK_DIFFICULTY_EXTRACTION.expressionType,
  };

  if (typeof input !== 'object' || input === null) return fallback;
  const maybe = input as Partial<DiceRequest>;

  const difficulty = maybe.difficulty === 0 || maybe.difficulty === 1 || maybe.difficulty === 2
    ? maybe.difficulty
    : fallback.difficulty;
  const targetDC = typeof maybe.targetDC === 'number' && Number.isInteger(maybe.targetDC)
    ? Math.min(20, Math.max(1, maybe.targetDC))
    : fallback.targetDC;
  const advantageState = maybe.advantageState === 'normal' || maybe.advantageState === 'advantage' || maybe.advantageState === 'disadvantage'
    ? maybe.advantageState
    : fallback.advantageState;
  const forcedOutcome = maybe.forcedOutcome === 'none' || maybe.forcedOutcome === 'auto_success' || maybe.forcedOutcome === 'auto_fail'
    ? maybe.forcedOutcome
    : fallback.forcedOutcome;
  const expressionType = maybe.expressionType === 'deterministic' || maybe.expressionType === 'uncertain'
    ? maybe.expressionType
    : fallback.expressionType;

  return { difficulty, targetDC, advantageState, forcedOutcome, expressionType };
}

const onDiceRoll: HookFn<'on_dice_roll'> = (_context, payload): DiceResult => {
  const normalized = normalizeDiceRequest(payload);
  return rollD20(normalized);
};

export function createD20AdjudicatorPlugin(): IPlugin {
  return {
    id: 'd20-adjudicator',
    version: '0.1.0',
    hooks: {
      on_dice_roll: onDiceRoll,
    },
  };
}
