import {
  DiceRequest,
  DiceRequestSchema,
  DiceResult,
} from '../kernel/types';
import { DifficultyExtractor } from '../plugins/d20-adjudicator/types';
import { rollD20 } from '../plugins/d20-adjudicator/d20';
import { buildD20InjectionFragment } from '../prompts/d20-inject';
import {
  CleansingSessionObserver,
  CleansingSessionState,
  CleansingSessionStateSchema,
  CleansingStep,
  CleansingTrace,
  CleansingTraceSchema,
  IDLE_CLEANSING_SESSION,
  ICleansingSession,
  errorCleansingSession,
} from './types';

/**
 * ============================================================================
 * 清洗会话实现（Cleansing Session）— src/pipeline/session.ts
 * ----------------------------------------------------------------------------
 * 把「原输入 → 会话读取说明 → 初步处理 → 调用系统工具链 → 返回清洗结果」
 * 封装为可观察会话。本任务只管 UI：本文件不新造清洗规则，全部对接既有契约：
 *   - 难度提取：DifficultyExtractor（MVP 固定 standard+DC=12，未来轻量 LLM 替换）
 *   - 工具链：rollD20（D20 裁决）
 *   - 注入：buildD20InjectionFragment（提示词模板）
 * 每次 start 逐步记录中间产物到 trace，订阅者可实时看到每一步。
 * 纯净性：本文件严禁任何 window / document / DOM / 酒馆全局 API。
 * ============================================================================
 */

export interface CleansingSessionOptions {
  difficulty: 0 | 1 | 2;
  targetDC: number;
  /** 注入模板使用的难度标签（休闲/标准/铁人）。 */
  difficultyLabel: string;
  /** 难度提取器（对接既有契约；MVP 固定实现，未来 LLM 清洗器替换）。 */
  extractor: DifficultyExtractor;
}

export class CleansingSession implements ICleansingSession {
  private state: CleansingSessionState = IDLE_CLEANSING_SESSION;
  private readonly observers: CleansingSessionObserver[] = [];
  private readonly options: CleansingSessionOptions;

  constructor(options: CleansingSessionOptions) {
    this.options = options;
  }

  subscribe(observer: CleansingSessionObserver): () => void {
    this.observers.push(observer);
    return () => {
      const i = this.observers.indexOf(observer);
      if (i >= 0) this.observers.splice(i, 1);
    };
  }

  getState(): Readonly<CleansingSessionState> {
    return this.state;
  }

  private emit(next: CleansingSessionState): void {
    this.state = next;
    for (const observer of this.observers) observer(next);
  }

  private setStatus(
    status: CleansingSessionState['status'],
    currentStepLabel: string | null,
    trace: CleansingTrace | null,
    error: string | null,
  ): void {
    this.emit(
      CleansingSessionStateSchema.parse({ status, currentStepLabel, trace, error }),
    );
  }

  start(rawInput: string): void {
    const steps: CleansingStep[] = [];
    // ① 会话读取说明（原始输入进入会话）
    this.setStatus('cleansing', '读取说明', null, null);
    steps.push({
      stepType: 'read_instructions',
      label: '读取说明',
      input: rawInput,
      output: `会话已接收原始输入（${rawInput.length} 字）`,
    });

    try {
      // ② 初步处理：难度提取（对接 DifficultyExtractor）
      this.setStatus('cleansing', '初步处理', null, null);
      const extraction = this.options.extractor.extract(rawInput);
      steps.push({
        stepType: 'preprocess',
        label: '初步处理（难度提取）',
        input: { rawInput, extractorId: this.options.extractor.id },
        output: extraction,
      });

      // ③ 调用系统工具链：组装 D20 请求并掷骰
      this.setStatus('cleansing', '调用工具链', null, null);
      const diceRequest: DiceRequest = DiceRequestSchema.parse({
        difficulty: this.options.difficulty,
        targetDC: this.options.targetDC,
        advantageState: extraction.advantageState,
        forcedOutcome: extraction.forcedOutcome,
        expressionType: extraction.expressionType,
      });
      steps.push({
        stepType: 'assemble',
        label: '组装结构化请求',
        input: extraction,
        output: diceRequest,
      });

      const diceResult: DiceResult = rollD20(diceRequest);
      steps.push({
        stepType: 'call_tool',
        label: '调用工具链（D20 掷骰）',
        input: diceRequest,
        output: diceResult,
      });

      // ④ 返回清洗结果：组装注入片段
      this.setStatus('cleansing', '组装注入', null, null);
      const promptFragment = buildD20InjectionFragment({
        difficultyLabel: this.options.difficultyLabel,
        diceRequest,
        diceResult,
      });
      steps.push({
        stepType: 'return',
        label: '返回清洗结果',
        input: diceResult,
        output: promptFragment,
      });

      // ⑤ 校验并发布完整 trace
      const trace: CleansingTrace = CleansingTraceSchema.parse({
        rawInput,
        steps,
        judgment: null, // 旧版可视化会话不产出结构化判定；真实判定见 bridge/cleanse-session.ts
        finalRequest: diceRequest,
        diceResult,
        promptFragment,
      });
      this.setStatus('done', '完成', trace, null);
    } catch (err) {
      this.emit(errorCleansingSession(String(err)));
    }
  }
}
