import {
  STORYTELLER_VERSION,
  ensureBridgeStarted,
} from './main';

/**
 * ============================================================================
 * 酒馆助手「全局脚本」入口 — src/bridge/extension-entry.ts
 * ----------------------------------------------------------------------------
 * **方案 A（owner 2026-12-05 最终拍板）：本引擎以「酒馆助手脚本」形态运行。**
 * 助手把脚本内容装进一个隐藏 iframe（`src/panel/script/iframe.ts`
 * createSrcContent 注入 `predefine.js`），于是 iframe 全局拥有：
 *   `eventOn` / `eventOnce` / `eventMakeLast` / `tavern_events` / `generateRaw` /
 *   `TavernHelper`（predefine.js 把 parent.TavernHelper._bind merge 进 iframe window）。
 * 完整符合 AGENTS.md §2.5「只走酒馆助手」：**不需要任何原生 eventSource 豁免**。
 *
 * 本文件职责：
 *   1. 加载即幂等启动（ensureBridgeStarted），重复加载不重复挂载；
 *   2. UI 全部挂**父窗口文档**（`src/bridge/dom-host.ts` 收口），因为 iframe 隐藏。
 *
 * 安装方式（README）：在酒馆助手的「脚本」里新建脚本，内容一行
 *   `import 'https://cdn.jsdelivr.net/gh/Skypuck/storyteller@main/dist/narrative-engine.js'`
 * 或粘贴构建产物。不再走 SillyTavern 扩展 manifest 通道。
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
