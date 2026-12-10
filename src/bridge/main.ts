import { DiceResult } from '../kernel/types';
import { CleansedJudgment } from '../pipeline/types';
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
import { createConfigPort, levelKey, targetDCFor } from '../config/settings';
import { EVENTS } from './events';
import { createEventSourceChannel } from './channel-eventsource';
import { createOrchestrator } from './orchestrator';
import { createInputSource, describeSource } from './input-source';
import { writeBack as writeBackPort, type SendingMessageLike } from './write-back';
import { mergeProbeValues } from './probe-merge';
import { buildRecallContext } from './recall-service';
import { getMemoryStore } from './memory-store';
import { DUAL_WRITE_SYSTEM_PROMPT, buildDualWriteUserPrompt } from '../prompts/dual-write';
import { parseDualWrite } from '../plugins/memory-system/store';
import { formatSummaryStatus, isAssistantRole, resolveSummaryInputsForRound, runSummarySession, SUMMARY_TIMEOUT_MS, summaryRoundKey } from './summary-injector';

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
    // 升级兼容：旧版本把总结写进独立槽位，这里清掉，避免旧内容残留。
    try {
      th.uninjectPrompts?.(['storyteller-summary']);
    } catch {
      /* 旧槽位不存在/API 不支持，忽略 */
    }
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


  // —— 配置层（S4.5）：唯一参数源；面板直接调 configPort.set() 即生效 ——
  // R4.3 持久化：localStorage，键名 storyteller.config（刷新后保持）
  const configPort = createConfigPort(
    undefined,
    createLocalStorageConfigStore(),
  );
  /** 注入给各部件的配置读取器（不是模块级默认值，保证运行时可改）。 */
  const readConfig: ConfigReader = (key) => configPort.get(key);

  const liveConfig: BridgeConfig = {
    difficulty: configPort.get('difficulty.level') as 0 | 1 | 2,
    // DC 单一来源：按当前档位从 dcByLevel 取（不再有单值 targetDC）
    targetDC: targetDCFor(configPort.all()),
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

  /** 按当前清洗状态重绘浮层（总结接线后刷新自检区用，不改变状态机）。 */
  const refreshOverlay = (): void => {
    renderOverlayNow(
      cleanseStatus.ok === null ? 'idle' : cleanseStatus.ok ? 'done' : 'error',
      null,
      cleanseStatus.ok === null ? '待机，发送消息开始清洗' : cleanseStatus.ok ? '清洗完成，已交给主模型' : '清洗失败，已放行原输入',
    );
  };

  function handleDifficultyChange(difficulty: 0 | 1 | 2, targetDC?: number): void {
    // 难度/DC 统一写 ConfigPort（单一真相源）；DC 写入对应档的 dcByLevel
    const dcMin = readConfig('dice.dcMin');
    const dcMax = readConfig('dice.dcMax');
    const byLevel = { ...readConfig('difficulty.dcByLevel') };
    const sub = levelKey(difficulty);
    if (typeof targetDC === 'number' && Number.isFinite(targetDC)) {
      byLevel[sub] = Math.min(dcMax, Math.max(dcMin, Math.round(targetDC)));
    }
    configPort.set({ 'difficulty.level': difficulty, 'difficulty.dcByLevel': byLevel });
    syncLiveConfig();
    settingsStatus = `已更新：难度 ${DIFFICULTY_LABELS[difficulty]}（每轮目标 DC 由清洗判定给出）`;
    if (settingsVisible) renderSettings();
    renderOverlayNow(
      cleanseStatus.ok === null ? 'idle' : cleanseStatus.ok ? 'done' : 'error',
      null,
      cleanseStatus.ok === null ? '待机，发送消息开始清洗' : cleanseStatus.ok ? '清洗完成，已交给主模型' : '清洗失败，已放行原输入',
    );
  }

  /** 第5项：面板改配置后，旧浮窗/难度条目同步到同一数据源（双向；DC 按档位派生）。 */
  const syncLiveConfig = (): void => {
    liveConfig.difficulty = configPort.get('difficulty.level') as 0 | 1 | 2;
    liveConfig.targetDC = targetDCFor(configPort.all());
  };
  configPort.subscribe(() => {
    syncLiveConfig();
    renderOverlayNow(
      cleanseStatus.ok === null ? 'idle' : cleanseStatus.ok ? 'done' : 'error',
      null,
      cleanseStatus.ok === null ? '待机，发送消息开始清洗' : cleanseStatus.ok ? '清洗完成，已交给主模型' : '清洗失败，已放行原输入',
    );
  });

  // —— 拦截探针句柄（延后赋值）——
  let intercept: PromptInterceptHandle | null = null;


  // —— S5（docs/11）：提炼编排器为独立部件，main 只做装配 ——
  let cachedUser: { text: string; messageId: number | null } | null = null;
  let summarySeq = 0;
  /** 历史总结（与召回同链注入，不再占独立槽位）。 */
  const summaryContext: string[] = [];
  /** 最近一轮召回（楼层清洗面板展示）。 */
  let lastRecall: { count: number; lines: string[] } | undefined;
  let summaryInFlightKey: string | null = null;
  const summaryDoneKeys = new Set<string>();
  const SUMMARY_RETRY_DELAYS = [700, 800, 1000];
  let pendingAssistantId: number | null = null;
  const emptyPendingKeys = new Set<string>();
  const supplementUsedKeys = new Set<string>();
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
      // 先召回（双轨：表格 + Wiki + 总结），再清洗定 DC（owner 定顺序；失败即空，不阻塞）
      let recallLines: string[] = [];
      try {
        recallLines = await buildRecallContext(
          rawInput,
          {
            enabled: readConfig('memory.recall.enabled'),
            tableTopN: readConfig('memory.recall.topN'),
            wikiTopN: readConfig('memory.recall.wikiTopN'),
            maxChars: readConfig('memory.recall.maxChars'),
            vector: {
              enabled: readConfig('memory.vector.enabled'),
              url: readConfig('memory.vector.url'),
              apiKey: readConfig('memory.vector.apiKey'),
              model: readConfig('memory.vector.model'),
            },
          },
          {
            loadStructured: () => getMemoryStore().loadStructuredCandidates(),
            loadRecentRounds: (n) => getMemoryStore().getRecentRounds(n),
            getCachedVector: (k) => getMemoryStore().getVectorCache(k),
            putCachedVector: (k, v) => getMemoryStore().putVectorCache(k, v),
          },
        );
      } catch {
        recallLines = [];
      }
      lastRecall = recallLines.length > 0 ? { count: recallLines.length, lines: recallLines } : undefined;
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
        recallContext: recallLines,
        summaryContext,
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
      if (state.phase === 'capturing') {
        summarySeq++;
        summaryInFlightKey = null;
      }
      if (state.writeBack !== undefined) selfCheck = { ...selfCheck, lastWriteBack: state.writeBack };      if (state.readInput !== undefined && state.readInput.trim().length > 0) {
        cachedUser = { text: state.readInput.trim().slice(0, 2000), messageId: state.entry && typeof state.entry.messageId === 'number' ? state.entry.messageId : (cachedUser ? cachedUser.messageId : null) };
      } else if (state.entry && typeof state.entry.messageId === 'number' && state.entry.rawInput) {
        if (!cachedUser) {
          cachedUser = { text: String(state.entry.rawInput).slice(0, 2000), messageId: state.entry.messageId };
        } else if (cachedUser.messageId === null) {
          cachedUser = { text: cachedUser.text, messageId: state.entry.messageId };
        }
      }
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
            recall: lastRecall,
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
            recall: lastRecall,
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
    null, // S5+：清洗主链已全部交给 orchestrator，不再需要内建 handler
    (m) => console.debug(m),
    (rec) => {      // 每次事件触发都更新计数与 payload 摘要（owner 发一句话后可见是否触发）。
      bumpEvent(rec.event, rec.detail);
      // 取证：把最近一次实际读到的用户输入同步进自检区。
      if (rec.event === 'chat_completion_prompt_ready' || rec.event === 'generate_after_data') {
        const merged = mergeProbeValues(
          {
            input: selfCheck.lastReadInput ?? '',
            source: selfCheck.lastReadSource ?? '',
            writeBack: selfCheck.lastWriteBack ?? '',
          },
          {
            input: intercept?.lastReadInput() ?? '',
            source: intercept?.lastReadSource() ?? '',
            writeBack: intercept?.lastWriteBack() ?? '',
          },
        );
        selfCheck = {
          ...selfCheck,
          lastReadInput: merged.input,
          lastReadSource: merged.source,
          lastWriteBack: merged.writeBack,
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

  const delayMs = (ms: number): Promise<void> => new Promise((res) => { setTimeout(res, ms); });
  const previewCharsForSummary = (): number => {
    const v = readConfig('selfCheck.previewChars');
    return typeof v === 'number' && v > 4 ? Math.floor(v) : 40;
  };
  const scheduleSummary = (origin: 'ended' | 'received'): void => {
    try {
      if (readConfig('summary.enabled') === false) return;
      const seed = cachedUser ? { text: cachedUser.text, messageId: cachedUser.messageId } : null;
      const roundKey = summaryRoundKey(seed, '');
      const hasId = cachedUser !== null && typeof cachedUser.messageId === 'number' && cachedUser.messageId >= 0;
      if (summaryInFlightKey === roundKey) return;
      if (hasId && supplementUsedKeys.has(roundKey)) return;
      const needsSupplement = hasId && origin === 'received' && emptyPendingKeys.has(roundKey);
      if (hasId && summaryDoneKeys.has(roundKey) && !needsSupplement) return;
      if (needsSupplement) {
        supplementUsedKeys.add(roundKey);
        if (supplementUsedKeys.size > 20) {
          const o = supplementUsedKeys.values().next().value;
          if (typeof o === 'string') supplementUsedKeys.delete(o);
        }
        emptyPendingKeys.delete(roundKey);
      }
      summaryInFlightKey = roundKey;
      const mySeq = ++summarySeq;
      void (async () => {
        try {
          let r0 = resolveSummaryInputsForRound(th, cachedUser, pendingAssistantId);
          for (let i = 0; i < SUMMARY_RETRY_DELAYS.length && r0.inputs.aiText.trim().length === 0; i++) {
            await delayMs(SUMMARY_RETRY_DELAYS[i]);
            if (mySeq !== summarySeq) return;
            r0 = resolveSummaryInputsForRound(th, cachedUser, pendingAssistantId);
          }
          if (mySeq !== summarySeq) return;
          const diag = r0.aiVia + (pendingAssistantId !== null ? ' id=' + pendingAssistantId : '');
          const anchorId = cachedUser && typeof cachedUser.messageId === 'number' ? cachedUser.messageId : null;
          if (r0.inputs.aiText.trim().length === 0) {
            try {
              selfCheck = { ...selfCheck, lastSummary: formatSummaryStatus(r0.inputs, { injected: false, via: 'preset', reason: 'empty-input' }, { previewChars: previewCharsForSummary(), diag }) };
              refreshOverlay();
            } catch { /* ignore */ }
            try {
              if (hasId) {
                emptyPendingKeys.add(roundKey);
                if (emptyPendingKeys.size > 20) {
                  const oe = emptyPendingKeys.values().next().value;
                  if (typeof oe === 'string') emptyPendingKeys.delete(oe);
                }
              }
            } catch { /* ignore */ }
            return;
          }
          // deliver='return'：不写独立 injectPrompts 槽位，总结文本并入同一条组装链（下一轮 refinePrompt/compose）。
          const result = await runSummarySession(th, r0.inputs, {
            model: readConfig('summary.model'),
            timeoutMs: SUMMARY_TIMEOUT_MS,
            deliver: 'return',
          });
          try {
            selfCheck = { ...selfCheck, lastSummary: formatSummaryStatus(r0.inputs, result, { previewChars: previewCharsForSummary(), diag }) };
            refreshOverlay();
          } catch { /* ignore */ }
          if (result.text) {
            const summaryText = result.text;
            // 同链上下文（下一轮组装时注入；上限 6 条防膨胀）
            summaryContext.push(summaryText.slice(0, 200));
            if (summaryContext.length > 6) summaryContext.shift();
            // 先给面板上总结（双写行异步后补）
            if (anchorId !== null) {
              const prev = floorEntries.get(anchorId);
              if (prev) {
                const upd: FloorEntryData = { ...prev, summary: summaryText };
                floorEntries.set(anchorId, upd);
                try {
                  mountFloorEntry(th, upd);
                } catch { /* ignore */ }
              }
            }
            // 双写（非阻塞）：回合日志 → 结构化提取（dual-write 提示词真消费）
            // → saveStructured（按 supersededRound 真回滚）→ 面板显示库里的真实条数。
            void (async () => {
              let line = '双写：未落盘';
              try {
                const store = getMemoryStore();
                const roundNo = await store.logRound(r0.inputs.rawInput, r0.inputs.aiText, summaryText);
                if (roundNo !== null) {
                  let wr: Awaited<ReturnType<typeof store.saveStructured>> = null;
                  try {
                    const gen = th.generateRaw;
                    if (typeof gen === 'function') {
                      const prompt = buildDualWriteUserPrompt(roundNo, r0.inputs.rawInput, r0.inputs.aiText, summaryText);
                      const model = String(readConfig('summary.model') ?? '').trim();
                      const out = await gen({
                        user_input: prompt,
                        should_silence: true,
                        should_stream: false,
                        max_chat_history: 0,
                        ordered_prompts: [
                          { role: 'system', content: DUAL_WRITE_SYSTEM_PROMPT },
                          { role: 'user', content: prompt },
                        ],
                        ...(model.length > 0 ? { custom_api: { model } } : {}),
                      });
                      const write = parseDualWrite(
                        typeof out === 'string' ? out : String(out ?? ''),
                        roundNo,
                        roundNo > 1 ? roundNo - 1 : undefined,
                      );
                      if (write) wr = await store.saveStructured(write);
                    }
                  } catch { /* 提取失败不阻塞 */ }
                  // 库内总数从 store 真读回（含回滚删除后的），不用推导常量。
                  const total = await store.countStructured();
                  line = wr
                    ? `双写：第${roundNo}回合 本轮写入 表格 ${wr.tableCount} 行 · Wiki ${wr.wikiCount + 1} 条（库内共 ${total.rows}行/${total.wikis}条${wr.supersededRound !== undefined ? `，覆盖第${wr.supersededRound}回合` : ''}）`
                    : `双写：第${roundNo}回合 仅回合日志（本轮写入 结构化 0 行，库内共 ${total.rows}行/${total.wikis}条）`;
                }
              } catch { /* ignore */ }
              if (anchorId !== null) {
                const prev = floorEntries.get(anchorId);
                if (prev) {
                  const upd: FloorEntryData = { ...prev, dualWrite: line };
                  floorEntries.set(anchorId, upd);
                  try {
                    mountFloorEntry(th, upd);
                  } catch { /* ignore */ }
                }
              }
            })();
          }
          try {
            if (hasId && result.injected) {
              summaryDoneKeys.add(roundKey);
              if (summaryDoneKeys.size > 20) {
                const oldest = summaryDoneKeys.values().next().value;
                if (typeof oldest === 'string') summaryDoneKeys.delete(oldest);
              }
            }
            if (result.injected) {
              emptyPendingKeys.delete(roundKey);
            } else if (hasId) {
              // 未注入（缺一侧）：留待 received 补充一次，不标记完成。
              emptyPendingKeys.add(roundKey);
              if (emptyPendingKeys.size > 20) {
                const oe = emptyPendingKeys.values().next().value;
                if (typeof oe === 'string') emptyPendingKeys.delete(oe);
              }
            }
          } catch { /* ignore */ }
          // 只在成功注入后清缓存；未注入保留用户原话供 received 补充。
          if (result.injected) {
            cachedUser = null;
            pendingAssistantId = null;
          }
        } catch { /* ignore */ }
        finally {
          if (mySeq === summarySeq) summaryInFlightKey = null;
        }
      })();
    } catch { /* ignore */ }
  };
  channel.on(EVENTS.GENERATION_ENDED, () => {
    scheduleSummary('ended');
  });
  channel.on(EVENTS.MESSAGE_RECEIVED, (...args: unknown[]) => {
    try {
      const id = args.length > 0 && typeof args[0] === 'number' ? (args[0] as number) : null;
      if (id === null) return;
      let role: unknown = null;
      try {
        const msgs = th.getChatMessages(id, { include_swipes: true } as never) as Array<{ role?: string }>;
        role = Array.isArray(msgs) && msgs.length > 0 ? msgs[0].role : null;
      } catch { return; }
      if (!isAssistantRole(role)) return;
      pendingAssistantId = id;
      scheduleSummary('received');
    } catch { /* ignore */ }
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



