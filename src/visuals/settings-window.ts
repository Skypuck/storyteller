import { ensureContainer } from './containers';
import { enableDrag } from './drag';
import type { ConfigPort, StorytellerConfig } from '../config/settings';
import { providerPreset, VECTOR_PROVIDERS } from '../plugins/memory-system/vector-presets';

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
  kind: 'number' | 'toggle' | 'text' | 'select';
  options?: string[];
  min?: number;
  max?: number;
  /** 显示单位换算（如秒 ↔ 毫秒）。 */
  scale?: number;
  /** 打码显示（密钥类：password 输入 + 眼睛切换）。 */
  masked?: boolean;
  hint: string;
}

/** 第一版常用项（owner 清单，docs/11 §14 七组）。 */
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
  { key: 'cleanse.enabled', label: '启用清洗', kind: 'toggle', hint: '关掉后完全不动你的话（只保留界面观察）' },
  {
    key: 'writeBack.enabled',
    label: '启用写回',
    kind: 'toggle',
    hint: '关掉后只看不改：界面显示清洗结果，但不修改发给 AI 的内容',
  },
  {
    key: 'cleanse.model',
    label: '清洗模型',
    kind: 'text',
    hint: '留空就用你当前的主模型；也可以填轻量模型名（更快）',
  },
  {
    key: 'summary.enabled',
    label: '启用回合总结',
    kind: 'toggle',
    hint: '关闭后不再生成回合总结',
  },
  {
    key: 'summary.model',
    label: '总结模型',
    kind: 'text',
    hint: '留空 = 用主模型压缩；也可填轻量模型名（更快）。总结并入同一组装链，不占独立槽位',
  },
  {
    key: 'memory.recall.embeddingModel',
    label: '向量模型',
    kind: 'select',
    options: ['', 'host-default', 'custom'],
    hint: '空=确定性召回（默认）；host-default跟随官方源（暂回退确定性，未接Data Bank）；custom透传自定义名',
  },
  {
    key: 'memory.recall.customEmbeddingModel',
    label: '自定义向量名',
    kind: 'text',
    hint: '仅custom选中时有效，其他选项忽略此名',
  },
  { key: 'memory.vector.enabled', label: '启用向量召回', kind: 'toggle', hint: '打开后召回走向量重排；失败自动回退，不会卡住' },
  { key: 'memory.vector.url', label: '向量网关地址', kind: 'text', hint: 'OpenAI 兼容 embedding 网关 URL，留空=不用向量' },
  { key: 'memory.vector.apiKey', label: '向量网关密钥', kind: 'text', masked: true, hint: '留空则不带鉴权头，只发给上面的网关地址' },
  { key: 'memory.vector.model', label: '向量模型名', kind: 'text', hint: '网关侧 embedding 模型名，留空=不用向量' },
  {
    key: 'context.keepRounds',
    label: '保留轮数',
    kind: 'number',
    min: 1,
    max: 30,
    hint: '主会话保留最近 N 轮原文；超出部分可总结后隐藏',
  },
  {
    key: 'context.hideFarFloors',
    label: '隐藏旧楼层（仅对模型）',
    kind: 'toggle',
    hint: '打开后隐藏超范围的旧楼层；只对主模型隐藏，用户界面仍可见',
  },
  { key: 'selfCheck.show', label: '显示自检区', kind: 'toggle', hint: '界面上那块「自检」信息的显示控制' },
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

/** 面板项数说明：面板显式展示的项（PANEL_FIELDS + 难度档位）。
 * 注：`difficulty.dcByLevel` 已标 hidden（owner 2026-12-05 拍板：当前不参与掷骰，面板移除），配置保留。 */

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

  const providerOptions = VECTOR_PROVIDERS.map(
    (p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.label)}</option>`,
  ).join('');
  const providerBlock = `
    <div style="padding:6px 0;border-bottom:1px solid #2c3242">
      <div>向量供应商</div>
      <div style="color:#8a93a8;font-size:11px;margin:2px 0 4px">选中即填网关地址与模型名默认值，仍可手改</div>
      <select data-st-vector-provider style="width:100%;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px">${providerOptions}</select>
    </div>`;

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
    if (f.kind === 'select') {
      const opts = f.options ?? [];
      const cur = typeof raw === 'string' ? raw : '';
      const optHtml = opts
        .map((o) => `<option value="${escapeHtml(o)}" ${o === cur ? 'selected' : ''}>${escapeHtml(o === '' ? '(empty = deterministic)' : o)}</option>`)
        .join('');
      return `
        <div style="padding:6px 0;border-bottom:1px solid #2c3242">
          <div>${escapeHtml(f.label)}</div>
          <div style="color:#8a93a8;font-size:11px;margin:2px 0 4px">${escapeHtml(f.hint)}</div>
          <select ${testId} style="width:100%;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px">${optHtml}</select>
        </div>`;
    }
    if (f.kind === 'text') {
      const val = typeof raw === 'string' ? raw : '';
      if (f.masked) {
        return `
        <div style="padding:6px 0;border-bottom:1px solid #2c3242">
          <div>${escapeHtml(f.label)}</div>
          <div style="color:#8a93a8;font-size:11px;margin:2px 0 4px">${escapeHtml(f.hint)}</div>
          <div style="display:flex;gap:6px">
            <input type="password" ${testId} value="${escapeHtml(val)}" placeholder="留空 = 不带鉴权"
                   style="flex:1;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px" />
            <button data-st-reveal="${String(f.key)}" title="显示/隐藏" style="background:#141821;color:#8a93a8;border:1px solid #3a4152;border-radius:4px;padding:0 8px;cursor:pointer">显示</button>
          </div>
        </div>`;
      }
      return `
        <div style="padding:6px 0;border-bottom:1px solid #2c3242">
          <div>${escapeHtml(f.label)}</div>
          <div style="color:#8a93a8;font-size:11px;margin:2px 0 4px">${escapeHtml(f.hint)}</div>
          <input type="text" ${testId} value="${escapeHtml(val)}" placeholder="留空 = 用主模型"
                 style="width:100%;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px" />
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
        <div data-st-cfg-error="${String(f.key)}" style="color:#ff7b72;font-size:11px;margin-top:2px;display:none"></div>
        ${unit ? `<span style="color:#5f6779;font-size:11px">单位：${unit}；范围 ${f.min}–${f.max}</span>` : `<span style="color:#5f6779;font-size:11px">范围 ${f.min}–${f.max}</span>`}
      </div>`;
  }).join('');

  // 难度三档下拉 + 三档各一个 DC
  const difficultyLevel = config.get('difficulty.level');
  const levelOptions = [
    { v: 0, t: '休闲' },
    { v: 1, t: '标准' },
    { v: 2, t: '铁人' },
  ]
    .map((o) => `<option value="${o.v}" ${o.v === difficultyLevel ? 'selected' : ''}>${o.t}</option>`)
    .join('');
  const difficultyBlock = `
    <div style="padding:6px 0;border-bottom:1px solid #2c3242">
      <div>难度档位</div>
      <div style="color:#8a93a8;font-size:11px;margin:2px 0 4px">档位影响优劣势与自然 1/20 规则；每轮的目标 DC 由清洗判定给出</div>
      <select data-st-difficulty style="width:100%;background:#141821;color:#e6e6e6;border:1px solid #3a4152;border-radius:4px;padding:4px">${levelOptions}</select>
    </div>`;

  container.innerHTML = `
    <div style="${WINDOW_STYLE}">
      <div data-st-drag-handle style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-bottom:1px solid #2c3242;cursor:move">
        <span style="font-weight:700">Storyteller 设置</span>
        <button data-st-settings-close title="关闭" style="background:none;border:none;cursor:pointer;color:#8a93a8;font-size:14px">✕</button>
      </div>
      <div style="padding:8px 10px">
        <div style="color:#8a93a8;font-size:11px;margin-bottom:6px">改完立即生效，无需刷新。设置会保存在浏览器里。</div>
        ${rows}
        ${difficultyBlock}
        ${providerBlock}
        <div style="color:#5f6779;font-size:11px;margin-top:8px;padding-top:6px;border-top:1px solid #2c3242">
          其余参数已集中在配置层，后续版本陆续开放。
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

  // R4.1 + R4.2：**边输边校验**（input 事件）+ **提示贴在输入框紧邻处** + 出错红边框
  container.querySelectorAll<HTMLInputElement>('[data-st-cfg]').forEach((input) => {
    const key = input.getAttribute('data-st-cfg') as keyof StorytellerConfig;
    const field = PANEL_FIELDS.find((f) => String(f.key) === String(key));
    if (!field) return;
    const errEl = container.querySelector<HTMLElement>(`[data-st-cfg-error="${String(key)}"]`);

    /** 就地展示错误（红字 + 红边框）或清除。 */
    const showError = (msg: string | null): void => {
      if (errEl) {
        errEl.textContent = msg ?? '';
        errEl.style.display = msg ? '' : 'none';
      }
      input.style.borderColor = msg ? '#ff7b72' : '#3a4152';
    };

    /** 校验 + 提交；返回是否合法。 */
    const validateAndCommit = (silentSuccess: boolean): boolean => {
      if (field.kind === 'select') {
        const r = config.set({ [key]: input.value } as Partial<StorytellerConfig>);
        showError(r.ok ? null : `\u672a\u80fd\u4fee\u6539\uff1a${r.errors.join('\uff1b')}`);
        if (r.ok && !silentSuccess) setStatus(`\u5df2\u66f4\u65b0\uff1a${field.label}`);
        return r.ok;
      }
      if (field.kind === 'toggle') {
        const r = config.set({ [key]: input.checked } as Partial<StorytellerConfig>);
        showError(r.ok ? null : `未能修改：${r.errors.join('；')}`);
        if (r.ok && !silentSuccess) setStatus(`已更新：${field.label}`);
        return r.ok;
      }
      if (field.kind === 'text') {
        const r = config.set({ [key]: input.value } as Partial<StorytellerConfig>);
        showError(r.ok ? null : `未能修改：${r.errors.join('；')}`);
        if (r.ok && !silentSuccess) {
          setStatus(`已更新：${field.label}${input.value.trim() ? '' : '（留空 = 主模型）'}`);
        }
        return r.ok;
      }
      // number
      const num = Number(input.value);
      const scale = field.scale ?? 1;
      if (input.value.trim().length === 0) {
        // 清空：不提交，提示要填
        showError(`${field.label}：请填数字`);
        return false;
      }
      if (!Number.isFinite(num)) {
        showError(`${field.label}：请填数字`);
        return false;
      }
      if ((field.min !== undefined && num < field.min) || (field.max !== undefined && num > field.max)) {
        showError(`${field.label}：应在 ${field.min}–${field.max} 之间`);
        return false;
      }
      const value = Math.round(num * scale);
      const r = config.set({ [key]: value } as Partial<StorytellerConfig>);
      if (!r.ok) {
        showError(`未能修改：${r.errors.join('；')}`);
        return false;
      }
      showError(null);
      if (!silentSuccess) setStatus(`已更新：${field.label}`);
      return true;
    };

    // 边输边判：非法立刻显示（不写配置）；合法才写入
    input.addEventListener('input', () => {
      validateAndCommit(true);
    });
    // change：失焦/回车时再跑一次并刷新底部状态文案
    input.addEventListener('change', () => {
      validateAndCommit(false);
    });
  });

  // 难度档位
  const levelSel = container.querySelector<HTMLSelectElement>('[data-st-difficulty]');
  if (levelSel) {
    levelSel.addEventListener('change', () => {
      const lv = Number(levelSel.value);
      const r = config.set({ 'difficulty.level': lv } as Partial<StorytellerConfig>);
      setStatus(r.ok ? '已更新：难度档位' : `未能修改：${r.errors.join('；')}`);
    });
  }

  // 恢复默认
  const resetBtn = container.querySelector<HTMLElement>('[data-st-settings-reset]');
  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      const r = config.set({ ...resetDefaults() });
      setStatus(r.ok ? '已恢复全部默认值' : `恢复失败：${r.errors.join('；')}`);
      renderSettingsWindow({ ...state, statusLine: r.ok ? '已恢复全部默认值' : null }, config, onClose, containerId);
    });
  }

  // 密钥打码切换
  container.querySelectorAll<HTMLElement>('[data-st-reveal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-st-reveal');
      const input = container.querySelector<HTMLInputElement>(`[data-st-cfg="${key}"]`);
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.textContent = showing ? '显示' : '隐藏';
    });
  });

  // 供应商预设：选中即填 URL + 模型名（仍可手改）
  const providerSel = container.querySelector<HTMLSelectElement>('[data-st-vector-provider]');
  if (providerSel) {
    providerSel.addEventListener('change', () => {
      const preset = providerPreset(providerSel.value);
      if (!preset) return;
      // 自定义：保留用户已填的 URL/模型（不清空）；其余供应商填默认值，仍可手改。
      const isCustom = preset.id === 'custom' && preset.url === '' && preset.model === '';
      const r = isCustom
        ? { ok: true as const, errors: [] as string[] }
        : config.set({ 'memory.vector.url': preset.url, 'memory.vector.model': preset.model });
      renderSettingsWindow(
        { ...state, statusLine: r.ok ? `已填入：${preset.label} 默认地址与模型名` : `未能修改：${r.errors.join('；')}` },
        config,
        onClose,
        containerId,
      );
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
    'context.keepRounds': 5,
    'context.hideFarFloors': false,
    'selfCheck.show': true,
    'selfCheck.lineLimit': 6,
    'selfCheck.showProbe': false,
  };
  return patch as Partial<StorytellerConfig>;
}
