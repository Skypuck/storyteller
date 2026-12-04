/**
 * ============================================================================
 * 酒馆助手事件注册 — src/bridge/events.ts
 * ----------------------------------------------------------------------------
 * 实测决定性证据（docs/07 §十）：TavernHelper.eventOn **不存在**。
 * 狐神抚预设内嵌脚本的取法：
 *   let D; try { D = window.parent !== window ? window.parent : window; } catch { D = window; }
 *   const getFn = (e) => D?.[e] || window?.[e];
 *   const eventOn = (...e) => getFn("eventOn")?.(...e);
 * 即：eventOn / tavern_events / generate 等都是**父窗口或 window 上的全局函数**，
 * 不是 TavernHelper 对象的方法。脚本运行在 iframe 沙盒时需取父窗口。
 * 本文件照此实现（仍属于酒馆助手体系，符合 AGENTS.md §2.5 主依赖铁律）。
 * ============================================================================
 */

/** 事件名（与酒馆助手 tavern_events 对齐，狐神抚/官方类型均确认）。 */
export const EVENTS = {
  MESSAGE_SENT: 'message_sent',
  MESSAGE_RECEIVED: 'message_received',
  MESSAGE_EDITED: 'message_edited',
  MESSAGE_UPDATED: 'message_updated',
  MESSAGE_SWIPED: 'message_swiped',
  MESSAGE_DELETED: 'message_deleted',
  CHAT_CHANGED: 'chat_changed',
  USER_MESSAGE_RENDERED: 'user_message_rendered',
  GENERATION_STARTED: 'generation_started',
  GENERATION_ENDED: 'generation_ended',
  GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
  CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
  GENERATE_AFTER_DATA: 'generate_after_data',
  GENERATE_AFTER_COMBINE_PROMPTS: 'generate_after_combine_prompts',
} as const;

/** 从父窗口或 window 取全局函数（狐神抚同款机制）。 */
export function getGlobalFn(name: string): unknown {
  try {
    const g = globalThis as Record<string, unknown>;
    // 若在 iframe 沙盒，父窗口才有完整全局
    const parent = (g['parent'] as Record<string, unknown> | undefined) ?? null;
    const win = g['window'] as Record<string, unknown> | null | undefined;
    if (parent && parent !== g && typeof parent[name] !== 'undefined') {
      return parent[name];
    }
    if (win && win !== g && typeof win[name] !== 'undefined') {
      return win[name];
    }
    return g[name];
  } catch {
    return undefined;
  }
}

/** 取 tavern_events 枚举（缺失时回退内置常量表）。 */
export function getTavernEvents(): Record<string, string> {
  const raw = getGlobalFn('tavern_events') as Record<string, string> | undefined;
  return raw ?? (EVENTS as unknown as Record<string, string>);
}

export interface EventOnReturnLike {
  stop: () => void;
}

/** 注册事件监听（全局 eventOn；缺失返回 null）。 */
export function registerEvent(
  eventName: string,
  listener: (...args: unknown[]) => void,
): EventOnReturnLike | null {
  const eventOn = getGlobalFn('eventOn') as
    | ((event: string, cb: (...args: unknown[]) => void) => EventOnReturnLike | void)
    | undefined;
  if (typeof eventOn !== 'function') return null;
  try {
    const ret = eventOn(eventName, listener);
    if (ret && typeof ret.stop === 'function') return ret;
    return { stop: () => undefined };
  } catch (err) {
    console.warn(`[Storyteller] 注册事件 ${eventName} 失败：`, String(err));
    return null;
  }
}

/** 探测全局事件 API 是否可用（自检区显示）。 */
export function probeEventApi(): { eventOn: boolean; tavernEvents: boolean; scope: string } {
  const eventOn = getGlobalFn('eventOn');
  const tavernEvents = getGlobalFn('tavern_events');
  let scope = 'window';
  try {
    const g = globalThis as Record<string, unknown>;
    const parent = g['parent'] as Record<string, unknown> | undefined;
    if (parent && parent !== g && typeof parent['eventOn'] === 'function') scope = 'parent-window';
  } catch {
    /* ignore */
  }
  return {
    eventOn: typeof eventOn === 'function',
    tavernEvents: typeof tavernEvents === 'object' && tavernEvents !== null,
    scope,
  };
}
