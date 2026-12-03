import { defaultEngineContext, DiceRequest } from '../kernel/types';
import { EngineKernel } from '../kernel/EngineKernel';
import { createD20AdjudicatorPlugin } from '../plugins/d20-adjudicator';
import { FALLBACK_DIFFICULTY_EXTRACTION, DifficultyExtractor } from '../plugins/d20-adjudicator/types';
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
import { ensureContainer } from '../visuals/containers';
import { renderOverlay } from '../visuals/overlay';
import { renderResultPanel } from '../visuals/result-panel';
import {
  SETTINGS_WINDOW_CONTAINER_ID,
  renderSettingsWindow,
  resolveSettingsState,
} from '../visuals/settings-window';
import { OverlayState, PanelState } from '../visuals/types';
import {
  BridgeConfig,
  DEFAULT_BRIDGE_CONFIG,
  DEFAULT_VISUALIZATION_CONFIG,
  StatusBarState,
  VisualizationConfig,
} from './types';
import { TAVERN_EVENTS, TavernHelperLike, requireTavernHelper } from './tavern';
import { runCleansingSession } from './cleanse-session';
import { installGenerateInterceptor, InterceptOutcome } from './interceptor';

/**
 * ============================================================================
 * 酒馆适配桥接层 — src/bridge/main.ts
 * ----------------------------------------------------------------------------
 * 主依赖 = 酒馆助手（TavernHelper）；不做原生兼容、不设降级分支。
 * 核心链路（owner 架构要求）：
 *   用户发送 → 【生成前拦截】**独立会话清洗**（generateRaw 静默）
 *   → 结构化判定 Zod 校验 → **直接喂 D20 掷骰器** → 掷骰结果 + 清洗文本
 *   **写回 options.user_input** → 主模型生成 → 楼层可视化面板。
 * 失败（超时/非 JSON/Zod 不通过）一律放行原输入，绝不阻塞主模型。
 * ============================================================================
 */

const DIFFICULTY_LABELS: Record<0 | 1 | 2, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

/** 引擎版本号（与 package.json / manifest.json 同步）。 */
export const STORYTELLER_VERSION = '0.1.0';

/** 桥接启动去重标记。 */
export const STORYTELLER_BRIDGE_STARTED_KEY = '__storyteller_bridge_started';

/** 运行时句柄挂载点。 */
export const STORYTELLER_RUNTIME_KEY = '__storyteller_runtime';

/** 对外暴露的最小运行时句柄。 */
export interface StorytellerRuntime {
  readonly version: string;
  setDifficulty: (difficulty: 0 | 1 | 2, targetDC: number) => void;
  getDifficulty: () => { difficulty: 0 | 1 | 2; targetDC: number };
  /** 最近一次清洗写回的文本（未清洗时为 null）。 */
  getLastCleansedInput: () => string | null;
}

/** 读取运行时句柄（桥接未启动时返回 null）。 */
export function getStorytellerRuntime(): StorytellerRuntime | null {
  const g = globalThis as Record<string, unknown>;
  const runtime = g[STORYTELLER_RUNTIME_KEY] as StorytellerRuntime | undefined;
  return runtime ?? null;
}

/** 幂等启动（扩展自启动与 CDN 手动调用共用）。 */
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

/** 固定难度提取器（保留为兼容契约；实际清洗由独立会话完成）。 */
export function createFixedDifficultyExtractor(config: BridgeConfig): DifficultyExtractor {
  return {
    id: 'fixed-difficulty-extractor',
    extract: (rawInput: string) => {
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

/** 组装微内核 + D20 插件。 */
export function createEngine(config: BridgeConfig = DEFAULT_BRIDGE_CONFIG): EngineKernel {
  const kernel = new EngineKernel(defaultEngineContext(config.difficulty));
  kernel.registerPlugin(createD20AdjudicatorPlugin());
  return kernel;
}

/** 归一化 DiceRequest（防越界）。 */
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

/** 楼层状态栏渲染（容器不存在则自动创建）。 */
export function renderStatusBar(state: StatusBarState): void {
  if (typeof document === 'undefined') return;
  const container = ensureContainer('storyteller-statusbar');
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
    (state.injected ? '<div class="st-inject">裁决已随清洗结果交给主模型</div>' : '');
}

/** 面板锚点结果。 */
export interface PanelAnchor {
  kind: 'floor' | 'degraded';
  messageId: number | null;
}

/** 用助手接口把面板挂到楼层；拿不到则挂 body（UI 显示降级）。 */
export function anchorPanelToFloor(
  messageId: number,
  th: TavernHelperLike,
  panelContainerId: string,
): PanelAnchor {
  if (typeof document === 'undefined') return { kind: 'degraded', messageId: null };
  const container = ensureContainer(panelContainerId);
  if (!container) return { kind: 'degraded', messageId: null };
  try {
    const floorEl = th.retrieveDisplayedMessage(messageId);
    if (floorEl && typeof floorEl.append === 'function') {
      floorEl.append(container as never);
      return { kind: 'floor', messageId };
    }
  } catch (err) {
    console.debug('[Storyteller] retrieveDisplayedMessage 失败，降级 body:', String(err));
  }
  document.body.appendChild(container);
  return { kind: 'degraded', messageId: null };
}

/** 清洗状态（浮层状态点）。 */
export interface CleanseStatus {
  /** null=待清洗（灰）；true=已清洗并已交给主模型（绿）；false=清洗失败已直通（红）。 */
  ok: boolean | null;
  /** 写回文本长度。 */
  chars: number;
  /** 裁决摘要，如「掷 15/DC 12 · 成功」。 */
  rollLabel: string;
}

/**
 * 酒馆适配入口。
 */
export function startStorytellerBridge(
  config: BridgeConfig = DEFAULT_BRIDGE_CONFIG,
  vizConfig: VisualizationConfig = DEFAULT_VISUALIZATION_CONFIG,
): void {
  // 非浏览器（Node/测试）：只暴露运行时句柄供测试。
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    console.debug('[Storyteller] 非浏览器环境，使用控制台演示模式。');
    const live = { difficulty: config.difficulty, targetDC: config.targetDC };
    (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
      version: STORYTELLER_VERSION,
      setDifficulty: (difficulty: 0 | 1 | 2, targetDC: number) => {
        live.difficulty = difficulty;
        live.targetDC = Number.isFinite(targetDC)
          ? Math.min(20, Math.max(1, Math.round(targetDC)))
          : 12;
      },
      getDifficulty: () => ({ difficulty: live.difficulty, targetDC: live.targetDC }),
      getLastCleansedInput: () => null,
    } satisfies StorytellerRuntime;
    return;
  }

  // 主依赖：酒馆助手。缺失直接提示（不静默）。
  let th: TavernHelperLike;
  try {
    th = requireTavernHelper();
  } catch (err) {
    console.error('[Storyteller]', String(err));
    renderOverlay(
      {
        visible: true,
        status: 'error',
        currentStepLabel: null,
        entries: [buildStatusEntry(String(err))],
        difficulty: config.difficulty,
        targetDC: config.targetDC,
        inject: { ok: null, chars: 0, rollLabel: '' },
      },
      vizConfig.overlayContainerId,
      () => undefined,
    );
    return;
  }

  void createEngine(config); // 引擎保留（快照/插件体系），裁决直接走 rollD20

  const liveConfig: BridgeConfig = {
    difficulty: config.difficulty,
    targetDC: config.targetDC,
  };

  // 独立设置浮窗。
  let settingsVisible = false;
  let settingsStatus: string | null = null;
  const renderSettings = (): void => {
    renderSettingsWindow(
      {
        visible: settingsVisible,
        settings: { difficulty: liveConfig.difficulty, targetDC: liveConfig.targetDC },
        statusLine: settingsStatus,
      },
      handleDifficultyChange,
      () => {
        settingsVisible = false;
        renderSettings();
      },
      SETTINGS_WINDOW_CONTAINER_ID,
    );
  };
  const openSettings = (): void => {
    settingsVisible = true;
    renderSettings();
  };

  // 清洗状态 + 最近一次写回文本。
  let cleanseStatus: CleanseStatus = { ok: null, chars: 0, rollLabel: '' };
  let lastCleansedInput: string | null = null;

  // 浮层（标题栏 ⚙ + 清洗状态点 + 难度设置条目）。
  const renderIdleOverlay = (): void => {
    const overlay: OverlayState = {
      visible: true,
      status: cleanseStatus.ok === null ? 'idle' : cleanseStatus.ok ? 'done' : 'error',
      currentStepLabel: null,
      entries: [
        buildStatusEntry(
          cleanseStatus.ok === null
            ? '待机，发送消息开始清洗'
            : cleanseStatus.ok
              ? '清洗完成，已交给主模型'
              : '清洗失败，已放行原输入',
        ),
        buildDifficultyEntry(liveConfig.difficulty, liveConfig.targetDC),
      ],
      difficulty: liveConfig.difficulty,
      targetDC: liveConfig.targetDC,
      inject: cleanseStatus,
    };
    renderOverlay(overlay, vizConfig.overlayContainerId, handleDifficultyChange, openSettings, cleanseStatus);
  };
  renderIdleOverlay();

  function handleDifficultyChange(difficulty: 0 | 1 | 2, targetDC: number): void {
    const dc = Number.isFinite(targetDC) ? Math.min(20, Math.max(1, Math.round(targetDC))) : 12;
    liveConfig.difficulty = difficulty;
    liveConfig.targetDC = dc;
    settingsStatus = `已更新：难度 ${DIFFICULTY_LABELS[difficulty]} / DC ${dc}（下次清洗生效）`;
    if (settingsVisible) renderSettings();
    renderIdleOverlay();
    console.debug('[Storyteller] 难度设置变更:', { difficulty, targetDC: dc });
  }

  (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
    version: STORYTELLER_VERSION,
    setDifficulty: handleDifficultyChange,
    getDifficulty: () => ({ difficulty: liveConfig.difficulty, targetDC: liveConfig.targetDC }),
    getLastCleansedInput: () => lastCleansedInput,
  } satisfies StorytellerRuntime;

  // 可观察清洗会话（驱动浮层步骤展示；与下面的真实会话并行，仅用于可视化）。
  const vizSessionOptions: CleansingSessionOptions = {
    difficulty: liveConfig.difficulty,
    targetDC: liveConfig.targetDC,
    difficultyLabel: DIFFICULTY_LABELS[liveConfig.difficulty],
    extractor: createFixedDifficultyExtractor(liveConfig),
  };
  const vizSession: ICleansingSession = new CleansingSession(vizSessionOptions);

  /** 清洗处理器：独立会话 → Zod → 掷骰 → 写回文本。失败放行原输入。 */
  const cleanseHandler = async (rawInput: string): Promise<InterceptOutcome> => {
    // 浮层进入「清洗中」。
    cleanseStatus = { ok: null, chars: 0, rollLabel: '' };
    const cleansingOverlay: OverlayState = {
      visible: true,
      status: 'cleansing',
      currentStepLabel: '独立会话清洗中…',
      entries: [
        buildStatusEntry('独立会话清洗中…'),
        buildDifficultyEntry(liveConfig.difficulty, liveConfig.targetDC),
      ],
      difficulty: liveConfig.difficulty,
      targetDC: liveConfig.targetDC,
      inject: cleanseStatus,
    };
    renderOverlay(cleansingOverlay, vizConfig.overlayContainerId, handleDifficultyChange, openSettings, cleanseStatus);
    vizSession.start(rawInput);

    try {
      const outcome = await runCleansingSession(
        th,
        rawInput,
        { difficulty: liveConfig.difficulty, targetDC: liveConfig.targetDC },
      );

      lastCleansedInput = outcome.writeBackText;
      cleanseStatus = {
        ok: true,
        chars: outcome.writeBackText.length,
        rollLabel: `掷 ${outcome.diceResult.finalRoll}/DC ${outcome.request.targetDC} · ${outcome.diceResult.success ? '成功' : '失败'}`,
      };
      console.debug(
        '[Storyteller] 清洗完成 → 已写回主模型输入:',
        cleanseStatus.rollLabel,
        `(${cleanseStatus.chars} 字)`,
        outcome.judgment.actionDescription,
      );

      // 面板：等主模型回合开始后按楼层渲染（此处先暂存，渲染在下一次楼层事件）。
      renderCleansePanel(null, rawInput, outcome);
      renderIdleOverlay();

      return {
        cleansed: true,
        rawInput,
        finalInput: outcome.writeBackText,
      };
    } catch (err) {
      // 失败即放行原输入（绝不阻塞主模型）。
      cleanseStatus = { ok: false, chars: 0, rollLabel: '清洗失败，已直通原输入' };
      console.warn('[Storyteller] 清洗失败，放行原输入:', String(err));
      renderIdleOverlay();
      return { cleansed: false, rawInput, finalInput: rawInput, error: String(err) };
    }
  };

  /** 渲染清洗面板（messageId=null 时挂 body，待楼层事件再重挂）。 */
  function renderCleansePanel(
    messageId: number | null,
    rawInput: string,
    outcome: Awaited<ReturnType<typeof runCleansingSession>>,
  ): void {
    const anchor = messageId !== null
      ? anchorPanelToFloor(messageId, th, vizConfig.panelContainerId)
      : { kind: 'degraded' as const, messageId: null };
    const targetId = anchor.kind === 'floor' && messageId !== null
      ? `${vizConfig.panelContainerId}--${messageId}`
      : vizConfig.panelContainerId;

    const dockedTrace = {
      rawInput,
      steps: [],
      judgment: outcome.judgment,
      finalRequest: outcome.request,
      diceResult: outcome.diceResult,
      promptFragment: outcome.writeBackText,
    };
    const panel: PanelState = {
      entries: [
        buildRawInputEntry(rawInput),
        buildCleansedInputEntry(dockedTrace),
        buildDiceResultEntry(dockedTrace),
        buildInjectedPromptEntry(dockedTrace),
      ],
    };
    renderResultPanel(targetId, panel);

    const banner = ensureContainer(targetId);
    if (banner) {
      const mark = document.createElement('div');
      mark.style.cssText = 'font-size:11px;color:#8a93a8;padding:2px 8px;';
      mark.textContent = anchor.kind === 'floor' && messageId !== null
        ? `已挂楼层 #${messageId}`
        : '面板位置：等待楼层/降级 body';
      banner.prepend(mark);
    }
  }

  // 安装生成前拦截器（核心：先清洗再交给主模型）。
  const uninstall = installGenerateInterceptor(th, cleanseHandler);
  console.debug('[Storyteller] 生成前拦截已安装；发送消息将先经独立会话清洗。');

  // 楼层事件：主模型回合结束后把最近一次清洗结果挂到该楼层（可视化）。
  try {
    th.eventOn(TAVERN_EVENTS.USER_MESSAGE_RENDERED, (messageId) => {
      const id = typeof messageId === 'number' ? messageId : null;
      if (id === null || lastCleansedInput === null) return;
      try {
        const anchor = anchorPanelToFloor(id, th, vizConfig.panelContainerId);
        const targetId = anchor.kind === 'floor' ? `${vizConfig.panelContainerId}--${id}` : vizConfig.panelContainerId;
        const banner = ensureContainer(targetId);
        if (banner) {
          const mark = document.createElement('div');
          mark.style.cssText = 'font-size:11px;color:#8a93a8;padding:2px 8px;';
          mark.textContent = anchor.kind === 'floor' ? `已挂楼层 #${id}` : '面板位置：降级 body';
          banner.prepend(mark);
        }
        renderStatusBar({
          difficultyLabel: DIFFICULTY_LABELS[liveConfig.difficulty],
          targetDC: liveConfig.targetDC,
          finalRoll: null,
          success: null,
          delta: null,
          critType: 'none',
          injected: cleanseStatus.ok === true,
        });
      } catch (err) {
        console.debug('[Storyteller] 楼层面板挂载失败:', String(err));
      }
    });
    console.debug(`[Storyteller] 已挂楼层事件 ${TAVERN_EVENTS.USER_MESSAGE_RENDERED}`);
  } catch (err) {
    console.warn('[Storyteller] 楼层事件挂载失败（面板可能不显示）:', String(err));
  }

  // 卸载钩子（页面卸载时恢复原 generateRaw）。
  window.addEventListener('pagehide', () => uninstall(), { once: true });
}
