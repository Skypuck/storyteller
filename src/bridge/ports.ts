/**
 * ============================================================================
 * 部件端口契约（Ports）— src/bridge/ports.ts
 * ----------------------------------------------------------------------------
 * 拆分方案（docs/11 §三）：7 个部件各自一个 Port 接口，Orchestrator 只持有 Port，
 * 看不到任何部件内部字段；部件之间零 import（**禁止反向依赖**）。
 *
 * 本文件是**纯类型 + 常量**（无实现、无副作用），不 import DOM / TavernHelper。
 * 作用：让「按部件独立替换 / 独立单测」成为机械可查的事实（S4）。
 *
 * 依赖方向（docs/11 §一）：
 *   P0 事件通道 → P1 输入捕获 → P2 清洗 → P3 解析 → P4 掷骰 → P5 写回 → P6 UI
 *   Orchestrator 串起来；P6 旁路只读。P3/P4/P5 定位/P1 决策为纯函数。
 * ============================================================================
 */

import type { CleansedJudgment } from '../pipeline/types';
import type { DiceRequest, DiceResult, DifficultyLevel } from '../kernel/types';
import type { StorytellerConfig } from '../config/settings';

/* ---------------------------------------------------------------------------
 * 数据契约（跨部件边界）
 * ------------------------------------------------------------------------ */

/** P0 → Orchestrator：MESSAGE_SENT 锚点。 */
export interface MessageSentAnchorPayload {
  chatId: number;
  at: number;
}

/** P0 → Orchestrator：PROMPT_READY 载荷（可改 chat）。 */
export interface PromptReadyPayload {
  chat: SendingMessage[];
  dryRun: boolean;
  /** 命中的事件名（诊断用）。 */
  eventName?: string;
}

/** 单条发送消息（prompt 数组 {role,content}；chat 数组 {is_user,mes}）。 */
export interface SendingMessage {
  role?: string;
  content?: string;
  mes?: string;
  name?: string;
  is_user?: boolean;
}

/** P2 → 调用方：清洗原始文本结果。 */
export interface CleanseRawResult {
  rawText: string;
  generateRawSource: 'tavernHelper' | 'global' | 'missing';
}

/** P5 → Orchestrator：写回结果。 */
export interface WriteBackResult {
  written: boolean;
  hitIndex: number;
  hitPreview?: string;
}

/* ---------------------------------------------------------------------------
 * 部件端口（每个都可单独替换）
 * ------------------------------------------------------------------------ */

/** P0 事件通道端口（唯一原生 eventSource 豁免点，ADR-020）。 */
export interface ChannelPort {
  isAvailable(): boolean;
  describe(): string;
  /** 注册；监听器返回 promise 时宿主会 await（时序乙）。 */
  on(eventName: string, handler: (...args: unknown[]) => void | Promise<void>, opts?: { preferLast?: boolean }): boolean;
  remove(eventName: string, handler: (...args: unknown[]) => void | Promise<void>): boolean;
  dispose(): void;
}

/** P1 输入捕获端口（纯判定 + 注入 getChatMessages）。 */
export interface InputSourcePortContract {
  capture(anchor: MessageSentAnchorPayload | null): {
    text: string;
    source: 'anchor' | 'latest-user' | 'none';
    messageId: number | null;
  };
}

/** P2 清洗会话端口（必须共用运行时：TavernHelper.generateRaw）。 */
export interface CleansePort {
  run(
    rawInput: string,
    opts: { difficulty: DifficultyLevel; targetDC: number },
  ): Promise<CleanseRawResult>;
}

/** P3 解析端口（纯函数）。 */
export interface ParsePort {
  parse(rawText: string, difficulty: DifficultyLevel): CleansedJudgment;
}

/** P4 掷骰端口（纯函数插件）。 */
export interface DicePort {
  roll(request: DiceRequest): DiceResult;
}

/** P5 写回端口（纯函数）。 */
export interface WriteBackPort {
  write(chat: SendingMessage[], rawInput: string, writeBackText: string): WriteBackResult;
}

/** Orchestrator 广播给 UI 的状态（P6 只读订阅）。 */
export interface StorytellerState {
  phase: 'idle' | 'capturing' | 'cleansing' | 'writing-back' | 'done' | 'failed';
  readInput: string;
  readSource: string;
  writeBack: string;
  generateRawSource: 'tavernHelper' | 'global' | 'missing' | null;
  failReason: string | null;
  eventSource: string;
  events: Array<{ event: string; count: number }>;
  lastPayload: string;
  /** R3：本次完整条目（phase=done/failed 时带；供 P6 楼层内嵌层挂载）。 */
  entry?: {
    messageId: number | null;
    rawInput: string;
    cleansedText: string;
    judgment: unknown;
    diceResult: unknown;
    writeBackText: string;
    cleansed: boolean;
    diag: string;
  };
}

/** P6 UI 端口（旁路只读，不参与决策）。 */
export interface UiPort {
  render(state: StorytellerState): void;
  dispose(): void;
}

/* ---------------------------------------------------------------------------
 * 编排依赖（构造注入，便于替换与单测）
 * ------------------------------------------------------------------------ */

/** 配置读取器（注入 ConfigPort.get）。 */
export type ConfigReader = <K extends keyof StorytellerConfig>(key: K) => StorytellerConfig[K];

export interface PipelineDeps {
  config: ConfigReader;
  channel: ChannelPort;
  input: InputSourcePortContract;
  cleanse: CleansePort;
  parse: ParsePort;
  dice: DicePort;
  writeBack: WriteBackPort;
  ui: UiPort;
  log?: (msg: string) => void;
}

/**
 * 调用顺序（固定，docs/11 §三）：
 *   input → cleanse(await+timeout) → parse → dice → writeBack → ui
 * 错误传播：任一步抛错 → Orchestrator 捕获 → 记 failReason → 广播 UI → **回写原输入** → resolve()。
 * **任何情况都不 throw 到宿主**（时序乙 + R2）。
 */
export const PIPELINE_ORDER = [
  'input',
  'cleanse',
  'parse',
  'dice',
  'writeBack',
  'ui',
] as const;
