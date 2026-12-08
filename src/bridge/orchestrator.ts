/**
 * ============================================================================
 * Orchestrator（编排 / 时序控制）— src/bridge/orchestrator.ts
 * ----------------------------------------------------------------------------
 * 拆分方案（docs/11 §二 Orchestrator / §十 时序乙）：**唯一知道「顺序」的地方**。
 *   P1 取输入 → P2 清洗（await + 超时）→ P3 解析 → P4 掷骰 → P5 写回 → P6 广播
 *
 * 三条不变式（docs/11 §十，必须机械可查）：
 *   1. 监听器一律 `return orchestrator.handlePromptReady(...)`（P0 侧保证）；
 *   2. `handlePromptReady` 必须 async 且 await 到 P5 写回完成；
 *   3. **永不 reject**：整个函数 try/catch，catch 后回写原输入并正常 return（R2）。
 *
 * 其余约束：
 *   - 超时来自配置 `cleanse.timeoutMs`（15s），超时/失败一律直通原输入；
 *   - 同一时刻只处理一轮（inFlight），结束 finally 复位（R1 连发不串）；
 *   - 幂等键用**真实原话文本**（不是位置）。
 * ============================================================================
 */

import type { CleanseRawResult, PromptReadyPayload, StorytellerState, WriteBackResult } from './ports';

/** 编排依赖（构造注入）。用最小接口而非 ports.ts 全量，便于单测 stub。 */
export interface OrchestratorDeps {
  /** P1 捕获输入。 */
  capture: (anchorChatId: number | null) => { text: string; source: string; messageId: number | null };
  /** P2 清洗（返回原始文本）。 */
  cleanse: (rawInput: string) => Promise<CleanseRawResult>;
  /** P3 解析 + P4 掷骰 + P5 组装写回文本（合成一步，避免编排器知道数据结构细节）。 */
  adjudicate: (rawText: string) => {
    writeBackText: string;
    cleansedText: string;
    rollLabel: string;
    judgment: unknown;
    diceResult: unknown;
  };
  /** P5 写回（纯函数）。 */
  writeBack: (chat: unknown[], rawInput: string, text: string) => WriteBackResult;
  /** 配置读取。 */
  config: <K extends string>(key: K) => unknown;
  /** UI 广播（旁路，异常不影响主链）。phase=done/failed 时带 entry（P6 据此挂楼层内嵌层，R3）。 */
  onState?: (state: Partial<StorytellerState>) => void;
  log?: (msg: string) => void;
}

export interface Orchestrator {
  /** MESSAGE_SENT 记录锚点（仅记录，不改写）。 */
  setAnchor(chatId: number): void;
  /** PROMPT_READY：整条链（**必须 return 给宿主**，时序乙）。永不 reject。 */
  handlePromptReady(payload: PromptReadyPayload): Promise<void>;
  /** 最近一次结果（自检区/UI 读取）。 */
  lastResult(): { readInput: string; readSource: string; writeBack: string } | null;
  /** 是否正在处理（调试/测试用）。 */
  isBusy(): boolean;
}

/** 创建编排器。 */
export function buildWriteBackNote(args: { written: boolean; hitIndex: number; writeBackText: string; rollLabel: string; previewChars: number }): string {
  const n = typeof args.previewChars === 'number' && args.previewChars > 4 ? Math.floor(args.previewChars) : 40;
  if (!args.written) {
    return '\u672a\u5b9a\u4f4d\u5230\u5199\u56de\u76ee\u6807\uff0c\u5df2\u76f4\u901a\uff08\u6e05\u6d17\u6539\u5199\u672a\u5199\u5165\uff09';
  }
  const full = args.writeBackText.slice(0, n);
  const prev = full ? `\u9884\u89c8\u201c${full}${args.writeBackText.length > n ? '\u2026' : ''}\u201d` : '';
  return `\u547d\u4e2d #${args.hitIndex}\uff08\u6e05\u6d17\u6539\u5199\uff0c${args.rollLabel}\uff09${prev}`;
}

export function createOrchestrator(deps: OrchestratorDeps): Orchestrator {
  let anchorChatId: number | null = null;
  let inFlight = false;
  /** 本回合已处理过的真实原话（R1 幂等键用真实文本，不是位置）。 */
  const handled = new Set<string>();
  let last: { readInput: string; readSource: string; writeBack: string } | null = null;

  const emit = (s: Partial<StorytellerState>): void => {
    try {
      deps.onState?.(s);
    } catch {
      /* UI 异常不影响主链 */
    }
  };

  return {
    setAnchor(chatId: number): void {
      anchorChatId = chatId;
      handled.clear(); // 新一轮：清空幂等集合（R1）
      emit({ phase: 'idle', readInput: '', readSource: '', writeBack: '' });
    },

    async handlePromptReady(payload: PromptReadyPayload): Promise<void> {
      // 同一时刻只处理一轮（R1 连发不串）
      if (inFlight) {
        deps.log?.('[Storyteller] 已有清洗在进行，跳过本次');
        return;
      }
      inFlight = true;
      /** R3.1：失败路径也要带 messageId（在 try 里捕获，catch 里可用）。 */
      let capturedMid: number | null = null;
      try {
        if (!payload || payload.dryRun) return;

        // 配置：清洗开关（owner 可关掉整条前置链）
        if (deps.config('cleanse.enabled') === false) {
          deps.log?.('[Storyteller] 清洗已关闭（配置），直通原输入');
          return;
        }

        // P1 取输入
        emit({ phase: 'capturing' });
        const cap = deps.capture(anchorChatId);
        capturedMid = cap.messageId;
        if (cap.text.trim().length === 0) {
          emit({
            phase: 'failed',
            readInput: '',
            readSource: '未取到',
            failReason: '未取到玩家输入',
            // R3.1：失败也带 messageId + entry（保持「每条都有面板」）
            entry: {
              messageId: capturedMid,
              rawInput: '',
              cleansedText: '',
              judgment: null,
              diceResult: null,
              writeBackText: '',
              cleansed: false,
              diag: '未取到玩家输入',
            },
          });
          return;
        }
        // 幂等：同一真实原话本回合已洗过 → 跳过（R1）
        if (handled.has(cap.text)) {
          deps.log?.('[Storyteller] 同一原话本回合已清洗过，跳过（幂等）');
          return;
        }

        // 配置：拦截范围（nonTrivial = 只拦有实际内容的输入，跳过纯符号/极短命令类）
        if (deps.config('intercept.scope') === 'nonTrivial' && cap.text.trim().length < 2) {
          deps.log?.('[Storyteller] 输入过短，按 intercept.scope=nonTrivial 跳过');
          return;
        }

        // P2 清洗（await + 超时由 deps.cleanse 内部保证）
        emit({ phase: 'cleansing', readInput: cap.text, readSource: cap.source });
        const cleansed = await deps.cleanse(cap.text);

        // P3 解析 + P4 掷骰 + 组装
        const adj = deps.adjudicate(cleansed.rawText);

        // 配置：写回开关（false = 只观测/只展示，不改写提示词）
        if (deps.config('writeBack.enabled') === false) {
          last = {
            readInput: cap.text,
            readSource: cap.source,
            writeBack: '写回已关闭（配置），仅观测',
          };
          emit({ phase: 'done', ...last, generateRawSource: cleansed.generateRawSource, failReason: null });
          return;
        }

        // P5 写回
        emit({ phase: 'writing-back' });
        const previewRaw = deps.config('selfCheck.previewChars');
        const previewN = typeof previewRaw === 'number' && previewRaw > 4 ? Math.floor(previewRaw) : 40;
        const wb = deps.writeBack(payload.chat as unknown[], cap.text, adj.writeBackText);

        handled.add(cap.text);
        if (handled.size > (deps.config('idempotency.cacheMax') as number)) {
          const oldest = handled.values().next().value;
          if (typeof oldest === 'string') handled.delete(oldest);
        }
        last = {
          readInput: cap.text,
          readSource: cap.source,
          writeBack: wb.written ? buildWriteBackNote({ written: true, hitIndex: wb.hitIndex, writeBackText: adj.writeBackText, rollLabel: adj.rollLabel, previewChars: previewN }) : buildWriteBackNote({ written: false, hitIndex: wb.hitIndex, writeBackText: '', rollLabel: '', previewChars: previewN }),
        };
        emit({
          phase: 'done',
          readInput: cap.text,
          readSource: cap.source,
          writeBack: last.writeBack,
          generateRawSource: cleansed.generateRawSource,
          failReason: null,
          // R3：带完整条目，P6 据此挂楼层内嵌层（每条用户输入各一份）
          entry: {
            messageId: cap.messageId,
            rawInput: cap.text,
            cleansedText: adj.cleansedText,
            judgment: adj.judgment,
            diceResult: adj.diceResult,
            writeBackText: adj.writeBackText,
            cleansed: true,
            diag: `命中事件: ${payload.eventName ?? 'chat_completion_prompt_ready'}`,
          },
        });
      } catch (err) {
        // 不变式 3：任何异常都直通原输入、正常 return（绝不 reject → 不卡人，R2）
        const reason = err instanceof Error ? err.message : String(err);
        // 配置：失败降级策略（passthrough 默认 = 直推原输入；fallback = 兜底成败）
        const strategy = deps.config('cleanse.failureStrategy');
        const writeBackNote =
          strategy === 'fallback' ? '失败，已兜底裁决' : '失败，已直通原输入';
        last = last ?? { readInput: '', readSource: '', writeBack: writeBackNote };
        emit({
          phase: 'failed',
          failReason: reason,
          writeBack: writeBackNote,
          // R3：失败也带条目（楼层内嵌层展示失败原因 + 原话）
          entry: {
            messageId: capturedMid,
            rawInput: last.readInput,
            cleansedText: last.readInput,
            judgment: null,
            diceResult: null,
            writeBackText: last.readInput,
            cleansed: false,
            diag: `失败: ${reason}`,
          },
        });
        deps.log?.(`[Storyteller] 清洗失败（${String(strategy)}），放行：${reason}`);
      } finally {
        inFlight = false;
        anchorChatId = null; // 锚点用完即弃（防 swipe/regenerate 沿用陈旧锚点）
      }
    },

    lastResult: () => last,
    isBusy: () => inFlight,
  };
}
