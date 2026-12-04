import { ensureContainer } from './containers';
import { enableDrag } from './drag';
import type { ConfigPort, StorytellerConfig } from '../config/settings';

/**
 * ============================================================================
 * 设置面板（R4）— src/visuals/settings-window.ts
 * ----------------------------------------------------------------------------
 * owner 要求（2026-12-05）：「现在就给配置加一个小设置面板」——无编程经验也能自己调、不出错。
 *
 * 硬性要求（R4）：
 *   R4.1 改完立即生效（不刷新、不重启；下一轮发送即用新值）
 *   R4.2 越界/非法有人话提示（不静默接受、不崩）
 *   R4.3 持久化（localStorage，键名见 STORAGE_KEY；刷新后保持）
 *   R4.4 默认收起、可拖动、可关闭，不遮挡聊天
 *   R4.5 每项中文人话标签（不出现变量名）
 *
 * 本文件只负责「渲染 + 收集输入 → 调 ConfigPort.set」，不做业务判断。
 * ============================================================================
 */

/** 设置浮窗容器 id（不存在则自动创建）。 */
export const SETTINGS_WINDOW_CONTAINER_ID = 'storyteller-settings-window';

/** 持久化键名（localStorage，docs/11 §14.2）。 */
export const STORAGE_KEY = 'storyteller.settings.v1';

/** 面板字段规格（中文标签 / 键名 / 控件 / 范围 / 说明）。 */
export interface PanelField {
  key: keyof StorytellerConfig;
  label: string;
  kind: 'number' | 'toggle';
  min?: number;
  max?: number;
  /** 显示单位换算（如秒 ↔ 毫秒）。 */
  scale?: number;
  hint: string;
}

/** 第一版常用项（owner 清单）。 */
export const PANEL_FIELDS: readonly PanelField[] = [
  {
    key: 'cleanse.timeoutMs',
    label: '清洗超时（秒）',
    kind: 'number',
    min: 3,
    max: 60,
    scale: 1000,
    hint: '清洗最多等这么久；超时就直通你的原话，不会卡住',
  },
  { key: 'cleanse.enabled', label: '启用清洗', kind: 'toggle', hint: '关掉 = 整条链路旁路，只保留界面观察' },
  { key: 'writeBack.enabled', label: '启用写回', kind: 'toggle', hint: '关掉 = 只观察不修改发给模型的提示词' },
  { key: 'selfCheck.show', label: '显示自检区', kind: 'toggle', hint: '浮窗底部的诊断信息' },
  {
    key: 'selfCheck.lineLimit',
    label: '自检行数上限',
    kind: 'number',
    min: 1,
    max: 20,
    hint: '防止自检条目太多挤满浮窗',
  },
  { key: 'selfCheck.showProbe', label: '显示探针明细', kind: 'toggle', hint: '最近一次事件的原始内容（排查用）' },
];

const WINDOW_STYLE = `
  position: fixed; bottom: 12px; right: 12px; z-index: 10000;
  width: 320px; max-height: 70vh; overflow-y: auto;
  background: #1f2430; color: #e6e6e6;
  border: 1px solid #3a4152; border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0,0,0,.4);
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 13px;
`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

export interface SettingsWindowState {
  visible: boolean;
  statusLine: string | null;
}

/** localStorage 持久化 store（R4.3）。读失败/非法一律回退默认，不崩。 */
export function createLocalStorageConfigStore(key: string = STORAGE_KEY): {
  load: () => Partial<StorytellerConfig> | null;
  save: (cfg: StorytellerConfig) => void;
} {
  return {
    load: () => {
      try {
        const raw = globalThis.localStorage?.getItem(key);
        if (!raw) return null;
        const parsed: unknown = JSON.parse(raw);
        return typeof parsed === 'object' && parsed !== null ? (parsed as Partial<StorytellerConfig>) : null;
      } catch {
        return null;
      }
    },
    save: (cfg) => {
      try {
        globalThis.localStorage?.setItem(key, JSON.stringify(cfg));
      } catch {
        /* 存不进不影响运行 */
      }
    },
  };
}

/** 渲染设置面板。字段值全部来自 ConfigPort（单一真相源）。 */
export function renderSettingsWindow(
  state: SettingsWindowState,
  config: ConfigPort,
  onClose: () => void,
  containerId: string = SETTINGS_WINDOW_CONTAINER_ID,
): void {
  const container = ensureContainer(containerId);
  if (!container) return;
  if (!state.visible) {
    container.innerHTML = '';
    container.style.display = 'none';
    return;
  }
  container.style.display = '';

  const rows = PANEL_FIELDS.map((f) => {
    const raw = config.get(f.key);
    const testId = `data-st-cfg="${String(f.key)}"`;
    if (f.kind === 'toggle') {
      const checked = raw === true ? 'checked' : '';
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #2c3242">
          <div>
            <div>${escapeHtml(f.label)}</div>
            <div style="color:#8a93a8;font-size:11px;margin-top:2px">${escapeHtml(f.hint)}</div>
          </div>
          <input type="checkbox" ${testId} ${checked} style="width:18px;height:18px;cursor:pointer" />
        </div>`;
    }
    const scale = f.scale ?? 1;
    const shown = typeof raw === 'number' ? raw / scale : '';
    const unit = f.scale === 1000 ? '秒' : '';
    return `
      <div style="padding:6px 0;border-bottom:1px solid #2c3242">
        <div>${escapeHtml(f.label)}</div>
        <div style="color:#8a93a8;font-size:11px;margin:2px 0 4px">${escapeHtml(f.hint)}</div>
        <input type="number" ${testId} value="${shown}" min="${f.min ?? ''}" max="${f.max ?? ''}"
               style="width:100%;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px" />
        ${unit ? `<span style="color:#5f6779;font-size:11px">单位：${unit}；范围 ${f.min}–${f.max}</span>` : `<span style="color:#5f6779;font-size:11px">范围 ${f.min}–${f.max}</span>`}
      </div>`;
  }).join('');

  container.innerHTML = `
    <div style="${WINDOW_STYLE}">
      <div data-st-drag-handle style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #2c3242;cursor:move">
        <span style="font-weight:700">Storyteller 设置</span>
        <button data-st-settings-close title="关闭" style="background:none;border:none;cursor:pointer;color:#8a93a8;font-size:14px">✕</button>
      </div>
      <div style="padding:8px 10px">
        <div style="color:#8a93a8;font-size:11px;margin-bottom:6px">改完立即生效，无需刷新。设置会保存在浏览器里。</div>
        ${rows}
        <div style="color:#5f6779;font-size:11px;margin-top:8px;padding-top:6px;border-top:1px solid #2c3242">
          难度 DC 分档与清洗模型选择正在确认中，暂未开放（当前使用内置默认值）。
        </div>
        <div style="display:flex;gap:8px;margin-top:10px">
          <button data-st-settings-reset style="flex:1;background:#141821;color:#ff7b72;border:1px solid #3a4152;border-radius:4px;padding:5px;cursor:pointer">恢复默认</button>
        </div>
        <div data-st-settings-status style="color:#8a93a8;font-size:12px;margin-top:8px;white-space:pre-wrap">${escapeHtml(state.statusLine ?? '')}</div>
      </div>
    </div>`;

  const statusEl = container.querySelector<HTMLElement>('[data-st-settings-status]');
  const setStatus = (msg: string): void => {
    if (statusEl) statusEl.textContent = msg;
  };

  // R4.1 + R4.2：改动即写配置（Zod 校验）；非法给人话提示
  container.querySelectorAll<HTMLInputElement>('[data-st-cfg]').forEach((input) => {
    const key = input.getAttribute('data-st-cfg') as keyof StorytellerConfig;
    const field = PANEL_FIELDS.find((f) => String(f.key) === String(key));
    if (!field) return;
    const commit = (): void => {
      if (field.kind === 'toggle') {
        const r = config.set({ [key]: input.checked } as Partial<StorytellerConfig>);
        setStatus(r.ok ? `已更新：${field.label}` : `未能修改：${r.errors.join('；')}`);
        return;
      }
      const num = Number(input.value);
      const scale = field.scale ?? 1;
      if (!Number.isFinite(num)) {
        setStatus(`${field.label}：请填数字`);
        return;
      }
      if ((field.min !== undefined && num < field.min) || (field.max !== undefined && num > field.max)) {
        setStatus(`${field.label}：应在 ${field.min}–${field.max} 之间`);
        return;
      }
      const value = Math.round(num * scale);
      const r = config.set({ [key]: value } as Partial<StorytellerConfig>);
      setStatus(r.ok ? `已更新：${field.label}` : `未能修改：${r.errors.join('；')}`);
    };
    input.addEventListener('change', commit);
  });

  // 恢复默认
  const resetBtn = container.querySelector<HTMLElement>('[data-st-settings-reset]');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      const r = config.set({ ...resetDefaults() });
      setStatus(r.ok ? '已恢复全部默认值' : `恢复失败：${r.errors.join('；')}`);
      renderSettingsWindow({ ...state, statusLine: r.ok ? '已恢复全部默认值' : null }, config, onClose, containerId);
    });
  }

  const closeBtn = container.querySelector<HTMLElement>('[data-st-settings-close]');
  if (closeBtn) closeBtn.addEventListener('click', onClose);

  const win = container.firstElementChild as HTMLElement | null;
  if (win) enableDrag(win);
}

/** 恢复默认用的补丁（只覆盖本面板字段，不动其它配置）。 */
function resetDefaults(): Partial<StorytellerConfig> {
  const patch: Record<string, unknown> = {
    'cleanse.timeoutMs': 15000,
    'cleanse.enabled': true,
    'writeBack.enabled': true,
    'selfCheck.show': true,
    'selfCheck.lineLimit': 6,
    'selfCheck.showProbe': false,
  };
  return patch as Partial<StorytellerConfig>;
}
