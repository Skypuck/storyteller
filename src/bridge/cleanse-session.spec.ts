import { describe, expect, it, vi } from 'vitest';
import { extractJsonObject, runCleansingSession } from './cleanse-session';
import { TavernHelperLike } from './tavern';

/** 独立清洗会话单元测试 — 解析容错 / Zod 校验 / 掷骰接线 / 失败抛错。
 * 注意：generateRaw 是全局函数（不在 TavernHelper 上），测试用 vi.stubGlobal 模拟。 */

const BASE_TH: TavernHelperLike = {
  getChatMessages: () => [],
  getLastMessageId: () => 0,
  retrieveDisplayedMessage: () => null,
  injectPrompts: () => ({}),
  uninjectPrompts: () => undefined,
};

function stubGenerateRaw(output: string | (() => Promise<string>)): void {
  const fn = typeof output === 'function' ? output : async () => output;
  vi.stubGlobal('generateRaw', fn);
}

function stubNoGenerateRaw(): void {
  vi.stubGlobal('generateRaw', undefined);
}

const VALID_JSON = JSON.stringify({
  actionDescription: '撬开木门',
  expressionType: 'uncertain',
  targetDC: 12,
  advantageState: 'normal',
  forcedOutcome: 'none',
  cleansedText: '我用力撬开这扇木门',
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
    stubGenerateRaw(VALID_JSON);
    const outcome = await runCleansingSession(BASE_TH, '撬门', {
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
    stubGenerateRaw(VALID_JSON);
    const outcome = await runCleansingSession(BASE_TH, '撬门', {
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
    stubGenerateRaw(json);
    const outcome = await runCleansingSession(BASE_TH, '拿杯子', {
      difficulty: 1,
      targetDC: 12,
    });
    expect(outcome.diceResult.finalRoll).toBe(20);
    expect(outcome.diceResult.success).toBe(true);
  });
});

describe('runCleansingSession — 失败必须抛错（调用方放行原输入）', () => {
  it('无 generateRaw → 抛错', async () => {
    stubNoGenerateRaw();
    await expect(
      runCleansingSession(BASE_TH, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toThrow(/generateRaw/);
  });

  it('输出非 JSON → 抛错', async () => {
    stubGenerateRaw('随便说说');
    await expect(
      runCleansingSession(BASE_TH, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toThrow(/JSON/);
  });

  it('JSON 缺字段/非法值 → Zod 抛错', async () => {
    const bad = JSON.stringify({ actionDescription: 'x', targetDC: 999 });
    stubGenerateRaw(bad);
    await expect(
      runCleansingSession(BASE_TH, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toThrow();
  });

  it('超时 → 抛错（不无限等待）', async () => {
    const never = (): Promise<string> => new Promise(() => undefined);
    stubGenerateRaw(never);
    await expect(
      runCleansingSession(BASE_TH, '撬门', {
        difficulty: 1,
        targetDC: 12,
        timeoutMs: 20,
      }),
    ).rejects.toThrow(/超时/);
  });

  it('generateRaw 抛错 → 冒泡（调用方兜底）', async () => {
    const failing = vi.fn(async () => {
      throw new Error('API 挂了');
    });
    stubGenerateRaw(failing);
    await expect(
      runCleansingSession(BASE_TH, '撬门', { difficulty: 1, targetDC: 12 }),
    ).rejects.toThrow(/API 挂了/);
  });
});
