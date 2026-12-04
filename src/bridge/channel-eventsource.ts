/**
 * ============================================================================
 * 事件通道：ST 扩展主窗口形态 — src/bridge/channel-eventsource.ts
 * ----------------------------------------------------------------------------
 * **最终定案（owner 2026-12-05 最终澄清，ADR-020，取代 ADR-018/019）**：
 *   ST 扩展安装通道 + 酒馆助手实现效果，两者都要。
 *   主窗口**无**全局 eventOn（仅 iframe predefine 注入，已 grep 实证）；
 *   唯一能收发送事件的通道 = `SillyTavern.getContext().eventSource`。
 *   这是**唯一需要原生 eventSource 的部分**——ADR-020 明示豁免 §2.5（限「收发送事件」一项），
 *   其余（清洗子会话 / 注入 / 读写消息 / UI）一律走酒馆助手。
 *
 * 事件名：优先 `window.TavernHelper.tavern_events`（主窗口 TavernHelper 上有），
 *         取不到回落 `getContext().eventTypes`，再回落内置常量表。
 *
 * 时序事实（Investigator 实证，ST 1.19.1，仍有效）：
 *   public/lib/eventemitter.js：`emit` 是 async，逐条 `await listeners[i].apply(...)`
 *   → **监听器返回 promise 会被等到**（时序方案「乙」：生成前 await 清洗）。
 *   现有 15s 硬超时保证监听器必然 resolve，绝不冻结发送链。
 * ============================================================================
 */

import type { EventChannel, EventHandler, OnOptions } from './channel-types';

interface EventSourceLike {
  on?: (event: string, cb: (...a: unknown[]) => void) => void;
  makeLast?: (event: string, cb: (...a: unknown[]) => void) => void;
  once?: (event: string, cb: (...a: unknown[]) => void) => void;
  removeListener?: (event: string, cb: (...a: unknown[]) => void) => void;
  off?: (event: string, cb: (...a: unknown[]) => void) => void;
}

interface GetContextLike {
  eventSource?: EventSourceLike;
  eventTypes?: Record<string, string>;
}

/** 取 SillyTavern.getContext()（主窗口才有；取不到返回 null）。 */
export function getSTContext(): GetContextLike | null {
  try {
    const g = globalThis as Record<string, unknown>;
    const st = g['SillyTavern'] as Record<string, unknown> | undefined;
    const getContext = st?.['getContext'] as (() => unknown) | undefined;
    if (typeof getContext !== 'function') return null;
    return (getContext() as GetContextLike) ?? null;
  } catch {
    return null;
  }
}

/** 取 eventSource（主窗口唯一事件通道）。 */
function getEventSource(): EventSourceLike | null {
  const es = getSTContext()?.eventSource;
  return es && typeof es.on === 'function' ? es : null;
}

/**
 * 主窗口事件名枚举：优先 TavernHelper.tavern_events（主窗口助手上有），
 * 回落 getContext().eventTypes，再回落内置表。
 */
export function resolveEventName(key: string, fallback: string): string {
  try {
    const g = globalThis as Record<string, unknown>;
    const th = g['TavernHelper'] as Record<string, unknown> | undefined;
    const thEvents = th?.['tavern_events'] as Record<string, string> | undefined;
    if (thEvents && typeof thEvents[key] === 'string') return thEvents[key];
    const ctxEvents = getSTContext()?.eventTypes as Record<string, string> | undefined;
    if (ctxEvents && typeof ctxEvents[key] === 'string') return ctxEvents[key];
  } catch {
    /* ignore */
  }
  return fallback;
}

/**
 * ST 扩展主窗口的事件通道：走 getContext().eventSource（ADR-020 豁免限此项）。
 * 监听器返回 promise 时宿主 emit 会 await 它（时序乙）。
 */
export function createEventSourceChannel(): EventChannel {
  const registered: Array<{ event: string; original: EventHandler; handler: EventHandler }> = [];

  return {
    kind: 'st-eventSource',
    isAvailable: () => getEventSource() !== null,
    describe: () => 'SillyTavern eventSource（ST 扩展模式 · ADR-020 豁免）',
    on(eventName: string, handler: EventHandler, options?: OnOptions): boolean {
      const es = getEventSource();
      if (!es) return false;
      // 包装：把返回值（可能是 promise）透传出去，宿主 emit 才会 await 到改写完成。
      const wrapped = (...args: unknown[]): void | Promise<void> => handler(...args);
      try {
        if (options?.preferLast && typeof es.makeLast === 'function') {
          es.makeLast(eventName, wrapped);
        } else if (typeof es.on === 'function') {
          es.on(eventName, wrapped);
        } else {
          return false;
        }
        registered.push({ event: eventName, original: handler, handler: wrapped });
        return true;
      } catch (err) {
        console.warn(`[Storyteller] eventSource 注册 ${eventName} 失败：`, String(err));
        return false;
      }
    },
    remove(eventName: string, handler: EventHandler): boolean {
      const es = getEventSource();
      if (!es) return false;
      // 按原始 handler 匹配（调用方传的是注册时的回调）
      const idx = registered.findIndex((r) => r.event === eventName && r.original === handler);
      if (idx < 0) return false;
      const { event, handler: h } = registered[idx];
      try {
        if (typeof es.removeListener === 'function') es.removeListener(event, h);
        else if (typeof es.off === 'function') es.off(event, h);
        else return false;
        registered.splice(idx, 1);
        return true;
      } catch {
        return false;
      }
    },
    dispose: () => {
      const es = getEventSource();
      for (const { event, handler } of registered) {
        try {
          if (typeof es?.removeListener === 'function') es.removeListener(event, handler);
          else if (typeof es?.off === 'function') es.off(event, handler);
        } catch {
          /* ignore */
        }
      }
      registered.length = 0;
    },
  };
}

