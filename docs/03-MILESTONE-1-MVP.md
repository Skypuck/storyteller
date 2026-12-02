# 03 - 里程碑 1：最小可运行骨架（MVP 1.0）任务书

## 1. 里程碑目标
不接入复杂玩法包、不接向量库，先跑通 **“工程打包 → 微内核管线 → D20 确定性掷骰 → JS-Slash-Runner 输入拦截与楼层 HTML 状态栏渲染”** 的最小端到端闭环，并确保单元测试全绿。

## 2. 交付范围（仅限以下内容）
1. **工程脚手架：**
   - 初始化 `package.json`、`tsconfig.json`、`vite.config.ts`、`vitest.config.ts`。
   - 配置 `npm run build`（输出单文件 `dist/narrative-engine.js`）与 `npm run check`（类型检查 + 单元测试）。
2. **微内核底座（`src/kernel/`）：**
   - `types.ts`：定义 `DifficultyLevel`、`DiceResult`、`EngineContext`、`IPlugin`、`HookName` 等核心接口与 Zod Schema。
   - `EngineKernel.ts`：实现插件注册、按序执行生命周期钩子（`on_pre_turn_snapshot`、`on_dice_roll`、`on_prompt_build`）、以及内存快照保存与单步回滚（`rollbackLastStep`）。
3. **D20 裁决插件（`src/plugins/d20-adjudicator/`）：**
   - 实现纯代码 D20 掷骰器（支持三档难度规则、优劣势 2d20 取高/低、自然 1/20 判定及 0-20 差值计算）。
   - 编写对应的 Vitest 单元测试（覆盖休闲/标准/铁人三档边界用例）。
4. **提示词模板（`src/prompts/`）：**
   - 编写 `0-20 程度量级刻度说明` 与单轮裁决结果注入模板。
5. **JS-Slash-Runner 适配桥接层（`src/bridge/`）：**
   - 编写最小化入口文件 `main.ts`：监听酒馆发送消息前事件（MVP 阶段先用默认标准难度与测试 DC=12 跑通链路），将 D20 裁决结果注入提示词，并在收到回复后在当前消息楼层渲染一个简洁的 HTML 状态栏（展示当前难度、掷骰点数、成功/失败与程度值）。

## 3. 验收标准
1. 执行 `npm run check` 无任何 TypeScript 报错，且 D20 单元测试 100% 通过。
2. 执行 `npm run build` 成功生成 `dist/narrative-engine.js`。
3. 将产物加载进酒馆 `JS-Slash-Runner` 后，发送任意消息能自动触发 D20 检定、在控制台打印调试日志、向主会话注入裁决提示词，并在楼层下方正确渲染出 HTML 状态栏。