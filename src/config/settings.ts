/**
 * ============================================================================
 * 配置层（ConfigPort）— src/config/settings.ts
 * ----------------------------------------------------------------------------
 * owner 约束（2026-12-05）：「难度、延迟时间等内容，应保留未来在 UI 中提供手动配置的入口。」
 * 依据：docs/11 §十三（18 项参数清单 / ConfigPort 形态 / 持久化留位）。
 *
 * 四条铁律：
 *   1. **单一来源**：每个参数只在本文件声明（Zod Schema + META 表）；其它代码只 `get()` 读，
 *      **禁止散落魔数**（15000 / 12 / 档位字面量 / 前缀长度 / 截断长度）。
 *   2. **可枚举**：`describe()` 返回 key/label/type/default/min/max/options/desc，未来 UI 自动生成表单。
 *   3. **校验后写回**：`set()` 先 Zod parse 再合并，非法即拒，永远拿不到非法配置。
 *   4. **变更安全**：改参数不需要改代码；不破坏 R1（连发不串）/ R2（失败直推原输入）。
 *
 * 微内核纯净：本文件不碰 DOM / window / 酒馆 API（纯数据 + Zod）。
 * ============================================================================
 */

import { z } from 'zod';

/* ---------------------------------------------------------------------------
 * DC 合法范围（单一常量源，Zod 与 UI 共用）
 * ------------------------------------------------------------------------ */

/** DC 合法范围（单一定义源，禁止各处写 min(1).max(20)）。 */
export const DC_RANGE = Object.freeze({ min: 1, max: 20 });

/* ---------------------------------------------------------------------------
 * 参数 Schema（唯一真相源）
 * ------------------------------------------------------------------------ */

export const StorytellerConfigSchema = z.object({
  /* ---- 1-3, 4 清洗与难度 ---- */
  /** 清洗会话最大等待（ms）；超时即放行原输入（R2）。 */
  'cleanse.timeoutMs': z.number().int().min(3000).max(60000),
  /** 清洗会话是否启用（false = 完全直通，停用前置链路）。 */
  'cleanse.enabled': z.boolean(),
  /** 清洗子会话模型：**自由文本，留空 = 用当前主模型**（填了则作为自定义模型名传给 custom_api）。 */
  'cleanse.model': z.string(),
  /** 清洗会话温度（null = 跟模型默认）。 */
  'cleanse.temperature': z.number().min(0).max(2).nullable(),
  /** 清洗会话携带的历史条数（0 = 不带；'all' = 全部）。 */
  'cleanse.maxChatHistory': z.union([z.number().int().min(0).max(50), z.literal('all')]),
  /** 清洗/解析失败的降级策略（本项目固定 passthrough = 直推原输入）。 */
  'cleanse.failureStrategy': z.enum(['passthrough', 'fallback']),

  /** 当前难度档位（0 休闲 / 1 标准 / 2 铁人）。 */
  'difficulty.level': z.number().int().min(0).max(2),
  /** 各档位对应的 DC（**单一真相源**：机内一律取 dcByLevel[level]，不再有单值 targetDC）。 */
  'difficulty.dcByLevel': z.object({
    casual: z.number().int().min(DC_RANGE.min).max(DC_RANGE.max),
    standard: z.number().int().min(DC_RANGE.min).max(DC_RANGE.max),
    ironman: z.number().int().min(DC_RANGE.min).max(DC_RANGE.max),
  }),

  /* ---- 5-8 裁决规则（本轮暴露为配置，d20 逻辑仍在 d20.ts） ---- */
  /** 优/劣势默认修正规则。 */
  'd20.advantageRule': z.enum(['normal', 'advantage', 'disadvantage']),
  /** 自然 20 处理规则。 */
  'd20.nat20': z.enum(['crit_success', 'normal']),
  /** 自然 1 处理规则。 */
  'd20.nat1': z.enum(['crit_fail', 'normal']),
  /** 休闲档非确定性表达是否免疫自然 1 大失败。 */
  'd20.leisureImmuneNat1': z.boolean(),

  /* ---- 14-15 开关 ---- */
  /** 是否写回主模型（false = 只观测/只展示）。 */
  'writeBack.enabled': z.boolean(),
  /** 拦截范围：all = 全拦；nonTrivial = 只拦有难度消息。 */
  'intercept.scope': z.enum(['all', 'nonTrivial']),

  /* ---- 上下文记忆（context.*，M2 预留：总结注入 + 旧楼层隐藏） ---- */
  /** 主会话保留最近 N 轮原文（总结与隐藏的窗口）。 */
  'context.keepRounds': z.number().int().min(1).max(30),
  /** 是否隐藏过远旧楼层（默认关；只对模型隐藏，UI 仍可见）。 */
  'context.hideFarFloors': z.boolean(),

  /* ---- M2-T2 recall (deterministic first, embedding later) ---- */
  'memory.recall.enabled': z.boolean(),
  'memory.recall.topN': z.number().int().min(1).max(10),
  'memory.recall.wikiTopN': z.number().int().min(1).max(5),
  'memory.recall.maxChars': z.number().int().min(100).max(2000),
  /** embedding model entry: empty = deterministic; non-empty = passthrough for future vector sorter (no local vector lib). */
  'memory.recall.embeddingModel': z.enum(['', 'host-default', 'custom']).catch(''),
  'memory.recall.customEmbeddingModel': z.string(),

  /* ---- M2 三合一：向量网关（OpenAI 兼容 POST，Bearer 可空；全空 = 关闭向量） ---- */
  'memory.vector.enabled': z.boolean(),
  'memory.vector.url': z.string().max(500),
  'memory.vector.apiKey': z.string().max(500),
  'memory.vector.model': z.string().max(120),

  /* ---- M2-T2 rework: round-end summary session (model optional) ---- */
  'summary.enabled': z.boolean(),
  'summary.model': z.string(),

  /* ---- 16-18 自检面 ---- */
  /** 自检区是否显示。 */
  'selfCheck.show': z.boolean(),
  /** 自检区行数上限（防膨胀）。 */
  'selfCheck.lineLimit': z.number().int().min(3).max(20),
  /** 是否显示探针明细（默认关，只进 console）。 */
  'selfCheck.showProbe': z.boolean(),

  /* ---- 内部实现参数（同样集中，禁止散落） ---- */
  /** 写回定位前缀长度（原话前 N 字；合并原 interceptor / write-back 两处重复定义）。 */
  'writeBack.prefixLen': z.number().int().min(3).max(50),
  /** 幂等缓存上限（防无限增长）。 */
  'idempotency.cacheMax': z.number().int().min(4).max(200),
  /** 探针 preview 截断字数（console / 详情）。 */
  'probe.previewChars': z.number().int().min(5).max(200),
  /** 自检区文本截断字数。 */
  'selfCheck.previewChars': z.number().int().min(5).max(200),
  /** DC 合法范围（单一定义源，Zod 与 UI 共用）。 */
  'dice.dcMin': z.number().int().min(DC_RANGE.min).max(DC_RANGE.max),
  'dice.dcMax': z.number().int().min(DC_RANGE.min).max(DC_RANGE.max),
});

export type StorytellerConfig = z.infer<typeof StorytellerConfigSchema>;

/* ---------------------------------------------------------------------------
 * 默认值（唯一默认值来源）
 * ------------------------------------------------------------------------ */

export const DEFAULT_CONFIG: StorytellerConfig = Object.freeze({
  'cleanse.timeoutMs': 15000,
  'cleanse.enabled': true,
  'cleanse.model': '',
  'cleanse.temperature': null,
  'cleanse.maxChatHistory': 0,
  'cleanse.failureStrategy': 'passthrough',

  'difficulty.level': 1,
  'difficulty.dcByLevel': { casual: 10, standard: 12, ironman: 15 },

  'd20.advantageRule': 'normal',
  'd20.nat20': 'crit_success',
  'd20.nat1': 'crit_fail',
  'd20.leisureImmuneNat1': true,

  'writeBack.enabled': true,
  'intercept.scope': 'all',

  'context.keepRounds': 5,
  'context.hideFarFloors': false,

  'memory.recall.enabled': true,
  'memory.recall.topN': 3,
  'memory.recall.wikiTopN': 2,
  'memory.recall.maxChars': 800,
  'memory.recall.embeddingModel': '',
  'memory.recall.customEmbeddingModel': '',

  'memory.vector.enabled': false,
  'memory.vector.url': '',
  'memory.vector.apiKey': '',
  'memory.vector.model': '',

  'summary.enabled': true,
  'summary.model': '',

  'selfCheck.show': true,
  'selfCheck.lineLimit': 6,
  'selfCheck.showProbe': false,

  'writeBack.prefixLen': 10,
  'idempotency.cacheMax': 20,
  'probe.previewChars': 20,
  'selfCheck.previewChars': 40,
  'dice.dcMin': 1,
  'dice.dcMax': 20,
});

/* ---------------------------------------------------------------------------
 * 可枚举元信息（未来 UI 直接生成表单）
 * ------------------------------------------------------------------------ */

export interface ConfigItemMeta {
  key: keyof StorytellerConfig;
  label: string;
  type: 'number' | 'boolean' | 'enum' | 'object' | 'string';
  default: unknown;
  /** 可空（UI 上表示「留空 = 用宿主默认」，如 cleanse.temperature）。 */
  nullable?: boolean;
  /** 内部/预留参数：配置与能力保留，但面板不展示（避免用户改一个当前无效的值）。 */
  hidden?: boolean;
  min?: number;
  max?: number;
  options?: string[];
  desc: string;
}

/** 元信息表（与 Schema 一一对应；新增参数两处同步）。 */
export const CONFIG_META: readonly ConfigItemMeta[] = [
  { key: 'cleanse.timeoutMs', label: '清洗超时(ms)', type: 'number', default: 15000, min: 3000, max: 60000, desc: '清洗会话最大等待；超时即放行原输入' },
  { key: 'cleanse.enabled', label: '启用清洗', type: 'boolean', default: true, desc: '关闭后完全直通，停用前置链路' },
  { key: 'cleanse.model', label: '清洗模型', type: 'string', default: '', desc: '留空 = 用当前主模型；也可填轻量模型名（更快）' },
  { key: 'cleanse.temperature', label: '清洗温度', type: 'number', default: null, nullable: true, min: 0, max: 2, desc: '空 = 跟模型默认' },
  { key: 'cleanse.maxChatHistory', label: '携带历史条数', type: 'number', default: 0, min: 0, max: 50, desc: '0 = 不带历史（速度优先）' },
  { key: 'cleanse.failureStrategy', label: '失败降级', type: 'enum', default: 'passthrough', options: ['passthrough', 'fallback'], desc: 'passthrough = 直推原输入（R2）' },

  { key: 'difficulty.level', label: '难度档位', type: 'number', default: 1, min: 0, max: 2, desc: '0 休闲 / 1 标准 / 2 铁人' },
  {
    key: 'difficulty.dcByLevel',
    label: '各档 DC',
    type: 'object',
    default: { casual: 10, standard: 12, ironman: 15 },
    hidden: true,
    desc: '预留配置项（当前不参与掷骰；targetDC 由清洗判定给出），面板不展示',
  },

  { key: 'd20.advantageRule', label: '优劣势默认', type: 'enum', default: 'normal', options: ['normal', 'advantage', 'disadvantage'], desc: '清洗判定可覆盖' },
  { key: 'd20.nat20', label: '自然 20 规则', type: 'enum', default: 'crit_success', options: ['crit_success', 'normal'], desc: '大成功 / 普通' },
  { key: 'd20.nat1', label: '自然 1 规则', type: 'enum', default: 'crit_fail', options: ['crit_fail', 'normal'], desc: '大失败 / 普通' },
  { key: 'd20.leisureImmuneNat1', label: '休闲免疫自然1', type: 'boolean', default: true, desc: '休闲档非确定性表达免疫大失败' },

  { key: 'writeBack.enabled', label: '启用写回', type: 'boolean', default: true, desc: '关闭后只观测/只展示' },
  { key: 'intercept.scope', label: '拦截范围', type: 'enum', default: 'all', options: ['all', 'nonTrivial'], desc: '全拦 / 只拦有难度消息' },

  { key: 'context.keepRounds', label: '保留轮数', type: 'number', default: 5, min: 1, max: 30, desc: '主会话保留最近 N 轮原文（总结与隐藏的窗口）' },
  { key: 'context.hideFarFloors', label: '隐藏旧楼层（仅对模型）', type: 'boolean', default: false, desc: '打开后隐藏超范围的旧楼层；只对主模型隐藏，用户界面仍可见' },

  { key: 'memory.recall.enabled', label: '启用召回', type: 'boolean', default: true, desc: 'recall switch' },
  { key: 'memory.recall.topN', label: '表格召回TopN', type: 'number', default: 3, min: 1, max: 10, desc: 'recall TopN' },
  { key: 'memory.recall.wikiTopN', label: 'Wiki召回TopN', type: 'number', default: 2, min: 1, max: 5, desc: 'wiki path topN' },
  { key: 'memory.recall.maxChars', label: '召回字数预算', type: 'number', default: 800, min: 100, max: 2000, desc: 'recall char budget' },
  { key: 'memory.recall.embeddingModel', label: '向量模型名', type: 'enum', default: '', options: ['', 'host-default', 'custom'], desc: 'empty=deterministic keyword recall (default); host-default=follow official vector source (TEMP fallback to deterministic); custom=passthrough customEmbeddingModel' },
  { key: 'memory.recall.customEmbeddingModel', label: '自定义向量名', type: 'string', default: '', desc: 'only used when embeddingModel=custom; ignored otherwise' },
  { key: 'memory.vector.enabled', label: '启用向量召回', type: 'boolean', default: false, desc: '打开后召回先走向量重排；失败自动回退确定性（不断线）' },
  { key: 'memory.vector.url', label: '向量网关地址', type: 'string', default: '', desc: 'OpenAI 兼容 embedding 网关 URL；留空 = 不用向量' },
  { key: 'memory.vector.apiKey', label: '向量网关密钥', type: 'string', default: '', desc: '留空则不带 Authorization 头；只发给上面填的网关地址' },
  { key: 'memory.vector.model', label: '向量模型名', type: 'string', default: '', desc: '网关侧 embedding 模型名；留空 = 不用向量' },
  { key: 'summary.enabled', label: '启用回合总结', type: 'boolean', default: true, desc: 'round-end summary switch' },
  { key: 'summary.model', label: '总结模型', type: 'string', default: '', desc: 'empty=concat inject; non-empty=one-shot compress session' },

  { key: 'selfCheck.show', label: '显示自检区', type: 'boolean', default: true, desc: '关 = 不显示自检面板' },
  { key: 'selfCheck.lineLimit', label: '自检行数上限', type: 'number', default: 6, min: 3, max: 20, desc: '防条目膨胀' },
  { key: 'selfCheck.showProbe', label: '显示探针明细', type: 'boolean', default: false, desc: '默认关（只进 console）' },

  { key: 'writeBack.prefixLen', label: '写回前缀长度', type: 'number', default: 10, min: 3, max: 50, hidden: true, desc: '内部实现参数：按原话前 N 字定位写回目标' },
  { key: 'idempotency.cacheMax', label: '幂等缓存上限', type: 'number', default: 20, min: 4, max: 200, hidden: true, desc: '内部实现参数：防幂等集合无限增长' },
  { key: 'probe.previewChars', label: '探针截断字数', type: 'number', default: 20, min: 5, max: 200, hidden: true, desc: '内部实现参数：console/详情里的截断' },
  { key: 'selfCheck.previewChars', label: '自检截断字数', type: 'number', default: 40, min: 5, max: 200, hidden: true, desc: '内部实现参数：自检区文本截断' },
  { key: 'dice.dcMin', label: 'DC 下限', type: 'number', default: 1, min: 1, max: 20, desc: 'DC 合法范围下界（单一源）' },
  { key: 'dice.dcMax', label: 'DC 上限', type: 'number', default: 20, min: 1, max: 20, desc: 'DC 合法范围上界（单一源）' },
];

/* ---------------------------------------------------------------------------
 * 语义解析辅助（读配置 → 具体值）
 * ------------------------------------------------------------------------ */

/** 难度档位 → dcByLevel 的键（单一映射，避免各处手写三元）。 */
export function levelKey(level: number): 'casual' | 'standard' | 'ironman' {
  return level === 0 ? 'casual' : level === 2 ? 'ironman' : 'standard';
}

/** 按档位取当前 DC（**唯一 DC 来源**）。 */
export function targetDCFor(cfg: StorytellerConfig): number {
  return cfg['difficulty.dcByLevel'][levelKey(cfg['difficulty.level'])];
}

/** 难度档位中文标签。 */
export function difficultyLabelOf(level: number): string {
  return level === 0 ? '休闲' : level === 2 ? '铁人' : '标准';
}

/* ---------------------------------------------------------------------------
 * 持久化端口（本轮只留形状）
 * ------------------------------------------------------------------------ */

/**
 * 持久化端口。将来接 extensionSettings / localStorage / 酒馆设置时，
 * 实现本接口注入即可，ConfigPort 与各部件零改动。
 */
export interface ConfigStore {
  load(): Partial<StorytellerConfig> | null;
  save(cfg: StorytellerConfig): void;
}

/** 内存实现（本轮默认；刷新即丢，接口已留位）。 */
export function createMemoryConfigStore(): ConfigStore {
  let mem: StorytellerConfig | null = null;
  return {
    load: () => mem,
    save: (cfg) => {
      mem = { ...cfg };
    },
  };
}

/* ---------------------------------------------------------------------------
 * ConfigPort（UI 可直接读写）
 * ------------------------------------------------------------------------ */

export interface ConfigPort {
  /** 可枚举：全部参数元信息（UI 据此生成表单）。 */
  describe(): readonly ConfigItemMeta[];
  /** 读全部（只读快照）。 */
  all(): Readonly<StorytellerConfig>;
  /** 读单个。 */
  get<K extends keyof StorytellerConfig>(key: K): StorytellerConfig[K];
  /** 写：Zod 校验后合并；非法值不生效。**校验通过会自动 persist()（autoPersist=true 时）**。 */
  set(patch: Partial<StorytellerConfig>): { ok: true } | { ok: false; errors: string[] };
  /** 变更订阅（UI 刷新 / 部件重读）；返回退订。 */
  subscribe(fn: (cfg: Readonly<StorytellerConfig>) => void): () => void;
  /** 持久化（手动调用；一般由 set() 自动完成，见 autoPersist）。 */
  persist(): void;
}

/** 创建配置层选项。 */
export interface ConfigPortOptions {
  /** set() 成功后是否自动持久化（默认 true，避免 UI 漏调 persist）。 */
  autoPersist?: boolean;
}

/** 创建配置层。 */
export function createConfigPort(
  initial?: Partial<StorytellerConfig>,
  store: ConfigStore = createMemoryConfigStore(),
  options: ConfigPortOptions = {},
): ConfigPort {
  const autoPersist = options.autoPersist ?? true;
  let current: StorytellerConfig = StorytellerConfigSchema.parse({
    ...DEFAULT_CONFIG,
    ...(store.load() ?? {}),
    ...(initial ?? {}),
  });
  const listeners = new Set<(cfg: Readonly<StorytellerConfig>) => void>();

  const emit = (): void => {
    for (const l of listeners) {
      try {
        l(current);
      } catch {
        /* 订阅者异常不影响配置层 */
      }
    }
  };

  return {
    describe: () => CONFIG_META,
    all: () => current,
    get: (key) => current[key],
    set(patch) {
      const parsed = StorytellerConfigSchema.safeParse({ ...current, ...patch });
      if (!parsed.success) {
        return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
      }
      current = parsed.data;
      emit();
      // 归属明确：set() 成功后自动持久化（默认开），UI 无需额外调 persist()。
      if (autoPersist) {
        try {
          store.save(current);
        } catch {
          /* 持久化失败不影响运行 */
        }
      }
      return { ok: true };
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    persist() {
      try {
        store.save(current);
      } catch {
        /* 持久化失败不影响运行 */
      }
    },
  };
}


