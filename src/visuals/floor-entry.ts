import { ensureContainer } from './containers';
import { getHostDocument } from '../bridge/dom-host';
import { CleansedJudgment } from '../pipeline/types';
import { DiceResult } from '../kernel/types';

/**
 * ============================================================================
 * 楼层式对照层 — src/visuals/floor-entry.ts
 * ----------------------------------------------------------------------------
 * owner 要求（参考狐忆的 UI）：在聊天流里插入一条**看起来像楼层**的条目：
 *   - 默认只显示【原话】；
 *   - 旁边一个下拉按钮，点开显示【润色后的提示词】+ 判定字段 + 掷骰结果。
 * 挂载：优先 append 到该楼层的 DOM（retrieveDisplayedMessage），
 *       拿不到则落到聊天容器末尾（仍像一条消息），最后才降级 body。
 * DOM 操作仅限 visuals 层。
 * ============================================================================
 */

/** 楼层式条目的数据。 */
export interface FloorEntryData {
  messageId: number | null;
  rawInput: string;
  cleansedText: string;
  judgment: CleansedJudgment | null;
  diceResult: DiceResult | null;
  /** 写回主模型的完整文本（= 润色后提示词）。 */
  writeBackText: string;
  /** 是否真的交给了主模型（失败=直通原输入）。 */
  cleansed: boolean;
  /** 诊断：命中事件 / 挂载位置 / 探针摘要。 */
  diag: string;
  /** 本轮召回（条数与来源行；可选）。 */
  recall?: { count: number; lines: string[] };
  /** 本轮总结内容（可选）。 */
  summary?: string;
  /** 双写结果（表格 / Wiki 变化；可选）。 */
  dualWrite?: string;
}

const DIFFICULTY_LABELS: Record<0 | 1 | 2, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

/** 生成楼层式条目的 HTML（外观贴近酒馆消息块；默认折叠）。 */
export function renderFloorEntryHtml(data: FloorEntryData): string {
  // 固定容器 id（docs/12 §3.3：幂等关键，防重复插入）；body 兜底用固定 id
  const id = `st-floor-${data.messageId ?? 'body'}`;
  const statusDot = data.cleansed ? '#7bd88f' : '#ff7b72';
  const statusText = data.cleansed
    ? `已清洗并交给主模型 · ${data.writeBackText.length} 字`
    : '清洗未生效，已直通原输入';
  const roll = data.diceResult
    ? `掷 ${data.diceResult.finalRoll} / DC ${data.judgment?.targetDC ?? '?'} · ${data.diceResult.success ? '成功' : '失败'} · 程度 ${data.diceResult.delta}`
    : '未掷骰';
  const section = (title: string, body: string, color = '#cfd6e6'): string =>
    `<div style="color:#8a93a8;font-size:12px;margin:8px 0 2px">${esc(title)}</div><div style="font-size:12px;white-space:pre-wrap;color:${color}">${esc(body)}</div>`;
  const recallHtml = data.recall
    ? `<div style="color:#8a93a8;font-size:12px;margin:8px 0 2px">本轮召回（${data.recall.count} 条）</div><div style="font-size:12px;white-space:pre-wrap;color:#cfd6e6">${data.recall.lines.map((l) => esc(l)).join('\n')}</div>`
    : '';
  const summaryHtml = data.summary ? section('本轮总结', data.summary) : '';
  const dualWriteHtml = data.dualWrite ? section('双写变化', data.dualWrite, '#7bd88f') : '';

  const judgmentRows = data.judgment
    ? [
        ['难度档位', DIFFICULTY_LABELS[data.judgment.difficulty]],
        ['目标 DC', String(data.judgment.targetDC)],
        ['表述类型', data.judgment.expressionType === 'deterministic' ? '确定性（视作大成功）' : '非确定性（掷骰）'],
        ['优劣势', data.judgment.advantageState],
        ['强制成败', data.judgment.forcedOutcome],
        ['行为描述', data.judgment.actionDescription],
      ]
        .map(([k, v]) => `<div style="display:flex;gap:8px"><span style="color:#8a93a8;min-width:72px">${esc(k)}</span><span>${esc(v)}</span></div>`)
        .join('')
    : '<div style="color:#ff7b72">判定解析失败（已放行原输入）</div>';

  return `
  <details id="${id}" class="st-inline-panel" style="
    margin:6px 0;border:1px solid #3a4152;border-left:3px solid ${statusDot};
    border-radius:8px;background:#1f2430;color:#e6e6e6;
    font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:13px;overflow:hidden;">
    <summary style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;cursor:pointer;list-style:none;user-select:none">
      <span style="font-weight:700">Storyteller 清洗</span>
      <span style="display:flex;align-items:center;gap:6px">
        <span style="width:8px;height:8px;border-radius:50%;background:${statusDot};display:inline-block"></span>
        <span style="color:#cfd6e6;font-size:12px">${esc(statusText)}</span>
        <span style="color:#5f6779;font-size:11px">▾ 点击展开</span>
      </span>
    </summary>
    <div style="padding:8px 10px;border-top:1px solid #2c3242">
      <div style="color:#8a93a8;font-size:12px;margin-bottom:2px">原话</div>
      <div style="white-space:pre-wrap;color:#e6e6e6">${esc(data.rawInput)}</div>
      <div style="color:#8a93a8;font-size:12px;margin:8px 0 2px">润色后的提示词（已写回主模型）</div>
      <div style="white-space:pre-wrap;color:#9ecbff;font-family:ui-monospace,Consolas,monospace;font-size:12px;background:#141821;border-radius:4px;padding:6px">${esc(data.writeBackText)}</div>
      <div style="color:#8a93a8;font-size:12px;margin:8px 0 2px">判定字段</div>
      <div style="font-size:12px;color:#cfd6e6">${judgmentRows}</div>
      <div style="color:#8a93a8;font-size:12px;margin:8px 0 2px">掷骰结果</div>
      <div style="font-size:12px;color:${data.diceResult?.success ? '#7bd88f' : '#ff7b72'}">${esc(roll)}</div>
      ${recallHtml}
      ${summaryHtml}
      ${dualWriteHtml}
      <div style="color:#5f6779;font-size:11px;margin-top:8px;white-space:pre-wrap">诊断：${esc(data.diag)}</div>
    </div>
  </details>`;
}

/** 绑定下拉展开。 */
function bindToggle(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>('[data-st-floor-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-st-floor-toggle') ?? '';
      const body = root.querySelector<HTMLElement>(`[data-st-floor-body="${id}"]`);
      if (!body) return;
      const hidden = body.style.display === 'none';
      body.style.display = hidden ? 'block' : 'none';
      btn.textContent = hidden ? '▾ 收起' : '▸ 查看润色后的提示词与判定';
    });
  });
}

/**
 * 把楼层式条目插入聊天流（幂等：固定 id st-floor-<messageId>，已存在则更新，不重复插入）。
 * docs/12 §3.3：定位 `#chat > .mes[mesid="<id>"]`，面板放 `.mes_text` 之后；
 * 楼层未渲染则返回 '等楼层'（由 reconcile 生命周期重试）。
 * @param th 酒馆助手（用于 retrieveDisplayedMessage 兜底）
 * @param data 条目数据
 * @returns 实际挂载位置描述（供诊断）
 */
export function mountFloorEntry(
  th: { retrieveDisplayedMessage: (id: number) => { append?: (h: unknown) => unknown } | null },
  data: FloorEntryData,
  containerId = 'storyteller-floor-entry',
): string {
  let doc: Document;
  try {
    doc = getHostDocument();
  } catch {
    return '无 DOM';
  }
  const id = `st-floor-${data.messageId ?? 'body'}`;
  const html = renderFloorEntryHtml(data);

  // ① 精确定位对应楼层（docs/12 §3.4：主路径）
  if (data.messageId !== null) {
    try {
      const host = doc.querySelector<HTMLElement>(`#chat > .mes[mesid="${data.messageId}"]`);
      if (host) {
        const anchor =
          host.querySelector<HTMLElement>('.mes_text') ??
          host.querySelector<HTMLElement>('.mes_block') ??
          host;
        let panel = host.querySelector<HTMLElement>(`#${id}`);
        if (!panel) {
          panel = doc.createElement('details');
          panel.id = id;
          panel.className = 'st-inline-panel';
          // 放 .mes_text 之后（比放里面安全，不被正则/Markdown 重渲染冲掉）
          anchor.insertAdjacentElement('afterend', panel as Element);
        }
        panel.innerHTML = html; // 幂等：已有则更新内容，不新增
        return `已挂楼层 #${data.messageId}`;
      }
      // 楼层未渲染 → 由 reconcile 生命周期重试
      return `等楼层 #${data.messageId}`;
    } catch {
      /* 继续降级 */
    }
  }

  // ② 聊天容器末尾（兜底，仍像一条消息）
  const holder = doc.createElement('div');
  holder.innerHTML = html;
  const first = holder.firstElementChild as HTMLElement | null;
  const chat = doc.getElementById('chat');
  if (chat && first) {
    // 幂等：已有同 id 面板则更新
    const existing = chat.querySelector<HTMLElement>(`#${id}`);
    if (existing) {
      existing.innerHTML = html;
      return '已更新聊天区末尾面板';
    }
    chat.appendChild(first);
    return '已挂聊天区末尾';
  }

  // ③ 兜底 body
  const body = doc.body;
  if (body) {
    const existing = body.querySelector<HTMLElement>(`#${id}`);
    if (existing) {
      existing.innerHTML = html;
      return '已更新 body 面板';
    }
    body.appendChild(first ?? doc.createElement('div'));
    return '降级 body';
  }
  return '无挂载点';
}
