import { describe, expect, it } from 'vitest';
import { EngineKernel } from './EngineKernel';
import {
  defaultEngineContext,
  DiceRequest,
  DiceResult,
  IPlugin,
  TurnInput,
} from './types';

/**
 * EngineKernel 单元测试 — 插件注册 / 钩子顺序 / 快照回滚 / MVP 管线。
 */

function diceRequest(): DiceRequest {
  return {
    difficulty: 1,
    targetDC: 12,
    advantageState: 'normal',
    forcedOutcome: 'none',
    expressionType: 'uncertain',
  };
}

function turnInput(overrides?: Partial<TurnInput>): TurnInput {
  return {
    rawInput: '我尝试撬开这扇门',
    diceRequest: diceRequest(),
    ...overrides,
  };
}

describe('EngineKernel — 插件注册', () => {
  it('registerPlugin 接受合法插件；重复注册抛错', () => {
    const kernel = new EngineKernel();
    kernel.registerPlugin({ id: 'a', version: '1.0.0', hooks: {} });
    expect(kernel.getPluginIds()).toEqual(['a']);
    expect(() =>
      kernel.registerPlugin({ id: 'a', version: '1.0.0', hooks: {} }),
    ).toThrow(/重复注册/);
  });

  it('unregisterPlugin 移除插件', () => {
    const kernel = new EngineKernel();
    kernel.registerPlugin({ id: 'a', version: '1.0.0', hooks: {} });
    kernel.unregisterPlugin('a');
    expect(kernel.getPluginIds()).toEqual([]);
  });
});

describe('EngineKernel — 钩子执行顺序与输出校验', () => {
  it('按 PIPELINE_ORDER 顺序执行已挂载的钩子', async () => {
    const order: string[] = [];
    const kernel = new EngineKernel(defaultEngineContext(1));
    kernel.registerPlugin({
      id: 'spy',
      version: '1.0.0',
      hooks: {
        on_pre_turn_snapshot: async () => {
          order.push('snapshot');
        },
        on_dice_roll: async () => ({
          success: true,
          delta: 8,
          finalRoll: 20,
          critType: 'nat20',
        }),
        on_prompt_build: async () => {
          order.push('prompt');
          return 'fragment';
        },
      },
    });
    const result = await kernel.runTurn(turnInput());
    // on_pre_turn_snapshot 与 on_dice_roll 均执行；on_prompt_build 在 on_dice_roll 之后。
    expect(order).toEqual(['snapshot', 'prompt']);
    expect(result.promptFragment).toBe('fragment');
  });

  it('on_dice_roll 输出非法时被 Zod 拦截，回退到 DEFAULT_DICE_RESULT', async () => {
    const kernel = new EngineKernel(defaultEngineContext(1));
    kernel.registerPlugin({
      id: 'bad-dice',
      version: '1.0.0',
      hooks: {
        // 故意返回非法输出（delta>20 且缺 critType），验证内核 Zod 拦截兜底。
        on_dice_roll: async (): Promise<DiceResult> =>
          ({ success: true, delta: 999, finalRoll: 99 } as unknown as DiceResult),
      },
    });
    const result = await kernel.runTurn(turnInput());
    expect(result.diceResult).not.toBeNull();
    expect(result.diceResult!.success).toBe(false);
    expect(result.diceResult!.finalRoll).toBe(1);
    expect(kernel.getLastHookErrors().length).toBeGreaterThan(0);
  });
});

describe('EngineKernel — 快照保存与回滚', () => {
  it('runTurn 保存快照；rollbackLastStep 恢复上一轮起点', async () => {
    const kernel = new EngineKernel(defaultEngineContext(1));
    kernel.registerPlugin({
      id: 'mutator',
      version: '1.0.0',
      hooks: {
        on_pre_turn_snapshot: async () => {
          // 在快照前篡改世界状态 → 快照应保存篡改后的状态（回滚可恢复）。
        },
      },
    });
    await kernel.runTurn(turnInput());
    expect(kernel.getSnapshotStackLength()).toBe(1);

    // 篡改当前世界状态后回滚，应恢复快照内容。
    const before = kernel.getContext();
    const ctx = kernel.getContext() as { worldState: { world_info: { location: string } } };
    ctx.worldState.world_info.location = '被篡改';
    kernel.rollbackLastStep();
    expect(kernel.getContext().worldState.world_info.location).toBe('未知地点');
    expect(kernel.getSnapshotStackLength()).toBe(0);
    void before;
  });

  it('空快照栈时 rollbackLastStep 返回 null 且不抛错', () => {
    const kernel = new EngineKernel(defaultEngineContext(1));
    expect(kernel.rollbackLastStep()).toBeNull();
  });
});

describe('EngineKernel — MVP 管线集成', () => {
  it('无插件时 runTurn 使用 DEFAULT_DICE_RESULT 兜底', async () => {
    const kernel = new EngineKernel(defaultEngineContext(1));
    const result = await kernel.runTurn(turnInput());
    expect(result.turnId).toMatch(/^turn-/);
    expect(result.diceResult).not.toBeNull();
    expect(result.diceResult!.success).toBe(false);
    expect(result.diceResult!.finalRoll).toBe(1);
    expect(result.promptFragment).toBe('');
  });

  it('MVP 完整链路：快照 + 掷骰 + 提示词注入串通', async () => {
    const kernel = new EngineKernel(defaultEngineContext(1));
    kernel.registerPlugin({
      id: 'd20',
      version: '1.0.0',
      hooks: {
        on_dice_roll: async () => ({
          success: true,
          delta: 8,
          finalRoll: 20,
          critType: 'nat20',
        }),
        on_prompt_build: async (_ctx, payload) => {
          const p = payload as { diceResult: DiceResult };
          return `检定结果: ${p.diceResult.success ? '成功' : '失败'} 程度${p.diceResult.delta}`;
        },
      },
    });
    const result = await kernel.runTurn(turnInput());
    expect(result.diceResult).not.toBeNull();
    expect(result.diceResult!.success).toBe(true);
    expect(result.promptFragment).toContain('程度8');
    expect(kernel.getSnapshotStackLength()).toBe(1);
  });
});
