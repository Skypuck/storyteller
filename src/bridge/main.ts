import { defaultEngineContext, DiceRequest } from '../kernel/types';
import { EngineKernel } from '../kernel/EngineKernel';
import { createD20AdjudicatorPlugin } from '../plugins/d20-adjudicator';
import { rollD20 } from '../plugins/d20-adjudicator/d20';
import { FALLBACK_DIFFICULTY_EXTRACTION, DifficultyExtractor } from '../plugins/d20-adjudicator/types';
import { buildD20InjectionFragment } from '../prompts/d20-inject';
import { BridgeConfig, DEFAULT_BRIDGE_CONFIG, StatusBarState } from './types';

/**
 * ============================================================================
 * 酒馆适配桥接层 — src/bridge/main.ts
 * ----------------------------------------------------------------------------
 * 本文件是「酒馆前端交互」的唯一收口（架构隔离红线 2）：
 *   - 这里可以出现 window / document / DOM / JS-Slash-Runner 全局 API；
 *   - src/kernel/ 与 src/plugins/ 下的代码绝不允许出现。
 * MVP 职责（任务书 5）：
 *   1. 挂载 D20 裁决插件到微内核；
 *   2. 装配固定难度提取器（standard + DC=12）——未来替换为轻量 LLM 清洗实现；
 *   3. 监听酒馆发送消息前事件，执行 D20 检定并注入提示词；
 *   4. 收到回复后在当前消息楼层渲染简洁 HTML 状态栏（难度/点数/成败/程度）。
 * ============================================================================
 */

/**
 * MVP 固定难度提取器：无论用户输入什么，都返回 standard + DC=12。
 * 实现 DifficultyExtractor 标准契约，未来由轻量 LLM 清洗器插件替换（owner 指示 ①）。
 */
export function createFixedDifficultyExtractor(config: BridgeConfig): DifficultyExtractor {
  return {
    id: 'fixed-difficulty-extractor',
    extract: (rawInput: string) => {
      // 忽略输入，固定返回；但保留 rawInput 以对齐契约（未来 LLM 清洗器使用）。
      void rawInput;
      return {
        expressionType: FALLBACK_DIFFICULTY_EXTRACTION.expressionType,
        targetDC: config.targetDC,
        advantageState: FALLBACK_DIFFICULTY_EXTRACTION.advantageState,
        forcedOutcome: FALLBACK_DIFFICULTY_EXTRACTION.forcedOutcome,
      };
    },
  };
}

/** 组装微内核 + D20 插件的完整引擎。 */
export function createEngine(config: BridgeConfig = DEFAULT_BRIDGE_CONFIG): EngineKernel {
  const kernel = new EngineKernel(defaultEngineContext(config.difficulty));
  kernel.registerPlugin(createD20AdjudicatorPlugin());
  return kernel;
}

/**
 * 校验 DiceRequest 合法性（内核 runTurn 会再次 Zod 校验，这里提前归一化，
 * 保证注入模板拿到的始终是合法契约）。
 */
function sanitizeDiceRequest(raw: Partial<DiceRequest>): DiceRequest {
  return {
    difficulty: raw.difficulty === 0 || raw.difficulty === 1 || raw.difficulty === 2 ? raw.difficulty : 1,
    targetDC: typeof raw.targetDC === 'number' && Number.isInteger(raw.targetDC)
      ? Math.min(20, Math.max(1, raw.targetDC))
      : 12,
    advantageState: raw.advantageState === 'normal' || raw.advantageState === 'advantage' || raw.advantageState === 'disadvantage'
      ? raw.advantageState
      : 'normal',
    forcedOutcome: raw.forcedOutcome === 'none' || raw.forcedOutcome === 'auto_success' || raw.forcedOutcome === 'auto_fail'
      ? raw.forcedOutcome
      : 'none',
    expressionType: raw.expressionType === 'deterministic' || raw.expressionType === 'uncertain'
      ? raw.expressionType
      : 'uncertain',
  };
}

/** 楼层 HTML 状态栏渲染（DOM 操作仅限本文件，符合红线 2）。 */
export function renderStatusBar(state: StatusBarState): void {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('storyteller-statusbar');
  if (!container) return;
  const resultLine =
    state.finalRoll === null
      ? '<div class="st-result">待检定…</div>'
      : `<div class="st-result ${state.success ? 'st-ok' : 'st-fail'}">` +
        `掷 ${state.finalRoll} / DC ${state.targetDC} — ${state.success ? '成功' : '失败'}` +
        `${state.critType === 'nat20' ? '（大成功）' : state.critType === 'nat1' ? '（大失败）' : ''}` +
        ` · 程度 ${state.delta}</div>`;
  container.innerHTML =
    `<div class="st-bar">Storyteller · ${state.difficultyLabel}档</div>` +
    resultLine +
    (state.injected ? '<div class="st-inject">裁决已注入主会话提示词</div>' : '');
}

/**
 * MVP 适配入口：挂载引擎并监听酒馆事件。
 * 本函数由 JS-Slash-Runner 加载单文件产物后调用。
 */
export function startStorytellerBridge(config: BridgeConfig = DEFAULT_BRIDGE_CONFIG): void {
  const kernel = createEngine(config);
  const extractor = createFixedDifficultyExtractor(config);

  // 注入到主会话的裁决片段（纯字符串，经 rollD20 确定性结算）。
  const runAdjudication = (rawInput: string): { diceResult: ReturnType<typeof rollD20>; fragment: string } => {
    const extraction = extractor.extract(rawInput);
    const diceRequest = sanitizeDiceRequest({
      ...extraction,
      difficulty: config.difficulty,
    });
    const diceResult = rollD20(diceRequest);
    const fragment = buildD20InjectionFragment({
      difficultyLabel: config.difficulty === 0 ? '休闲' : config.difficulty === 1 ? '标准' : '铁人',
      diceRequest,
      diceResult,
    });
    return { diceResult, fragment };
  };

  // MVP：固定难度 + DC=12，直接调用微内核 runTurn（快照 → 掷骰 → 注入）。
  // 事件监听使用酒馆全局事件（JS-Slash-Runner 环境）——仅在适配层出现。
  const hookSendMessage = (rawInput: string): void => {
    try {
      const extraction = extractor.extract(rawInput);
      const diceRequest = sanitizeDiceRequest({
        ...extraction,
        difficulty: config.difficulty,
      });
      void kernel
        .runTurn({ rawInput, diceRequest })
        .then((result) => {
          console.debug('[Storyteller] D20 检定:', result.diceResult);
          console.debug('[Storyteller] 注入片段:', result.promptFragment);
          // 状态栏初始状态（待回复后刷新为最终结果）。
          renderStatusBar({
            difficultyLabel: config.difficulty === 0 ? '休闲' : config.difficulty === 1 ? '标准' : '铁人',
            targetDC: config.targetDC,
            finalRoll: result.diceResult ? result.diceResult.finalRoll : null,
            success: result.diceResult ? result.diceResult.success : null,
            delta: result.diceResult ? result.diceResult.delta : null,
            critType: result.diceResult ? result.diceResult.critType : 'none',
            injected: true,
          });
        })
        .catch((err) => {
          console.error('[Storyteller] 内核执行异常:', err);
        });
    } catch (err) {
      console.error('[Storyteller] 事件处理异常:', err);
    }
  };

  // JS-Slash-Runner 事件监听（适配层收口；若环境未提供全局事件，则退化为控制台演示）。
  const tavernHelper = (globalThis as Record<string, unknown>).TavernHelper as
    | { eventOn?: (event: string, cb: (args: { message?: unknown }) => void) => void }
    | undefined;
  if (tavernHelper?.eventOn) {
    tavernHelper.eventOn('message_sent', (args) => {
      const msg = (args?.message as { content?: string } | undefined)?.content;
      if (typeof msg === 'string') hookSendMessage(msg);
    });
  } else {
    console.debug('[Storyteller] 未检测到 JS-Slash-Runner 全局事件，使用控制台演示模式。');
    const demo = '我尝试撬开这扇门';
    console.debug('[Storyteller] 演示输入:', demo);
    hookSendMessage(demo);
  }
}
