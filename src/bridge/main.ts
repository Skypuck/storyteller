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
import {
  NATIVE_EVENT_PRIORITY,
  probeHostCapabilities,
  readLastUserMessage,
  waitForHostReady,
} from './host';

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
  /** 最近一次清洗产出的注入片段（供面板/调试/后续注入点使用）。 */
  getLastPromptFragment: () => string | null;
}

/** 扩展设置持久化键（extensionSettings[STORYTELLER_SETTINGS_KEY]）。 */
export const STORYTELLER_SETTINGS_KEY = 'storyteller';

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

/** 楼层 HTML 状态栏渲染（容器不存在则自动创建，DOM 操作仅限本文件/visuals）。 */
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

/**
 * 清洗可视化装配：把清洗会话状态映射到双面板（浮层 + 内嵌面板）。
 */
export function createVisualizationBinding(
  session: ICleansingSession,
  config: BridgeConfig,
  vizConfig: VisualizationConfig,
  onDifficultyChange: (difficulty: 0 | 1 | 2, targetDC: number) => void,
  onOpenSettings?: () => void,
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
  renderOverlay(initialOverlay, vizConfig.overlayContainerId, onDifficultyChange, onOpenSettings);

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
    renderOverlay(overlay, vizConfig.overlayContainerId, onDifficultyChange, onOpenSettings);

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

/** 从宿主读取 SillyTavern 上下文（不可用返回 null，不抛异常）。 */
function getSTContext(): Record<string, unknown> | null {
  try {
    const g = globalThis as Record<string, unknown>;
    const st = g['SillyTavern'] as Record<string, unknown> | undefined;
    const getContext = st?.['getContext'] as (() => unknown) | undefined;
    if (typeof getContext !== 'function') return null;
    const ctx = getContext() as Record<string, unknown> | null | undefined;
    return ctx ?? null;
  } catch {
    return null;
  }
}

/** 从 extensionSettings 读取持久化难度（读不到返回 null）。 */
function loadPersistedSettings(): SettingsState | null {
  try {
    const ctx = getSTContext();
    const store = ctx?.['extensionSettings'] as Record<string, unknown> | undefined;
    const stored = store?.[STORYTELLER_SETTINGS_KEY];
    if (typeof stored === 'undefined') return null;
    return resolveSettingsState(stored);
  } catch {
    return null;
  }
}

/** 难度持久化进 extensionSettings（best-effort，失败只打日志）。 */
function persistDifficultySettings(difficulty: 0 | 1 | 2, targetDC: number): void {
  try {
    const ctx = getSTContext();
    if (!ctx) return;
    const store = ctx['extensionSettings'] as Record<string, unknown> | undefined;
    const save = ctx['saveSettingsDebounced'] as (() => void) | undefined;
    if (!store) return;
    store[STORYTELLER_SETTINGS_KEY] = { difficulty, targetDC };
    if (typeof save === 'function') save();
  } catch (err) {
    console.debug('[Storyteller] 难度持久化失败（已忽略）:', String(err));
  }
}

/**
 * 挂载原生消息事件：按 NATIVE_EVENT_PRIORITY 试挂首个可用事件。
 * @returns 挂上的事件名；无可用返回 null。
 */
function armNativeEvents(
  ctx: Record<string, unknown>,
  onUserText: (text: string) => void,
): string | null {
  const es = ctx['eventSource'] as { on?: (event: string, cb: (id?: unknown) => void) => void } | undefined;
  const et = ctx['eventTypes'] as Record<string, unknown> | undefined;
  if (!es || typeof es.on !== 'function' || !et) return null;
  const keys = Object.keys(et);
  console.debug('[Storyteller] 宿主事件枚举:', keys.length > 0 ? keys.join(',') : '(空)');
  for (const name of NATIVE_EVENT_PRIORITY) {
    const ev = et[name];
    if (typeof ev !== 'string' || ev.length === 0) continue;
    try {
      es.on(ev, (messageId) => {
        const text = readLastUserMessage(ctx);
        if (typeof text === 'string' && text.length > 0) {
          onUserText(text);
        } else {
          console.debug(`[Storyteller] 事件 ${name} 触发但未读到用户文本（id=${String(messageId)}），已跳过。`);
        }
      });
      return name;
    } catch (err) {
      console.debug(`[Storyteller] 订阅原生事件 ${name} 失败:`, String(err));
    }
  }
  return null;
}

/**
 * 酒馆适配入口：挂载引擎、装配清洗会话与双面板、监听酒馆事件。
 * 本函数由扩展自启动入口调用；CDN 手动调用亦可。
 * 浏览器内：等宿主就绪 → 挂原生事件（TavernHelper 只作备选）→ 全程日志。
 * 非浏览器（Node/测试）：沿用演示模式（无 DOM，不挂载）。
 */
export function startStorytellerBridge(
  config: BridgeConfig = DEFAULT_BRIDGE_CONFIG,
  vizConfig: VisualizationConfig = DEFAULT_VISUALIZATION_CONFIG,
): void {
  const kernel = createEngine(config);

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

  // 持久化难度优先：酒馆里存过就用存过的（官方 extensionSettings 机制）。
  const persisted = loadPersistedSettings();
  if (persisted) {
    liveConfig.difficulty = persisted.difficulty;
    liveConfig.targetDC = persisted.targetDC;
    sessionOptions.difficulty = persisted.difficulty;
    sessionOptions.targetDC = persisted.targetDC;
    sessionOptions.difficultyLabel = DIFFICULTY_LABELS[persisted.difficulty];
    console.debug('[Storyteller] 已载入持久化难度:', persisted);
  }

  // 最近一次注入片段（面板展示 + 调试 + 后续注入点共用）。
  let lastPromptFragment: string | null = null;

  // 独立设置浮窗状态（owner 补充要求：独立浮窗，不只放扩展设置区）。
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

  // 难度设置变更回调：更新活配置与会话选项（下次清洗生效）+ 持久化 + 刷新设置浮窗。
  function handleDifficultyChange(difficulty: 0 | 1 | 2, targetDC: number): void {
    const dc = Number.isFinite(targetDC) ? Math.min(20, Math.max(1, Math.round(targetDC))) : 12;
    liveConfig.difficulty = difficulty;
    liveConfig.targetDC = dc;
    sessionOptions.difficulty = difficulty;
    sessionOptions.targetDC = dc;
    sessionOptions.difficultyLabel = DIFFICULTY_LABELS[difficulty];
    persistDifficultySettings(difficulty, dc);
    settingsStatus = `已更新：难度 ${DIFFICULTY_LABELS[difficulty]} / DC ${dc}（下次清洗生效）`;
    if (settingsVisible) renderSettings();
    console.debug('[Storyteller] 难度设置变更:', { difficulty, targetDC: dc });
  }

  // 对外暴露运行时句柄（供扩展设置面板/独立浮窗调用）。
  (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
    version: STORYTELLER_VERSION,
    setDifficulty: handleDifficultyChange,
    getDifficulty: () => ({
      difficulty: liveConfig.difficulty,
      targetDC: liveConfig.targetDC,
    }),
    getLastPromptFragment: () => lastPromptFragment,
  } satisfies StorytellerRuntime;

  // 清洗会话（对接既有契约；不新造清洗规则）。
  const session = new CleansingSession(sessionOptions);

  // 双面板绑定（浮层 + 内嵌面板；按引用读取 liveConfig，难度变更后自动展示新值）。
  // 浮层标题栏 ⚙ 按钮打开独立设置浮窗。
  createVisualizationBinding(session, liveConfig, vizConfig, handleDifficultyChange, openSettings);

  // 注入片段交付：持久化 + 日志 + 面板（调查根因 3 的保底链路，不静默）。
  // 全自动注入主会话请求体的接入点，需酒馆实测确认（见实测清单），二期再收口。
  const deliverPromptFragment = (fragment: string): void => {
    lastPromptFragment = fragment;
    try {
      const ctx = getSTContext();
      const store = ctx?.['extensionSettings'] as Record<string, unknown> | undefined;
      const save = ctx?.['saveSettingsDebounced'] as (() => void) | undefined;
      if (store) {
        const prev = resolveSettingsState(store[STORYTELLER_SETTINGS_KEY]);
        store[STORYTELLER_SETTINGS_KEY] = { ...prev, lastInjectAt: new Date().toISOString() };
        if (typeof save === 'function') save();
      }
    } catch (err) {
      console.debug('[Storyteller] 注入片段落盘失败（已忽略）:', String(err));
    }
    console.debug('[Storyteller] 本轮注入片段:', fragment);
  };

  // 用户输入 → 清洗会话（可视化）+ 微内核裁决链路（快照→掷骰→注入片段）。
  const hookSendMessage = (rawInput: string): void => {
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
          console.debug('[Storyteller] D20 检定:', result.diceResult);
          deliverPromptFragment(result.promptFragment);
          renderStatusBar({
            difficultyLabel: DIFFICULTY_LABELS[liveConfig.difficulty],
            targetDC: liveConfig.targetDC,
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
      console.error('[Storyteller] 裁决链路异常:', err);
    }
  };

  // 非浏览器环境（Node/测试）：沿用演示模式，不挂载宿主事件。
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    console.debug('[Storyteller] 非浏览器环境，使用控制台演示模式。');
    hookSendMessage('我尝试撬开这扇门');
    return;
  }

  // 浏览器环境：等宿主就绪 → 挂事件（原生优先，TavernHelper 备选）→ 全程日志。
  void (async () => {
    const caps = await waitForHostReady({ log: (m) => console.debug(m) });
    console.debug(
      '[Storyteller] 宿主探测结果:',
      JSON.stringify({
        ST: caps.hasSillyTavern,
        GC: caps.hasGetContext,
        Ext: caps.hasExtensionSettings,
        Evt: caps.hasEventSource,
        Save: caps.hasSaveFn,
        TH: caps.hasTavernHelperEventOn,
        eventKeys: caps.eventTypeKeys,
      }),
    );

    let armedDesc = 'none';
    const ctx = getSTContext();
    if (ctx) {
      const picked = armNativeEvents(ctx, hookSendMessage);
      if (picked) armedDesc = `native:${picked}`;
    }
    if (armedDesc === 'none') {
      const tavernHelper = (globalThis as Record<string, unknown>).TavernHelper as
        | { eventOn?: (event: string, cb: (args: { message?: unknown }) => void) => void }
        | undefined;
      if (typeof tavernHelper?.eventOn === 'function') {
        try {
          tavernHelper.eventOn('message_sent', (args) => {
            const msg = (args?.message as { content?: string } | undefined)?.content;
            if (typeof msg === 'string') hookSendMessage(msg);
          });
          armedDesc = 'tavern-helper:message_sent';
        } catch (err) {
          console.debug('[Storyteller] TavernHelper 事件挂载失败:', String(err));
        }
      }
    }
    console.debug(`[Storyteller] 事件通道: ${armedDesc}`);
    if (armedDesc === 'none') {
      console.warn('[Storyteller] 未找到可用消息事件，清洗不会自动触发（面板/浮窗需手动触发）。');
    }

    // 容器探针：渲染器会自动创建缺失容器，这里只记录现状供排查。
    for (const id of ['storyteller-cleanse-overlay', 'storyteller-cleanse-panel', 'storyteller-statusbar']) {
      console.debug(`[Storyteller] 容器 #${id}:`, document.getElementById(id) ? '已存在' : '缺失（首次渲染时自动创建）');
    }
  })();
}
