/**
 * Summary prompts (M2-T2 rework) - src/prompts/summary.ts
 * Round-end one-shot compression session prompts. All prompts live here (redline 4).
 */
export const SUMMARY_COMPRESS_SYSTEM = '你是叙事游戏的过往要点压缩器。把本轮对话压缩成一句事实摘要（只记状态与事实，不写故事，不超过100字）。只输出摘要正文，不要解释。';
export function buildSummaryCompressPrompt(rawInput: string, aiText: string): string {
  return '用户原话：\n"""\n' + rawInput + '\n"""\nAI回复：\n"""\n' + aiText + '\n"""\n\n请输出一句事实摘要。';
}
