import { z } from 'zod';
import { ensureContainer } from './containers';
import { enableDrag } from './drag';
import { DifficultyChangeHandler } from './types';

/**
 * ============================================================================
 * 独立设置浮窗 — src/visuals/settings-window.ts
 * ----------------------------------------------------------------------------
 * owner 补充要求：设置面板参考龙血玄黄做成独立浮窗（自己建 DOM 挂到 body，
 * 标题栏 + 可关闭），而不只放在扩展设置区。
 * 本文件含两部分：
 *   1. 纯逻辑：默认设置 + 存储合并（resolveSettings，可单测，无 DOM）；
 *   2. 渲染器：独立浮窗（标题栏/难度下拉/DC 输入/状态行/关闭按钮）。
 * 扩展设置区的 settings.html 挂载保留作兜底（见 extension-entry.ts）。
 * ============================================================================
 */

/** 设置浮窗容器 id（不存在则自动创建）。 */
export const SETTINGS_WINDOW_CONTAINER_ID = 'storyteller-settings-window';

/** 独立设置浮窗的持久化设置。 */
export const SettingsStateSchema = z.object({
  difficulty: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  targetDC: z.number().int().min(1).max(20),
});
export type SettingsState = z.infer<typeof SettingsStateSchema>;

export const DEFAULT_SETTINGS_STATE: SettingsState = Object.freeze({
  difficulty: 1,
  targetDC: 12,
});

/**
 * 合并存储值与默认值（存储缺失/非法字段时回退默认，保证浮窗永远可渲染）。
 * 纯函数，可单测。
 */
export function resolveSettingsState(stored: unknown): SettingsState {
  if (typeof stored !== 'object' || stored === null) return { ...DEFAULT_SETTINGS_STATE };
  const maybe = stored as Partial<SettingsState>;
  const difficulty = maybe.difficulty === 0 || maybe.difficulty === 1 || maybe.difficulty === 2
    ? maybe.difficulty
    : DEFAULT_SETTINGS_STATE.difficulty;
  const targetDC = typeof maybe.targetDC === 'number' && Number.isInteger(maybe.targetDC)
    ? Math.min(20, Math.max(1, maybe.targetDC))
    : DEFAULT_SETTINGS_STATE.targetDC;
  return SettingsStateSchema.parse({ difficulty, targetDC });
}

const WINDOW_STYLE = `
  position: fixed; top: 64px; right: 12px; z-index: 10000;
  width: 300px;
  background: #1f2430; color: #e6e6e6;
  border: 1px solid #3a4152; border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0,0,0,.4);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 13px; overflow: hidden;
`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

export interface SettingsWindowState {
  visible: boolean;
  settings: SettingsState;
  statusLine: string | null;
}

/**
 * 渲染独立设置浮窗。visible=false 时隐藏容器（保留节点，下次直接显示）。
 */
export function renderSettingsWindow(
  state: SettingsWindowState,
  onChange: DifficultyChangeHandler,
  onClose: () => void,
  containerId: string = SETTINGS_WINDOW_CONTAINER_ID,
): void {
  if (typeof document === 'undefined') return;
  const container = ensureContainer(containerId);
  if (!container) return;
  if (!state.visible) {
    container.innerHTML = '';
    container.style.display = 'none';
    return;
  }
  container.style.display = '';

  const labels: Record<number, string> = { 0: '休闲', 1: '标准', 2: '铁人' };
  const options = [0, 1, 2]
    .map((d) => `<option value="${d}" ${d === state.settings.difficulty ? 'selected' : ''}>${labels[d]}</option>`)
    .join('');

  container.innerHTML = `
    <div style="${WINDOW_STYLE}">
      <div data-st-drag-handle style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #2c3242">
        <span style="font-weight:700">Storyteller 设置</span>
        <button data-st-settings-close title="关闭" style="background:none;border:none;cursor:pointer;color:#8a93a8;font-size:14px">✕</button>
      </div>
      <div style="padding:8px 10px">
        <div style="margin-bottom:8px">
          <div style="font-weight:600;color:#aeb6c6;margin-bottom:3px">难度档位</div>
          <select data-st-settings-difficulty style="width:100%;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px">${options}</select>
        </div>
        <div style="margin-bottom:8px">
          <div style="font-weight:600;color:#aeb6c6;margin-bottom:3px">目标 DC（1-20）</div>
          <input data-st-settings-dc type="number" min="1" max="20" value="${state.settings.targetDC}"
                 style="width:100%;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px" />
        </div>
        <div data-st-settings-status style="color:#8a93a8;font-size:12px;white-space:pre-wrap">${escapeHtml(state.statusLine ?? '修改后下次清洗生效。')}</div>
      </div>
    </div>`;

  const select = container.querySelector<HTMLSelectElement>('[data-st-settings-difficulty]');
  const dcInput = container.querySelector<HTMLInputElement>('[data-st-settings-dc]');
  const closeBtn = container.querySelector<HTMLElement>('[data-st-settings-close]');
  const apply = (): void => {
    if (!select || !dcInput) return;
    const d = Number(select.value) as 0 | 1 | 2;
    const dc = Number(dcInput.value);
    onChange(
      d === 0 || d === 1 || d === 2 ? d : 1,
      Number.isFinite(dc) ? dc : 12,
    );
  };
  if (select) select.addEventListener('change', apply);
  if (dcInput) dcInput.addEventListener('change', apply);
  if (closeBtn) closeBtn.addEventListener('click', onClose);

  // 可拖动（owner UI 要求）：拖艩标题栏移动浮窗。
  const win = container.firstElementChild as HTMLElement | null;
  if (win) enableDrag(win);
}
