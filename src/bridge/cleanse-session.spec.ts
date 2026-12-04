import { describe, expect, it, vi } from 'vitest';
import { CLEANSE_TIMEOUT_MS, CleanseError, extractJsonObject, resolveGenerateRaw, runCleansingSession } from './cleanse-session';
import { DEFAULT_CONFIG } from '../config/settings';
import { TavernHelperLike } from './tavern';

/** 独立清洗会话单元测试 — 解析容错 / Zod 校验 / 掷骰接线 / 失败抛错。
 * 注意：TavernHelper.generateRaw 是真实成员（docs/08 最终版），测试在 mock 实例上提供。 */

const BASE_TH: TavernHelperLike = {
  getChatMessages: () => [],
  getLastMessageId: () => 0,
  retrieveDisplayedMessage: () => null,
  injectPrompts: () => ({}),
  uninjectPrompts: () => undefined,
};

function thWithGenerateRaw(output: string | (() => Promise<string>)): TavernHelperLike {
  return {
    ...BASE_TH,
    generateRaw: typeof output === 'function' ? output : async () => output,
  };
}

function thWithoutGenerateRaw(): TavernHelperLike {
  return { ...BASE_TH };
}

const VALID_JSON = JSON.stringify({
  actionDescription: '撬开木门',
  expressionType: 'uncertain',
  targetDC: 12,
  advantageState: 'normal',
  forcedOutcome: 'none',
  cleansedText: '我用力撬开这扇木门',
});

describe('CLEANSE_TIMEOUT_MS — 超时阈值（owner 拍板 15s）', () => {
  it('为配置默认值（DEFAULT_CONFIG[cleanse.timeoutMs]，不钉死字面量）', () => {
    expect(CLEANSE_TIMEOUT_MS).toBe(DEFAULT_CONFIG['cleanse.timeoutMs']);
  });
});

describe('extractJsonObject — 容错解析', () => {
  it('纯 JSON 直接解析', () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
  });

  it('容忍 ```json 围栏', () => {
    expect(extractJsonObject('```json\n{"a":2}\n```')).toEqual({ a: 2 });
  });

  it('容忍前后杂字（截取首尾花括号）', () => {
    expect(extractJsonObject('好的，结果如下：{"a":3} 完毕')).toEqual({ a: 3 });
  });

  it('非 JSON 返回 undefined', () => {
    expect(extractJsonObject('这不是 JSON')).toBeUndefined();
  });
});

describe('runCleansingSession — 正常链路', () => {
  it('产出判定 + 掷骰结果 + 写回文本（写回包含裁决）', async () => {
    const th = thWithGenerateRaw(VALID_JSON);
    const outcome = await runCleansingSession(th, '撬门', {
      difficulty: 1,
      targetDC: 12,
    });
    expect(outcome.judgment.actionDescription).toBe('撬开木门');
    expect(outcome.request.targetDC).toBe(12);
    expect(outcome.request.difficulty).toBe(1);
    expect(outcome.diceResult.finalRoll).toBeGreaterThanOrEqual(1);
    expect(outcome.diceResult.finalRoll).toBeLessThanOrEqual(20);
    expect(outcome.writeBackText).toContain('我用力撬开这扇木门');
    expect(outcome.writeBackText).toContain('已完成的裁定');
    expect(outcome.writeBackText).toContain('DC 12');
  });

  it('难度以全局设置为准（UI 设置生效）', async () => {
    const th = thWithGenerateRaw(VALID_JSON);
    const outcome = await runCleansingSession(th, '撬门', {
      difficulty: 2,
      targetDC: 12,
    });
    expect(outcome.request.difficulty).toBe(2);
  });

  it('确定性表达直通掷骰器（自然 20）', async () => {
    const json = JSON.stringify({
      actionDescription: '拿起杯子',
      expressionType: 'deterministic',
      targetDC: 5,
      advantageState: 'normal',
      forcedOutcome: 'none',
      cleansedText: '我拿起杯子',
    });
    const th = thWithGenerateRaw(json);
    const outcome = await runCleansingSession(th, '拿杯子', {
      difficulty: 1,
      targetDC: 12,
    });
    expect(outcome.diceResult.finalRoll).toBe(20);
    expect(outcome.diceResult.success).toBe(true);
  });
});

describe('resolveGenerateRaw — 取值顺序（先对象成员 → 再全局回落）', () => {
  it('TavernHelper 有 generateRaw → 取成员（source=tavernHelper）', () => {
    const th = thWithGenerateRaw('{}');
    const r = resolveGenerateRaw(th);
    expect(r.source).toBe('tavernHelper');
    expect(typeof r.fn).toBe('function');
  });

  it('成员缺失、全局有 → 回落全局（source=global）', () => {
    const th = thWithoutGenerateRaw();
    vi.stubGlobal('generateRaw', async () => '{}');
    try {
      // 内核不直接读 window：全局回落到通过 getGlobalFn 注入
      const r = resolveGenerateRaw(th, (name) => (globalThis as Record<string, unknown>)[name]);
      expect(r.source).toBe('global');
      expect(typeof r.fn).toBe('function');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('成员与全局都无 → source=missing、fn=null', () => {
    const th = thWithoutGenerateRaw();
    const r = resolveGenerateRaw(th);
    expect(r.source).toBe('missing');
    expect(r.fn).toBeNull();
  });
});

describe('runCleansingSession — 失败必须抛错（调用方放行原输入）', () => {
  it('无 generateRaw → 抛错', async () => {
    const th = thWithoutGenerateRaw();
    await expect(
      runCleansingSession(th, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toThrow(/generateRaw/);
  });

  it('输出非 JSON → 抛错', async () => {
    const th = thWithGenerateRaw('随便说说');
    await expect(
      runCleansingSession(th, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toThrow(/JSON/);
  });

  it('JSON 缺字段/非法值 → Zod 抛错', async () => {
    const bad = JSON.stringify({ actionDescription: 'x', targetDC: 999 });
    const th = thWithGenerateRaw(bad);
    await expect(
      runCleansingSession(th, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toThrow();
  });

  it('超时 → 抛错（不无限等待）', async () => {
    const never = (): Promise<string> => new Promise(() => undefined);
    const th = thWithGenerateRaw(never);
    await expect(
      runCleansingSession(th, '撬门', {
        difficulty: 1,
        targetDC: 12,
        timeoutMs: 20,
      }),
    ).rejects.toThrow(/超时/);
  });

  it('无 generateRaw → 抛 CleanseError 且携带 source=missing（自检区能显示）', async () => {
    const th = thWithoutGenerateRaw();
    await expect(
      runCleansingSession(th, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toMatchObject({ name: 'CleanseError', generateRawSource: 'missing' });
  });

  it('advantageRule 兜底不覆盖判定（Linger 裁定：判定优先）', async () => {
    // 判定给出 advantage → 即使配置默认是 disadvantage，也必须用判定的 advantage
    const json = JSON.stringify({
      actionDescription: '偷袭',
      expressionType: 'uncertain',
      targetDC: 10,
      advantageState: 'advantage',
      forcedOutcome: 'none',
      cleansedText: '我偷偷靠近偷袭',
    });
    const th = thWithGenerateRaw(json);
    const outcome = await runCleansingSession(th, '偷袭', {
      difficulty: 1,
      targetDC: 12,
      defaultAdvantageState: 'disadvantage', // 配置默认
    });
    // 判定优先：advantage 保留（2d20 取高），配置默认不生效
    expect(outcome.request.advantageState).toBe('advantage');
  });

  it('注入 d20Rules 生效：nat20=normal 时确定性表达不再判 nat20', async () => {
    const json = JSON.stringify({
      actionDescription: '拿起杯子',
      expressionType: 'deterministic',
      targetDC: 5,
      advantageState: 'normal',
      forcedOutcome: 'none',
      cleansedText: '我拿起杯子',
    });
    const th = thWithGenerateRaw(json);
    const outcome = await runCleansingSession(th, '拿杯子', {
      difficulty: 1,
      targetDC: 12,
      d20Rules: { nat20: 'normal', nat1: 'crit_fail', leisureImmuneNat1: true },
    });
    expect(outcome.diceResult.finalRoll).toBe(20);
    expect(outcome.diceResult.critType).toBe('none'); // 规则从 options 注入 → 不判大成功
  });

  it('超时：注入不同 cleanseTimeoutMs 值时窗口随之变化（不必真等）', async () => {
    // 极短超时：generateRaw 永不 resolve → 应在 ~30ms 内抛超时错
    const never = (): Promise<string> => new Promise(() => undefined);
    const th = thWithGenerateRaw(never);
    const t0 = Date.now();
    await expect(
      runCleansingSession(th, '撬门', { difficulty: 1, targetDC: 12, timeoutMs: 30 }),
    ).rejects.toThrow(/超时/);
    const elapsed = Date.now() - t0;
    expect(elapsed).toBeLessThan(1000); // 证明用的是注入值而非默认 15000
  });

  it('generateRaw 抛错 → 冒泡为 CleanseError 且携带 source', async () => {
    const failing = vi.fn(async () => {
      throw new Error('API 挂了');
    });
    const th = thWithGenerateRaw(failing);
    await expect(
      runCleansingSession(th, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toMatchObject({ name: 'CleanseError', generateRawSource: 'tavernHelper' });
  });

  it('CleanseError 是 Error 子类（可被 instanceof 捕获）', () => {
    expect(new CleanseError('x', 'missing')).toBeInstanceOf(Error);
    expect(new CleanseError('x', 'missing').generateRawSource).toBe('missing');
  });
});



