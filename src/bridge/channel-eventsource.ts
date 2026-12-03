/**
 * ============================================================================
 * 事件通道 B：ST 扩展身份 — src/bridge/channel-eventsource.ts
 * ----------------------------------------------------------------------------
 * **owner 2026-12-05 拍板：通道 B（保留 ST 扩展安装通道 + 原生 eventSource）。**
 * 依据（ADR-018 / docs/08 / docs/09）：
 *   - ST 扩展跑在主窗口；主窗口**没有**全局 `eventOn`（助手只注入进脚本 iframe）。
 *   - 主窗口唯一能收发送事件的通道是 `SillyTavern.getContext().eventSource`。
 *   - 这是**原生酒馆实现**，与 AGENTS.md §2.5「不碰原生」冲突 →
 *     owner 拍板作为**明示豁免**（ADR-018），龙血玄黄插件同款做法；除事件通道外一律走助手。
 *
 * 时序事实（Investigator 实证，ST 1.19.1）：
 *   public/lib/eventemitter.js：`emit` 是 async，逐条 `await listeners[i].apply(...)`
 *   → **监听器返回 promise 会被等到**（时序方案「乙」：生成前 await 清洗）。
 *   现有 8s 硬超时保证监听器必然 resolve，绝不冻结发送链。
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
 * ST 扩展环境的事件通道：走 getContext().eventSource。
 * 监听器返回 promise 时宿主 emit 会 await 它（时序乙）。
 */
export function createEventSourceChannel(): EventChannel {
  const registered: Array<{ event: string; handler: EventHandler }> = [];

  return {
    kind: 'st-eventSource',
    isAvailable: () => getEventSource() !== null,
    describe: () => 'SillyTavern eventSource（ST 扩展模式）',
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
        registered.push({ event: eventName, handler: wrapped });
        return true;
      } catch (err) {
        console.warn(`[Storyteller] eventSource 注册 ${eventName} 失败：`, String(err));
        return false;
      }
    },
    remove(eventName: string, handler: EventHandler): boolean {
      const es = getEventSource();
      if (!es) return false;
      const idx = registered.findIndex((r) => r.event === eventName && r.handler === handler);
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
