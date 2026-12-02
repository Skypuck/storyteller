import { z } from 'zod';
import {
  DiceRequestSchema,
  DiceResultSchema,
} from '../kernel/types';

/**
 * ============================================================================
 * 清洗会话契约（Cleansing Session Contracts）— src/pipeline/types.ts
 * ----------------------------------------------------------------------------
 * 清洗会话是「原输入 → 会话读取说明 → 初步处理 → 调用系统工具链 → 返回清洗
 * 结果」的可观察封装。本文件只承载清洗会话自己的契约；可视化 UI 契约见
 * src/visuals/types.ts，桥接装配契约见 src/bridge/types.ts。
 * 所有中间产物经 Zod 校验后进入 trace，保证 UI 展示的永远是合法数据。
 * ============================================================================
 */

/** 清洗步骤类型：对应 owner 描述的清洗链路五段。 */
export const CleansingStepTypeSchema = z.enum([
  'read_instructions', // 会话读取说明
  'preprocess',        // 初步处理（难度提取）
  'call_tool',         // 调用系统工具链（掷骰）
  'assemble',          // 组装结构化请求
  'return',            // 返回清洗结果（注入片段）
]);
export type CleansingStepType = z.infer<typeof CleansingStepTypeSchema>;

/** 单步清洗记录：输入 + 输出都保留，供 UI 展示中间产物。 */
export const CleansingStepSchema = z.object({
  stepType: CleansingStepTypeSchema,
  label: z.string(),
  input: z.unknown(),
  output: z.unknown(),
});
export type CleansingStep = z.infer<typeof CleansingStepSchema>;

/** 完整清洗轨迹：一次用户输入 → 全链路中间产物 + 最终结构化结果。 */
export const CleansingTraceSchema = z.object({
  rawInput: z.string(),
  steps: z.array(CleansingStepSchema),
  finalRequest: DiceRequestSchema,
  diceResult: DiceResultSchema,
  promptFragment: z.string(),
});
export type CleansingTrace = z.infer<typeof CleansingTraceSchema>;

/** 清洗会话运行状态（供浮层「进行中」展示）。 */
export const CleansingSessionStatusSchema = z.enum(['idle', 'cleansing', 'done', 'error']);
export type CleansingSessionStatus = z.infer<typeof CleansingSessionStatusSchema>;

export const CleansingSessionStateSchema = z.object({
  status: CleansingSessionStatusSchema,
  currentStepLabel: z.string().nullable(),
  trace: CleansingTraceSchema.nullable(),
  error: z.string().nullable(),
});
export type CleansingSessionState = z.infer<typeof CleansingSessionStateSchema>;

/** 会话空态（未运行任何清洗）。 */
export const IDLE_CLEANSING_SESSION: CleansingSessionState = Object.freeze({
  status: 'idle',
  currentStepLabel: null,
  trace: null,
  error: null,
});

/** 会话出错兜底态（外部不可信 → 必须有默认降级）。 */
export function errorCleansingSession(message: string): CleansingSessionState {
  return CleansingSessionStateSchema.parse({
    status: 'error',
    currentStepLabel: null,
    trace: null,
    error: message,
  });
}

/** 会话状态订阅回调（驱动 UI 更新）。 */
export type CleansingSessionObserver = (state: CleansingSessionState) => void;

/**
 * 清洗会话接口：每次 start 都会完整走一遍「读说明 → 初步处理 → 工具链 →
 * 组装 → 返回」，并以 trace 形式暴露每一步中间产物。
 */
export interface ICleansingSession {
  /** 启动一次清洗。rawInput 为用户原始输入。 */
  start(rawInput: string): void;
  /** 订阅状态变化（每次步骤推进都会通知）。 */
  subscribe(observer: CleansingSessionObserver): () => void;
  /** 当前状态（只读）。 */
  getState(): Readonly<CleansingSessionState>;
}
