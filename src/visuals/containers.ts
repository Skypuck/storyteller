/**
 * ============================================================================
 * 容器保障（ensure-or-create）— src/visuals/containers.ts
 * ----------------------------------------------------------------------------
 * UI 挂载调查的根因 1：渲染函数依赖 index.html 预置容器，而酒馆扩展通道
 * 只加载 index.js + style.css，容器恒为 null 导致静默跳过。
 * 修复（学 shujuku「自己建 DOM 挂到主窗口」）：渲染前先保障容器存在——
 * 有则用，无则创建并 append 到 body，并打日志。
 *
 * **方案 A（助手脚本 iframe）**：脚本运行在隐藏 iframe 里，必须把 UI 挂到
 * **父窗口文档**（否则用户看不到）。统一经 `getHostDocument()` 取宿主文档。
 * 本目录允许 DOM 操作（visuals 层）。
 * ============================================================================
 */

import { getHostDocument } from '../bridge/dom-host';

/** 保障容器存在：复用已有的，或新建并挂到 body。无 DOM 环境返回 null。 */
export function ensureContainer(containerId: string): HTMLElement | null {
  let doc: Document;
  try {
    doc = getHostDocument();
  } catch {
    return null;
  }
  const existing = doc.getElementById(containerId);
  if (existing) return existing;
  const created = doc.createElement('div');
  created.id = containerId;
  doc.body.appendChild(created);
  console.debug(`[Storyteller] 容器 #${containerId} 不存在，已自动创建并挂到宿主 body。`);
  return created;
}
