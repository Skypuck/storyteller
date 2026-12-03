/**
 * ============================================================================
 * 【骨架·未接线】方式 B：ST 扩展身份的事件通道 — src/bridge/channel-eventsource.ts
 * ----------------------------------------------------------------------------
 * 状态：**骨架，未被任何模块引用，不参与构建**。等 owner 拍板选型后接线。
 * 依据：docs/08-API-FACTS-TAVERNHELPER.md（Investigator 取证）
 *   方式 B = 保留现在的 ST 扩展安装通道（manifest.json → 根 index.js），运行在主窗口。
 *   主窗口没有全局 eventOn，唯一能收发送事件的入口是
 *   `SillyTavern.getContext().eventSource`（龙血玄黄插件模式同款）。
 * 注意：这是**原生酒馆事件源**，与 AGENTS.md §2.5 存在事实冲突——
 *   owner 拍板走 B 时，必须在 ADR 里明示「事实妥协，非兼容原生」，不得悄悄使用。
 * 代价：需改 AGENTS.md/ADR 纪要；优点是安装形态不变、UI 挂载已验证可用。
 *
 * 接线方式（拍板后）：
 *   main.ts：import { createEventSourceChannel } from './channel-eventsource'
 *   const channel = createEventSourceChannel();
 * ============================================================================
 */

import type { EventChannel, EventHandler } from './channel-types';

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
function getSTContext(): GetContextLike | null {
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

/**
 * ST 扩展环境的事件通道：走 getContext().eventSource。
 * 特征：eventSource.on 存在（主窗口）。
 */
export function createEventSourceChannel(): EventChannel {
  const registered: Array<{ event: string; handler: EventHandler }> = [];

  const getEventSource = (): EventSourceLike | null => {
    const ctx = getSTContext();
    const es = ctx?.eventSource;
    return es && typeof es.on === 'function' ? es : null;
  };

  return {
    kind: 'st-eventSource',
    isAvailable: () => getEventSource() !== null,
    describe: () => 'SillyTavern eventSource（ST 扩展模式）',
    on(eventName: string, handler: EventHandler): boolean {
      const es = getEventSource();
      if (!es?.on) return false;
      try {
        es.on(eventName, handler);
        registered.push({ event: eventName, handler });
        return true;
      } catch (err) {
        console.warn(`[Storyteller] eventSource 注册 ${eventName} 失败：`, String(err));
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
