import { describe, expect, it, vi } from 'vitest';
import { installGenerateInterceptor, InterceptOutcome } from './interceptor';
import { TavernHelperWithGenerate } from './cleanse-session';
import { TavernHelperLike } from './tavern';

/** 生成前拦截器单元测试 — 拦截/写回/放行/卸载/递归防护。 */

const BASE: TavernHelperLike = {
  getChatMessages: () => [],
  getLastMessageId: () => 0,
  retrieveDisplayedMessage: () => null,
  injectPrompts: () => ({}),
  uninjectPrompts: () => undefined,
  eventOn: () => ({}),
};

function makeTH(record: Array<Record<string, unknown>>): TavernHelperWithGenerate {
  return {
    ...BASE,
    generateRaw: async (config: unknown) => {
      record.push(config as Record<string, unknown>);
      return 'ok';
    },
  };
}

describe('installGenerateInterceptor — 写回清洗结果', () => {
  it('调用原 generateRaw 时 user_input 被替换为清洗文本', async () => {
    const record: Array<Record<string, unknown>> = [];
    const th = makeTH(record);
    const handler = async (raw: string): Promise<InterceptOutcome> => ({
      cleansed: true,
      rawInput: raw,
      finalInput: `${raw}【已清洗】`,
    });
    installGenerateInterceptor(th, handler);
    await th.generateRaw!({ user_input: '原始输入' });
    expect(record).toHaveLength(1);
    expect(record[0].user_input).toBe('原始输入【已清洗】');
  });

  it('handler 抛错 → 放行原输入（不阻塞主模型）', async () => {
    const record: Array<Record<string, unknown>> = [];
    const th = makeTH(record);
    const handler = async (): Promise<InterceptOutcome> => {
      throw new Error('清洗炸了');
    };
    installGenerateInterceptor(th, handler);
    await th.generateRaw!({ user_input: '原文' });
    expect(record[0].user_input).toBe('原文');
  });

  it('handler 被调用一次，且拿到原输入', async () => {
    const record: Array<Record<string, unknown>> = [];
    const th = makeTH(record);
    const handler = vi.fn(async (raw: string): Promise<InterceptOutcome> => ({
      cleansed: false,
      rawInput: raw,
      finalInput: raw,
    }));
    installGenerateInterceptor(th, handler);
    await th.generateRaw!({ user_input: '甲' });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith('甲');
  });

  it('无 user_input（内部静默生成）→ 不触发清洗，原样透传', async () => {
    const record: Array<Record<string, unknown>> = [];
    const th = makeTH(record);
    const handler = vi.fn(async (raw: string): Promise<InterceptOutcome> => ({
      cleansed: true,
      rawInput: raw,
      finalInput: '不该出现',
    }));
    installGenerateInterceptor(th, handler);
    await th.generateRaw!({ ordered_prompts: [] });
    expect(handler).not.toHaveBeenCalled();
    expect(record[0].user_input).toBeUndefined();
  });

  it('卸载后恢复原始 generateRaw', async () => {
    const record: Array<Record<string, unknown>> = [];
    const th = makeTH(record);
    const handler = async (raw: string): Promise<InterceptOutcome> => ({
      cleansed: true,
      rawInput: raw,
      finalInput: `${raw}+`,
    });
    const uninstall = installGenerateInterceptor(th, handler);
    uninstall();
    await th.generateRaw!({ user_input: '原始' });
    expect(record[0].user_input).toBe('原始');
  });

  it('prompt 字段同样可被写回', async () => {
    const record: Array<Record<string, unknown>> = [];
    const th = makeTH(record);
    const handler = async (raw: string): Promise<InterceptOutcome> => ({
      cleansed: true,
      rawInput: raw,
      finalInput: `${raw}#`,
    });
    installGenerateInterceptor(th, handler);
    await th.generateRaw!({ prompt: 'P' });
    expect(record[0].prompt).toBe('P#');
  });
});
