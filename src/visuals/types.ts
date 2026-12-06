import { z } from 'zod';
import { DifficultyLevelSchema } from '../kernel/types';

/**
 * ============================================================================
 * 可视化 UI 契约（Visualization Contracts）— src/visuals/types.ts
 * ----------------------------------------------------------------------------
 * 本文件承载「可插拔条目结构」与「双面板（浮层 + 内嵌面板）」的契约。
 * 设计目标（owner 硬要求 ④）：面板 = 有序 VisualEntry[]，新增展示项只需 push
 * 新条目，不改面板骨架；渲染器按 kind 分发，未知 kind 落入通用文本渲染。
 * 清洗会话契约见 src/pipeline/types.ts，桥接装配契约见 src/bridge/types.ts。
 * ============================================================================
 */

/** 可视化条目种类：当前支持项 + 扩展位（后续可加 event/state 等）。 */
export const VisualEntryKindSchema = z.enum([
  'raw_input',        // 原始输入（常显）
  'cleansed_input',   // 清洗后输入（可展开）
  'dice_result',      // D20 结果
  'injected_prompt',  // 注入片段（可展开）
  'difficulty',       // 难度设置入口（浮层）
  'status',           // 状态条目（浮层进行中）
  'text',             // 通用文本条目
]);
export type VisualEntryKind = z.infer<typeof VisualEntryKindSchema>;

/** 可插拔条目：id / kind / label / value / collapsible / meta 扩展位。 */
export const VisualEntrySchema = z.object({
  id: z.string(),
  kind: VisualEntryKindSchema,
  label: z.string(),
  value: z.unknown(),           // 渲染内容（展示用，经上游 Zod 校验）
  collapsible: z.boolean(),
  meta: z.record(z.string(), z.unknown()).optional(),  // 扩展位
});
export type VisualEntry = z.infer<typeof VisualEntrySchema>;

/** 楼层内嵌面板状态 = 有序条目列表。 */
export const PanelStateSchema = z.object({
  entries: z.array(VisualEntrySchema),
});
export type PanelState = z.infer<typeof PanelStateSchema>;

/** 自检面板数据（肉眼诊断，owner 不看控制台；docs/09 §5.3 精简版）。 */
export interface SelfCheckState {
  /** 助手是否可用（恒 true，保留字段以兼容既有引用）。 */
  tavernHelper: boolean;
  /** 事件源 + 已挂事件（如「已挂 4 个：…」或「未挂上事件…」）。 */
  eventSource: string;
  /** 已注册事件 + 触发次数。 */
  events: Array<{ event: string; count: number }>;
  /** 最近一次事件 payload 摘要。 */
  lastPayload: string;
  /** 状态机：待清洗 / 已触发 / 已改写 / 失败。 */
  stateMachine: string;
  /** 清洗子会话 generateRaw 来源（TavernHelper 成员 / 全局 / 缺失）。 */
  generateRawSource?: 'tavernHelper' | 'global' | 'missing';
  /** 最近一次清洗实际读到的用户输入（取证：一眼看到拿到了什么）。 */
  lastReadInput?: string;
  /** 最近一次读入来源标注（「MESSAGE_SENT 锚点 #id」/「最新用户楼」/「未取到」）。 */
  lastReadSource?: string;
  /** 最近一次写回状态（「命中 #id」/「未定位到写回目标，已直通」）。 */
  lastWriteBack?: string;
  /** 总结状态行（已注入多少字/跳过原因，为空=尚无）。 */
  lastSummary?: string;
}

/** 浮层状态：可见性 / 进行中状态 / 条目列表 / 难度配置 / 注入状态 / 自检。 */
export const OverlayStateSchema = z.object({
  visible: z.boolean(),
  status: z.enum(['idle', 'cleansing', 'done', 'error']),
  currentStepLabel: z.string().nullable(),
  entries: z.array(VisualEntrySchema),
  difficulty: DifficultyLevelSchema,
  targetDC: z.number().int().min(1).max(20),
  inject: z.object({
    ok: z.boolean().nullable(),
    chars: z.number().int().nonnegative(),
    rollLabel: z.string(),
  }).optional(),
  selfCheck: z.object({
    tavernHelper: z.boolean(),
    events: z.array(z.object({ event: z.string(), count: z.number().int().nonnegative() })),
    lastPayload: z.string(),
    stateMachine: z.string(),
  }).optional(),
});
export type OverlayState = z.infer<typeof OverlayStateSchema>;

/** 渲染器契约：输入状态，输出 void（DOM 操作由实现负责）。 */
export type PanelRenderer = (state: PanelState) => void;
export type OverlayRenderer = (state: OverlayState) => void;

/** 浮层难度设置变更回调（桥接层处理，更新下次清洗的难度/DC）。 */
export type DifficultyChangeHandler = (difficulty: 0 | 1 | 2, targetDC?: number) => void;
