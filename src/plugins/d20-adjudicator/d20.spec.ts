import { describe, expect, it } from 'vitest';
import { DiceRequest, DiceResultSchema } from '../../kernel/types';
import { DEFAULT_D20_RULES, rollD20, sequenceRng } from './d20';

/**
 * D20 掷骰器单元测试 — 覆盖休闲/标准/铁人三档边界用例
 * 用例使用注入的确定性 RNG，保证结果可复现。
 */

function request(overrides: Partial<DiceRequest>): DiceRequest {
  return {
    difficulty: 1,
    targetDC: 12,
    advantageState: 'normal',
    forcedOutcome: 'none',
    expressionType: 'uncertain',
    ...overrides,
  };
}

/** 输出必须恒为合法 DiceResult（Zod 自校验）。 */
function assertValid(result: unknown): void {
  expect(() => DiceResultSchema.parse(result)).not.toThrow();
}

describe('rollD20 — 常规掷骰（标准档，1d20 取面值）', () => {
  it('finalRoll = 10, DC=12 → 失败，delta=2', () => {
    const result = rollD20(request({ targetDC: 12 }), sequenceRng([10]));
    assertValid(result);
    expect(result.finalRoll).toBe(10);
    expect(result.success).toBe(false);
    expect(result.delta).toBe(2);
    expect(result.critType).toBe('none');
  });

  it('finalRoll = 12, DC=12 → 成功（平 DC 算成功），delta=0', () => {
    const result = rollD20(request({ targetDC: 12 }), sequenceRng([12]));
    assertValid(result);
    expect(result.success).toBe(true);
    expect(result.delta).toBe(0);
  });

  it('finalRoll = 17, DC=12 → 成功，delta=5', () => {
    const result = rollD20(request({ targetDC: 12 }), sequenceRng([17]));
    assertValid(result);
    expect(result.success).toBe(true);
    expect(result.delta).toBe(5);
  });
});

describe('rollD20 — 优劣势（2d20 取高/取低）', () => {
  it('advantage：rolls [5, 18] → 取高 18', () => {
    const result = rollD20(request({ advantageState: 'advantage' }), sequenceRng([5, 18]));
    expect(result.finalRoll).toBe(18);
  });

  it('disadvantage：rolls [5, 18] → 取低 5', () => {
    const result = rollD20(request({ advantageState: 'disadvantage' }), sequenceRng([5, 18]));
    expect(result.finalRoll).toBe(5);
  });

  it('advantage 双 1 → finalRoll=1 且标记 nat1', () => {
    const result = rollD20(request({}), sequenceRng([1, 1]));
    expect(result.finalRoll).toBe(1);
    expect(result.critType).toBe('nat1');
  });
});

describe('rollD20 — 自然 20 / 自然 1 判定', () => {
  it('finalRoll=20 → nat20 且成功', () => {
    const result = rollD20(request({ targetDC: 12 }), sequenceRng([20]));
    expect(result.critType).toBe('nat20');
    expect(result.success).toBe(true);
  });

  it('finalRoll=1, DC=12 → nat1 且失败', () => {
    const result = rollD20(request({ targetDC: 12 }), sequenceRng([1]));
    expect(result.critType).toBe('nat1');
    expect(result.success).toBe(false);
  });
});

describe('rollD20 — 休闲(0)档：确定性自动大成功 + 优势掷骰免疫自然 1', () => {
  it('确定性表达 → 直接 nat20，不掷骰', () => {
    const result = rollD20(request({ difficulty: 0, expressionType: 'deterministic' }));
    expect(result.finalRoll).toBe(20);
    expect(result.critType).toBe('nat20');
    expect(result.success).toBe(true);
  });

  it('非确定性表达 → 一律优势掷骰（2d20 取高）', () => {
    const result = rollD20(request({ difficulty: 0, expressionType: 'uncertain' }), sequenceRng([3, 15]));
    expect(result.finalRoll).toBe(15);
  });

  it('非确定性表达双 1 → 不触发 nat1 大失败，finalRoll=1 但 critType=none', () => {
    const result = rollD20(request({ difficulty: 0, expressionType: 'uncertain' }), sequenceRng([1, 1]));
    expect(result.finalRoll).toBe(1);
    expect(result.critType).toBe('none');
    expect(result.success).toBe(false);
  });
});

describe('rollD20 — 标准(1)档：确定性自动大成功 + 优劣势正常结算', () => {
  it('确定性表达 → 直接 nat20', () => {
    const result = rollD20(request({ difficulty: 1, expressionType: 'deterministic' }));
    expect(result.finalRoll).toBe(20);
    expect(result.critType).toBe('nat20');
  });

  it('非确定性表达 → 按优劣势正常掷骰', () => {
    const result = rollD20(request({ difficulty: 1, expressionType: 'uncertain', advantageState: 'normal' }), sequenceRng([7]));
    expect(result.finalRoll).toBe(7);
  });

  it('forcedOutcome=auto_success → 成功且 finalRoll=20', () => {
    const result = rollD20(request({ forcedOutcome: 'auto_success' }));
    expect(result.success).toBe(true);
    expect(result.finalRoll).toBe(20);
  });

  it('forcedOutcome=auto_fail → 失败且 finalRoll=1', () => {
    const result = rollD20(request({ forcedOutcome: 'auto_fail' }));
    expect(result.success).toBe(false);
    expect(result.finalRoll).toBe(1);
  });
});

describe('rollD20 — 铁人(2)档：强制掷骰，忽略确定性表达与 forcedOutcome', () => {
  it('确定性表达也强制掷骰（不再自动 nat20）', () => {
    const result = rollD20(request({ difficulty: 2, expressionType: 'deterministic' }), sequenceRng([9]));
    expect(result.finalRoll).toBe(9);
    expect(result.success).toBe(false);
    expect(result.critType).toBe('none');
  });

  it('forcedOutcome=auto_success 被忽略，仍走真实掷骰', () => {
    const result = rollD20(
      request({ difficulty: 2, forcedOutcome: 'auto_success' }),
      sequenceRng([4]),
    );
    expect(result.success).toBe(false);
    expect(result.finalRoll).toBe(4);
  });

  it('forcedOutcome=auto_fail 被忽略，roll=20 仍然成功', () => {
    const result = rollD20(
      request({ difficulty: 2, forcedOutcome: 'auto_fail' }),
      sequenceRng([20]),
    );
    expect(result.success).toBe(true);
    expect(result.critType).toBe('nat20');
  });

  it('自然 1 大失败在铁人档正常触发', () => {
    const result = rollD20(request({ difficulty: 2 }), sequenceRng([1]));
    expect(result.critType).toBe('nat1');
    expect(result.success).toBe(false);
  });
});

describe('rollD20 — delta 0-20 量级封顶', () => {
  it('roll=20, DC=1 → delta=19', () => {
    const result = rollD20(request({ targetDC: 1 }), sequenceRng([20]));
    expect(result.delta).toBe(19);
  });

  it('roll=1, DC=20 → delta=19', () => {
    const result = rollD20(request({ targetDC: 20 }), sequenceRng([1]));
    expect(result.delta).toBe(19);
  });
});

describe('rollD20 — 规则参数化（阈值与开关来自配置）', () => {
  it('默认规则与历史行为等价（DEFAULT_D20_RULES）', () => {
    const r = rollD20(request({ targetDC: 10 }), sequenceRng([20]));
    expect(r.critType).toBe('nat20');
    expect(DEFAULT_D20_RULES.nat20).toBe('crit_success');
  });

  it('nat20 关闭时掷 20 不视为大成功', () => {
    const r = rollD20(request({ targetDC: 10 }), sequenceRng([20]), { ...DEFAULT_D20_RULES, nat20: 'normal' });
    expect(r.finalRoll).toBe(20);
    expect(r.critType).toBe('none');
  });

  it('nat1 关闭时掷 1 不视为大失败', () => {
    const r = rollD20(request({ targetDC: 10 }), sequenceRng([1]), { ...DEFAULT_D20_RULES, nat1: 'normal' });
    expect(r.finalRoll).toBe(1);
    expect(r.critType).toBe('none');
  });

  it('休闲档 leisureImmuneNat1=false 时掷 1 可判大失败', () => {
    const req: DiceRequest = {
      difficulty: 0,
      targetDC: 15,
      advantageState: 'normal',
      forcedOutcome: 'none',
      expressionType: 'uncertain',
    };
    const r = rollD20(req, sequenceRng([1, 1]), { ...DEFAULT_D20_RULES, leisureImmuneNat1: false });
    expect(r.finalRoll).toBe(1);
    expect(r.critType).toBe('nat1');
  });

  it('休闲档 leisureImmuneNat1=true（默认）时掷 1 免疫大失败', () => {
    const req: DiceRequest = {
      difficulty: 0,
      targetDC: 15,
      advantageState: 'normal',
      forcedOutcome: 'none',
      expressionType: 'uncertain',
    };
    const r = rollD20(req, sequenceRng([1, 1]), DEFAULT_D20_RULES);
    expect(r.critType).toBe('none');
  });
});
