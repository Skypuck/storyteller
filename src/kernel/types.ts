import { z } from 'zod';

/**
 * ============================================================================
 * 微内核契约（Kernel Contracts）— src/kernel/types.ts
 * ----------------------------------------------------------------------------
 * 本文件只承载「微内核底座 + 跨模块共享」的契约：难度等级、D20 掷骰数据、
 * 世界状态、快照、引擎上下文、插件生命周期钩子。
 * 插件专属契约（如难度提取器）见 src/plugins/d20-adjudicator/types.ts；
 * 适配层契约（桥接配置、状态栏状态）见 src/bridge/types.ts。
 * 所有跨模块边界数据一律经 Zod 校验，类型由 Schema 推断（z.infer），全程无 any。
 * ============================================================================
 */

/* ----------------------------------------------------------------------------
 * ① 难度等级（三档权限矩阵）：0-休闲 / 1-标准 / 2-铁人
 * -------------------------------------------------------------------------- */
export const DifficultyLevelSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type DifficultyLevel = z.infer<typeof DifficultyLevelSchema>;

export const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  0: '休闲',
  1: '标准',
  2: '铁人',
};

/* ----------------------------------------------------------------------------
 * ② D20 掷骰契约
 * -------------------------------------------------------------------------- */
export const AdvantageStateSchema = z.enum(['normal', 'advantage', 'disadvantage']);
export type AdvantageState = z.infer<typeof AdvantageStateSchema>;

export const ForcedOutcomeSchema = z.enum(['none', 'auto_success', 'auto_fail']);
export type ForcedOutcome = z.infer<typeof ForcedOutcomeSchema>;

/** 表述类型：确定性表达（默认视作大成功） vs 非确定性表达（走掷骰）。 */
export const ExpressionTypeSchema = z.enum(['deterministic', 'uncertain']);
export type ExpressionType = z.infer<typeof ExpressionTypeSchema>;

export const CritTypeSchema = z.enum(['none', 'nat20', 'nat1']);
export type CritType = z.infer<typeof CritTypeSchema>;

/** 掷骰请求：契约在规格书 02 模块 B 基础上扩展了 expressionType（见 DECISIONS.md）。 */
export const DiceRequestSchema = z.object({
  difficulty: DifficultyLevelSchema,
  targetDC: z.number().int().min(1).max(20),
  advantageState: AdvantageStateSchema,
  forcedOutcome: ForcedOutcomeSchema,
  expressionType: ExpressionTypeSchema,
});
export type DiceRequest = z.infer<typeof DiceRequestSchema>;

/** 掷骰结果：success / delta(0-20 量级) / finalRoll / critType。 */
export const DiceResultSchema = z.object({
  success: z.boolean(),
  delta: z.number().int().min(0).max(20),
  finalRoll: z.number().int().min(1).max(20),
  critType: CritTypeSchema,
});
export type DiceResult = z.infer<typeof DiceResultSchema>;

/* ----------------------------------------------------------------------------
 * ③ 世界状态（默认全局基础层，规格书 02 模块 A）
 * -------------------------------------------------------------------------- */
export const PacingLockStateSchema = z.object({
  active: z.boolean(),
  sceneTag: z.string().nullable(),
  lockRounds: z.number().int().min(0),
  maxRounds: z.number().int().positive().nullable(),
});
export type PacingLockState = z.infer<typeof PacingLockStateSchema>;

export const WorldInfoSchema = z.object({
  currentTime: z.string(),
  calendar: z.string(),
  location: z.string(),
  environmentTags: z.array(z.string()),
  pacingLock: PacingLockStateSchema,
});
export type WorldInfo = z.infer<typeof WorldInfoSchema>;

export const CharacterProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  appearance: z.string(),
  background: z.string(),
  traits: z.array(z.string()),
  /** 动态状态：关系、心情、伤势等，未来由玩法插件扩展为多维数据。 */
  dynamicState: z.record(z.string(), z.string()),
});
export type CharacterProfile = z.infer<typeof CharacterProfileSchema>;

export const InventoryItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.number().int().nonnegative(),
});
export type InventoryItem = z.infer<typeof InventoryItemSchema>;

export const SkillEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  level: z.number().int().min(1).max(20),
});
export type SkillEntry = z.infer<typeof SkillEntrySchema>;

export const ResourceInventorySchema = z.object({
  items: z.array(InventoryItemSchema),
  currency: z.number().int().nonnegative(),
  skills: z.array(SkillEntrySchema),
});
export type ResourceInventory = z.infer<typeof ResourceInventorySchema>;

export const WikiEntrySchema = z.object({
  id: z.string(),
  summary: z.string(),
  recordedAt: z.string(),
});
export type WikiEntry = z.infer<typeof WikiEntrySchema>;

export const StoryTrackerSchema = z.object({
  activeQuest: z.string().nullable(),
  wikiEntries: z.array(WikiEntrySchema),
  dialogueLog: z.array(z.string()),
});
export type StoryTracker = z.infer<typeof StoryTrackerSchema>;

export const WorldStateSchema = z.object({
  world_info: WorldInfoSchema,
  character_profiles: z.record(z.string(), CharacterProfileSchema),
  resource_inventory: ResourceInventorySchema,
  story_tracker: StoryTrackerSchema,
});
export type WorldState = z.infer<typeof WorldStateSchema>;

/** 故事事件（节奏/叙事者模块使用；MVP 阶段仅占位）。 */
export const StoryEventSchema = z.object({
  id: z.string(),
  kind: z.enum(['boon', 'opportunity', 'fate', 'scene']),
  title: z.string(),
  payload: z.record(z.string(), z.unknown()),
});
export type StoryEvent = z.infer<typeof StoryEventSchema>;

/* ----------------------------------------------------------------------------
 * ④ 快照与引擎上下文
 * -------------------------------------------------------------------------- */
export const SnapshotEntrySchema = z.object({
  turnId: z.string(),
  worldState: WorldStateSchema,
  eventPool: z.array(StoryEventSchema),
  cursor: z.number().int().nonnegative(),
});
export type SnapshotEntry = z.infer<typeof SnapshotEntrySchema>;

export const EngineContextSchema = z.object({
  turnId: z.string(),
  difficulty: DifficultyLevelSchema,
  worldState: WorldStateSchema,
  eventPool: z.array(StoryEventSchema),
  snapshotStack: z.array(SnapshotEntrySchema),
  /** 记忆游标（长期记忆模块使用；MVP 阶段固定为 0）。 */
  cursor: z.number().int().nonnegative(),
});
export type EngineContext = z.infer<typeof EngineContextSchema>;

/** 单轮执行输入/输出（MVP 管线：快照 → 掷骰 → 提示词注入）。 */
export const TurnInputSchema = z.object({
  rawInput: z.string(),
  diceRequest: DiceRequestSchema,
});
export type TurnInput = z.infer<typeof TurnInputSchema>;

export interface TurnResult {
  turnId: string;
  diceResult: DiceResult | null;
  promptFragment: string;
}

/* ----------------------------------------------------------------------------
 * ⑤ 插件生命周期契约
 * -------------------------------------------------------------------------- */
export type HookName =
  | 'on_pre_turn_snapshot'
  | 'on_user_input'
  | 'on_state_validate'
  | 'on_dice_roll'
  | 'on_pacing_check'
  | 'on_storyteller_tick'
  | 'on_prompt_build'
  | 'on_assistant_output';

/** 未来钩子的输入提取契约（轻量 LLM 提取，里程碑 2 接入）。 */
export const UserInputExtractionSchema = z.object({
  expressionType: ExpressionTypeSchema,
  targetDC: z.number().int().min(1).max(20),
  advantageState: AdvantageStateSchema,
  forcedOutcome: ForcedOutcomeSchema,
  proposedMutations: z.array(z.object({ path: z.string().min(1), value: z.unknown() })),
});
export type UserInputExtraction = z.infer<typeof UserInputExtractionSchema>;

export const StateMutationProposalSchema = z.object({
  path: z.string().min(1),
  value: z.unknown(),
});
export type StateMutationProposal = z.infer<typeof StateMutationProposalSchema>;

export const PacingCheckInputSchema = z.object({
  worldState: WorldStateSchema,
  eventPool: z.array(StoryEventSchema),
  lockRounds: z.number().int().nonnegative(),
});
export type PacingCheckInput = z.infer<typeof PacingCheckInputSchema>;

export const PacingCheckResultSchema = z.object({
  lockActive: z.boolean(),
  eventsGranted: z.array(StoryEventSchema),
});
export type PacingCheckResult = z.infer<typeof PacingCheckResultSchema>;

export const PromptBuildInputSchema = z.object({
  rawInput: z.string(),
  diceRequest: DiceRequestSchema.nullable(),
  diceResult: DiceResultSchema.nullable(),
  worldState: WorldStateSchema,
});
export type PromptBuildInput = z.infer<typeof PromptBuildInputSchema>;

export const AssistantOutputSchema = z.object({
  message: z.string(),
  markers: z.array(z.string()),
});
export type AssistantOutput = z.infer<typeof AssistantOutputSchema>;

/** 每个钩子的「载荷类型」与「结果类型」契约映射。 */
export interface HookContracts {
  on_pre_turn_snapshot: { payload: { turnId: string }; result: void };
  on_user_input: { payload: { rawInput: string }; result: UserInputExtraction };
  on_state_validate: { payload: StateMutationProposal[]; result: StateMutationProposal[] };
  on_dice_roll: { payload: DiceRequest; result: DiceResult };
  on_pacing_check: { payload: PacingCheckInput; result: PacingCheckResult };
  on_storyteller_tick: { payload: { context: EngineContext }; result: StoryEvent[] };
  on_prompt_build: { payload: PromptBuildInput; result: string };
  on_assistant_output: { payload: AssistantOutput; result: void };
}

export type HookFn<K extends HookName> = (
  context: EngineContext,
  payload: HookContracts[K]['payload'],
) => HookContracts[K]['result'] | Promise<HookContracts[K]['result']>;

/** 插件注册元数据（id/version 必须经 Zod 校验）。 */
export const PluginMetaSchema = z.object({
  id: z.string().min(1),
  version: z.string().min(1),
});
export type PluginMeta = z.infer<typeof PluginMetaSchema>;

/** 标准插件接口：只允许通过生命周期钩子与内核交互。 */
export interface IPlugin {
  id: string;
  version: string;
  hooks: { [K in HookName]?: HookFn<K> };
}

/** 各钩子「结果」的 Zod 校验 Schema（内核在调度后统一校验插件输出）。 */
export const HOOK_RESULT_SCHEMAS: Record<HookName, z.ZodType<unknown>> = {
  on_pre_turn_snapshot: z.void(),
  on_user_input: UserInputExtractionSchema,
  on_state_validate: z.array(StateMutationProposalSchema),
  on_dice_roll: DiceResultSchema,
  on_pacing_check: PacingCheckResultSchema,
  on_storyteller_tick: z.array(StoryEventSchema),
  on_prompt_build: z.string(),
  on_assistant_output: z.void(),
};

/* ----------------------------------------------------------------------------
 * 默认值工厂（Zod 校验后产出，杜绝手工构造非法状态）
 * -------------------------------------------------------------------------- */
export function defaultPacingLockState(): PacingLockState {
  return PacingLockStateSchema.parse({ active: false, sceneTag: null, lockRounds: 0, maxRounds: null });
}

export function defaultWorldInfo(): WorldInfo {
  return WorldInfoSchema.parse({
    currentTime: '未知',
    calendar: '标准历',
    location: '未知地点',
    environmentTags: [],
    pacingLock: defaultPacingLockState(),
  });
}

export function defaultWorldState(): WorldState {
  return WorldStateSchema.parse({
    world_info: defaultWorldInfo(),
    character_profiles: {},
    resource_inventory: { items: [], currency: 0, skills: [] },
    story_tracker: { activeQuest: null, wikiEntries: [], dialogueLog: [] },
  });
}

export function defaultEngineContext(difficulty: DifficultyLevel = 1): EngineContext {
  return EngineContextSchema.parse({
    turnId: '',
    difficulty,
    worldState: defaultWorldState(),
    eventPool: [],
    snapshotStack: [],
    cursor: 0,
  });
}
