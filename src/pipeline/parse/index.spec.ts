import { describe, expect, it } from 'vitest';
import { extractJsonObject, parseJudgment, ParseError } from './index';

/** P3 判定解析单测（纯函数、零依赖，docs/11 S2）。 */

const VALID = JSON.stringify({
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

describe('parseJudgment — 解析 + Zod 校验', () => {
  it('合法输出 → CleansedJudgment（difficulty 由全局注入）', () => {
    const j = parseJudgment(VALID, 2);
    expect(j.actionDescription).toBe('撬开木门');
    expect(j.difficulty).toBe(2); // 不采信 LLM，用全局档位
    expect(j.targetDC).toBe(12);
  });

  it('difficulty 来自参数而非 LLM 输出', () => {
    const withDiff = JSON.stringify({ ...JSON.parse(VALID), difficulty: 0 });
    const j = parseJudgment(withDiff, 2);
    expect(j.difficulty).toBe(2); // 拒绝 LLM 自行改档位
  });

  it('容忍 ```json 围栏', () => {
    expect(() => parseJudgment('```json\n' + VALID + '\n```', 1)).not.toThrow();
  });

  it('非 JSON → ParseError', () => {
    expect(() => parseJudgment('随便说说', 1)).toThrow(ParseError);
  });

  it('字段非法（DC 越界）→ ParseError', () => {
    const bad = JSON.stringify({ actionDescription: 'x', targetDC: 999 });
    expect(() => parseJudgment(bad, 1)).toThrow(ParseError);
  });

  it('ParseError 是 Error 子类且带原因', () => {
    try {
      parseJudgment('nope', 1);
    } catch (e) {
      expect(e).toBeInstanceOf(Error);
      expect((e as ParseError).name).toBe('ParseError');
      expect((e as ParseError).message.length).toBeGreaterThan(0);
    }
  });
});
