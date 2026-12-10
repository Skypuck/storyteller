/**
 * 向量供应商预设（M2 三合一 UI）— src/plugins/memory-system/vector-presets.ts
 * 纯数据：给设置面板的「供应商」下拉用。选中即填 URL 与模型名默认值，用户仍可手改。
 * 注意：默认值只是常见入口，实际以用户网关为准；空串 = 不预填。
 */

export interface VectorProviderPreset {
  /** 稳定 id（存面板选择用）。 */
  id: string;
  /** 中文显示名。 */
  label: string;
  /** 默认网关 URL（OpenAI 兼容 /embeddings）。 */
  url: string;
  /** 默认模型名。 */
  model: string;
}

export const VECTOR_PROVIDERS: readonly VectorProviderPreset[] = [
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1/embeddings', model: 'text-embedding-3-small' },
  { id: 'deepseek', label: 'DeepSeek', url: 'https://api.deepseek.com/v1/embeddings', model: 'deepseek-embedding' },
  { id: 'siliconflow', label: '硅基流动', url: 'https://api.siliconflow.cn/v1/embeddings', model: 'BAAI/bge-m3' },
  { id: 'dashscope', label: '阿里百炼', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings', model: 'text-embedding-v3' },
  { id: 'ark', label: '火山方舟', url: 'https://ark.cn-beijing.volces.com/api/v3/embeddings', model: 'doubao-embedding' },
  { id: 'zhipu', label: '智谱', url: 'https://open.bigmodel.cn/api/paas/v4/embeddings', model: 'embedding-3' },
  { id: 'moonshot', label: 'Moonshot', url: 'https://api.moonshot.cn/v1/embeddings', model: 'moonshot-embedding' },
  { id: 'custom', label: '自定义', url: '', model: '' },
];

/** 按 id 取预设（未知 id 返回 null，不做猜测）。 */
export function providerPreset(id: string): VectorProviderPreset | null {
  return VECTOR_PROVIDERS.find((p) => p.id === id) ?? null;
}
