/**
 * ============================================================================
 * 生成前拦截器 — src/bridge/interceptor.ts
 * ----------------------------------------------------------------------------
 * 核心修复：真正的「先清洗再交给主模型」必须发生在【生成前】，而不是楼层
 * 渲染后。机制（对标龙血玄黄 plot-orchestrator / 狐忆）：
 *   包装 TavernHelper.generateRaw：用户消息进入 → 取 options.user_input →
 *   跑独立清洗会话 → 写回 options.user_input（清洗文本 + 已定裁决）→ 再交给原函数。
 * 失败（会话错/超时）一律**放行原输入**，绝不阻塞主模型（速度优先）。
 * 本文件属 bridge 层（可触碰酒馆助手 API）；清洗与掷骰逻辑在 cleanse-session.ts。
 * ============================================================================
 */

import { TavernHelperWithGenerate } from './cleanse-session';

/** generateRaw 的 options 形状（只声明我们关心的字段，其余原样透传）。 */
export interface GenerateRawOptionsLike {
  user_input?: string;
  prompt?: string;
  should_stream?: boolean;
  [key: string]: unknown;
}

/** 拦截结果，供可视化展示。 */
export interface InterceptOutcome {
  /** 是否完成了清洗（false = 放行原输入）。 */
  cleansed: boolean;
  /** 原输入。 */
  rawInput: string;
  /** 写回主模型的文本（cleansed=false 时等于 rawInput）。 */
  finalInput: string;
  /** 失败原因（cleansed=false 且有错时）。 */
  error?: string;
}

/** 拦截处理器：给原始输入，返回写回文本（失败须自己兜底为原输入）。 */
export type CleanseHandler = (rawInput: string) => Promise<InterceptOutcome>;

/**
 * 安装生成前拦截器：包装 th.generateRaw。
 * @param th 酒馆助手（含 generateRaw）
 * @param handler 清洗处理器（内部应自行兜底，返回 InterceptOutcome）
 * @returns 卸载函数（恢复原 generateRaw）
 */
export function installGenerateInterceptor(
  th: TavernHelperWithGenerate,
  handler: CleanseHandler,
): () => void {
  const original = th.generateRaw;
  if (typeof original !== 'function') {
    console.warn('[Storyteller] 助手无 generateRaw，无法安装生成前拦截器。');
    return () => undefined;
  }

  const target = th as unknown as Record<string, unknown>;
  const originalBound = original as (c: GenerateRawOptionsLike) => Promise<unknown>;
  const wrapped = async (config: GenerateRawOptionsLike): Promise<unknown> => {
    const options: GenerateRawOptionsLike =
      typeof config === 'object' && config !== null ? config : {};
    // 只处理带用户输入的生成；其它（如内部静默生成）直接透传，避免自我递归。
    const rawInput =
      typeof options.user_input === 'string'
        ? options.user_input
        : typeof options.prompt === 'string'
          ? options.prompt
          : null;

    if (rawInput === null || rawInput.trim().length === 0) {
      return originalBound.call(th, options);
    }

    let outcome: InterceptOutcome;
    try {
      outcome = await handler(rawInput);
    } catch (err) {
      // 处理器自身异常也必须放行原输入。
      outcome = { cleansed: false, rawInput, finalInput: rawInput, error: String(err) };
    }

    const nextOptions: GenerateRawOptionsLike = { ...options };
    if (typeof options.user_input === 'string') {
      nextOptions.user_input = outcome.finalInput;
    } else {
      nextOptions.prompt = outcome.finalInput;
    }
    return originalBound.call(th, nextOptions);
  };

  target['generateRaw'] = wrapped;
  console.debug('[Storyteller] 已安装生成前拦截器（包装 TavernHelper.generateRaw）。');

  return () => {
    target['generateRaw'] = original;
    console.debug('[Storyteller] 已卸载生成前拦截器。');
  };
}
