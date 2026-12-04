/**
 * ============================================================================
 * P3 判定解析 — src/pipeline/parse/index.ts
 * ----------------------------------------------------------------------------
 * 拆分方案（docs/11 §二 P3）：LLM 原始文本 → CleansedJudgment（Zod 校验）。
 *
 * **纯函数、零依赖**（docs/11 §四）：本文件不得 import 任何 DOM / window /
 * TavernHelper / eventSource / SillyTavern；只依赖 zod + 本仓库类型。
 * 可被 vitest 直接测，无宿主依赖。
 *
 * 契约（docs/11 §三）：
 *   输入：{ rawText: string; difficulty }
 *   输出：CleansedJudgment（合法）
 *   降级：解析失败 → 抛 ParseError（Orchestrator 捕获后直通原输入，绝不猜）。
 * ============================================================================
 */

import { CleansedJudgment, CleansedJudgmentFromLlmSchema, CleansedJudgmentSchema } from '../types';
import { DifficultyLevel } from '../../kernel/types';

/** 解析失败（带可读原因，供自检区显示）。 */
export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParseError';
  }
}

/** 从 LLM 原始输出中提取 JSON（容忍 ```json 代码块与前后杂字）。 */
export function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  // 去掉 ```json ... ``` 围栏
  const fenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const attempt = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };
  const direct = attempt(fenced);
  if (direct !== undefined) return direct;
  // 退化：截取第一个 { 到最后一个 }
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return attempt(fenced.slice(start, end + 1));
  }
  return undefined;
}

/**
 * 解析 LLM 输出为 CleansedJudgment。
 * @param rawText LLM 原始文本
 * @param difficulty 全局难度档（LLM 只产出判定信息，difficulty 由全局设置注入）
 * @throws ParseError 非法 JSON 或 Zod 校验不通过
 */
export function parseJudgment(rawText: string, difficulty: DifficultyLevel): CleansedJudgment {
  const parsed = extractJsonObject(rawText);
  if (parsed === undefined) {
    throw new ParseError('清洗会话输出不是合法 JSON。');
  }
  let fromLlm;
  try {
    fromLlm = CleansedJudgmentFromLlmSchema.parse(parsed);
  } catch (err) {
    throw new ParseError(`清洗判定字段非法：${err instanceof Error ? err.message : String(err)}`);
  }
  // difficulty 来自全局设置，不采信 LLM（防止模型自行改档位）。
  return CleansedJudgmentSchema.parse({ ...fromLlm, difficulty });
}
