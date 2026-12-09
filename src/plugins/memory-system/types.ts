import { z } from 'zod';

/**
 * ============================================================================
 * 双轨记忆契约 T1 — src/plugins/memory-system/types.ts
 * ----------------------------------------------------------------------------
 * 里程碑 2 第 0 步：只立规矩，不写功能（无 Dexie、无检索、无桥接）。
 * 以目的文件 gemini-code-1796374419742 为准，docs/15 第 0 步四表口径：
 *   world_info（客观环境）/ character_profiles（场上谁）/
 *   resource_inventory（手里有什么）/ story_tracker（做到哪一步）
 *   + 故事小记 WikiEntry（时间/地点/人物/已发生事实）。
 * 边界（owner 原话）：只记"状态与事实"，不记"长篇故事"（事实类文本限 500 字）；
 * 字段精简、可判定，优先留高频被检定/被检索/被修改的字段。
 * 变量名以本地实现为准；跨模块边界数据一律经 Zod 校验，类型由 Schema 推断。
 * 本文件纯逻辑：禁 window/document/酒馆 API（红线）。
 * ============================================================================
 */

/** 字段权限：白名单可写 / 黑名单拒绝 / 仅系统写。 */
export const FieldPermissionSchema = z.enum(['whitelist', 'blacklist', 'system_only']);
export type FieldPermission = z.infer<typeof FieldPermissionSchema>;

/** 表名（四层基础表，动态类目后续里程碑再加）。 */
export const MemoryTableNameSchema = z.enum([
  'world_info',
  'character_profiles',
  'resource_inventory',
  'story_tracker',
]);
export type MemoryTableName = z.infer<typeof MemoryTableNameSchema>;

/** 联动索引：表格行 <-> Wiki 标题名（双向关联，避免两边各说各话）。 */
export const WikiRefSchema = z.string().min(1).max(120);
export type WikiRef = z.infer<typeof WikiRefSchema>;

/** 通用行尾：关联索引 + 最后更新轮次（供索引维度：最后更新轮次）。 */
const RowTailSchema = z.object({
  /** 对应 Wiki 标题名（story_tracker 必填定位，其余表有则填）。 */
  wikiRef: WikiRefSchema,
  /** 最后更新轮次（>=1，供回滚与召回排序）。 */
  updatedRound: z.number().int().min(1),
  /** 字段级权限表（可选；键为字段名，值为权限；未知值拒绝）。 */
  permissions: z.record(z.string(), FieldPermissionSchema).optional(),
});

/** 世界现状（现在处在什么样的客观环境里）。 */
export const WorldInfoRowSchema = z.object({
  id: z.string().min(1).max(80),
  /** 第几轮（>=1）。 */
  round: z.number().int().min(1),
  /** 日期（如“三月初五”，缺失即拒绝）。 */
  date: z.string().min(1).max(64),
  /** 时段（如“黄昏”，缺失即拒绝）。 */
  period: z.string().min(1).max(32),
  /** 昼夜或季节标签。 */
  dayNight: z.string().min(1).max(32),
  /** 大区（如“青州城外”）。 */
  region: z.string().min(1).max(64),
  /** 具体场景（如“破庙”）。 */
  scene: z.string().min(1).max(64),
  /** 可交互区域/地形标签。 */
  areas: z.array(z.string().min(1).max(64)).max(20),
  /** 天气/警戒/治安（一句话状态）。 */
  alertState: z.string().min(1).max(128),
  /** 是否处于场景锁定。 */
  sceneLock: z.boolean(),
  /** 锁定标签（锁定时必填，见细化校验）。 */
  lockTag: z.string().max(64).optional(),
  /** 已锁轮次（>=0）。 */
  lockedRounds: z.number().int().min(0).max(999).optional(),
});
export type WorldInfoRow = z.infer<typeof WorldInfoRowSchema>;
export const WorldInfoRecordSchema = WorldInfoRowSchema.and(RowTailSchema).superRefine((v, ctx) => {
  if (v.sceneLock && (v.lockTag === undefined || v.lockTag.length === 0)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'sceneLock=true 时 lockTag 必填', path: ['lockTag'] });
  }
});
export type WorldInfoRecord = z.infer<typeof WorldInfoRecordSchema>;

/** 人物档案（场上有谁、什么状态、彼此关系）。 */
export const CharacterProfileRowSchema = z.object({
  id: z.string().min(1).max(80),
  /** 姓名/标识（缺失即拒绝）。 */
  name: z.string().min(1).max(64),
  /** 身份职业标签（如“镖师/郎中”，至少 1 个）。 */
  roleTags: z.array(z.string().min(1).max(32)).min(1).max(10),
  /** 外貌定位（一句话）。 */
  appearance: z.string().min(1).max(128),
  /** 即时状态标签（健康/受伤/疲惫/被困…，至少 1 个）。 */
  statusTags: z.array(z.string().min(1).max(32)).min(1).max(10),
  /** 所在位置。 */
  location: z.string().min(1).max(64),
  /** 对主角或关键势力的态度/好感倾向。 */
  attitude: z.string().min(1).max(128),
  /** 恩怨或信任标签。 */
  trustTags: z.array(z.string().min(1).max(32)).max(10),
  /** 重要经历摘要（只记事实，<=200 字）。 */
  keyExperience: z.string().min(1).max(200),
});
export type CharacterProfileRow = z.infer<typeof CharacterProfileRowSchema>;
export const CharacterProfileRecordSchema = CharacterProfileRowSchema.and(RowTailSchema);
export type CharacterProfileRecord = z.infer<typeof CharacterProfileRecordSchema>;

/** 物品与技能（手里有什么、剩多少、能不能用）。 */
export const ResourceKindSchema = z.enum(['equipment', 'consumable', 'key_item', 'currency', 'ability']);
export type ResourceKind = z.infer<typeof ResourceKindSchema>;
export const ResourceOwnerSchema = z.enum(['protagonist', 'companion', 'stronghold', 'container', 'other']);
export type ResourceOwner = z.infer<typeof ResourceOwnerSchema>;

export const ResourceInventoryRowSchema = z.object({
  id: z.string().min(1).max(80),
  /** 名称（缺失即拒绝）。 */
  name: z.string().min(1).max(64),
  /** 数量（>=0）。 */
  quantity: z.number().int().min(0).max(99999),
  /** 类型：装备/消耗品/关键道具/货币/能力。 */
  kind: ResourceKindSchema,
  /** 耐久或特殊状态（一句话，可空字符串）。 */
  condition: z.string().max(128),
  /** 归属与位置。 */
  owner: ResourceOwnerSchema,
  /** 能力/特质剩余冷却回合数（>=0）。 */
  cooldownRounds: z.number().int().min(0).max(999),
});
export type ResourceInventoryRow = z.infer<typeof ResourceInventoryRowSchema>;
export const ResourceInventoryRecordSchema = ResourceInventoryRowSchema.and(RowTailSchema);
export type ResourceInventoryRecord = z.infer<typeof ResourceInventoryRecordSchema>;

/** 进度追踪（做到哪一步、上一轮发生了什么、去哪找详细经过）。 */
export const QuestTypeSchema = z.enum(['main', 'side']);
export type QuestType = z.infer<typeof QuestTypeSchema>;
export const QuestStageSchema = z.enum(['active', 'completed', 'failed']);
export type QuestStage = z.infer<typeof QuestStageSchema>;

export const StoryTrackerRowSchema = z.object({
  id: z.string().min(1).max(80),
  /** 任务名（主线/支线名，缺失即拒绝）。 */
  questName: z.string().min(1).max(64),
  questType: QuestTypeSchema,
  stage: QuestStageSchema,
  /** 关键目标或条件（一句话）。 */
  goals: z.string().min(1).max(200),
  /** 本轮清洗后的简短事实摘要（只记事实，<=300 字）。 */
  roundSummary: z.string().min(1).max(300),
  /** 涉及实体清单（至少 1 个，供召回）。 */
  entities: z.array(z.string().min(1).max(64)).min(1).max(20),
  /** 里程碑标记（关键转折/新玩法解锁条件，可空）。 */
  milestone: z.string().max(128),
});
export type StoryTrackerRow = z.infer<typeof StoryTrackerRowSchema>;
export const StoryTrackerRecordSchema = StoryTrackerRowSchema.and(RowTailSchema);
export type StoryTrackerRecord = z.infer<typeof StoryTrackerRecordSchema>;

/** 故事小记（Wiki 正文条目：时间/地点/人物/发生了什么，只记事实）。 */
export const WikiEntrySchema = z.object({
  /** 对应 Wiki 标题名（与表格行 wikiRef 对得上）。 */
  heading: WikiRefSchema,
  time: z.string().min(1).max(64),
  place: z.string().min(1).max(64),
  /** 在场/相关人物（至少 1 位）。 */
  actors: z.array(z.string().min(1).max(64)).min(1).max(20),
  /** 已发生事实（<=500 字防长篇故事）。 */
  facts: z.string().min(1).max(500),
  /** 关联实体名（供表格联动召回）。 */
  entities: z.array(z.string().min(1).max(64)).max(20),
});
export type WikiEntry = z.infer<typeof WikiEntrySchema>;

/** 四表联合（供后续联合检索器使用，本步只定形状）。 */
export const MemoryTableRowSchema = z.union([
  WorldInfoRecordSchema,
  CharacterProfileRecordSchema,
  ResourceInventoryRecordSchema,
  StoryTrackerRecordSchema,
]);
export type MemoryTableRow = z.infer<typeof MemoryTableRowSchema>;

// Recall (M2-T2): deterministic recall contract (pure data, Zod-validated).
// Dual-track recall feeds refinePrompt as optional recallContext (string[]).
// No storage / Dexie / vector here - retriever takes caller-supplied rows.
export const RecallQuerySchema = z.object({
  rawInput: z.string().min(1).max(2000),
  topN: z.number().int().min(1).max(10).default(3),
  maxChars: z.number().int().min(100).max(2000).default(800),
});
export type RecallQuery = z.infer<typeof RecallQuerySchema>;
export const RecallHitSchema = z.object({
  table: MemoryTableNameSchema,
  rowId: z.string().min(1).max(80),
  wikiRef: WikiRefSchema,
  snippet: z.string().min(1).max(500),
  score: z.number(),
});
export type RecallHit = z.infer<typeof RecallHitSchema>;
// ============================================================================
// 三合一第一批（M2）：向量端点 + 双写契约（纯数据类型，无 Dexie/网络/window）
// 依据：Investigator 网关形状（OpenAI 兼容 POST {model,input}，Bearer 可空，
// 失败回退确定性 R2）；owner 拍：超时 15s、dexie 已批、三合一一次上线。
// ============================================================================

/** 向量网关超时（单一来源，ms；owner 拍 15s） */
export const VECTOR_TIMEOUT_MS = 15000;

/** 向量端点配置（owner 可给 URL/key/模型名；全空 = 关闭向量，只走确定性） */
export const VectorEndpointSchema = z.object({
  /** 网关 URL（空 = 未配置，关闭向量） */
  url: z.string().max(500),
  /** API Key（可空；非空才发 Authorization: Bearer） */
  apiKey: z.string().max(500),
  /** 模型名（空 = 未配置） */
  model: z.string().max(120),
  /** 总开关（false = 强制只走确定性） */
  enabled: z.boolean(),
});
export type VectorEndpoint = z.infer<typeof VectorEndpointSchema>;

/** 向量请求（纯形状，对应网关 POST {model, input}） */
export const VectorRequestSchema = z.object({
  endpoint: z.string().min(1).max(500),
  model: z.string().min(1).max(120),
  input: z.array(z.string().min(1).max(2000)).min(1).max(64),
  apiKey: z.string().max(500).optional(),
});
export type VectorRequest = z.infer<typeof VectorRequestSchema>;

/** 回合双写载荷（总结 → 表格 + Wiki，按轮整体覆盖） */
export const RoundWriteSchema = z.object({
  round: z.number().int().min(1),
  rows: z.array(MemoryTableRowSchema).max(200),
  wikis: z.array(WikiEntrySchema).max(200),
  /** 被替代的上一轮（回滚/覆盖链路用） */
  supersededRound: z.number().int().min(1).optional(),
});
export type RoundWrite = z.infer<typeof RoundWriteSchema>;

/** 双写结果（bridge 落盘后回填自检用） */
export const WriteResultSchema = z.object({
  round: z.number().int().min(1),
  tableCount: z.number().int().min(0),
  wikiCount: z.number().int().min(0),
  supersededRound: z.number().int().min(1).optional(),
});
export type WriteResult = z.infer<typeof WriteResultSchema>;
