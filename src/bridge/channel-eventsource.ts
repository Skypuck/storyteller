/**
 * ============================================================================
 * 事件通道 B：ST 扩展身份 — src/bridge/channel-eventsource.ts
 * ----------------------------------------------------------------------------
 * **⚠️ 已作废（2026-12-05 被 ADR-019 取代，本文件不再包含实现）**
 *
 * 历史：owner 曾短暂拍板「通道 B（保留 ST 扩展安装通道 + SillyTavern
 * getContext().eventSource 收发送事件，ADR-018 明示豁免 §2.5）」，随即最终拍板
 * 改为**方案 A（酒馆助手脚本 iframe 全局 eventOn）**——完全符合 AGENTS.md §2.5，
 * 不需要任何原生豁免。ADR-018 已标注作废，ADR-019 为现行决策。
 *
 * 本文件原为实现（createEventSourceChannel / getSTContext 等），现**实现已全部移除**，
 * 仅留档说明该方案曾存在；历史证据与取舍记录见 docs/DECISIONS.md（ADR-018，含
 * 「已作废」标注）与 docs/08-API-FACTS-TAVERNHELPER.md。防止后人误用：不引用、不采用。
 *
 * 仍有效的事实（时序乙依据，与通道无关）：
 *   - ST 的 eventSource.emit 是 async、逐条 await 监听器（public/lib/eventemitter.js），
 *     监听器 return promise 会被等到 —— 这是「时序乙：生成前 await 清洗」成立的前提。
 * ============================================================================
 */
export {};
