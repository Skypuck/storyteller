import { defaultEngineContext, DiceRequest } from '../kernel/types';
import { EngineKernel } from '../kernel/EngineKernel';
import { createD20AdjudicatorPlugin } from '../plugins/d20-adjudicator';
import { rollD20 } from '../plugins/d20-adjudicator/d20';
import { FALLBACK_DIFFICULTY_EXTRACTION, DifficultyExtractor } from '../plugins/d20-adjudicator/types';
import { buildD20InjectionFragment } from '../prompts/d20-inject';
import { CleansingSession, CleansingSessionOptions } from '../pipeline/session';
import { ICleansingSession } from '../pipeline/types';
import {
  buildCleansedInputEntry,
  buildDiceResultEntry,
  buildDifficultyEntry,
  buildInjectedPromptEntry,
  buildRawInputEntry,
  buildStatusEntry,
} from '../visuals/entries';
import { renderOverlay } from '../visuals/overlay';
import { renderResultPanel } from '../visuals/result-panel';
import { OverlayState, PanelState } from '../visuals/types';
import {
  BridgeConfig,
  DEFAULT_BRIDGE_CONFIG,
  DEFAULT_VISUALIZATION_CONFIG,
  StatusBarState,
  VisualizationConfig,
} from './types';

/**
 * ============================================================================
 * 酒馆适配桥接层 — src/bridge/main.ts
 * ----------------------------------------------------------------------------
 * 本文件是「酒馆前端交互」的唯一收口（架构隔离红线 2）：
 *   - 这里可以出现 window / document / DOM / JS-Slash-Runner 全局 API；
 *   - src/kernel/ 与 src/plugins/ 下的代码绝不允许出现。
 * 职责（MVP + 清洗可视化 UI）：
 *   1. 挂载 D20 裁决插件到微内核；
 *   2. 装配固定难度提取器（standard + DC=12）——未来替换为轻量 LLM 清洗实现；
 *   3. 清洗会话：原输入 → 读说明/初步处理/工具链/组装/返回（可视化全程）；
 *   4. 双面板：独立浮层（清洗进行中 + 难度设置入口）+ 楼层内嵌面板（清洗结果）；
 *   5. 楼层 HTML 状态栏（简洁版，兼容 MVP）。
 * ============================================================================
 */

const DIFFICULTY_LABELS: Record<0 | 1 | 2, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

/** 引擎版本号（与 package.json / manifest.json 同步，见 DECISIONS.md）。 */
export const STORYTELLER_VERSION = '0.1.0';

/** 桥接启动去重标记（挂在 globalThis，防止扩展脚本被重复加载时启动两次）。 */
export const STORYTELLER_BRIDGE_STARTED_KEY = '__storyteller_bridge_started';

/** 运行时句柄挂载点（供扩展设置面板等外部 UI 调用难度设置）。 */
export const STORYTELLER_RUNTIME_KEY = '__storyteller_runtime';

/** 对外暴露的最小运行时句柄：查询/修改难度设置（下次清洗生效）。 */
export interface StorytellerRuntime {
  readonly version: string;
  setDifficulty: (difficulty: 0 | 1 | 2, targetDC: number) => void;
  getDifficulty: () => { difficulty: 0 | 1 | 2; targetDC: number };
}

/** 读取运行时句柄（桥接未启动时返回 null）。 */
export function getStorytellerRuntime(): StorytellerRuntime | null {
  const g = globalThis as Record<string, unknown>;
  const runtime = g[STORYTELLER_RUNTIME_KEY] as StorytellerRuntime | undefined;
  return runtime ?? null;
}

/**
 * 幂等启动：首次调用启动桥接并返回 true；重复调用直接返回 false。
 * 扩展通道（index.js 自启动）与 CDN 手动调用共用此入口，避免重复挂载。
 */
export function ensureBridgeStarted(
  config: BridgeConfig = DEFAULT_BRIDGE_CONFIG,
  vizConfig: VisualizationConfig = DEFAULT_VISUALIZATION_CONFIG,
): boolean {
  const g = globalThis as Record<string, unknown>;
  if (g[STORYTELLER_BRIDGE_STARTED_KEY] === true) return false;
  g[STORYTELLER_BRIDGE_STARTED_KEY] = true;
  startStorytellerBridge(config, vizConfig);
  return true;
}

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

/** 楼层 HTML 状态栏渲染（DOM 操作仅限本文件/visuals，符合红线 2）。 */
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
 * 清洗可视化装配：把清洗会话状态映射到双面板（浮层 + 内嵌面板）。
 */
export function createVisualizationBinding(
  session: ICleansingSession,
  config: BridgeConfig,
  vizConfig: VisualizationConfig,
  onDifficultyChange: (difficulty: 0 | 1 | 2, targetDC: number) => void,
): () => void {
  // 初始浮层（待机 + 难度设置条目）。
  const initialOverlay: OverlayState = {
    visible: true,
    status: 'idle',
    currentStepLabel: null,
    entries: [
      buildStatusEntry('待机，发送消息开始清洗'),
      buildDifficultyEntry(config.difficulty, config.targetDC),
    ],
    difficulty: config.difficulty,
    targetDC: config.targetDC,
  };
  renderOverlay(initialOverlay, vizConfig.overlayContainerId, onDifficultyChange);

  const unsubscribe = session.subscribe((state) => {
    // 浮层：进行中状态 + 难度设置始终可见（可插拔条目）。
    const overlay: OverlayState = {
      visible: true,
      status: state.status,
      currentStepLabel: state.currentStepLabel,
      entries: [
        ...(state.currentStepLabel
          ? [buildStatusEntry(`清洗中… ${state.currentStepLabel}`)]
          : state.status === 'done'
            ? [buildStatusEntry('清洗完成')]
            : state.status === 'error'
              ? [buildStatusEntry(`出错：${state.error ?? ''}`)]
              : [buildStatusEntry('待机')]),
        buildDifficultyEntry(config.difficulty, config.targetDC),
      ],
      difficulty: config.difficulty,
      targetDC: config.targetDC,
    };
    renderOverlay(overlay, vizConfig.overlayContainerId, onDifficultyChange);

    // 内嵌面板：清洗完成时渲染结果条目。
    if (state.status === 'done' && state.trace) {
      const panel: PanelState = {
        entries: [
          buildRawInputEntry(state.trace.rawInput),
          buildCleansedInputEntry(state.trace),
          buildDiceResultEntry(state.trace),
          buildInjectedPromptEntry(state.trace),
        ],
      };
      renderResultPanel(vizConfig.panelContainerId, panel);
    }
  });

  return unsubscribe;
}

/**
 * 酒馆适配入口：挂载引擎、装配清洗会话与双面板、监听酒馆事件。
 * 本函数由 JS-Slash-Runner 加载单文件产物后调用。
 */
export function startStorytellerBridge(
  config: BridgeConfig = DEFAULT_BRIDGE_CONFIG,
  vizConfig: VisualizationConfig = DEFAULT_VISUALIZATION_CONFIG,
): void {
  const kernel = createEngine(config);
  void kernel;

  // 活配置对象：难度设置入口直接改这里，下次清洗生效。
  // 注意：extractor 与会话都按引用读取该对象，改字段即生效，无需重建。
  const liveConfig: BridgeConfig = {
    difficulty: config.difficulty,
    targetDC: config.targetDC,
  };
  const extractor = createFixedDifficultyExtractor(liveConfig);

  // 清洗会话选项（与 liveConfig 同步，保证难度/DC 修改后下次 start 即用新值）。
  const sessionOptions: CleansingSessionOptions = {
    difficulty: liveConfig.difficulty,
    targetDC: liveConfig.targetDC,
    difficultyLabel: DIFFICULTY_LABELS[liveConfig.difficulty],
    extractor,
  };

  // 难度设置变更回调：更新活配置与会话选项（下次清洗生效）。
  const handleDifficultyChange = (difficulty: 0 | 1 | 2, targetDC: number): void => {
    const dc = Number.isFinite(targetDC) ? Math.min(20, Math.max(1, Math.round(targetDC))) : 12;
    liveConfig.difficulty = difficulty;
    liveConfig.targetDC = dc;
    sessionOptions.difficulty = difficulty;
    sessionOptions.targetDC = dc;
    sessionOptions.difficultyLabel = DIFFICULTY_LABELS[difficulty];
    console.debug('[Storyteller] 难度设置变更:', { difficulty, targetDC: dc });
  };

  // 对外暴露运行时句柄（供扩展设置面板调用）。
  (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
    version: STORYTELLER_VERSION,
    setDifficulty: handleDifficultyChange,
    getDifficulty: () => ({
      difficulty: liveConfig.difficulty,
      targetDC: liveConfig.targetDC,
    }),
  } satisfies StorytellerRuntime;

  // 清洗会话（对接既有契约；不新造清洗规则）。
  const session = new CleansingSession(sessionOptions);

  // 双面板绑定（浮层 + 内嵌面板；按引用读取 liveConfig，难度变更后自动展示新值）。
  createVisualizationBinding(session, liveConfig, vizConfig, handleDifficultyChange);

  // 事件监听：用户发送消息 → 启动清洗会话（浮层展示进行中 → 完成渲染内嵌面板）。
  const hookSendMessage = (rawInput: string): void => {
    try {
      session.start(rawInput);
    } catch (err) {
      console.error('[Storyteller] 清洗启动异常:', err);
    }
  };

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
