/**
 * ============================================================================
 * 容器保障（ensure-or-create）— src/visuals/containers.ts
 * ----------------------------------------------------------------------------
 * UI 挂载调查的根因 1：渲染函数依赖 index.html 预置容器，而酒馆扩展通道
 * 只加载 index.js + style.css，容器恒为 null 导致静默跳过。
 * 修复（学 shujuku「自己建 DOM 挂到主窗口」）：渲染前先保障容器存在——
 * 有则用，无则创建并 append 到 document.body，并打日志。
 * index.html 预览页不受影响（容器已存在，直接复用）。
 * 本目录允许 DOM 操作（visuals 层）。
 * ============================================================================
 */

/** 保障容器存在：复用已有的，或新建并挂到 body。无 DOM 环境返回 null。 */
export function ensureContainer(containerId: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const existing = document.getElementById(containerId);
  if (existing) return existing;
  const created = document.createElement('div');
  created.id = containerId;
  document.body.appendChild(created);
  console.debug(`[Storyteller] 容器 #${containerId} 不存在，已自动创建并挂到 body。`);
  return created;
}
