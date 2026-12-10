import { describe, expect, it, vi } from 'vitest';
import {
  CONFIG_META,
  createConfigPort,
  createMemoryConfigStore,
  DEFAULT_CONFIG,
  difficultyLabelOf,
  levelKey,
  StorytellerConfigSchema,
  targetDCFor,
} from './settings';

/** 配置层单测（docs/11 §13.4 验收点）：默认值 / 校验 / 枚举全 / get-set / 订阅 / 持久化 / DC 解析。 */

describe('DEFAULT_CONFIG — 默认值（单一来源）', () => {
  it('通过 Zod 校验', () => {
    expect(() => StorytellerConfigSchema.parse(DEFAULT_CONFIG)).not.toThrow();
  });

  it('超时默认 15000ms（owner 15s）', () => {
    expect(DEFAULT_CONFIG['cleanse.timeoutMs']).toBe(15000);
  });

  it('默认启用清洗 + 写回 + 直通降级（R2）', () => {
    expect(DEFAULT_CONFIG['cleanse.enabled']).toBe(true);
    expect(DEFAULT_CONFIG['writeBack.enabled']).toBe(true);
    expect(DEFAULT_CONFIG['cleanse.failureStrategy']).toBe('passthrough');
  });

  it('写回前缀长度 / 幂等上限 / 截断长度集中定义', () => {
    expect(DEFAULT_CONFIG['writeBack.prefixLen']).toBe(10);
    expect(DEFAULT_CONFIG['idempotency.cacheMax']).toBe(20);
    expect(DEFAULT_CONFIG['probe.previewChars']).toBe(20);
    expect(DEFAULT_CONFIG['selfCheck.previewChars']).toBe(40);
    expect(DEFAULT_CONFIG['dice.dcMin']).toBe(1);
    expect(DEFAULT_CONFIG['dice.dcMax']).toBe(20);
  });
});

describe('CONFIG_META — describe() 可枚举全 18+ 项', () => {
  it('元信息覆盖 Schema 全部键（UI 不会漏生成表单）', () => {
    const metaKeys = new Set(CONFIG_META.map((m) => m.key));
    for (const key of Object.keys(DEFAULT_CONFIG) as Array<keyof typeof DEFAULT_CONFIG>) {
      expect(metaKeys.has(key)).toBe(true);
    }
  });

  it('`difficulty.dcByLevel` 标 hidden: true（owner 拍板：配置保留、面板不显示）', () => {
    const meta = CONFIG_META.find((m) => m.key === 'difficulty.dcByLevel');
    expect(meta?.hidden).toBe(true);
    // 配置项本身仍在（能力保留，将来可启用）
    expect(DEFAULT_CONFIG['difficulty.dcByLevel']).toBeDefined();
  });

  it('面板可见项 = 总数 − hidden 项（口径可重算，避免数字对不上）', () => {
    const total = CONFIG_META.length;
    const hidden = CONFIG_META.filter((m) => m.hidden === true).length;
    expect(total).toBe(37);
    expect(total - hidden).toBe(32); // 面板可见：总数 37 − 内部隐藏 5
  });

  it('embeddingModel is enum with 3 selector options (default empty = deterministic)', () => {
    const meta = CONFIG_META.find((m) => m.key === 'memory.recall.embeddingModel');
    expect(meta?.type).toBe('enum');
    expect(meta?.options).toEqual(['', 'host-default', 'custom']);
    expect(DEFAULT_CONFIG['memory.recall.embeddingModel']).toBe('');
    expect(DEFAULT_CONFIG['memory.recall.customEmbeddingModel']).toBe('');
  });

  it('legacy free-text embeddingModel falls back to empty (deterministic), never throws', () => {
    const parsed = StorytellerConfigSchema.parse({
      ...DEFAULT_CONFIG,
      'memory.recall.embeddingModel': 'bge-m3',
    } as unknown as Record<string, unknown>);
    expect(parsed['memory.recall.embeddingModel']).toBe('');
    const port = createConfigPort({ 'memory.recall.embeddingModel': 'some-old-model' } as unknown as Partial<typeof DEFAULT_CONFIG>);
    expect(port.get('memory.recall.embeddingModel')).toBe('');
  });

  it('docs/11 §13.1 的参数全部在列（targetDC 已删，DC 归一到 dcByLevel）', () => {
    const required = [
      'cleanse.timeoutMs',
      'difficulty.level',
      'difficulty.dcByLevel',
      'd20.advantageRule',
      'd20.nat20',
      'd20.nat1',
      'd20.leisureImmuneNat1',
      'cleanse.failureStrategy',
      'cleanse.model',
      'cleanse.temperature',
      'cleanse.maxChatHistory',
      'cleanse.enabled',
      'writeBack.enabled',
      'intercept.scope',
      'context.keepRounds',
      'context.hideFarFloors',
      'selfCheck.show',
      'selfCheck.lineLimit',
      'selfCheck.showProbe',
    ];
    const metaKeys = new Set(CONFIG_META.map((m) => m.key as string));
    for (const k of required) expect(metaKeys.has(k)).toBe(true);
  });

  it('context 新增项默认值（保留 5 轮 / 默认不隐藏）', () => {
    expect(DEFAULT_CONFIG['context.keepRounds']).toBe(5);
    expect(DEFAULT_CONFIG['context.hideFarFloors']).toBe(false);
  });

  it('context.keepRounds 越界被拒（1–30）', () => {
    expect(StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'context.keepRounds': 0 }).success).toBe(false);
    expect(StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'context.keepRounds': 31 }).success).toBe(false);
  });

  it('context.* 默认可见（面板可调，不标 hidden）', () => {
    const keep = CONFIG_META.find((m) => m.key === 'context.keepRounds');
    const hide = CONFIG_META.find((m) => m.key === 'context.hideFarFloors');
    expect(keep?.hidden).not.toBe(true);
    expect(hide?.hidden).not.toBe(true);
  });

  it('每项有 label / desc / type / default', () => {
    for (const m of CONFIG_META) {
      expect(m.label.length).toBeGreaterThan(0);
      expect(m.desc.length).toBeGreaterThan(0);
      expect(['number', 'boolean', 'enum', 'object', 'string']).toContain(m.type);
      expect(m.default !== undefined).toBe(true);
    }
  });
});

describe('StorytellerConfigSchema — 范围校验', () => {
  it('超时越界被拒（3000–60000）', () => {
    expect(StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'cleanse.timeoutMs': 1000 }).success).toBe(false);
    expect(StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'cleanse.timeoutMs': 90000 }).success).toBe(false);
  });

  it('档位越界被拒（0–2）', () => {
    expect(StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'difficulty.level': 3 }).success).toBe(false);
  });

  it('DC 越界被拒（dcByLevel 各档 1–20）', () => {
    expect(
      StorytellerConfigSchema.safeParse({
        ...DEFAULT_CONFIG,
        'difficulty.dcByLevel': { casual: 10, standard: 21, ironman: 15 },
      }).success,
    ).toBe(false);
  });

  it('非法枚举被拒（cleanse.model 现为自由文本，改用其它枚举项验证）', () => {
    expect(
      StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'cleanse.failureStrategy': 'nope' as never })
        .success,
    ).toBe(false);
  });

  it('cleanse.model 接受任意字符串（留空 = 主模型）', () => {
    expect(StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'cleanse.model': '' }).success).toBe(true);
    expect(
      StorytellerConfigSchema.safeParse({ ...DEFAULT_CONFIG, 'cleanse.model': 'gpt-4o-mini' }).success,
    ).toBe(true);
  });
});

describe('ConfigPort — describe/all/get/set/subscribe', () => {
  it('describe() 与 get()/all() 可用', () => {
    const c = createConfigPort();
    expect(c.describe().length).toBeGreaterThanOrEqual(18);
    expect(c.get('cleanse.timeoutMs')).toBe(15000);
    expect(c.all()['difficulty.level']).toBe(1);
  });

  it('set 合法值生效并触发 subscribe', () => {
    const c = createConfigPort();
    const fn = vi.fn();
    c.subscribe(fn);
    expect(c.set({ 'cleanse.timeoutMs': 20000 })).toEqual({ ok: true });
    expect(c.get('cleanse.timeoutMs')).toBe(20000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('set 非法值被拒且旧值不变（UI 可提示）', () => {
    const c = createConfigPort();
    const r = c.set({ 'cleanse.timeoutMs': 100 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.length).toBeGreaterThan(0);
    expect(c.get('cleanse.timeoutMs')).toBe(15000);
  });

  it('subscribe 退订后不再收到', () => {
    const c = createConfigPort();
    const fn = vi.fn();
    const off = c.subscribe(fn);
    off();
    c.set({ 'difficulty.level': 0 });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('持久化留位（ConfigStore）', () => {
  it('set() 自动 persist（autoPersist 默认开）→ 新 ConfigPort 可读回', () => {
    const store = createMemoryConfigStore();
    const c1 = createConfigPort(undefined, store);
    c1.set({ 'cleanse.timeoutMs': 30000 }); // 未手动调 persist()
    const c2 = createConfigPort(undefined, store);
    expect(c2.get('cleanse.timeoutMs')).toBe(30000);
  });

  it('autoPersist=false 时不自动存，手动 persist() 才存', () => {
    const store = createMemoryConfigStore();
    const c1 = createConfigPort(undefined, store, { autoPersist: false });
    c1.set({ 'cleanse.timeoutMs': 20000 });
    const before = createConfigPort(undefined, store);
    expect(before.get('cleanse.timeoutMs')).toBe(15000); // 未存
    c1.persist();
    const after = createConfigPort(undefined, store);
    expect(after.get('cleanse.timeoutMs')).toBe(20000);
  });
});

describe('可空语义（nullable 标记）', () => {
  it('cleanse.temperature 元信息标 nullable，UI 可表达「空 = 宿主默认」', () => {
    const meta = CONFIG_META.find((m) => m.key === 'cleanse.temperature');
    expect(meta?.nullable).toBe(true);
    expect(DEFAULT_CONFIG['cleanse.temperature']).toBeNull();
  });
});

describe('targetDCFor / difficultyLabelOf / levelKey — DC 单一来源', () => {
  it('按档位解析 DC（唯一真相源 = dcByLevel[level]）', () => {
    const cfg = { ...DEFAULT_CONFIG, 'difficulty.level': 1 as const };
    expect(targetDCFor(cfg)).toBe(DEFAULT_CONFIG['difficulty.dcByLevel'].standard);
  });

  it('**缺陷钉住**：改 dcByLevel.standard=15 → 标准档 targetDCFor = 15（不再有单值覆盖）', () => {
    const port = createConfigPort();
    const r = port.set({ 'difficulty.dcByLevel': { casual: 10, standard: 15, ironman: 15 } });
    expect(r.ok).toBe(true);
    expect(targetDCFor(port.all())).toBe(15);
  });

  it('levelKey 映射（0→casual / 1→standard / 2→ironman）', () => {
    expect(levelKey(0)).toBe('casual');
    expect(levelKey(1)).toBe('standard');
    expect(levelKey(2)).toBe('ironman');
  });

  it('档位标签', () => {
    expect(difficultyLabelOf(0)).toBe('休闲');
    expect(difficultyLabelOf(1)).toBe('标准');
    expect(difficultyLabelOf(2)).toBe('铁人');
  });
});

describe('memory.vector 网关配置（三合一）', () => {
  it('默认关闭向量（全空），通过校验', () => {
    expect(DEFAULT_CONFIG['memory.vector.enabled']).toBe(false);
    expect(DEFAULT_CONFIG['memory.vector.url']).toBe('');
    expect(DEFAULT_CONFIG['memory.vector.apiKey']).toBe('');
    expect(DEFAULT_CONFIG['memory.vector.model']).toBe('');
    expect(() => StorytellerConfigSchema.parse(DEFAULT_CONFIG)).not.toThrow();
  });

  it('META 四项齐且中文标签', () => {
    for (const k of ['memory.vector.enabled', 'memory.vector.url', 'memory.vector.apiKey', 'memory.vector.model'] as const) {
      const m = CONFIG_META.find((x) => x.key === k);
      expect(m).toBeDefined();
      expect(m?.hidden).not.toBe(true);
    }
  });
});
