/**
 * ============================================================================
 * 内核门面 — src/kernel/index.ts
 * ----------------------------------------------------------------------------
 * owner 定义：「内核 = 小会话通过推理和工具链调用，修剪并回复有效的提示词。」
 *
 * **唯一入口** `refinePrompt()`；本目录不 import bridge / DOM / 酒馆 API
 * （纯净性可 grep 验证：`grep -r "TavernHelper\|window\.\|document\." src/kernel/` 应无业务命中）。
 *
 * 目录构成：
 *   refine-prompt.ts     内核唯一入口（五步串联）
 *   generate-capable.ts  最小宿主能力接口（generateRaw 注入）
 *   types.ts             核心契约（DiceRequest/DiceResult/DifficultyLevel 等，仍被多处使用）
 * ============================================================================
 */

export { refinePrompt, RefineError } from './refine-prompt';
export type { KernelDeps, RefineParams, RefinedPrompt } from './refine-prompt';

export { resolveGenerateRawFn } from './generate-capable';
export type { GenerateRawCapable, GenerateRawConfigLike, GenerateRawSource, GlobalFnGetter } from './generate-capable';

// 核心契约（D20 / 解析 / 可视化 / 清洗链共用，保留）
export * from './types';
