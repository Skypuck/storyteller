import { DiceResult, DiceRequest } from '../kernel/types';

/**
 * ============================================================================
 * D20 裁决提示词模板 — src/prompts/d20-inject.ts
 * ----------------------------------------------------------------------------
 * 所有注入主会话的提示词模板集中在此，禁止散落在业务逻辑中（AGENTS.md 红线 4）。
 * 模板分两部分：
 *   1. 0-20 程度量级刻度说明（规格书 02 模块 B：0-2 / 3-6 / 7-12 / 13-17 / 18-20）；
 *   2. 单轮裁决结果注入模板：把难度、掷骰点数、成功/失败、程度值与叙事刻度
 *      一并注入主会话请求，约束 LLM 按已定成败与程度写作。
 * ============================================================================
 */

/** 0-20 程度量级刻度（恒定，不随轮次变化）。 */
export const DEGREE_SCALE_TEMPLATE = [
  '本系统使用 0-20 程度量级刻度描述事件强度：',
  '  - 0-2：微弱波澜 / 勉强收场',
  '  - 3-6：明确占优或受损',
  '  - 7-12：显著胜负 / 格局变动',
  '  - 13-17：压倒性大胜或惨败',
  '  - 18-20：载入史册的颠覆性奇迹或毁灭',
].join('\n');

export interface D20InjectParams {
  difficultyLabel: string;
  diceRequest: DiceRequest;
  diceResult: DiceResult;
}

/**
 * 组装单轮裁决注入片段（含刻度说明 + 裁决事实）。
 * 注意：本函数是纯字符串模板，不接触任何 DOM/酒馆 API。
 */
export function buildD20InjectionFragment(params: D20InjectParams): string {
  const { difficultyLabel, diceRequest, diceResult } = params;
  const outcomeWord = diceResult.success ? '成功' : '失败';
  const critWord =
    diceResult.critType === 'nat20'
      ? '（自然 20，大成功）'
      : diceResult.critType === 'nat1'
        ? '（自然 1，大失败）'
        : '';

  return [
    DEGREE_SCALE_TEMPLATE,
    '',
    '本轮 D20 检定结果（已定成败，请严格遵循，不得自行更改）：',
    `- 难度档位：${difficultyLabel}`,
    `- 目标 DC：${diceRequest.targetDC}`,
    `- 掷骰点数：${diceResult.finalRoll}${critWord}`,
    `- 判定：${outcomeWord}，程度值 ${diceResult.delta}（对应上述刻度区间）`,
    `- 请据此描述本轮事件结果，成败与程度必须与以上裁决一致。`,
  ].join('\n');
}
