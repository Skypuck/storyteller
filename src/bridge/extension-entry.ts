import {
  STORYTELLER_VERSION,
  ensureBridgeStarted,
  getStorytellerRuntime,
} from './main';

/**
 * ============================================================================
 * 酒馆扩展自启动入口 — src/bridge/extension-entry.ts
 * ----------------------------------------------------------------------------
 * 本文件是 SillyTavern 内置扩展通道的加载入口（由根目录 index.js 打包产物，
 * manifest.json 的 js 字段指向它）。职责只有三件：
 *   1. 调用幂等启动（ensureBridgeStarted），加载即运行，重复加载不重复挂载；
 *   2. 尝试把 settings.html 挂进酒馆扩展设置面板（防御式：API 不存在就跳过）；
 *   3. 把 settings.html 里的难度控件接到运行时句柄（与浮层难度入口同一回调）。
 * 本文件属于 bridge 层，允许 DOM / 酒馆全局 API；kernel / plugins 不动。
 * CDN 路径不受影响：dist/narrative-engine.js 依然只导出函数，需手动调用启动。
 * ============================================================================
 */

/** 扩展在 third-party 下的文件夹名（ST 按仓库地址末段生成；若不一致见注释）。 */
const EXTENSION_DIR = 'third-party/storyteller';

/** 挂载 settings.html：仅当酒馆提供了模板渲染 API 时执行，否则静默跳过。 */
async function mountSettingsPanel(): Promise<void> {
  try {
    if (typeof document === 'undefined') return;
    const g = globalThis as Record<string, unknown>;
    const render = g['renderExtensionTemplateAsync'] as
      | ((extensionDir: string, templateId: string) => Promise<unknown>)
      | undefined;
    // 若酒馆未提供模板 API（如 CDN 直引场景），设置面板仅由清洗浮层承载。
    if (typeof render !== 'function') {
      console.debug('[Storyteller] 未检测到扩展模板 API，跳过设置面板挂载（浮层难度入口仍可用）。');
      return;
    }
    await render(EXTENSION_DIR, 'settings');
    bindSettingsControls();
  } catch (err) {
    // 设置面板是可选增强，失败不影响主链路。
    console.debug('[Storyteller] 设置面板挂载失败（已忽略，不影响主链路）:', String(err));
  }
}

/** 把设置面板里的难度控件接到运行时句柄。找不到控件就跳过（不抛错）。 */
function bindSettingsControls(): void {
  if (typeof document === 'undefined') return;
  const runtime = getStorytellerRuntime();
  if (!runtime) return;
  const select = document.querySelector<HTMLSelectElement>('[data-st-setting-difficulty]');
  const dcInput = document.querySelector<HTMLInputElement>('[data-st-setting-dc]');
  const status = document.querySelector<HTMLElement>('[data-st-setting-status]');
  if (!select || !dcInput) return;

  const current = runtime.getDifficulty();
  select.value = String(current.difficulty);
  dcInput.value = String(current.targetDC);
  if (status) status.textContent = `引擎 v${runtime.version} 运行中`;

  const apply = (): void => {
    const d = Number(select.value) as 0 | 1 | 2;
    const dc = Number(dcInput.value);
    runtime.setDifficulty(
      d === 0 || d === 1 || d === 2 ? d : 1,
      Number.isFinite(dc) ? dc : 12,
    );
    if (status) status.textContent = `已更新：难度 ${select.selectedOptions[0]?.textContent ?? d} / DC ${dc}（下次清洗生效）`;
  };
  select.addEventListener('change', apply);
  dcInput.addEventListener('change', apply);
}

/**
 * 扩展初始化（可测试的纯函数入口，浏览器加载时自动调用一次）。
 * @returns true=本次真正启动；false=之前已启动，本次跳过。
 */
export function initStorytellerExtension(): boolean {
  const started = ensureBridgeStarted();
  if (started) {
    console.info(`[Storyteller] 叙事引擎 v${STORYTELLER_VERSION} 已通过扩展通道启动。`);
  } else {
    console.debug('[Storyteller] 扩展已在运行，跳过重复启动。');
  }
  void mountSettingsPanel();
  return started;
}

// 自启动：仅浏览器环境（ST 扩展加载即运行；Node/测试环境不自动启动）。
if (typeof window !== 'undefined') {
  initStorytellerExtension();
}
