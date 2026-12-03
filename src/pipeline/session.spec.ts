import { describe, expect, it } from 'vitest';
import { CleansingSession } from './session';
import { CleansingTraceSchema, IDLE_CLEANSING_SESSION } from './types';
import { DEFAULT_BRIDGE_CONFIG } from '../bridge/types';
import { DiceRequestSchema, DiceResultSchema } from '../kernel/types';
import { FALLBACK_DIFFICULTY_EXTRACTION, DifficultyExtractor } from '../plugins/d20-adjudicator/types';

/** 测试用固定提取器（避免依赖 bridge/main 的内部实现）。 */
function fixedExtractor(targetDC: number): DifficultyExtractor {
  return {
    id: 'test-fixed-extractor',
    extract: () => ({
      expressionType: FALLBACK_DIFFICULTY_EXTRACTION.expressionType,
      targetDC,
      advantageState: FALLBACK_DIFFICULTY_EXTRACTION.advantageState,
      forcedOutcome: FALLBACK_DIFFICULTY_EXTRACTION.forcedOutcome,
    }),
  };
}

/**
 * 清洗会话单元测试 — 覆盖「读说明→初步处理→工具链→组装→返回」全链路与兜底。
 * 复用 bridge 的固定难度提取器（standard + DC=12），验证会话对接既有契约。
 */

function makeSession() {
  return new CleansingSession({
    difficulty: DEFAULT_BRIDGE_CONFIG.difficulty,
    targetDC: DEFAULT_BRIDGE_CONFIG.targetDC,
    difficultyLabel: '标准',
    extractor: fixedExtractor(DEFAULT_BRIDGE_CONFIG.targetDC),
  });
}

describe('CleansingSession — 初始状态', () => {
  it('新建会话为 idle，trace 为 null', () => {
    const session = makeSession();
    expect(session.getState()).toEqual(IDLE_CLEANSING_SESSION);
  });
});

describe('CleansingSession — 全链路清洗', () => {
  it('start 后产出完整 trace：五步中间产物 + 最终契约均合法', () => {
    const session = makeSession();
    const states: string[] = [];
    session.subscribe((s) => states.push(s.status));

    session.start('我尝试撬开这扇门');

    const final = session.getState();
    expect(final.status).toBe('done');
    expect(final.trace).not.toBeNull();

    const trace = final.trace!;
    // trace 整体经 Zod 校验
    expect(() => CleansingTraceSchema.parse(trace)).not.toThrow();
    // 五步类型齐备
    expect(trace.steps.map((s) => s.stepType)).toEqual([
      'read_instructions',
      'preprocess',
      'assemble',
      'call_tool',
      'return',
    ]);
    // 每一步都有输入输出
    for (const step of trace.steps) {
      expect(step.label).toBeTruthy();
      expect(step.input).not.toBeUndefined();
      expect(step.output).not.toBeUndefined();
    }
    // 中间产物契约合法
    expect(() => DiceRequestSchema.parse(trace.finalRequest)).not.toThrow();
    expect(() => DiceResultSchema.parse(trace.diceResult)).not.toThrow();
    // 注入片段包含刻度与裁决
    expect(trace.promptFragment).toContain('0-20');
    expect(trace.promptFragment).toContain('目标 DC：12');
    // 原始输入回显
    expect(trace.rawInput).toBe('我尝试撬开这扇门');

    // 订阅者应看到 cleansing → done 的推进
    expect(states).toContain('cleansing');
    expect(states[states.length - 1]).toBe('done');
  });
});

describe('CleansingSession — 非法输入兜底', () => {
  it('空字符串输入也能走完链路（不抛异常，trace 仍合法）', () => {
    const session = makeSession();
    expect(() => session.start('')).not.toThrow();
    expect(session.getState().status).toBe('done');
    expect(session.getState().trace!.rawInput).toBe('');
  });
});

describe('CleansingSession — 订阅取消', () => {
  it('unsubscribe 后不再收到状态更新', () => {
    const session = makeSession();
    let notified = 0;
    const unsubscribe = session.subscribe(() => {
      notified += 1;
    });
    unsubscribe();
    session.start('测试');
    expect(notified).toBe(0);
  });
});
