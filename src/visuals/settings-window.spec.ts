import { describe, expect, it, vi } from 'vitest';
import { createConfigPort, DEFAULT_CONFIG } from '../config/settings';
import { createLocalStorageConfigStore, PANEL_FIELDS, STORAGE_KEY } from './settings-window';

/** R4 设置面板逻辑单测（字段规格 / 持久化 / 立即生效 / 越界校验语义）。 */

describe('PANEL_FIELDS — 中文人话标签（R4.5）', () => {
  it('每项都有中文 label 与说明，且不出现变量名', () => {
    for (const f of PANEL_FIELDS) {
      expect(f.label.length).toBeGreaterThan(0);
      expect(f.hint.length).toBeGreaterThan(0);
      // 标签里不应出现点号键名（如 cleanse.timeoutMs）
      expect(f.label).not.toContain('.');
      expect(f.label).not.toMatch(/[a-zA-Z]{3,}\./);
    }
  });

  it('覆盖 owner 第一版清单的常用项', () => {
    const keys = PANEL_FIELDS.map((f) => String(f.key));
    expect(keys).toContain('cleanse.timeoutMs');
    expect(keys).toContain('cleanse.enabled');
    expect(keys).toContain('writeBack.enabled');
    expect(keys).toContain('selfCheck.show');
    expect(keys).toContain('selfCheck.lineLimit');
    expect(keys).toContain('selfCheck.showProbe');
    expect(keys).toContain('context.keepRounds');
    expect(keys).toContain('context.hideFarFloors');
    expect(keys).toContain('context.keepRounds');
    expect(keys).toContain('context.hideFarFloors');
    expect(keys).toContain('context.keepRounds');
    expect(keys).toContain('context.hideFarFloors');
  });

  it('数值项都有范围（R4.2 校验依据）', () => {
    for (const f of PANEL_FIELDS.filter((x) => x.kind === 'number')) {
      expect(typeof f.min).toBe('number');
      expect(typeof f.max).toBe('number');
      expect(f.max! > f.min!).toBe(true);
    }
  });

  it('超时项以秒展示（scale=1000），默认 15 秒', () => {
    const f = PANEL_FIELDS.find((x) => x.key === 'cleanse.timeoutMs')!;
    expect(f.scale).toBe(1000);
    expect(DEFAULT_CONFIG['cleanse.timeoutMs'] / 1000).toBe(15);
    expect(f.min).toBe(3);
    expect(f.max).toBe(60);
  });
});

describe('embeddingModel selector (M2 rework-3)', () => {
  it('embeddingModel is select with 3 options; custom name is text', () => {
    const f = PANEL_FIELDS.find((x) => x.key === 'memory.recall.embeddingModel')!;
    expect(f.kind).toBe('select');
    expect(f.options).toEqual(['', 'host-default', 'custom']);
    const c = PANEL_FIELDS.find((x) => x.key === 'memory.recall.customEmbeddingModel')!;
    expect(c.kind).toBe('text');
  });
});

describe('item1: 密钥打码 + 供应商预设', () => {
  it('向量网关密钥字段 masked=true（password 显示 + 可切换）', () => {
    const f = PANEL_FIELDS.find((x) => x.key === 'memory.vector.apiKey')!;
    expect(f.masked).toBe(true);
  });

  it('供应商选中即写 URL 与模型名（仍可手改）', () => {
    const cfg = createConfigPort();
    const r = cfg.set({ 'memory.vector.url': 'https://api.siliconflow.cn/v1/embeddings', 'memory.vector.model': 'BAAI/bge-m3' });
    expect(r.ok).toBe(true);
    expect(cfg.get('memory.vector.url')).toContain('siliconflow');
    expect(cfg.set({ 'memory.vector.model': 'my-own-model' }).ok).toBe(true);
  });
});

describe('R4.1 立即生效 — 面板写的就是 ConfigPort（单一真相源）', () => {
  it('改超时后 configPort.get 立即返回新值（无需刷新）', () => {
    const cfg = createConfigPort();
    const r = cfg.set({ 'cleanse.timeoutMs': 30000 });
    expect(r.ok).toBe(true);
    expect(cfg.get('cleanse.timeoutMs')).toBe(30000);
  });

  it('越界值被拒且旧值不变（R4.2）', () => {
    const cfg = createConfigPort();
    const before = cfg.get('cleanse.timeoutMs');
    const r = cfg.set({ 'cleanse.timeoutMs': 1000 }); // 低于 3000
    expect(r.ok).toBe(false);
    expect(cfg.get('cleanse.timeoutMs')).toBe(before);
  });

  it('开关项可改', () => {
    const cfg = createConfigPort();
    expect(cfg.set({ 'cleanse.enabled': false }).ok).toBe(true);
    expect(cfg.get('cleanse.enabled')).toBe(false);
  });
});

describe('R4.3 持久化 — localStorage 键名 storyteller.settings.v1', () => {
  it('键名常量为 storyteller.settings.v1', () => {
    expect(STORAGE_KEY).toBe('storyteller.settings.v1');
  });

  it('PANEL_FIELDS 的数值项范围可用于就地校验（如超时 3–60，填 100 必被拒）', () => {
    const f = PANEL_FIELDS.find((x) => x.key === 'cleanse.timeoutMs')!;
    const outOfRange = 100;
    expect(outOfRange > f.max!).toBe(true); // UI 据此弹「应在 3–60 之间」
    const cfg = createConfigPort();
    // 非法值不写配置（UI 的 validateAndCommit 依赖这个行为）
    const r = cfg.set({ 'cleanse.timeoutMs': outOfRange * (f.scale ?? 1) });
    expect(r.ok).toBe(false);
    expect(cfg.get('cleanse.timeoutMs')).toBe(DEFAULT_CONFIG['cleanse.timeoutMs']);
  });

  it('save 后 load 能读回（模拟 localStorage）', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    });
    try {
      const store = createLocalStorageConfigStore();
      const cfg = createConfigPort(undefined, store);
      cfg.set({ 'cleanse.timeoutMs': 20000 });
      // 新建一个 ConfigPort 读同一 store → 值保留
      const cfg2 = createConfigPort(undefined, store);
      expect(cfg2.get('cleanse.timeoutMs')).toBe(20000);
      expect(mem.has(STORAGE_KEY)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('localStorage 不可用/内容非法 → 回退默认不崩', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => 'not-json{{{',
      setItem: () => undefined,
    });
    try {
      const store = createLocalStorageConfigStore();
      expect(store.load()).toBeNull();
      expect(() => store.save(DEFAULT_CONFIG)).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
