/**
 * ============================================================================
 * DOM 宿主收口 — src/bridge/dom-host.ts
 * ----------------------------------------------------------------------------
 * **方案 A（owner 2026-12-05 最终拍板）：Storyteller 作为「酒馆助手全局脚本」运行。**
 * 助手把脚本内容装进一个**隐藏 iframe**（`src/panel/script/iframe.ts` createSrcContent；
 * `Iframe.vue` v-show="false"）→ 本代码的 `window`/`document` 是那个隐藏 iframe 的，
 * **直接往 document 里塞 UI 用户看不到**。
 *
 * 狐神抚同款解法（docs/08 第五点实证）：
 *   let D; try { D = window.parent !== window ? window.parent : window; }
 *   catch { D = window; }
 *   const R = D.document;   // 所有 DOM 都操作 R
 *
 * 因此本文件提供 `getHostDocument()` / `getHostWindow()`：iframe 内取父窗口，
 * 正常页面（CDN 直载/测试）取自身。**所有 visuals 与 bridge 的 DOM 操作都必须经此收口。**
 * 说明：这不是「兼容原生酒馆」，是助手脚本 iframe 环境的必然要求（ADR-019）。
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
