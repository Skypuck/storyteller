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
  createLocalStorageConfigStore,
} from '../visuals/settings-window';
import { mountFloorEntry, FloorEntryData } from '../visuals/floor-entry';
import { getHostDocument } from './dom-host';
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
import { createOrchestrator } from './orchestrator';
import { createInputSource, describeSource } from './input-source';
import { writeBack as writeBackPort, type SendingMessageLike } from './write-back';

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

  // —— 配置层（S4.5）：唯一参数源；面板直接调 configPort.set() 即生效 ——
  // R4.3 持久化：localStorage，键名 storyteller.config（刷新后保持）
  const configPort = createConfigPort(
    {
      'difficulty.level': config.difficulty,
      'difficulty.targetDC': config.targetDC,
    },
    createLocalStorageConfigStore(),
  );
  /** 注入给各部件的配置读取器（不是模块级默认值，保证运行时可改）。 */
  const readConfig: ConfigReader = (key) => configPort.get(key);

  const liveConfig: BridgeConfig = {
    difficulty: configPort.get('difficulty.level') as 0 | 1 | 2,
    targetDC: configPort.get('difficulty.targetDC'),
  };
  let cleanseStatus: CleanseStatus = { ok: null, chars: 0, rollLabel: '' };
  let lastCleansedInput: string | null = null;
  /** R3：兼容遗留（仅 cleanseHandler 兼容路径用；主链走 floorEntries Map）。 */
  let lastEntry: FloorEntryData | null = null;
  /** S5：cleanse 步暂存的完整结果（adjudicate 步取用；行为等价重构）。 */
  let pendingOutcome: Awaited<ReturnType<typeof runCleansingSession>> | null = null;
  /** R3：每条用户消息的条目数据（messageId → data）。连发不覆盖、重渲染可找回。 */
  const floorEntries = new Map<number | 'body', FloorEntryData>();
  /** 配置 `cleanse.model` = light/custom 时使用的自定义 api（未配置则为 undefined → 退回主连接）。 */
  let cleanseCustomApi: Record<string, unknown> | undefined;

  // —— 设置浮窗 ——
  let settingsVisible = false;
  let settingsStatus: string | null = null;
  const renderSettings = (): void => {
    renderSettingsWindow(
      {
        visible: settingsVisible,
        statusLine: settingsStatus,
      },
      configPort,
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
      readConfig('selfCheck.show'),
      readConfig('selfCheck.lineLimit'),
      readConfig('selfCheck.showProbe'),
    );
  };

  function handleDifficultyChange(difficulty: 0 | 1 | 2, targetDC: number): void {
    // 难度/DC 也回写配置层（单一真相源；UI 改与配置改同一路径）
    const dcMin = readConfig('dice.dcMin');
    const dcMax = readConfig('dice.dcMax');
    // 未显式给 DC 时用该档位配置的默认 DC（difficulty.dcByLevel）
    const byLevel = readConfig('difficulty.dcByLevel');
    const levelDC = difficulty === 0 ? byLevel.casual : difficulty === 2 ? byLevel.ironman : byLevel.standard;
    const dc = Number.isFinite(targetDC) ? Math.min(dcMax, Math.max(dcMin, Math.round(targetDC))) : levelDC;
    configPort.set({ 'difficulty.level': difficulty, 'difficulty.targetDC': dc });
    syncLiveConfig();
    settingsStatus = `已更新：难度 ${DIFFICULTY_LABELS[difficulty]} / DC ${dc}（下次清洗生效）`;
    if (settingsVisible) renderSettings();
    renderOverlayNow(
      cleanseStatus.ok === null ? 'idle' : cleanseStatus.ok ? 'done' : 'error',
      null,
      cleanseStatus.ok === null ? '待机，发送消息开始清洗' : cleanseStatus.ok ? '清洗完成，已交给主模型' : '清洗失败，已放行原输入',
    );
  }

  /** 第5项：面板改配置后，旧浮窗/难度条目同步到同一数据源（双向）。 */
  const syncLiveConfig = (): void => {
    liveConfig.difficulty = configPort.get('difficulty.level') as 0 | 1 | 2;
    liveConfig.targetDC = configPort.get('difficulty.targetDC');
  };
  configPort.subscribe(() => {
    syncLiveConfig();
    renderOverlayNow(
      cleanseStatus.ok === null ? 'idle' : cleanseStatus.ok ? 'done' : 'error',
      null,
      cleanseStatus.ok === null ? '待机，发送消息开始清洗' : cleanseStatus.ok ? '清洗完成，已交给主模型' : '清洗失败，已放行原输入',
    );
  });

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
  /**
   * 【兼容路径】仅当 Orchestrator 缺失时使用（S5 后 interceptor 有 orchestrator 就优先走它）。
   * 主链已在 orchestrator.ts；本函数不再参与实际运行，保留仅供未注入 orchestrator 的旧路径/测试。
   * 注意：它里面的 mountFloorEntry / lastEntry 均为兼容遗留，**新逻辑请改 orchestrator.onState**。
   */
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
        },
        maxChatHistory: readConfig('cleanse.maxChatHistory'),
        temperature: readConfig('cleanse.temperature'),
        defaultAdvantageState: readConfig('d20.advantageRule'),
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
      cleanseStatus = { ok: false, chars: 0, rollLabel: '清洗失败，已直通原输入' };      renderOverlayNow('error', null, '清洗失败，已放行原输入');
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

  // —— S5（docs/11）：提炼编排器为独立部件，main 只做装配 ——
  const orchestrator = createOrchestrator({
    // P1 输入捕获（注入 getChatMessages，参数化便于后续替换）
    capture: (anchorChatId) => {
      const port = createInputSource((range, options) => th.getChatMessages(range, options));
      const cap = port.capture(anchorChatId === null ? null : { chatId: anchorChatId, at: Date.now() });
      return { text: cap.text, source: describeSource(cap, anchorChatId), messageId: cap.messageId };
    },
    // P2 清洗（内含 P3 解析 + P4 掷骰 + 组装，复用 runCleansingSession；超时/规则/模型从配置读）
    cleanse: async (rawInput) => {
      // 配置：清洗模型（自由文本，空 = 用主模型；填了则作为自定义模型名传给 custom_api）
      const modelSel = String(readConfig('cleanse.model') ?? '').trim();
      const customApi = modelSel.length > 0 ? { model: modelSel } : undefined;
      const outcome = await runCleansingSession(th, rawInput, {
        difficulty: liveConfig.difficulty,
        targetDC: liveConfig.targetDC,
        ...(customApi ? { customApi } : {}),
        timeoutMs: readConfig('cleanse.timeoutMs'),
        d20Rules: {
          nat20: readConfig('d20.nat20'),
          nat1: readConfig('d20.nat1'),
          leisureImmuneNat1: readConfig('d20.leisureImmuneNat1'),
        },
        maxChatHistory: readConfig('cleanse.maxChatHistory'),
        temperature: readConfig('cleanse.temperature'),
        defaultAdvantageState: readConfig('d20.advantageRule'),
      });
      // 把完整结果暂存，供 adjudicate 取用（行为等价重构：不拆散 runCleansingSession）
      pendingOutcome = outcome;
      return { rawText: '', generateRawSource: outcome.generateRawSource };
    },
    adjudicate: () => {
      const o = pendingOutcome;
      if (!o) throw new Error('清洗结果缺失');
      pendingOutcome = null;
      lastCleansedInput = o.writeBackText;
      selfCheck = { ...selfCheck, generateRawSource: o.generateRawSource };
      cleanseStatus = {
        ok: true,
        chars: o.writeBackText.length,
        rollLabel: `掷 ${o.diceResult.finalRoll}/DC ${o.request.targetDC} · ${o.diceResult.success ? '成功' : '失败'}`,
      };
      return {
        writeBackText: o.writeBackText,
        cleansedText: o.judgment.cleansedText,
        rollLabel: cleanseStatus.rollLabel,
        judgment: o.judgment,
        diceResult: o.diceResult,
      };
    },
    // P5 写回（纯函数端口）
    writeBack: (chat, rawInput, text) =>
      writeBackPort(chat as SendingMessageLike[], rawInput, text, readConfig('writeBack.prefixLen')),
    config: (key) => readConfig(key as Parameters<typeof readConfig>[0]),
    onState: (state) => {
      // P6 旁路：状态变化 → 自检区/浮层（UI 异常不影响主链）
      if (state.readInput !== undefined) {
        selfCheck = { ...selfCheck, lastReadInput: state.readInput, lastReadSource: state.readSource ?? '' };
      }
      if (state.writeBack !== undefined) selfCheck = { ...selfCheck, lastWriteBack: state.writeBack };
      if (state.generateRawSource) selfCheck = { ...selfCheck, generateRawSource: state.generateRawSource };
      // R3 回归修复：phase=done/failed 时挂楼层内嵌层（每条用户输入各一份）
      if (state.entry) {
        const e = state.entry;
        // R3 & 第4项：messageId 为 null 时只更新浮层，不进 Map（避免 'body' 假条目）
        if (e.messageId === null) {
          lastEntry = {
            messageId: null,
            rawInput: e.rawInput,
            cleansedText: e.cleansedText,
            judgment: e.judgment as FloorEntryData['judgment'],
            diceResult: e.diceResult as FloorEntryData['diceResult'],
            writeBackText: e.writeBackText,
            cleansed: e.cleansed,
            diag: e.diag,
          };
        } else {
          const data: FloorEntryData = {
            messageId: e.messageId,
            rawInput: e.rawInput,
            cleansedText: e.cleansedText,
            judgment: e.judgment as FloorEntryData['judgment'],
            diceResult: e.diceResult as FloorEntryData['diceResult'],
            writeBackText: e.writeBackText,
            cleansed: e.cleansed,
            diag: e.diag,
          };
          floorEntries.set(e.messageId, data);
        // R3 持久化（docs/12 §2.6）：写进 message.extra.storyteller，跟随楼层保存；
        // 重渲染/切聊天后可从 extra 恢复（否则刷新即丢）。
        if (e.messageId !== null) {
          try {
            th.setChatMessages?.(
              [
                {
                  message_id: e.messageId,
                  extra: {
                    storyteller: {
                      rawInput: e.rawInput,
                      cleansedText: e.cleansedText,
                      judgment: e.judgment,
                      diceResult: e.diceResult,
                      writeBackText: e.writeBackText,
                      cleansed: e.cleansed,
                      diag: e.diag,
                    },
                  },
                },
              ],
              { refresh: 'none' },
            );
          } catch (err) {
            console.debug('[Storyteller] 写 extra 失败（不影响显示）:', String(err));
          }
        }
        mountFloorEntry(th, data);
        // 楼层可能还没渲染（流式中）→ 350ms / 1500ms 双延时重试（docs/12 §2.2）
        for (const ms of [350, 1500]) {
          setTimeout(() => {
            try {
              mountFloorEntry(th, data);
            } catch {
              /* ignore */
            }
          }, ms);
        }
        } // else 块结束
      }
      if (state.phase === 'cleansing') {
        setStateMachine('已触发，待清洗');
        renderOverlayNow('cleansing', '独立会话清洗中…', '独立会话清洗中…');
      } else if (state.phase === 'done') {
        setStateMachine('已改写');
        renderOverlayNow('done', null, '清洗完成，已交给主模型');
      } else if (state.phase === 'failed') {
        setStateMachine('失败');
        cleanseStatus = { ok: false, chars: 0, rollLabel: '清洗失败，已直通原输入' };
        renderOverlayNow('error', null, '清洗失败，已放行原输入');
      }
    },
    log: (m) => console.debug(m),
  });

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
    orchestrator,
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

  // R3 生命周期（docs/12 §2.2，狐神抚方案）：多事件 + 双延时重试，覆盖新消息/编辑/swipe/切聊天/删除。
  // 流式期间跳过重建（避免抖动）；幂等签名防 MutationObserver 自触发死循环。
  let streaming = false;
  const floorSig = new Map<number, string>();

  /** 幂等 reconcile：为所有已知条目挂/更新面板（签名未变则跳过）。 */
  const reconcileFloors = (force = false): void => {
    if (streaming && !force) return;
    for (const [key, data] of floorEntries) {
      if (key === 'body') continue;
      const id = typeof key === 'number' ? key : data.messageId;
      if (id === null) continue;
      const sig = `${data.cleansed ? 1 : 0}:${data.writeBackText.length}:${data.rawInput.length}`;
      if (!force && floorSig.get(id) === sig) continue;
      try {
        mountFloorEntry(th, data);
        floorSig.set(id, sig);
      } catch {
        /* ignore */
      }
    }
  };

  const attachFloorLifecycle = (eventName: string, withId: boolean): void => {
    channel.on(eventName, (...args) => {
      const id = withId && typeof args[0] === 'number' ? (args[0] as number) : null;
      if (id !== null && eventName === EVENTS.MESSAGE_DELETED) {
        floorEntries.delete(id);
        floorSig.delete(id);
      }
      if (id !== null && !floorEntries.has(id)) {
        restoreEntryFromExtra(id); // 新楼层/切聊天/历史加载 → 尝试从 extra 恢复
      }
      // 双延时重试（docs/12 §2.2）：酒馆渲染是异步的
      for (const ms of [350, 1500]) {
        setTimeout(() => {
          try {
            reconcileFloors(eventName === EVENTS.CHAT_CHANGED || eventName === EVENTS.GENERATION_ENDED);
          } catch {
            /* ignore */
          }
        }, ms);
      }
    });
  };

  // 7 个事件（docs/12 §2.2）
  attachFloorLifecycle(EVENTS.MESSAGE_RECEIVED, true);
  attachFloorLifecycle(EVENTS.GENERATION_ENDED, false);
  attachFloorLifecycle(EVENTS.CHAT_CHANGED, false);
  attachFloorLifecycle(EVENTS.MESSAGE_EDITED, true);
  attachFloorLifecycle(EVENTS.MESSAGE_UPDATED, true);
  attachFloorLifecycle(EVENTS.MESSAGE_SWIPED, false);
  attachFloorLifecycle(EVENTS.MESSAGE_DELETED, true);

  // 流式状态（docs/12 §2.4：流式中不重建）
  channel.on(EVENTS.GENERATION_STARTED, () => {
    streaming = true;
  });
  channel.on(EVENTS.GENERATION_ENDED, () => {
    streaming = false;
  });

  /** R3 持久化恢复：从 message.extra.storyteller 读回条目（刷新/切聊天后）。 */
  function restoreEntryFromExtra(messageId: number): FloorEntryData | null {
    try {
      const msgs = th.getChatMessages(messageId, { include_swipes: true } as never);
      const m = Array.isArray(msgs) ? msgs[0] : null;
      const extra = (m as { extra?: { storyteller?: Record<string, unknown> } } | null)?.extra?.storyteller;
      if (!extra) return null;
      const data: FloorEntryData = {
        messageId,
        rawInput: String(extra.rawInput ?? ''),
        cleansedText: String(extra.cleansedText ?? ''),
        judgment: (extra.judgment ?? null) as FloorEntryData['judgment'],
        diceResult: (extra.diceResult ?? null) as FloorEntryData['diceResult'],
        writeBackText: String(extra.writeBackText ?? ''),
        cleansed: extra.cleansed === true,
        diag: String(extra.diag ?? ''),
      };
      floorEntries.set(messageId, data);
      return data;
    } catch {
      return null;
    }
  }

  // R3 兜底（docs/12 §2.2）：MutationObserver 监听 #chat，覆盖滚动加载历史/
  // 流式重渲染等「事件没触发但 DOM 变了」的情况；450ms 防抖。
  try {
    const hostDoc = getHostDocument();
    const chatEl = hostDoc.getElementById('chat');
    if (chatEl && typeof MutationObserver !== 'undefined') {
      let reTimer: ReturnType<typeof setTimeout> | null = null;
      const obs = new MutationObserver(() => {
        if (reTimer) clearTimeout(reTimer);
        reTimer = setTimeout(() => {
          try {
            reconcileFloors(); // 幂等签名已在内部拦掉未变情况，不会自触发死循环
          } catch {
            /* ignore */
          }
        }, 450);
      });
      obs.observe(chatEl, { childList: true, subtree: true });
      window.addEventListener('pagehide', () => {
        try {
          obs.disconnect();
        } catch {
          /* ignore */
        }
      }, { once: true });
    }
  } catch (err) {
    console.debug('[Storyteller] MutationObserver 兜底未启用:', String(err));
  }

  window.addEventListener('pagehide', () => {
    intercept?.uninstall();
  }, { once: true });
}

// 最终定案（ADR-020）：ST 扩展安装 → 主窗口加载即幂等启动一次。
// Node/测试环境无 window，不自动启动（由测试显式调 ensureBridgeStarted）。
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  ensureBridgeStarted();
}


