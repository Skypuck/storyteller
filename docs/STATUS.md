# Storyteller 里程碑 1（MVP）— 进度看板

> 更新：2026-12-02（里程碑 1 编码阶段完成，代码与测试全绿）

## 当前状态
- 里程碑 1（MVP）编码已交付：工程脚手架、微内核底座、D20 裁决插件、提示词模板、酒馆适配层全部落地。
- `npm run check`（tsc --noEmit + vitest run）全绿：**29 个单元测试通过**。
- `npm run build` 成功：生成单文件产物 `dist/narrative-engine.js`（约 64 KB，gzip 约 16 KB）。

## 已完成模块
| 模块 | 位置 | 说明 |
|---|---|---|
| 工程脚手架 | `package.json` / `tsconfig.json` / `vite.config.ts` / `vitest.config.ts` / `index.html` | strict TS、Vite 单文件 IIFE 打包、Vitest 测试配置 |
| 微内核底座 | `src/kernel/types.ts`、`src/kernel/EngineKernel.ts` | 核心契约 + Zod Schema、插件注册、钩子调度、快照保存/回滚、MVP 管线 |
| D20 裁决插件 | `src/plugins/d20-adjudicator/` | 纯函数掷骰器（三档难度/优劣势/自然 1/20/0-20 差值）+ 单元测试 21 例 |
| 提示词模板 | `src/prompts/d20-inject.ts` | 0-20 程度刻度 + 单轮裁决注入模板 |
| 酒馆适配层 | `src/bridge/main.ts`、`src/bridge/types.ts` | JS-Slash-Runner 事件监听、固定难度提取器、楼层 HTML 状态栏渲染 |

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
- **on_user_input / on_state_validate 钩子**：契约与校验 Schema 已定义，但 MVP 管线尚未接入（下一步里程碑接轻量 LLM 提取）。
- **节奏控制器 / 叙事者 / 记忆 Wiki**：契约已预留（`PacingCheckInput` 等），MVP 未实现，属后续里程碑。
- **git 提交**：仓库已 git init，源码与 docs 尚未提交首个 commit（等待 owner 验收后提交）。

## 下一步计划
1. 待 owner 验收 MVP 交付（可在酒馆 JS-Slash-Runner 加载 `dist/narrative-engine.js` 验证端到端）。
2. 里程碑 2：接入轻量 LLM 难度提取（替换固定提取器）、实现 `on_user_input` / `on_state_validate` 钩子。
