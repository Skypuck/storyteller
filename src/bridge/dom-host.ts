/**
 * ============================================================================
 * DOM 宿主收口 — src/bridge/dom-host.ts
 * ----------------------------------------------------------------------------
 * **最终定案（ADR-020）：ST 扩展安装 + 酒馆助手实现效果**。
 * ST 扩展运行在**主窗口**（不是隐藏 iframe），`document` 即宿主文档，
 * 直接 DOM 操作即可。本文件保留为收口层：主窗口下 `getHostDocument()` 返回自身；
 * 若未来以助手脚本（iframe）形态运行（已作废的方案 A 留档），仍能正确取父窗口。
 * ============================================================================
 */

/** 取承载 UI 的 window（助手 iframe → 父窗口；否则自身）。 */
export function getHostWindow(): Window {
  try {
    const g = globalThis as Record<string, unknown>;
    const parent = g['parent'] as Window | undefined;
    const self = g['window'] as Window | undefined;
    // 在 iframe 里：parent !== self，且能访问 parent.document（同源）
    if (parent && self && parent !== self) {
      // 触碰一下 document 确认可访问（跨域会抛）
      void parent.document;
      return parent;
    }
    return self ?? (globalThis as unknown as Window);
  } catch {
    return (globalThis as unknown as Window);
  }
}

/** 取承载 UI 的 document（所有 DOM 操作入口）。 */
export function getHostDocument(): Document {
  const w = getHostWindow();
  const doc = w.document;
  if (!doc) throw new Error('找不到宿主 document（助手 iframe 环境异常）。');
  return doc;
}

/** 是否运行在助手脚本 iframe 里（自检区显示用）。 */
export function isInScriptIframe(): boolean {
  try {
    const g = globalThis as Record<string, unknown>;
    const parent = g['parent'] as Record<string, unknown> | undefined;
    const self = g['window'] as unknown;
    return Boolean(parent && self && parent !== (self as unknown));
  } catch {
    return false;
  }
}
