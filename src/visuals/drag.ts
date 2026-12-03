/**
 * ============================================================================
 * 拖拽支持 — src/visuals/drag.ts
 * ----------------------------------------------------------------------------
 * owner UI 要求：浮窗要可拖动（拖拽移动）、可关闭。
 * 实现：标题栏按下 → 记录偏移 → 移动改 left/top（position:fixed）→ 松手结束。
 * 本目录允许 DOM 操作（visuals 层）。
 * ============================================================================
 */

/** 让某个浮层元素可通过其标题栏（[data-st-drag-handle]）拖动。可重复调用（幂等）。 */
export function enableDrag(container: HTMLElement, handleSelector = '[data-st-drag-handle]'): void {
  if (typeof document === 'undefined') return;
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
    const maxLeft = Math.max(0, window.innerWidth - container.offsetWidth);
    const maxTop = Math.max(0, window.innerHeight - container.offsetHeight);
    container.style.left = `${Math.min(maxLeft, Math.max(0, startLeft + dx))}px`;
    container.style.top = `${Math.min(maxTop, Math.max(0, startTop + dy))}px`;
    container.style.right = 'auto';
    ev.preventDefault();
  };

  const onUp = (): void => {
    if (!dragging) return;
    dragging = false;
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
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
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    ev.preventDefault();
  });
}
