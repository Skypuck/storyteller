# Storyteller 里程碑 1（MVP）— 进度看板

> 更新：2026-12-02（里程碑 1 编码完成）→ 2026-12-02 晚（清洗可视化 UI 交付，里程碑 1.5）→ 2026-12-03（扩展安装通道已 push）→ 2026-12-03（UI 挂载调查完成，修复待确认）

## 当前状态
- 里程碑 1（MVP）编码已交付：工程脚手架、微内核底座、D20 裁决插件、提示词模板、酒馆适配层全部落地。
- **里程碑 1.5（清洗可视化 UI）已交付**：清洗会话 + 可插拔条目结构 + 独立浮层 + 楼层内嵌面板 + 难度设置入口。
- `npm run check`（tsc --noEmit + vitest run）全绿：**37 个单元测试通过**（新增扩展自启动 4 例）。
- `npm run build` 成功：一次产出双 bundle —— `dist/narrative-engine.js`（约 74 KB，CDN/助手脚本路）与根 `index.js`（约 75 KB，扩展通道自启动 bundle）。

## 已完成模块
| 模块 | 位置 | 说明 |
|---|---|---|
| 工程脚手架 | `package.json` / `tsconfig.json` / `vite.config.ts` / `vitest.config.ts` / `index.html` | strict TS、Vite 单文件 IIFE 打包、Vitest 测试配置 |
| 微内核底座 | `src/kernel/types.ts`、`src/kernel/EngineKernel.ts` | 核心契约 + Zod Schema、插件注册、钩子调度、快照保存/回滚、MVP 管线 |
| D20 裁决插件 | `src/plugins/d20-adjudicator/` | 纯函数掷骰器（三档难度/优劣势/自然 1/20/0-20 差值）+ 单元测试 21 例 |
| 提示词模板 | `src/prompts/d20-inject.ts` | 0-20 程度刻度 + 单轮裁决注入模板 |
| 酒馆适配层 | `src/bridge/main.ts`、`src/bridge/types.ts` | JS-Slash-Runner 事件监听、固定难度提取器、楼层 HTML 状态栏渲染 |
| **清洗会话（1.5）** | `src/pipeline/types.ts`、`src/pipeline/session.ts` | 原输入→读说明→初步处理→工具链→组装→返回 的可观察清洗会话 + Zod 契约 + 单元测试 4 例 |
| **可视化条目（1.5）** | `src/visuals/types.ts`、`src/visuals/entries.ts` | 可插拔 `VisualEntry[]` 条目结构，按 kind 分发渲染，未知 kind 兜底 |
| **双面板 UI（1.5）** | `src/visuals/overlay.ts`、`src/visuals/result-panel.ts` | 独立浮层（清洗进行中 + 难度设置入口）+ 楼层内嵌面板（原输入常显/清洗后输入可展开/结果/注入） |
| **桥接装配（1.5）** | `src/bridge/main.ts`（修改）、`src/bridge/types.ts`（修改）、`index.html`（修改） | 清洗会话装配、双面板驱动、难度设置变更事件、容器 id |
| **扩展安装通道** | `manifest.json`、`index.js`（构建产物，需追踪）、`style.css`、`settings.html` | ST 内置扩展清单 + 根自启动 bundle + 扩展样式 + 设置面板片段 |
| **扩展入口** | `src/bridge/extension-entry.ts` + `extension-entry.spec.ts`（4 例） | 加载即自启动（幂等去重）、设置面板挂载（防御式）、难度控件接线 |
| **双产物构建** | `vite.extension.config.ts`、`scripts/copy-extension-entry.mjs`、`package.json` scripts | `build` 一次产出 dist（CDN）+ 根 index.js（扩展）；暂存 `dist-extension/` 已忽略 |

## 里程碑 1 交付内容（与任务书 03 对应）
- [x] 工程脚手架与 `npm run build` / `npm run check` 脚本
- [x] 微内核底座：`DifficultyLevel` / `DiceResult` / `EngineContext` / `IPlugin` / `HookName` 契约
- [x] 生命周期钩子按序执行（`on_pre_turn_snapshot` → `on_dice_roll` → `on_prompt_build`），输出经 Zod 校验
- [x] 内存快照保存 + 单步回滚（`rollbackLastStep`，对应酒馆 Swipe/撤销）
- [x] D20 纯代码裁决插件 + 三档边界单元测试
- [x] 0-20 程度刻度提示词注入模板
- [x] JS-Slash-Runner 适配层：发送前事件监听、固定 standard+DC=12、楼层 HTML 状态栏

## 已知事项 / 待办
- **难度动态化（预留接口）**：MVP 固定 `standard + DC=12`。已预留 `DifficultyExtractor` 契约（`src/plugins/d20-adjudicator/types.ts`），未来由轻量 LLM 清洗插件替换 `bridge/main.ts` 中的 `createFixedDifficultyExtractor`。
  - 1.5 新增：难度设置入口已在浮层条目化实现（三档下拉 + DC 输入），修改后下次清洗生效。
- **on_user_input / on_state_validate 钩子**：契约与校验 Schema 已定义，但 MVP 管线尚未接入（下一步里程碑接轻量 LLM 提取）。
- **节奏控制器 / 叙事者 / 记忆 Wiki**：契约已预留（`PacingCheckInput` 等），MVP 未实现，属后续里程碑。
- **git 提交（长期规则：该项目所有 push 由 Storyteller Dev 执行）**：0a9dd84（扩展安装通道，含此前未推的 56d2a06）已 push 到 origin/main，本地与远端同步；`reference/` 预设默认不纳入提交。
- **UI 在酒馆不显示（已定位，修复待 owner 确认）**：详见 `docs/04-INVESTIGATION-UI-MOUNT.md`。三点结论 —— ① 渲染容器只存在于从不被加载的 `index.html`，酒馆里恒为 null 而静默跳过（主因）；② 事件只认未经证实的 `TavernHelper.eventOn('message_sent')`，无原生兜底；③ `kernel.runTurn` 全仓零调用，提示词注入实际未接线。另 `extension-entry.ts` 设置面板挂载用了错误的 API 来源（裸全局而非 `getContext()`）且从未 append 到 `#extensions_settings2`。修复规划已发 Room，确认后编码。

## 下一步计划
1. 待 owner 验收扩展安装通道：push 后在酒馆走「扩展 → 安装扩展程序 → 粘贴 `https://github.com/Skypuck/storyteller`」安装，在扩展面板启用，发送消息验证浮层/面板出现（CDN 路 `dist/narrative-engine.js` 保留作备选）。
2. 里程碑 2：接入轻量 LLM 难度提取（替换固定提取器）、实现 `on_user_input` / `on_state_validate` 钩子。
