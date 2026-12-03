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
  'preprocess',        // 初步处理（独立会话清洗）
  'call_tool',         // 调用系统工具链（掷骰）
  'assemble',          // 组装结构化请求
  'return',            // 返回清洗结果（写回主模型输入）
]);
export type CleansingStepType = z.infer<typeof CleansingStepTypeSchema>;

/**
 * 清洗判定契约（owner 拍板 ②）：清洗会话输出必须能直接喂给 D20 掷骰器。
 * 独立会话产出结构化判定字段 + 清洗后文本；解析失败则整体回退（放行原输入）。
 */
export const CleansedJudgmentSchema = z.object({
  /** 目标难度 DC（1-20）。 */
  targetDC: z.number().int().min(1).max(20),
  /** 难度档位（由全局设置注入，会话不产出；供下游/UI 读取）。 */
  difficulty: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  /** 优劣势状态。 */
  advantageState: z.enum(['normal', 'advantage', 'disadvantage']),
  /** 强制成败信号。 */
  forcedOutcome: z.enum(['none', 'auto_success', 'auto_fail']),
  /** 表述类型：确定性（视作大成功）vs 非确定性（走掷骰）。 */
  expressionType: z.enum(['deterministic', 'uncertain']),
  /** 行为描述（给主模型与面板看的一句话）。 */
  actionDescription: z.string().min(1),
  /** 清洗后的用户输入文本（交给主模型）。 */
  cleansedText: z.string().min(1),
});
export type CleansedJudgment = z.infer<typeof CleansedJudgmentSchema>;

/** 清洗会话 LLM 实际输出契约（不含 difficulty：该字段由全局设置注入）。 */
export const CleansedJudgmentFromLlmSchema = CleansedJudgmentSchema.omit({ difficulty: true });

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
  /** 清洗会话产出的结构化判定（解析失败时为 null，表示放行原输入）。 */
  judgment: CleansedJudgmentSchema.nullable(),
  finalRequest: DiceRequestSchema,
  diceResult: DiceResultSchema,
  /** 写回主模型的最终文本（含清洗文本 + 判定结果）。 */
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
