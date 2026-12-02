/**
 * ============================================================================
 * 宿主探测（Host Probe）— src/bridge/host.ts
 * ----------------------------------------------------------------------------
 * UI 挂载调查的根因 2：桥接曾假定 `TavernHelper.eventOn` 存在。
 * 修复（学 shujuku entry-extension.ts）：启动前探测宿主能力——
 * SillyTavern.getContext() 字段（extensionSettings / eventSource+eventTypes /
 * saveSettingsDebounced），TavernHelper 只作可选增强。
 * 本文件是纯逻辑（无 DOM），探针函数可单测；超时/宽限可注入。
 * ============================================================================
 */

/** 宿主能力探测结果。 */
export interface HostCapabilities {
  hasSillyTavern: boolean;
  hasGetContext: boolean;
  hasExtensionSettings: boolean;
  hasEventSource: boolean;
  hasSaveFn: boolean;
  hasTavernHelperEventOn: boolean;
  /** eventTypes 成员名（运行时枚举，供日志与事件选择）。 */
  eventTypeKeys: string[];
}

export const EMPTY_HOST_CAPABILITIES: HostCapabilities = Object.freeze({
  hasSillyTavern: false,
  hasGetContext: false,
  hasExtensionSettings: false,
  hasEventSource: false,
  hasSaveFn: false,
  hasTavernHelperEventOn: false,
  eventTypeKeys: [],
});

/** 探测宿主能力（纯函数，globalThis 以参数注入，可单测）。 */
export function probeHostCapabilities(g: Record<string, unknown>): HostCapabilities {
  const st = g['SillyTavern'] as Record<string, unknown> | undefined;
  const hasSillyTavern = typeof st !== 'undefined' && st !== null;
  const getContext = hasSillyTavern
    ? (st as Record<string, unknown>)['getContext'] as unknown
    : undefined;
  const hasGetContext = typeof getContext === 'function';

  let hasExtensionSettings = false;
  let hasEventSource = false;
  let hasSaveFn = false;
  let eventTypeKeys: string[] = [];
  if (hasGetContext) {
    try {
      const ctx = (getContext as () => Record<string, unknown>)() as Record<string, unknown> | null | undefined;
      hasExtensionSettings = !!ctx?.['extensionSettings'];
      const es = ctx?.['eventSource'] as { on?: unknown } | undefined;
      const et = ctx?.['eventTypes'] as Record<string, unknown> | undefined;
      hasEventSource = !!es && typeof es?.on === 'function' && !!et;
      if (et) {
        try {
          eventTypeKeys = Object.keys(et);
        } catch {
          eventTypeKeys = [];
        }
      }
      hasSaveFn = typeof ctx?.['saveSettingsDebounced'] === 'function';
    } catch {
      // getContext 抛异常 = 宿主还没初始化完，按全 false 处理。
    }
  }

  const th = g['TavernHelper'] as Record<string, unknown> | undefined;
  const hasTavernHelperEventOn = typeof th?.['eventOn'] === 'function';

  return {
    hasSillyTavern,
    hasGetContext,
    hasExtensionSettings,
    hasEventSource,
    hasSaveFn,
    hasTavernHelperEventOn,
    eventTypeKeys,
  };
}

export interface WaitForHostOptions {
  timeoutMs?: number;
  /** ST 核心就绪后，给 TavernHelper 的宽限（缺席则进原生兼容模式）。 */
  graceMs?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  read?: () => HostCapabilities;
  log?: (message: string) => void;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 等待宿主就绪（学 shujuku waitForTavernHelper，简化版）：
 * ST 核心字段齐备即记核心就绪；TavernHelper 在宽限内出现则全量就绪，
 * 否则返回核心就绪（原生兼容模式）；超时返回最后一次探测结果。
 */
export async function waitForHostReady(options: WaitForHostOptions = {}): Promise<HostCapabilities> {
  const {
    timeoutMs = 15000,
    graceMs = 5000,
    intervalMs = 100,
    sleep = defaultSleep,
    read = () => probeHostCapabilities(globalThis as unknown as Record<string, unknown>),
    log = () => undefined,
  } = options;

  const start = Date.now();
  let coreReadyAt: number | null = null;
  let lastStatus = '';

  for (;;) {
    const caps = read();
    const status =
      `ST=${caps.hasSillyTavern},GC=${caps.hasGetContext},` +
      `Ext=${caps.hasExtensionSettings},Evt=${caps.hasEventSource},` +
      `Save=${caps.hasSaveFn},TH=${caps.hasTavernHelperEventOn}`;
    if (status !== lastStatus) {
      log(`[Storyteller] 等待宿主就绪… ${status}`);
      lastStatus = status;
    }

    const coreReady =
      caps.hasSillyTavern &&
      caps.hasGetContext &&
      caps.hasExtensionSettings &&
      caps.hasEventSource &&
      caps.hasSaveFn;

    if (coreReady && caps.hasTavernHelperEventOn) return caps;
    if (coreReady) {
      if (coreReadyAt === null) coreReadyAt = Date.now();
      if (Date.now() - coreReadyAt >= graceMs) {
        log('[Storyteller] ST 核心就绪，TavernHelper 缺席，进入原生兼容模式。');
        return caps;
      }
    } else {
      coreReadyAt = null;
    }

    if (Date.now() - start >= timeoutMs) {
      if (caps.hasSillyTavern && caps.hasGetContext) {
        log('[Storyteller] 宿主部分就绪（超时），降级启动。');
      } else {
        log('[Storyteller] 等待宿主超时，宿主不可用。');
      }
      return caps;
    }
    await sleep(intervalMs);
  }
}

/** 用户消息事件候选（按优先级试挂，运行时枚举确认）。 */
export const NATIVE_EVENT_PRIORITY: readonly string[] = [
  'MESSAGE_SENT',
  'MESSAGE_RECEIVED',
  'CHAT_CHANGED',
];

/** 从 getContext() 上下文中读取最近一条用户消息文本（全防御，读不到返回 null）。 */
export function readLastUserMessage(ctx: unknown): string | null {
  try {
    if (typeof ctx !== 'object' || ctx === null) return null;
    const chat = (ctx as { chat?: unknown }).chat;
    if (!Array.isArray(chat)) return null;
    for (let i = chat.length - 1; i >= 0; i--) {
      const m = chat[i] as { is_user?: unknown; mes?: unknown } | null | undefined;
      if (m && Boolean(m.is_user) && typeof m.mes === 'string' && m.mes.length > 0) {
        return m.mes;
      }
    }
    return null;
  } catch {
    return null;
  }
}
