import { OverlayState, DifficultyChangeHandler, SelfCheckState } from './types';
import { DEFAULT_CONFIG } from '../config/settings';
import { describeEntry } from './entries';
import { ensureContainer } from './containers';
import { enableDrag } from './drag';

/**
 * ============================================================================
 * 独立浮层渲染 — src/visuals/overlay.ts
 * ----------------------------------------------------------------------------
 * owner 硬要求 ④：清洗功能（进行中状态 / 浮层）显示在独立浮层。
 * 本文件是浮层的 DOM 渲染实现——DOM 操作仅限 src/visuals/ 目录（红线 2 收口）。
 * 浮层结构：
 *   - 顶部状态条（清洗中… 当前步骤 / 完成 / 出错）；
 *   - 条目列表（可插拔 VisualEntry[]，含难度设置条目）；
 *   - 难度设置条目：三档下拉 + DC 输入，变更触发 DifficultyChangeHandler。
 * ============================================================================
 */

const FLOAT_STYLE = `
  position: fixed; top: 12px; right: 12px; z-index: 9999;
  min-width: 300px; max-width: 420px;
  background: #1f2430; color: #e6e6e6;
  border: 1px solid #3a4152; border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0,0,0,.4);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 13px; padding: 10px 12px;
`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

function statusBadge(state: OverlayState): string {
  switch (state.status) {
    case 'cleansing':
      return `<span style="color:#f5c451">⏳ 清洗中… ${state.currentStepLabel ?? ''}</span>`;
    case 'done':
      return '<span style="color:#7bd88f">✅ 清洗完成</span>';
    case 'error':
      return '<span style="color:#ff7b72">⚠️ 清洗出错</span>';
    default:
      return '<span style="color:#8a93a8">待机</span>';
  }
}

/** 渲染难度设置条目（三档下拉 + DC 输入）。 */
function renderDifficultyEntry(state: OverlayState, onChange: DifficultyChangeHandler): string {
  const value = state.entries.find((e) => e.kind === 'difficulty')?.value as
    | { difficulty?: 0 | 1 | 2; targetDC?: number; difficultyLabel?: string }
    | undefined;
  const difficulty = value?.difficulty ?? state.difficulty;
  const targetDC = value?.targetDC ?? state.targetDC;
  const labels: Record<number, string> = { 0: '休闲', 1: '标准', 2: '铁人' };
  const options = [0, 1, 2]
    .map((d) => `<option value="${d}" ${d === difficulty ? 'selected' : ''}>${labels[d]}</option>`)
    .join('');
  return `
    <div style="margin-top:8px;padding-top:8px;border-top:1px solid #3a4152">
      <div style="font-weight:600;margin-bottom:4px">难度设置</div>
      <div style="display:flex;gap:8px;align-items:center">
        <select data-st-difficulty-select style="background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:2px 4px">${options}</select>
        <label style="color:#8a93a8">DC</label>
        <input type="number" min="1" max="20" value="${targetDC}"
               data-st-difficulty-dc
               style="width:52px;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:2px 4px" />
        <span style="color:#8a93a8">（下次清洗生效）</span>
      </div>
    </div>`;
}

/** 渲染非 difficulty 条目（通用分发，未知 kind 落入 describeEntry 文本）。 */
function renderGenericEntry(entry: ReturnType<typeof import('./entries').buildStatusEntry> | { id: string; kind: string; label: string; value: unknown; collapsible: boolean }): string {
  // 用 describeEntry 统一处理所有条目（difficulty 已单独渲染）
  const desc = describeEntry(entry as never);
  const text = typeof desc === 'object' && desc !== null
    ? String((desc as { text?: string }).text ?? JSON.stringify(desc))
    : String(desc);
  return `
    <div style="margin-top:6px">
      <div style="font-weight:600;color:#aeb6c6">${escapeHtml(entry.label)}</div>
      <div style="color:#cfd6e6;white-space:pre-wrap">${escapeHtml(text)}</div>
    </div>`;
}

/**
 * 渲染浮层到指定容器（容器不存在则自动创建并挂到 body，见 containers.ts）。
 * @param containerId 浮层容器元素 id。
 * @param onChange 难度设置变更回调（桥接层注入）。
 * @param onOpenSettings 打开独立设置浮窗的回调（可选）。
 * @param inject 注入状态（状态点 + 注入行）。
 */
export function renderOverlay(
  state: OverlayState,
  containerId: string,
  onChange: DifficultyChangeHandler,
  onOpenSettings?: () => void,
  inject?: { ok: boolean | null; chars: number; rollLabel: string },
  selfCheck?: SelfCheckState | null,
  previewChars: number = DEFAULT_CONFIG['selfCheck.previewChars'],
  showSelfCheck: boolean = DEFAULT_CONFIG['selfCheck.show'],
  lineLimit: number = DEFAULT_CONFIG['selfCheck.lineLimit'],
  showProbe: boolean = DEFAULT_CONFIG['selfCheck.showProbe'],
): void {
  // 方案 A（助手 iframe）：DOM 一律经 ensureContainer 收口到宿主文档。
  const container = ensureContainer(containerId);
  if (!container) return;

  // 难度设置条目为「浮层可交互条目」，其余条目走通用渲染。
  const nonDifficultyEntries = state.entries.filter((e) => e.kind !== 'difficulty');
  const difficultyHtml = state.entries.some((e) => e.kind === 'difficulty')
    ? renderDifficultyEntry(state, onChange)
    : '';

  const genericHtml = nonDifficultyEntries.map((e) => renderGenericEntry(e)).join('');

  const dotColor = inject?.ok === true ? '#7bd88f' : inject?.ok === false ? '#ff7b72' : '#8a93a8';
  const injectLine = inject?.ok === true
    ? `清洗: 已清洗并交给主模型 ${inject.chars} 字 · ${inject.rollLabel}`
    : inject?.ok === false
      ? '清洗: 未生效，已直通原输入'
      : '清洗: 待清洗';

  // 自检区（肉眼诊断，owner 不看控制台；按 docs/09 §5.3 精简：删恒 true 的「助手：有/无」）。
  const sourceLabel =
    selfCheck?.generateRawSource === 'tavernHelper'
      ? 'TavernHelper 成员'
      : selfCheck?.generateRawSource === 'global'
        ? '全局函数（回落）'
        : selfCheck?.generateRawSource === 'missing'
          ? '未找到'
          : '(待首次清洗)';
  const selfCheckHtml = selfCheck && showSelfCheck
    ? `
      <div style="margin-top:8px;padding-top:8px;border-top:1px solid #3a4152">
        <div style="font-weight:600;margin-bottom:4px">自检</div>
        <div style="font-size:12px;color:#cfd6e6;line-height:1.6">
          <div>状态：${escapeHtml(selfCheck.stateMachine)}</div>
          <div>事件源：${escapeHtml(selfCheck.eventSource)}</div>
          <div>generateRaw 来源：${escapeHtml(sourceLabel)}</div>
          <div>本次读到的输入：${escapeHtml(selfCheck.lastReadInput ? `『${selfCheck.lastReadInput.slice(0, previewChars)}${selfCheck.lastReadInput.length > previewChars ? '…' : ''}』` : '(尚无)')}${selfCheck.lastReadSource ? ` <span style="color:#7bd88f">${escapeHtml(selfCheck.lastReadSource)}</span>` : ''}</div>
          <div>写回：${selfCheck.lastWriteBack ? escapeHtml(selfCheck.lastWriteBack) : '(尚无)'}</div>
          <div style="margin-top:4px">事件触发次数：</div>
          ${selfCheck.events.length === 0 ? '<div style="color:#ff7b72">（还没有注册到事件）</div>' : selfCheck.events.slice(0, lineLimit).map((e) => `<div>· ${escapeHtml(e.event)}：${e.count} 次</div>`).join('')}
          ${showProbe ? `<div style="margin-top:4px">最近一次事件收到：</div>
          <div style="color:#9ecbff;white-space:pre-wrap;font-size:11px">${escapeHtml(selfCheck.lastPayload || '(无)')}</div>` : ''}
        </div>
      </div>`
    : '';

  container.innerHTML = `
    <div style="${FLOAT_STYLE}">
      <div data-st-drag-handle style="display:flex;justify-content:space-between;align-items:center">
        <span style="font-weight:700">Storyteller 清洗器</span>
        <span>${statusBadge(state)} <button data-st-open-settings title="打开独立设置浮窗" style="background:none;border:none;cursor:pointer;font-size:14px">⚙</button> <button data-st-overlay-close title="关闭" style="background:none;border:none;cursor:pointer;font-size:14px;color:#8a93a8">✕</button></span>
      </div>
      <div style="display:flex;align-items:center;gap:6px;margin-top:4px;font-size:12px;color:#cfd6e6">
        <span style="width:8px;height:8px;border-radius:50%;background:${dotColor};display:inline-block"></span>
        <span>${injectLine}</span>
      </div>
      ${genericHtml}
      ${selfCheckHtml}
      ${difficultyHtml}
    </div>`;

  // 绑定难度设置事件（变更后回调桥接层）
  const select = container.querySelector<HTMLSelectElement>('[data-st-difficulty-select]');
  const input = container.querySelector<HTMLInputElement>('[data-st-difficulty-dc]');
  if (select && input) {
    select.addEventListener('change', () => {
      const d = Number(select.value) as 0 | 1 | 2;
      const dc = Number(input.value);
      onChange(d, Number.isFinite(dc) ? Math.min(20, Math.max(1, dc)) : 12);
    });
    input.addEventListener('change', () => {
      const d = Number(select.value) as 0 | 1 | 2;
      const dc = Number(input.value);
      onChange(d, Number.isFinite(dc) ? Math.min(20, Math.max(1, dc)) : 12);
    });
  }

  // 绑定设置浮窗打开按钮（owner 补充要求：独立浮窗设置）。
  const settingsBtn = container.querySelector<HTMLElement>('[data-st-open-settings]');
  if (settingsBtn && onOpenSettings) {
    settingsBtn.addEventListener('click', onOpenSettings);
  }

  // 可拖动 + 可关闭（owner UI 要求）。
  const win = container.firstElementChild as HTMLElement | null;
  if (win) enableDrag(win);
  const closeBtn = container.querySelector<HTMLElement>('[data-st-overlay-close]');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      container.style.display = 'none';
    });
  }
}
