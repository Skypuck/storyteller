import { PanelState } from './types';
import { describeEntry } from './entries';
import { ensureContainer } from './containers';

/**
 * ============================================================================
 * 楼层内嵌面板渲染 — src/visuals/result-panel.ts
 * ----------------------------------------------------------------------------
 * owner 硬要求：清洗结果显示在楼层内嵌面板。
 * 结构（可插拔条目，owner 硬要求 ④）：
 *   1. 原始输入（常显，不可折叠）——owner 硬要求 ②；
 *   2. 清洗后输入（可展开，默认收起）——owner 硬要求 ③；
 *   3. D20 结果；
 *   4. 注入片段（可展开）。
 * DOM 操作仅限 src/visuals/ 目录（红线 2 收口）。
 * ============================================================================
 */

const PANEL_STYLE = `
  margin: 6px 0; border: 1px solid #3a4152; border-radius: 8px;
  background: #1f2430; color: #e6e6e6;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 13px; overflow: hidden;
`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

/** 把条目值渲染成展示 HTML（结构化对象 → JSON 高亮文本，字符串 → 原样）。 */
function renderValue(value: unknown): string {
  if (typeof value === 'string') return `<div style="white-space:pre-wrap;color:#cfd6e6">${escapeHtml(value)}</div>`;
  return `<div style="white-space:pre-wrap;color:#9ecbff;font-family:ui-monospace,Consolas,monospace;font-size:12px">${escapeHtml(JSON.stringify(value, null, 2))}</div>`;
}

/** 渲染单个条目（支持 collapsible 可展开）。 */
function renderEntry(entry: { id: string; kind: string; label: string; value?: unknown; collapsible: boolean }): string {
  const desc = describeEntry(entry as never);
  const value = typeof desc === 'object' && desc !== null
    ? (desc as { json?: unknown; text?: string }).json ?? (desc as { text?: string }).text ?? entry.value
    : desc;

  const body = renderValue(value);

  if (!entry.collapsible) {
    return `
      <div style="padding:8px 10px;border-bottom:1px solid #2c3242">
        <div style="font-weight:600;color:#aeb6c6;margin-bottom:3px">${escapeHtml(entry.label)}</div>
        ${body}
      </div>`;
  }

  // 可展开条目：标题 + 折叠按钮 + 内容（默认收起）
  const id = `st-entry-${entry.id}-${Math.random().toString(36).slice(2, 8)}`;
  return `
    <div style="padding:8px 10px;border-bottom:1px solid #2c3242">
      <div style="display:flex;justify-content:space-between;align-items:center;cursor:pointer" data-st-toggle="${id}">
        <span style="font-weight:600;color:#aeb6c6">${escapeHtml(entry.label)}</span>
        <span style="color:#8a93a8" data-st-arrow="${id}">▸</span>
      </div>
      <div style="display:none;margin-top:6px" data-st-body="${id}">${body}</div>
    </div>`;
}

/**
 * 渲染楼层内嵌面板到指定容器（容器不存在则自动创建并挂到 body，见 containers.ts）。
 * @param containerId 面板容器元素 id。
 * @param state 面板条目列表状态。
 */
export function renderResultPanel(containerId: string, state: PanelState): void {
  if (typeof document === 'undefined') return;
  const container = ensureContainer(containerId);
  if (!container) return;

  const entriesHtml = state.entries.map((e) => renderEntry(e)).join('');
  container.innerHTML = `<div style="${PANEL_STYLE}">${entriesHtml}</div>`;

  // 绑定可展开切换（默认收起 → 点击展开）
  container.querySelectorAll<HTMLElement>('[data-st-toggle]').forEach((toggle) => {
    toggle.addEventListener('click', () => {
      const id = toggle.getAttribute('data-st-toggle') ?? '';
      const body = container.querySelector<HTMLElement>(`[data-st-body="${id}"]`);
      const arrow = container.querySelector<HTMLElement>(`[data-st-arrow="${id}"]`);
      if (!body) return;
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? 'block' : 'none';
      if (arrow) arrow.textContent = hidden ? '▾' : '▸';
    });
  });
}
