import { z } from 'zod';
import {
  DiceResult,
  EngineContext,
  HOOK_RESULT_SCHEMAS,
  HookContracts,
  HookName,
  IPlugin,
  PluginMeta,
  PluginMetaSchema,
  SnapshotEntry,
  SnapshotEntrySchema,
  TurnInput,
  TurnInputSchema,
  TurnResult,
} from './types';

/**
 * ============================================================================
 * 微内核底座（Engine Kernel）— src/kernel/EngineKernel.ts
 * ----------------------------------------------------------------------------
 * 职责：
 *   1. 插件注册与注销（IPlugin 标准接口，禁止插件互访私有状态）；
 *   2. 按固定顺序调度生命周期钩子，对每个钩子输出做 Zod 校验（兜底丢弃非法输出）；
 *   3. 保存/回滚世界状态快照（悔棋一步，对应酒馆 Swipe/撤销）；
 *   4. 执行 MVP 单轮管线：快照 → 掷骰 → 提示词注入。
 * 纯净性：本文件严禁任何 window / document / DOM / 酒馆全局 API。
 * ============================================================================
 */

/** 生命周期钩子的标准执行顺序（规格书 01 第二章管线顺序）。 */
export const PIPELINE_ORDER: readonly HookName[] = [
  'on_pre_turn_snapshot',
  'on_user_input',
  'on_state_validate',
  'on_dice_roll',
  'on_pacing_check',
  'on_storyteller_tick',
  'on_prompt_build',
  'on_assistant_output',
] as const;

/** 未命中任何 on_dice_roll 插件时的兜底结果（外部输出不可信 → 必须有默认值）。 */
export const DEFAULT_DICE_RESULT: DiceResult = Object.freeze({
  success: false,
  delta: 0,
  finalRoll: 1,
  critType: 'none',
});

export class EngineKernel {
  private readonly plugins: IPlugin[] = [];
  private context: EngineContext;

  constructor(initialContext?: EngineContext) {
    this.context = initialContext ?? {
      turnId: '',
      difficulty: 1,
      worldState: {
        world_info: {
          currentTime: '未知',
          calendar: '标准历',
          location: '未知地点',
          environmentTags: [],
          pacingLock: { active: false, sceneTag: null, lockRounds: 0, maxRounds: null },
        },
        character_profiles: {},
        resource_inventory: { items: [], currency: 0, skills: [] },
        story_tracker: { activeQuest: null, wikiEntries: [], dialogueLog: [] },
      },
      eventPool: [],
      snapshotStack: [],
      cursor: 0,
    };
  }

  /* --------------------------------------------------------------------------
   * 插件注册
   * ------------------------------------------------------------------------ */
  registerPlugin(plugin: IPlugin): void {
    const meta: PluginMeta = PluginMetaSchema.parse({ id: plugin.id, version: plugin.version });
    if (this.plugins.some((p) => p.id === meta.id)) {
      throw new Error(`[EngineKernel] 插件重复注册: ${meta.id}`);
    }
    this.plugins.push(plugin);
  }

  unregisterPlugin(pluginId: string): void {
    const index = this.plugins.findIndex((p) => p.id === pluginId);
    if (index >= 0) {
      this.plugins.splice(index, 1);
    }
  }

  getPluginIds(): string[] {
    return this.plugins.map((p) => p.id);
  }

  /* --------------------------------------------------------------------------
   * 钩子调度（输出经 Zod 校验；非法输出记入 errors 并跳过）
   * ------------------------------------------------------------------------ */
  private async runHook<K extends HookName>(
    hook: K,
    payload: HookContracts[K]['payload'],
    errors: string[],
  ): Promise<HookContracts[K]['result'][]> {
    const results: HookContracts[K]['result'][] = [];
    for (const plugin of this.plugins) {
      const fn = plugin.hooks[hook];
      if (!fn) continue;
      try {
        const raw = await fn(this.context, payload);
        const schema = HOOK_RESULT_SCHEMAS[hook] as z.ZodType<HookContracts[K]['result']>;
        const parsed = schema.parse(raw);
        results.push(parsed);
      } catch (err) {
        errors.push(`[${plugin.id}] 钩子 ${hook} 执行或输出校验失败: ${String(err)}`);
      }
    }
    return results;
  }

  /* --------------------------------------------------------------------------
   * 快照：保存 / 回滚（悔棋一步）
   * ------------------------------------------------------------------------ */
  pushSnapshot(turnId: string): void {
    const entry: SnapshotEntry = SnapshotEntrySchema.parse({
      turnId,
      worldState: structuredClone(this.context.worldState),
      eventPool: structuredClone(this.context.eventPool),
      cursor: this.context.cursor,
    });
    this.context = {
      ...this.context,
      snapshotStack: [...this.context.snapshotStack, entry],
    };
  }

  rollbackLastStep(): SnapshotEntry | null {
    const stack = this.context.snapshotStack;
    if (stack.length === 0) return null;
    const previous = stack[stack.length - 1];
    this.context = {
      ...this.context,
      worldState: structuredClone(previous.worldState),
      eventPool: structuredClone(previous.eventPool),
      cursor: previous.cursor,
      snapshotStack: stack.slice(0, -1),
    };
    return previous;
  }

  getSnapshotStackLength(): number {
    return this.context.snapshotStack.length;
  }

  /* --------------------------------------------------------------------------
   * MVP 单轮管线：快照 → 掷骰 → 提示词注入
   * ------------------------------------------------------------------------ */
  async runTurn(input: TurnInput): Promise<TurnResult> {
    const parsed = TurnInputSchema.parse(input);
    const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    this.context = { ...this.context, turnId };

    const errors: string[] = [];

    // Step 0: 快照保存
    await this.runHook('on_pre_turn_snapshot', { turnId }, errors);
    this.pushSnapshot(turnId);

    // Step 3: D20 裁决（MVP 管线在无提取器时直接使用输入中的 diceRequest）
    const diceRequest = parsed.diceRequest;
    const diceOutcomes = await this.runHook('on_dice_roll', diceRequest, errors);
    // 多个插件可叠加裁决；按注册顺序执行，最后一个结果视为最终裁决。
    const diceResult: DiceResult =
      diceOutcomes.length > 0 ? diceOutcomes[diceOutcomes.length - 1] : DEFAULT_DICE_RESULT;

    // Step 5: 提示词注入
    const promptFragments = await this.runHook(
      'on_prompt_build',
      {
        rawInput: parsed.rawInput,
        diceRequest,
        diceResult,
        worldState: this.context.worldState,
      },
      errors,
    );
    const promptFragment: string =
      promptFragments.length > 0
        ? promptFragments[promptFragments.length - 1]
        : '';

    if (errors.length > 0) {
      // 纯逻辑层不依赖 console，但允许调用方注入日志；MVP 阶段直接输出到内核调试通道。
      this.lastHookErrors = errors;
    }

    return { turnId, diceResult, promptFragment };
  }

  /** 最近一轮被校验拦截的钩子错误（调试用）。 */
  private lastHookErrors: string[] = [];
  getLastHookErrors(): readonly string[] {
    return this.lastHookErrors;
  }

  /** 读取当前上下文（只读快照，禁止外部直接篡改内核状态）。 */
  getContext(): Readonly<EngineContext> {
    return this.context;
  }
}
