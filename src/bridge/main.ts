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
  SettingsState,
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

/**
 * ============================================================================
 * 酒馆适配桥接层 — src/bridge/main.ts
 * ----------------------------------------------------------------------------
 * 本文件是「酒馆前端交互」的唯一收口（架构隔离红线 2）：
 *   - 这里可以出现 window / document / DOM / JS-Slash-Runner 全局 API；
 *   - src/kernel/ 与 src/plugins/ 下的代码绝不允许出现。
 * 方向（owner 纠正）：**主依赖 = 酒馆助手（TavernHelper）**，不做原生酒馆兼容，
 * 不设降级分支。前提：用户必须安装酒馆助手（JS-Slash-Runner）。
 * 职责：
 *   1. 挂载 D20 裁决插件到微内核；
 *   2. 清洗会话（可视化全程）+ 微内核 runTurn（快照→掷骰→注入片段）；
 *   3. 事件走 TavernHelper.eventOn（USER_MESSAGE_RENDERED，天然给楼层号）；
 *   4. 面板经 TavernHelper.retrieveDisplayedMessage 真内嵌楼层；
 *   5. 注入走 TavernHelper.injectPrompts 真递裁决给模型；
 *   6. 浮层状态点（绿=注入成功 / 红=未注入 / 灰=未清洗）+ 注入行。
 * ============================================================================
 */

const DIFFICULTY_LABELS: Record<0 | 1 | 2, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

/** 引擎版本号（与 package.json / manifest.json 同步，见 DECISIONS.md）。 */
export const STORYTELLER_VERSION = '0.1.0';

/** 桥接启动去重标记（挂在 globalThis，防止扩展脚本被重复加载时启动两次）。 */
export const STORYTELLER_BRIDGE_STARTED_KEY = '__storyteller_bridge_started';

/** 运行时句柄挂载点（供扩展设置面板等外部 UI 调用难度设置）。 */
export const STORYTELLER_RUNTIME_KEY = '__storyteller_runtime';

/** 注入片段在酒馆助手注入表中的唯一 id（同名覆盖，避免多轮堆积）。 */
export const STORYTELLER_INJECT_ID = 'storyteller-d20-inject';

/** 对外暴露的最小运行时句柄：查询/修改难度设置（下次清洗生效）。 */
export interface StorytellerRuntime {
  readonly version: string;
  setDifficulty: (difficulty: 0 | 1 | 2, targetDC: number) => void;
  getDifficulty: () => { difficulty: 0 | 1 | 2; targetDC: number };
  /** 最近一次清洗产出的注入片段。 */
  getLastPromptFragment: () => string | null;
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
 * 校验 DiceRequest 合法性（内核 runTurn 会再次 Zod 校验，这里提前归一化）。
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

/** 楼层 HTML 状态栏渲染（容器不存在则自动创建；保留兼容 MVP 简洁条）。 */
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
    (state.injected ? '<div class="st-inject">裁决已注入主会话提示词</div>' : '');
}

/** 面板锚点结果：楼层号或降级位置。 */
export interface PanelAnchor {
  kind: 'floor' | 'degraded';
  messageId: number | null;
}

/** 用助手接口把面板挂到楼层；拿不到则挂 body（仅此一级降级，UI 显示）。 */
export function anchorPanelToFloor(
  messageId: number,
  th: TavernHelperLike,
  panelContainerId: string,
): PanelAnchor {
  if (typeof document === 'undefined') return { kind: 'degraded', messageId: null };
  const container = ensureContainer(panelContainerId);
  if (!container) return { kind: 'degraded', messageId: null };
  // 楼层 DOM：retrieveDisplayedMessage 返回 jQuery；有则 append，无则 body。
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

/**
 * 清洗可视化装配：把清洗会话状态映射到浮层 + 楼层内嵌面板。
 * 注入状态通过回调上报（浮层状态点/注入行由 overlay 渲染）。
 */
export function createVisualizationBinding(
  session: ICleansingSession,
  config: BridgeConfig,
  vizConfig: VisualizationConfig,
  onDifficultyChange: (difficulty: 0 | 1 | 2, targetDC: number) => void,
  onOpenSettings?: () => void,
  injectState?: { ok: boolean | null; chars: number; rollLabel: string },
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
    inject: injectState ?? { ok: null, chars: 0, rollLabel: '' },
  };
  renderOverlay(
    initialOverlay,
    vizConfig.overlayContainerId,
    onDifficultyChange,
    onOpenSettings,
    initialOverlay.inject,
  );

  const unsubscribe = session.subscribe((state) => {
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
      inject: injectState ?? { ok: null, chars: 0, rollLabel: '' },
    };
    renderOverlay(overlay, vizConfig.overlayContainerId, onDifficultyChange, onOpenSettings, overlay.inject);
  });

  return unsubscribe;
}

/**
 * 酒馆适配入口：挂载引擎、装配清洗会话、挂助手事件、接注入。
 * 前提：酒馆助手必须已安装（requireTavernHelper 启动即拦）。
 */
export function startStorytellerBridge(
  config: BridgeConfig = DEFAULT_BRIDGE_CONFIG,
  vizConfig: VisualizationConfig = DEFAULT_VISUALIZATION_CONFIG,
): void {
  // 非浏览器（Node/测试）：只演示，不依赖助手。
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    console.debug('[Storyteller] 非浏览器环境，使用控制台演示模式。');
    // 演示难度设置回路：暴露运行时句柄（供测试/调试调用），不挂事件。
    const live = { difficulty: config.difficulty, targetDC: config.targetDC };
    const setD = (difficulty: 0 | 1 | 2, targetDC: number): void => {
      live.difficulty = difficulty;
      live.targetDC = Number.isFinite(targetDC) ? Math.min(20, Math.max(1, Math.round(targetDC))) : 12;
    };
    (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
      version: STORYTELLER_VERSION,
      setDifficulty: setD,
      getDifficulty: () => ({ difficulty: live.difficulty, targetDC: live.targetDC }),
      getLastPromptFragment: () => null,
    } satisfies StorytellerRuntime;
    return;
  }

  // 主依赖：酒馆助手。缺失直接拦（不静默，不做原生降级）。
  let th: TavernHelperLike;
  try {
    th = requireTavernHelper();
  } catch (err) {
    console.error('[Storyteller]', String(err));
    // 浮层显示可读提示（即使没有助手，至少让用户看到原因）。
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

  const kernel = createEngine(config);

  // 活配置对象：难度设置入口直接改这里，下次清洗生效。
  const liveConfig: BridgeConfig = {
    difficulty: config.difficulty,
    targetDC: config.targetDC,
  };
  const extractor = createFixedDifficultyExtractor(liveConfig);
  const sessionOptions: CleansingSessionOptions = {
    difficulty: liveConfig.difficulty,
    targetDC: liveConfig.targetDC,
    difficultyLabel: DIFFICULTY_LABELS[liveConfig.difficulty],
    extractor,
  };

  // 独立设置浮窗状态。
  let settingsVisible = false;
  let settingsStatus: string | null = null;
  const renderSettings = (): void => {
    renderSettingsWindow(
      {
        visible: settingsVisible,
        settings: {
          difficulty: liveConfig.difficulty,
          targetDC: liveConfig.targetDC,
        },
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

  // 注入状态（浮层状态点：绿/红/灰）。
  const injectState = { ok: null as boolean | null, chars: 0, rollLabel: '' };

  function handleDifficultyChange(difficulty: 0 | 1 | 2, targetDC: number): void {
    const dc = Number.isFinite(targetDC) ? Math.min(20, Math.max(1, Math.round(targetDC))) : 12;
    liveConfig.difficulty = difficulty;
    liveConfig.targetDC = dc;
    sessionOptions.difficulty = difficulty;
    sessionOptions.targetDC = dc;
    sessionOptions.difficultyLabel = DIFFICULTY_LABELS[difficulty];
    settingsStatus = `已更新：难度 ${DIFFICULTY_LABELS[difficulty]} / DC ${dc}（下次清洗生效）`;
    if (settingsVisible) renderSettings();
    console.debug('[Storyteller] 难度设置变更:', { difficulty, targetDC: dc });
  }

  (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
    version: STORYTELLER_VERSION,
    setDifficulty: handleDifficultyChange,
    getDifficulty: () => ({
      difficulty: liveConfig.difficulty,
      targetDC: liveConfig.targetDC,
    }),
    getLastPromptFragment: () => injectState.ok ? '' : null,
  } satisfies StorytellerRuntime;

  // 清洗会话 + 双面板绑定。
  const session = new CleansingSession(sessionOptions);
  createVisualizationBinding(session, liveConfig, vizConfig, handleDifficultyChange, openSettings, injectState);
  const injectFragment = (fragment: string, diceRequest: DiceRequest, diceResult: { finalRoll: number; success: boolean; delta: number; critType: string }): void => {
    try {
      th.injectPrompts(
        [
          {
            id: STORYTELLER_INJECT_ID,
            position: 'in_chat',
            depth: 0,
            role: 'system',
            content: fragment,
            should_scan: false,
          },
        ],
        { once: false },
      );
      injectState.ok = true;
      injectState.chars = fragment.length;
      injectState.rollLabel = `掷 ${diceResult.finalRoll}/DC ${diceRequest.targetDC} · ${diceResult.success ? '成功' : '失败'}`;
      console.debug('[Storyteller] 已注入主会话:', injectState.rollLabel, `(${injectState.chars} 字)`);
    } catch (err) {
      injectState.ok = false;
      injectState.rollLabel = `掷 ${diceResult.finalRoll}/DC ${diceRequest.targetDC}`;
      console.error('[Storyteller] 注入失败:', String(err));
    }
  };

  // 用户消息渲染完成 → 清洗 + 裁决 + 注入 + 面板挂楼层。
  const hookUserMessage = (messageId: unknown): void => {
    const id = typeof messageId === 'number' ? messageId : null;
    // 拿该楼层用户文本（助手 getChatMessages(-1) 回退：事件不保证给文本）。
    let rawInput = '';
    try {
      const last = th.getChatMessages(-1);
      if (Array.isArray(last) && last.length > 0) rawInput = last[last.length - 1].message ?? '';
    } catch {
      rawInput = '';
    }
    if (!rawInput && id !== null) {
      // 保底：不阻塞清洗（空输入也能走链路）。
      rawInput = '(未读到文本)';
    }

    try {
      session.start(rawInput);
    } catch (err) {
      console.error('[Storyteller] 清洗启动异常:', err);
    }
    try {
      const diceRequest = sanitizeDiceRequest({
        ...extractor.extract(rawInput),
        difficulty: liveConfig.difficulty,
      });
      void kernel
        .runTurn({ rawInput, diceRequest })
        .then((result) => {
          const diceResult = result.diceResult ?? {
            finalRoll: 1,
            success: false,
            delta: 0,
            critType: 'none' as const,
          };
          console.debug('[Storyteller] D20 检定:', diceResult);
          injectFragment(result.promptFragment, diceRequest, diceResult);
          renderStatusBar({
            difficultyLabel: DIFFICULTY_LABELS[liveConfig.difficulty],
            targetDC: liveConfig.targetDC,
            finalRoll: diceResult.finalRoll,
            success: diceResult.success,
            delta: diceResult.delta,
            critType: diceResult.critType,
            injected: true,
          });
          // 面板：清洗完成时经助手挂到该楼层。
          if (id !== null) {
            const anchor = anchorPanelToFloor(id, th, vizConfig.panelContainerId);
            const trace = result
              ? { rawInput, steps: [], finalRequest: diceRequest, diceResult, promptFragment: result.promptFragment }
              : { rawInput, steps: [], finalRequest: diceRequest, diceResult, promptFragment: '' };
            const panel: PanelState = {
              entries: [
                buildRawInputEntry(rawInput),
                buildCleansedInputEntry(trace),
                buildDiceResultEntry(trace),
                buildInjectedPromptEntry(trace),
              ],
            };
            const targetId = anchor.kind === 'floor' ? `${vizConfig.panelContainerId}--${id}` : vizConfig.panelContainerId;
            renderResultPanel(targetId, panel);
            // 顶部标「已挂楼层 #n / 降级 body」。
            const banner = ensureContainer(targetId);
            if (banner) {
              const mark = document.createElement('div');
              mark.style.cssText = 'font-size:11px;color:#8a93a8;padding:2px 8px;';
              mark.textContent = anchor.kind === 'floor' ? `已挂楼层 #${id}` : '面板位置：降级 body';
              banner.prepend(mark);
            }
          }
        })
        .catch((err) => {
          console.error('[Storyteller] 内核执行异常:', err);
        });
    } catch (err) {
      console.error('[Storyteller] 裁决链路异常:', err);
    }
  };

  // 挂助手事件：USER_MESSAGE_RENDERED（楼层渲染完成后触发，天然给楼层号）。
  try {
    th.eventOn(TAVERN_EVENTS.USER_MESSAGE_RENDERED, (messageId) => hookUserMessage(messageId));
    console.debug(`[Storyteller] 已挂事件 ${TAVERN_EVENTS.USER_MESSAGE_RENDERED}`);
  } catch (err) {
    console.error('[Storyteller] 事件挂载失败:', String(err));
    // 备选事件（仍走助手）：MESSAGE_SENT。
    try {
      th.eventOn(TAVERN_EVENTS.MESSAGE_SENT, (messageId) => hookUserMessage(messageId));
      console.debug(`[Storyteller] 已挂事件 ${TAVERN_EVENTS.MESSAGE_SENT}`);
    } catch (err2) {
      console.error('[Storyteller] 两个助手事件都挂不上，清洗不会自动触发:', String(err2));
    }
  }
}
