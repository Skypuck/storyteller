import { describe, expect, it } from 'vitest';
import { providerPreset, VECTOR_PROVIDERS } from './vector-presets';

describe('vector 供应商预设', () => {
  it('含 owner 要求的 8 项（7 家 + 自定义）', () => {
    const ids = VECTOR_PROVIDERS.map((p) => p.id);
    for (const id of ['openai', 'deepseek', 'siliconflow', 'dashscope', 'ark', 'zhipu', 'moonshot', 'custom']) {
      expect(ids).toContain(id);
    }
  });
  it('非自定义项都有 URL 和模型默认值；自定义为空', () => {
    for (const p of VECTOR_PROVIDERS) {
      if (p.id === 'custom') {
        expect(p.url).toBe('');
        expect(p.model).toBe('');
      } else {
        expect(p.url.startsWith('https://')).toBe(true);
        expect(p.model.length).toBeGreaterThan(0);
      }
    }
  });
  it('providerPreset 未知 id 返回 null', () => {
    expect(providerPreset('nope')).toBeNull();
    expect(providerPreset('openai')?.label).toBe('OpenAI');
  });
});
