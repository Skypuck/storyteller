/**
 * 双写提取提示词 — src/prompts/dual-write.ts
 * 回合结束：把（用户原话 + AI 回复 + 本轮总结）提炼为结构化增量，
 * 下一批由 bridge 调轻量模型输出严格 JSON，再经 RoundWriteSchema 校验入库。
 * 本文件只放提示词（AGENTS.md 红线 4：提示词集中 prompts/）。
 */

/** 双写提取系统说明（短输出、严格 JSON、可 Zod 校验）。 */
export const DUAL_WRITE_SYSTEM_PROMPT = [
  '你是叙事存档员。把本轮对话提炼成只记“状态与事实”的结构化增量。',
  '只输出一个 JSON 对象，不要解释、不要代码块。形状：',
  '{',
  '  "world": {"date":"", "period":"", "region":"", "scene":"", "alertState":""}（本轮有变化才填，否则空字符串）,',
  '  "characters": [{"name":"", "statusTags":[], "location":"", "keyExperience":""}]（只填本轮出场/有变化的）,',
  '  "resources": [{"name":"", "quantity":0, "kind":"consumable", "owner":"protagonist"}]（只填本轮增减的）,',
  '  "tracker": {"questName":"", "roundSummary":"", "entities":[]}（本轮事实摘要，100字内）,',
  '  "wiki": {"heading":"", "facts":""}（对应小记，200字内事实）',
  '}',
  '铁律：只记事实，不写长故事；不确定的字段填空字符串或空数组，不要编造。',
].join('\n');

/** 组装双写提取的用户消息（ over-long 输入截断，防超长）。 */
export function buildDualWriteUserPrompt(round: number, userText: string, aiText: string, summaryText: string): string {
  const cut = (s: string, n: number): string => (s.length > n ? s.slice(0, n) + '…' : s);
  return [
    `第${round}轮：`,
    `用户原话：\n"""\n${cut(userText, 800)}\n"""`,
    `AI 回复：\n"""\n${cut(aiText, 800)}\n"""`,
    `本轮总结：\n"""\n${cut(summaryText, 800)}\n"""`,
    '请输出 JSON。',
  ].join('\n');
}
