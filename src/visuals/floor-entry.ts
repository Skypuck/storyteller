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
}

const DIFFICULTY_LABELS: Record<0 | 1 | 2, string> = { 0: '休闲', 1: '标准', 2: '铁人' };

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

/** 生成楼层式条目的 HTML（外观贴近酒馆消息块）。 */
export function renderFloorEntryHtml(data: FloorEntryData): string {
  const id = `st-floor-${data.messageId ?? 'body'}-${Math.random().toString(36).slice(2, 8)}`;
  const statusDot = data.cleansed ? '#7bd88f' : '#ff7b72';
  const statusText = data.cleansed
    ? `已清洗并交给主模型 · ${data.writeBackText.length} 字`
    : '清洗未生效，已直通原输入';
  const roll = data.diceResult
    ? `掷 ${data.diceResult.finalRoll} / DC ${data.judgment?.targetDC ?? '?'} · ${data.diceResult.success ? '成功' : '失败'} · 程度 ${data.diceResult.delta}`
    : '未掷骰';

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
  <div style="
    margin:6px 0;border:1px solid #3a4152;border-left:3px solid ${statusDot};
    border-radius:8px;background:#1f2430;color:#e6e6e6;
    font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:13px;overflow:hidden;">
    <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border-bottom:1px solid #2c3242">
      <span style="font-weight:700">Storyteller 清洗</span>
      <span style="display:flex;align-items:center;gap:6px">
        <span style="width:8px;height:8px;border-radius:50%;background:${statusDot};display:inline-block"></span>
        <span style="color:#cfd6e6;font-size:12px">${esc(statusText)}</span>
      </span>
    </div>
    <div style="padding:8px 10px">
      <div style="color:#8a93a8;font-size:12px;margin-bottom:2px">原话</div>
      <div style="white-space:pre-wrap;color:#e6e6e6">${esc(data.rawInput)}</div>
    </div>
    <div style="padding:0 10px 8px">
      <button data-st-floor-toggle="${id}" style="
        background:#141821;color:#9ecbff;border:1px solid #3a4152;border-radius:4px;
        padding:3px 8px;cursor:pointer;font-size:12px">▸ 查看润色后的提示词与判定</button>
      <div data-st-floor-body="${id}" style="display:none;margin-top:8px">
        <div style="color:#8a93a8;font-size:12px;margin-bottom:2px">润色后的提示词（已写回主模型）</div>
        <div style="white-space:pre-wrap;color:#9ecbff;font-family:ui-monospace,Consolas,monospace;font-size:12px;background:#141821;border-radius:4px;padding:6px">${esc(data.writeBackText)}</div>
        <div style="color:#8a93a8;font-size:12px;margin:8px 0 2px">判定字段</div>
        <div style="font-size:12px;color:#cfd6e6">${judgmentRows}</div>
        <div style="color:#8a93a8;font-size:12px;margin:8px 0 2px">掷骰结果</div>
        <div style="font-size:12px;color:${data.diceResult?.success ? '#7bd88f' : '#ff7b72'}">${esc(roll)}</div>
        <div style="color:#5f6779;font-size:11px;margin-top:8px;white-space:pre-wrap">诊断：${esc(data.diag)}</div>
      </div>
    </div>
  </div>`;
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
 * 把楼层式条目插入聊天流。
 * @param th 酒馆助手（用于 retrieveDisplayedMessage）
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

  const holder = ensureContainer(containerId);
  if (!holder) return '无容器';
  holder.innerHTML = renderFloorEntryHtml(data);
  holder.style.display = '';
  bindToggle(holder);

  // ① 楼层 DOM（真正「像一条楼层」）
  if (data.messageId !== null) {
    try {
      const floor = th.retrieveDisplayedMessage(data.messageId);
      if (floor && typeof floor.append === 'function') {
        floor.append(holder as never);
        return `已挂楼层 #${data.messageId}`;
      }
    } catch {
      /* 继续降级 */
    }
  }

  // ② 聊天容器末尾（仍看起来像一条消息）
  const chat = doc.getElementById('chat');
  if (chat) {
    chat.appendChild(holder);
    return '已挂聊天区末尾';
  }

  // ③ 兜底 body
  doc.body.appendChild(holder);
  return '降级 body';
}
