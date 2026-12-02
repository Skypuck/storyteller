import { z } from 'zod';
import { DiceResultSchema, DifficultyLevelSchema } from '../kernel/types';

/**
 * ============================================================================
 * 适配层契约（Bridge Contracts）— src/bridge/types.ts
 * ----------------------------------------------------------------------------
 * 适配层（bridge）是所有酒馆前端交互（楼层变量、HTML 状态栏、事件监听、
 * 提示词注入）的唯一收口。本文件只承载适配层自己的契约；微内核/插件契约
 * 分别见 src/kernel/types.ts 与 src/plugins/<plugin>/types.ts。
 * ============================================================================
 */

/** 桥接配置：MVP 固定难度档 + 目标 DC，后续可由难度提取器插件动态覆盖。 */
export const BridgeConfigSchema = z.object({
  difficulty: DifficultyLevelSchema,
  targetDC: z.number().int().min(1).max(20),
  /** 状态栏插入选择器（默认当前楼层末尾）。 */
  statusBarSelector: z.string().optional(),
});
export type BridgeConfig = z.infer<typeof BridgeConfigSchema>;

/** MVP 默认配置：标准档 + DC=12（owner 确认的取舍 ①）。 */
export const DEFAULT_BRIDGE_CONFIG: BridgeConfig = Object.freeze({
  difficulty: 1,
  targetDC: 12,
});

/** 楼层 HTML 状态栏渲染所需的最小状态。 */
export const StatusBarStateSchema = z.object({
  difficultyLabel: z.string(),
  targetDC: z.number().int().min(1).max(20),
  finalRoll: z.number().int().min(1).max(20).nullable(),
  success: z.boolean().nullable(),
  delta: z.number().int().min(0).max(20).nullable(),
  critType: z.enum(['none', 'nat20', 'nat1']),
  injected: z.boolean(),
});
export type StatusBarState = z.infer<typeof StatusBarStateSchema>;

/** 状态栏渲染函数的契约（实现位于 bridge，含 DOM 操作，仅限本目录）。 */
export type StatusBarRenderer = (state: StatusBarState) => void;

/* --------------------------------------------------------------------------
 * 清洗可视化 UI 装配契约（规划 v2：双面板 + 可插拔条目）
 * ------------------------------------------------------------------------ */

/** 清洗可视化装配配置：难度设置入口默认值与容器 id。 */
export const VisualizationConfigSchema = z.object({
  /** 楼层内嵌面板容器元素 id。 */
  panelContainerId: z.string(),
  /** 独立浮层容器元素 id。 */
  overlayContainerId: z.string(),
});
export type VisualizationConfig = z.infer<typeof VisualizationConfigSchema>;

/** 默认容器 id（index.html 提供）。 */
export const DEFAULT_VISUALIZATION_CONFIG: VisualizationConfig = Object.freeze({
  panelContainerId: 'storyteller-cleanse-panel',
  overlayContainerId: 'storyteller-cleanse-overlay',
});
