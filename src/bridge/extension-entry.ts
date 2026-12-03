import {
  STORYTELLER_VERSION,
  ensureBridgeStarted,
} from './main';

/**
 * ============================================================================
 * ST 扩展入口 — src/bridge/extension-entry.ts
 * ----------------------------------------------------------------------------
 * **最终定案（owner 2026-12-05 最终澄清，ADR-020，取代 ADR-018/019）**：
 *   ST 扩展安装通道 + 酒馆助手实现效果，两者都要。
 *   - 安装：manifest.json + 根 index.js，扩展安装器识别（本文件为扩展入口）。
 *   - 运行：酒馆主窗口。事件 = `SillyTavern.getContext().eventSource`（ADR-020 豁免限此项）；
 *     效果层（清洗 / 注入 / 读写消息 / UI）一律走酒馆助手 `TavernHelper`。
 *   - DOM：主窗口直接操作（扩展本来就在主窗口，无 iframe 隐藏问题；
 *     `dom-host.ts` 保留为收口，主窗口下返回自身）。
 *
 * 本文件职责：
 *   1. 加载即幂等启动（ensureBridgeStarted），重复加载不重复挂载。
 *
 * 历史：方案 A（助手脚本 iframe eventOn，ADR-019）已作废；仅 channel-iframe.ts 留档。
 * ============================================================================
 */

/**
 * 助手脚本初始化（可测试的纯函数入口，浏览器加载时自动调用一次）。
 * @returns true=本次真正启动；false=之前已启动，本次跳过。
 */
export function initStorytellerExtension(): boolean {
  const started = ensureBridgeStarted();
  if (started) {
    console.info(`[Storyteller] 叙事引擎 v${STORYTELLER_VERSION} 已通过酒馆助手脚本启动。`);
  } else {
    console.debug('[Storyteller] 已在运行，跳过重复启动。');
  }
  return started;
}

// 自启动：仅浏览器环境（助手 iframe 加载即运行；Node/测试环境不自动启动）。
if (typeof window !== 'undefined') {
  initStorytellerExtension();
}
