/**
 * ============================================================================
 * 清洗会话提示词 — src/prompts/cleanse.ts
 * ----------------------------------------------------------------------------
 * 独立清洗会话（对应狐忆范式：由独立小会话修补用户输入）使用的提示词。
 * 目标：速度优先（短提示、短输出），输出必须能被 Zod 校验直接喂给 D20 掷骰器。
 * 所有提示词集中在此（AGENTS.md 红线 4：禁止散落在业务逻辑中）。
 * ============================================================================
 */

/** 清洗会话系统说明（轻量、严格约束输出为单行 JSON）。 */
export const CLEANSE_SYSTEM_PROMPT = [
  '你是叙事游戏的「输入清洗器」。把玩家的自然语言输入整理成一次可裁决的行动。',
  '只输出一个 JSON 对象，不要解释、不要代码块、不要多余文字。字段：',
  '{',
  '  "actionDescription": "一句话描述玩家试图做什么（中文，20字内）",',
  '  "expressionType": "deterministic 或 uncertain",',
  '  "targetDC": 1-20 的整数（越难越高，普通尝试约 12）,',
  '  "advantageState": "normal 或 advantage 或 disadvantage",',
  '  "forcedOutcome": "none 或 auto_success 或 auto_fail",',
  '  "cleansedText": "清洗后的玩家输入文本（保留原意，补足主体与目标，中文）"',
  '}',
  '判定规则：',
  '- 玩家描述必然成功的小事（如「我拿起杯子」）→ expressionType=deterministic, targetDC=1。',
  '- 有明显优势条件（准备充分、对手弱势）→ advantageState=advantage；反之 disadvantage。',
  '- 玩家明确要求必成/必败且符合语境 → forcedOutcome 相应设置，否则 none。',
  '- cleansedText 必须保留玩家意图，不得添加玩家没做的新行动。',
].join('\n');

/** 组装清洗会话的用户消息（把原始输入交给独立会话）。 */
export function buildCleanseUserPrompt(rawInput: string, recallContext?: string[]): string {
  const recallBlock = recallContext && recallContext.length > 0 ? `召回记忆（供判定参考，不要重写故事）：\n${recallContext.map((r, i) => `- [${i + 1}] ${r}`).join("\n")}\n` : "";
  return `玩家输入：\n"""\n${rawInput}\n"""\n${recallBlock}\n请输出 JSON。`;
}

/** 组装写回主模型的最终文本（清洗文本 + 已定裁决，主模型必须遵守）。 */
export interface ComposeCleansedInputParams {
  cleansedText: string;
  actionDescription: string;
  difficultyLabel: string;
  targetDC: number;
  finalRoll: number;
  success: boolean;
  delta: number;
  critType: 'none' | 'nat20' | 'nat1';
  /** 历史总结（与召回同链注入；可选，缺省不显示）。 */
  summaryContext?: string[];
}

export function composeCleansedUserInput(params: ComposeCleansedInputParams): string {
  const {
    cleansedText,
    actionDescription,
    difficultyLabel,
    targetDC,
    finalRoll,
    success,
    delta,
    critType,
    summaryContext,
  } = params;
  const critWord =
    critType === 'nat20' ? '（自然20 大成功）' : critType === 'nat1' ? '（自然1 大失败）' : '';
  const summaryBlock =
    summaryContext && summaryContext.length > 0
      ? ['', '【历史总结（供参考，不得改写本轮结局）】', ...summaryContext.map((s, i) => `- [${i + 1}] ${s}`)]
      : [];
  return [
    cleansedText,
    '',
    '【已完成的裁定（必须遵守，不得改写结局）】',
    `行动：${actionDescription}`,
    `裁决：${difficultyLabel}档 · 掷 ${finalRoll}${critWord} vs DC ${targetDC} → ${success ? '成功' : '失败'} · 程度 ${delta}`,
    ...summaryBlock,
  ].join('\n');
}
