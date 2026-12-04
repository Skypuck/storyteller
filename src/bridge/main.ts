import { defaultEngineContext } from '../kernel/types';
import { EngineKernel } from '../kernel/EngineKernel';
import { createD20AdjudicatorPlugin } from '../plugins/d20-adjudicator';
import { CleansingSession, CleansingSessionOptions } from '../pipeline/session';
import { CleansedJudgment } from '../pipeline/types';
import { DiceResult } from '../kernel/types';
import { buildDifficultyEntry, buildStatusEntry } from '../visuals/entries';
import { renderOverlay } from '../visuals/overlay';
import {
  SETTINGS_WINDOW_CONTAINER_ID,
  renderSettingsWindow,
} from '../visuals/settings-window';
import { mountFloorEntry, FloorEntryData } from '../visuals/floor-entry';
import { OverlayState, SelfCheckState } from '../visuals/types';
import {
  BridgeConfig,
  DEFAULT_BRIDGE_CONFIG,
  DEFAULT_VISUALIZATION_CONFIG,
  VisualizationConfig,
} from './types';
import { TavernHelperLike, requireTavernHelper } from './tavern';
import { CleanseError, runCleansingSession } from './cleanse-session';
import { installPromptInterceptors, PromptInterceptHandle, type ConfigReader } from './interceptor';
import { createConfigPort } from '../config/settings';
import { EVENTS } from './events';
import { createEventSourceChannel } from './channel-eventsource';

/**
 * ============================================================================
 * 酒馆适配桥接层 — src/bridge/main.ts
 * ----------------------------------------------------------------------------
 * 主依赖 = 酒馆助手（AGENTS.md §2.5 + ADR-020 豁免）；不做原生兼容、不设降级分支。
 * 核心链路（最终定案，ADR-020）：
 *   用户发送 → **eventSource 收发送事件**（ADR-020 豁免限此项；唯一需原生 eventSource 的部分）
 *   → 拦截（chat_completion_prompt_ready 首选 / generate_after_data 备选）
 *   → 独立会话清洗（TavernHelper.generateRaw 静默）→ 结构化判定 Zod → **直接 rollD20**
 *   → 改写消息数组中的用户消息内容 → 主模型生成
 *   → 楼层式对照层展示「原话 + 下拉看润色后提示词/判定/掷骰」。
 * 效果层一律走助手：清洗 generateRaw / 注入 injectPrompts / 读写消息 getChatMessages 等。
 * 失败（超时/非 JSON/Zod 不过）一律 resolve 放行原输入，绝不阻塞主模型。
 * ============================================================================
 */

const DIFFICULTY_LABELS: Record<0 | 1 | 2, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

export const STORYTELLER_VERSION = '0.1.0';
export const STORYTELLER_BRIDGE_STARTED_KEY = '__storyteller_bridge_started';
export const STORYTELLER_RUNTIME_KEY = '__storyteller_runtime';

/** 对外运行时句柄。 */
export interface StorytellerRuntime {
  readonly version: string;
  setDifficulty: (difficulty: 0 | 1 | 2, targetDC: number) => void;
  getDifficulty: () => { difficulty: 0 | 1 | 2; targetDC: number };
  /** 最近一次写回主模型的文本。 */
  getLastCleansedInput: () => string | null;
  /** 拦截探针：已挂事件 / 命中事件 / 最近记录（诊断用）。 */
  getInterceptDiagnostics: () => {
    attached: string[];
    lastHit: string | null;
    records: Array<{ event: string; at: number; detail: string }>;
  };
}

export function getStorytellerRuntime(): StorytellerRuntime | null {
  const g = globalThis as Record<string, unknown>;
  return (g[STORYTELLER_RUNTIME_KEY] as StorytellerRuntime | undefined) ?? null;
}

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

export function createEngine(config: BridgeConfig = DEFAULT_BRIDGE_CONFIG): EngineKernel {
  const kernel = new EngineKernel(defaultEngineContext(config.difficulty));
  kernel.registerPlugin(createD20AdjudicatorPlugin());
  return kernel;
}

/** 清洗状态（浮层圆点）。 */
export interface CleanseStatus {
  ok: boolean | null;
  chars: number;
  rollLabel: string;
}

export function startStorytellerBridge(
  config: BridgeConfig = DEFAULT_BRIDGE_CONFIG,
  vizConfig: VisualizationConfig = DEFAULT_VISUALIZATION_CONFIG,
): void {
  // 非浏览器：只暴露运行时句柄（单元测试用）。
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    const live = { difficulty: config.difficulty, targetDC: config.targetDC };
    (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
      version: STORYTELLER_VERSION,
      setDifficulty: (difficulty: 0 | 1 | 2, targetDC: number) => {
        live.difficulty = difficulty;
        live.targetDC = Number.isFinite(targetDC) ? Math.min(20, Math.max(1, Math.round(targetDC))) : 12;
      },
      getDifficulty: () => ({ difficulty: live.difficulty, targetDC: live.targetDC }),
      getLastCleansedInput: () => null,
      getInterceptDiagnostics: () => ({ attached: [], lastHit: null, records: [] }),
    } satisfies StorytellerRuntime;
    return;
  }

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

  void createEngine(config);

  // —— 配置层（S4.5）：唯一参数源；UI 以后直接调 configPort.set() 即生效 ——
  const configPort = createConfigPort({
    'difficulty.level': config.difficulty,
    'difficulty.targetDC': config.targetDC,
  });
  /** 注入给各部件的配置读取器（不是模块级默认值，保证运行时可改）。 */
  const readConfig: ConfigReader = (key) => configPort.get(key);

  const liveConfig: BridgeConfig = {
    difficulty: configPort.get('difficulty.level') as 0 | 1 | 2,
    targetDC: configPort.get('difficulty.targetDC'),
  };
  let cleanseStatus: CleanseStatus = { ok: null, chars: 0, rollLabel: '' };
  let lastCleansedInput: string | null = null;
  let lastEntry: FloorEntryData | null = null;

  // —— 设置浮窗 ——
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

  // —— 自检状态（肉眼诊断，owner 不看控制台；docs/09 §5.3 精简版）——
  let selfCheck: SelfCheckState = {
    tavernHelper: true,
    eventSource: '（尚未注册）',
    events: [],
    lastPayload: '',
    stateMachine: '待清洗',
  };
  const eventCounts = new Map<string, number>();
  const bumpEvent = (event: string, payloadSummary: string): void => {
    eventCounts.set(event, (eventCounts.get(event) ?? 0) + 1);
    selfCheck = {
      ...selfCheck,
      events: [...eventCounts.entries()].map(([e, count]) => ({ event: e, count })),
      lastPayload: payloadSummary,
    };
  };
  const setStateMachine = (s: string): void => {
    selfCheck = { ...selfCheck, stateMachine: s };
  };
  // 事件源 + 已挂事件（独立成行，不污染「最近一次事件收到」）
  const setEventSource = (s: string): void => {
    selfCheck = { ...selfCheck, eventSource: s };
  };

  // —— 浮层（状态点 + 难度设置 + 自检）——
  const renderOverlayNow = (status: OverlayState['status'], stepLabel: string | null, statusText: string): void => {
    const overlay: OverlayState = {
      visible: true,
      status,
      currentStepLabel: stepLabel,
      entries: [
        buildStatusEntry(statusText),
        buildDifficultyEntry(liveConfig.difficulty, liveConfig.targetDC),
      ],
      difficulty: liveConfig.difficulty,
      targetDC: liveConfig.targetDC,
      inject: cleanseStatus,
      selfCheck,
    };
    renderOverlay(
      overlay,
      vizConfig.overlayContainerId,
      handleDifficultyChange,
      openSettings,
      cleanseStatus,
      selfCheck,
      readConfig('selfCheck.previewChars'),
    );
  };

  function handleDifficultyChange(difficulty: 0 | 1 | 2, targetDC: number): void {
    const dc = Number.isFinite(targetDC) ? Math.min(20, Math.max(1, Math.round(targetDC))) : 12;
    liveConfig.difficulty = difficulty;
    liveConfig.targetDC = dc;
    settingsStatus = `已更新：难度 ${DIFFICULTY_LABELS[difficulty]} / DC ${dc}（下次清洗生效）`;
    if (settingsVisible) renderSettings();
    renderOverlayNow(
      cleanseStatus.ok === null ? 'idle' : cleanseStatus.ok ? 'done' : 'error',
      null,
      cleanseStatus.ok === null ? '待机，发送消息开始清洗' : cleanseStatus.ok ? '清洗完成，已交给主模型' : '清洗失败，已放行原输入',
    );
  }

  // —— 可视化会话（仅驱动浮层步骤文案）——
  const vizSessionOptions: CleansingSessionOptions = {
    difficulty: liveConfig.difficulty,
    targetDC: liveConfig.targetDC,
    difficultyLabel: DIFFICULTY_LABELS[liveConfig.difficulty],
    extractor: {
      id: 'viz-only',
      extract: () => ({
        expressionType: 'uncertain' as const,
        targetDC: liveConfig.targetDC,
        advantageState: 'normal' as const,
        forcedOutcome: 'none' as const,
      }),
    },
  };
  const vizSession = new CleansingSession(vizSessionOptions);

  // —— 拦截探针句柄（延后赋值）——
  let intercept: PromptInterceptHandle | null = null;

  /** 清洗处理器：独立会话 → 判定 → 掷骰 → 写回文本。失败放行原输入。 */
  const cleanseHandler = async (rawInput: string, sourceEvent: string) => {
    cleanseStatus = { ok: null, chars: 0, rollLabel: '' };
    renderOverlayNow('cleansing', '独立会话清洗中…', '独立会话清洗中…');
    vizSession.start(rawInput);

    try {
      const outcome = await runCleansingSession(th, rawInput, {
        difficulty: liveConfig.difficulty,
        targetDC: liveConfig.targetDC,
        // 运行时从配置读（否则 CLEANSE_TIMEOUT_MS 是模块加载时固化的常量，改配置不生效）
        timeoutMs: readConfig('cleanse.timeoutMs'),
        // 裁决规则也从配置读（否则 d20.* 改了不生效）
        d20Rules: {
          nat20: readConfig('d20.nat20'),
          nat1: readConfig('d20.nat1'),
          leisureImmuneNat1: readConfig('d20.leisureImmuneNat1'),
          advantageRule: readConfig('d20.advantageRule'),
        },
      });
      lastCleansedInput = outcome.writeBackText;
      setStateMachine('已改写');
      // generateRaw 来源写进自检（TavernHelper 成员 / 全局 / 缺失）
      selfCheck = { ...selfCheck, generateRawSource: outcome.generateRawSource };
      cleanseStatus = {
        ok: true,
        chars: outcome.writeBackText.length,
        rollLabel: `掷 ${outcome.diceResult.finalRoll}/DC ${outcome.request.targetDC} · ${outcome.diceResult.success ? '成功' : '失败'}`,
      };
      renderOverlayNow('done', null, '清洗完成，已交给主模型');

      // 楼层式条目（先记数据，楼层出现后再挂；同时立即尝试挂聊天区）
      const diagLines = [
        `命中事件: ${sourceEvent}`,
        `已挂事件: ${intercept?.attachedEvents().join(', ') ?? '(未安装)'}`,
        `探针: ${intercept?.probe().slice(-3).map((r) => r.event).join(' → ') || '(无)'}`,
      ].join('\n');
      lastEntry = {
        messageId: null,
        rawInput,
        cleansedText: outcome.judgment.cleansedText,
        judgment: outcome.judgment,
        diceResult: outcome.diceResult,
        writeBackText: outcome.writeBackText,
        cleansed: true,
        diag: diagLines,
      };
      mountFloorEntry(th, lastEntry);

      console.debug('[Storyteller] 清洗完成 →', cleanseStatus.rollLabel, `(${cleanseStatus.chars} 字)`);
      return { cleansed: true, rawInput, finalInput: outcome.writeBackText, sourceEvent };
    } catch (err) {
      setStateMachine('失败');
      // 失败也回填 generateRaw 来源（owner 最需要看到「找不到 generateRaw」）
      if (err instanceof CleanseError) {
        selfCheck = { ...selfCheck, generateRawSource: err.generateRawSource };
      }
      cleanseStatus = { ok: false, chars: 0, rollLabel: '清洗失败，已直通原输入' };
      renderOverlayNow('error', null, '清洗失败，已放行原输入');
      console.warn('[Storyteller] 清洗失败，放行原输入:', String(err));

      lastEntry = {
        messageId: null,
        rawInput,
        cleansedText: rawInput,
        judgment: null,
        diceResult: null,
        writeBackText: rawInput,
        cleansed: false,
        diag: `失败: ${String(err)}\n命中事件: ${sourceEvent}`,
      };
      mountFloorEntry(th, lastEntry);
      return { cleansed: false, rawInput, finalInput: rawInput, error: String(err), sourceEvent };
    }
  };

  // —— 安装事件拦截（最终定案 ADR-020：ST 扩展主窗口 + eventSource 收事件；时序乙：await 清洗）——
  const channel = createEventSourceChannel();
  intercept = installPromptInterceptors(
    channel,
    th,
    cleanseHandler,
    (m) => console.debug(m),
    (rec) => {      // 每次事件触发都更新计数与 payload 摘要（owner 发一句话后可见是否触发）。
      bumpEvent(rec.event, rec.detail);
      // 取证：把最近一次实际读到的用户输入同步进自检区。
      if (rec.event === 'chat_completion_prompt_ready' || rec.event === 'generate_after_data') {
        selfCheck = {
          ...selfCheck,
          lastReadInput: intercept?.lastReadInput() ?? '',
          lastReadSource: intercept?.lastReadSource() ?? '',
          lastWriteBack: intercept?.lastWriteBack() ?? '',
        };
      }
      if (rec.event === 'chat_completion_prompt_ready' || rec.event === 'generate_after_data' || rec.event === 'message_sent') {
        setStateMachine('已触发，待清洗');
        renderOverlayNow('idle', null, '事件已触发，清洗进行中…');
      }
    },
    readConfig,
  );

  // 事件源写进自检区（docs/09 §5.3：并入第一行；区分「注册失败」与「注册成功但不触发」）。
  const attached = intercept.attachedEvents();
  if (attached.length === 0) {
    setEventSource(`未挂上事件（主窗口 · ${channel.describe()} 不可用）`);
  } else {
    setEventSource(`已挂 ${attached.length} 个事件（主窗口 · ${channel.describe()}）：${attached.join(', ')}`);
  }
  renderOverlayNow('idle', null, '待机，发送消息开始清洗');

  (globalThis as Record<string, unknown>)[STORYTELLER_RUNTIME_KEY] = {
    version: STORYTELLER_VERSION,
    setDifficulty: handleDifficultyChange,
    getDifficulty: () => ({ difficulty: liveConfig.difficulty, targetDC: liveConfig.targetDC }),
    getLastCleansedInput: () => lastCleansedInput,
    getInterceptDiagnostics: () => ({
      attached: intercept?.attachedEvents() ?? [],
      lastHit: intercept?.lastHitEvent() ?? null,
      records: intercept?.probe() ?? [],
    }),
  } satisfies StorytellerRuntime;

  console.info(
    `[Storyteller] v${STORYTELLER_VERSION} 已启动；事件注册: ${attached.join(', ') || '(无)'}`,
  );

  // 楼层事件：楼层渲染后把最近一次条目改挂到该楼层（更像一条楼层）。走同一通道 B。
  const floorAttachOk = channel.on(EVENTS.USER_MESSAGE_RENDERED, (...args) => {
    const id = typeof args[0] === 'number' ? (args[0] as number) : null;
    if (id === null || !lastEntry) return;
    try {
      mountFloorEntry(th, { ...lastEntry, messageId: id });
    } catch (err) {
      console.debug('[Storyteller] 楼层面板改挂失败:', String(err));
    }
  });
  if (!floorAttachOk) console.warn('[Storyteller] 楼层事件 user_message_rendered 注册失败');

  window.addEventListener('pagehide', () => {
    intercept?.uninstall();
  }, { once: true });
}

// 最终定案（ADR-020）：ST 扩展安装 → 主窗口加载即幂等启动一次。
// Node/测试环境无 window，不自动启动（由测试显式调 ensureBridgeStarted）。
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  ensureBridgeStarted();
}
