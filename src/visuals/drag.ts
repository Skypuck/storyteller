/**
 * ============================================================================
 * 拖拽支持 — src/visuals/drag.ts
 * ----------------------------------------------------------------------------
 * owner UI 要求：浮窗要可拖动（拖拽移动）、可关闭。
 * 实现：标题栏按下 → 记录偏移 → 移动改 left/top（position:fixed）→ 松手结束。
 * 方案 A（助手 iframe）：事件要绑到**宿主文档**（父窗口），否则鼠标事件不可见。
 * 本目录允许 DOM 操作（visuals 层）。
 * ============================================================================
 */

import { getHostDocument, getHostWindow } from '../bridge/dom-host';

/** 让某个浮层元素可通过其标题栏（[data-st-drag-handle]）拖动。可重复调用（幂等）。 */
export function enableDrag(container: HTMLElement, handleSelector = '[data-st-drag-handle]'): void {
  let doc: Document;
  let win: Window;
  try {
    doc = getHostDocument();
    win = getHostWindow();
  } catch {
    return;
  }
  const handle = container.querySelector<HTMLElement>(handleSelector);
  if (!handle) return;
  if (handle.dataset.stDragBound === '1') return;
  handle.dataset.stDragBound = '1';
  handle.style.cursor = 'move';
  handle.style.userSelect = 'none';

  let dragging = false;
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  const onMove = (ev: MouseEvent): void => {
    if (!dragging) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    const maxLeft = Math.max(0, win.innerWidth - container.offsetWidth);
    const maxTop = Math.max(0, win.innerHeight - container.offsetHeight);
    container.style.left = `${Math.min(maxLeft, Math.max(0, startLeft + dx))}px`;
    container.style.top = `${Math.min(maxTop, Math.max(0, startTop + dy))}px`;
    container.style.right = 'auto';
    ev.preventDefault();
  };

  const onUp = (): void => {
    if (!dragging) return;
    dragging = false;
    doc.removeEventListener('mousemove', onMove);
    doc.removeEventListener('mouseup', onUp);
  };

  handle.addEventListener('mousedown', (ev: MouseEvent) => {
    if (ev.button !== 0) return;
    const rect = container.getBoundingClientRect();
    dragging = true;
    startX = ev.clientX;
    startY = ev.clientY;
    startLeft = rect.left;
    startTop = rect.top;
    // 首次拖动时把 right 定位改成 left/top，避免跳动。
    container.style.left = `${rect.left}px`;
    container.style.top = `${rect.top}px`;
    container.style.right = 'auto';
    doc.addEventListener('mousemove', onMove);
    doc.addEventListener('mouseup', onUp);
    ev.preventDefault();
  });
}
