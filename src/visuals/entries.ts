import { CleansingTrace } from '../pipeline/types';
import { VisualEntry, VisualEntryKind } from './types';

/**
 * ============================================================================
 * 可视化条目装配 — src/visuals/entries.ts
 * ----------------------------------------------------------------------------
 * 把「清洗轨迹」转换为可插拔 VisualEntry[]（供内嵌面板与浮层共用）。
 * 设计原则（owner 硬要求 ④）：新增展示项只需在此新增一个 build* 函数并 push
 * 到条目列表，渲染端按 kind 分发，无需改面板骨架。
 * 纯逻辑（无 DOM），任何 HTML 渲染都发生在 visuals/ 的渲染器文件中。
 * ============================================================================
 */

const DIFFICULTY_LABELS: Record<0 | 1 | 2, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

/** 原始输入条目：常显，不可折叠（owner 硬要求 ②）。 */
export function buildRawInputEntry(rawInput: string): VisualEntry {
  return {
    id: 'raw_input',
    kind: 'raw_input',
    label: '原始输入',
    value: rawInput,
    collapsible: false,
  };
}

/** 清洗后输入条目：可展开（owner 硬要求 ③），展示结构化结果（含难度/请求/变量）。 */
export function buildCleansedInputEntry(trace: CleansingTrace): VisualEntry {
  const { finalRequest, steps } = trace;
  const preprocessStep = steps.find((s) => s.stepType === 'preprocess');
  return {
    id: 'cleansed_input',
    kind: 'cleansed_input',
    label: '清洗后输入',
    value: {
      difficultyLabel: DIFFICULTY_LABELS[finalRequest.difficulty],
      targetDC: finalRequest.targetDC,
      advantageState: finalRequest.advantageState,
      forcedOutcome: finalRequest.forcedOutcome,
      expressionType: finalRequest.expressionType,
      // 变量提案（未来状态改写提案占位；当前 MVP 固定提取无提案）
      proposedMutations: preprocessStep ? preprocessStep.output : null,
    },
    collapsible: true,
  };
}

/** D20 结果条目。 */
export function buildDiceResultEntry(trace: CleansingTrace): VisualEntry {
  const { diceResult } = trace;
  const crit =
    diceResult.critType === 'nat20'
      ? '（自然 20 大成功）'
      : diceResult.critType === 'nat1'
        ? '（自然 1 大失败）'
        : '';
  return {
    id: 'dice_result',
    kind: 'dice_result',
    label: 'D20 结果',
    value: {
      finalRoll: diceResult.finalRoll,
      success: diceResult.success,
      delta: diceResult.delta,
      critType: diceResult.critType,
      display: `${diceResult.success ? '成功' : '失败'} · 掷 ${diceResult.finalRoll}${crit} · 程度 ${diceResult.delta}`,
    },
    collapsible: false,
  };
}

/** 注入片段条目：可展开。 */
export function buildInjectedPromptEntry(trace: CleansingTrace): VisualEntry {
  return {
    id: 'injected_prompt',
    kind: 'injected_prompt',
    label: '注入提示词片段',
    value: trace.promptFragment,
    collapsible: true,
  };
}

/** 难度设置条目（浮层专用，owner 硬要求 ④：难度入口进 UI）。 */
export function buildDifficultyEntry(
  difficulty: 0 | 1 | 2,
  targetDC: number,
): VisualEntry {
  return {
    id: 'difficulty',
    kind: 'difficulty',
    label: '难度设置',
    value: {
      difficulty,
      difficultyLabel: DIFFICULTY_LABELS[difficulty],
      targetDC,
    },
    collapsible: false,
  };
}

/** 状态条目（浮层进行中状态）。 */
export function buildStatusEntry(statusLabel: string): VisualEntry {
  return {
    id: 'status',
    kind: 'status',
    label: '状态',
    value: statusLabel,
    collapsible: false,
  };
}

/**
 * 按 kind 分发渲染的「结构化展示值」。
 * 返回一个可读对象/字符串，渲染器据此展示；未知 kind 落入通用文本渲染（不崩）。
 */
export function describeEntry(entry: VisualEntry): unknown {
  switch (entry.kind) {
    case 'raw_input':
      return { type: 'text', text: String(entry.value) };
    case 'cleansed_input':
      return { type: 'json', json: entry.value };
    case 'dice_result':
      return { type: 'text', text: String((entry.value as { display?: string }).display ?? JSON.stringify(entry.value)) };
    case 'injected_prompt':
      return { type: 'multiline', text: String(entry.value) };
    case 'difficulty':
      return { type: 'controls', value: entry.value };
    case 'status':
      return { type: 'text', text: String(entry.value) };
    default:
      // 未知 kind：通用文本渲染，保证面板不崩（可插拔扩展位）。
      return { type: 'text', text: JSON.stringify(entry.value) };
  }
}

/** 组装一次清洗的内嵌面板条目（固定顺序）。 */
export function buildResultPanelEntries(trace: CleansingTrace): VisualEntry[] {
  return [
    buildRawInputEntry(trace.rawInput),
    buildCleansedInputEntry(trace),
    buildDiceResultEntry(trace),
    buildInjectedPromptEntry(trace),
  ];
}

/** 条目种类常量导出（供渲染器分发）。 */
export const ENTRY_KINDS: readonly VisualEntryKind[] = [
  'raw_input',
  'cleansed_input',
  'dice_result',
  'injected_prompt',
  'difficulty',
  'status',
  'text',
];
