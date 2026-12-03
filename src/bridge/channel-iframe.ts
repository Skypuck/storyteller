/**
 * ============================================================================
 * 【骨架·未接线】方式 A：助手脚本身份的事件通道 — src/bridge/channel-iframe.ts
 * ----------------------------------------------------------------------------
 * 状态：**骨架，未被任何模块引用，不参与构建**。等 owner 拍板选型后接线。
 * 依据：docs/08-API-FACTS-TAVERNHELPER.md（Investigator 取证）
 *   方式 A = 把 Storyteller 做成「酒馆助手脚本」，运行在助手创建的 iframe 里。
 *   只有这种形态下，全局 eventOn / tavern_events 才存在（src/iframe/predefine.js 注入）。
 *   完全符合 AGENTS.md §2.5「只走助手，不碰原生酒馆」。
 * 代价：安装形态要改（不再是 ST 扩展 manifest 通道），UI 挂载点需按 iframe 环境重估。
 *
 * 接线方式（拍板后）：
 *   main.ts 里改一行：import { createEventChannel } from './channel-iframe'
 *   const channel = createEventChannel();  // 与 channel-eventsource 同接口，二选一
 * ============================================================================
 */

import type { EventChannel, EventHandler, OnOptions } from './channel-types';

/**
 * 助手 iframe 环境的事件通道：直接调全局 eventOn。
 * 特征：window.eventOn 是函数（由助手 predefine.js 注入）。
 */
export function createIframeEventChannel(): EventChannel {
  const stops: Array<() => void> = [];
  const attached: Array<{ event: string; handler: EventHandler }> = [];

  /** 取全局某个事件 API 函数（iframe 自身 window 优先，回退 parent；狐神抚 getFn 同款）。 */
  const getGlobalEventFn = (
    name: string,
  ): ((event: string, cb: (...a: unknown[]) => void) => { stop?: () => void } | void) | null => {
    try {
      const g = globalThis as Record<string, unknown>;
      const self = g[name];
      if (typeof self === 'function') {
        return self as (event: string, cb: (...a: unknown[]) => void) => { stop?: () => void } | void;
      }
      const parent = (g['parent'] as Record<string, unknown> | undefined)?.[name];
      if (typeof parent === 'function') {
        return parent as (event: string, cb: (...a: unknown[]) => void) => { stop?: () => void } | void;
      }
      return null;
    } catch {
      return null;
    }
  };

  const getEventOn = () => getGlobalEventFn('eventOn');

  return {
    kind: 'iframe-eventOn',
    isAvailable: () => getEventOn() !== null,
    describe: () => '助手脚本（iframe）· 全局 eventOn',
    on(eventName: string, handler: EventHandler, options?: OnOptions): boolean {
      // preferLast：优先 eventMakeLast（保证我们的改写最后跑、不被后续监听器覆盖），
      // 取不到再回落普通 eventOn（功能不降级，仅顺序不保证）。
      const makeLast = options?.preferLast ? getGlobalEventFn('eventMakeLast') : null;
      const registerFn = makeLast ?? getEventOn();
      if (!registerFn) return false;
      try {
        const ret = registerFn(eventName, handler as (...a: unknown[]) => void);
        if (ret && typeof ret.stop === 'function') {
          stops.push(() => ret.stop?.());
        }
        attached.push({ event: eventName, handler });
        return true;
      } catch (err) {
        console.warn(`[Storyteller] iframe 通道注册 ${eventName} 失败：`, String(err));
        return false;
      }
    },
    remove(eventName: string, handler: EventHandler): boolean {
      const idx = attached.findIndex((r) => r.event === eventName && r.handler === handler);
      if (idx < 0) return false;
      const stop = stops[idx];
      stops.splice(idx, 1);
      attached.splice(idx, 1);
      try {
        stop();
        return true;
      } catch {
        return false;
      }
    },
    dispose: () => {
      for (const s of stops) {
        try {
          s();
        } catch {
          /* ignore */
        }
      }
    },
  };
}
