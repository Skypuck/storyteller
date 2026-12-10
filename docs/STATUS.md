# Storyteller 里程碑 1（MVP）— 进度看板

> 更新：2026-12-02（里程碑 1 编码完成）→ 2026-12-02 晚（清洗可视化 UI 交付，里程碑 1.5）→ 2026-12-03（扩展安装通道已 push）→ 2026-12-03 晚（UI 挂载修复已 push）→ 2026-12-04（TavernHelper 主路径重构）→ 2026-12-04 晚（独立会话清洗 + 生成前拦截 + 可拖动浮窗）→ 2026-12-05（挂载点修正：事件拦截替代 generateRaw 钩子 + 楼层式对照 UI）→ 2026-12-05 晚（owner 拍板：通道 B + 时序乙 → 已接线实现）→ 2026-12-05 深夜（**最终拍板：方案 A（助手脚本 iframe）+ 时序乙 → 已改接线实现**）

## 当前状态
- 里程碑 1（MVP）编码已交付：工程脚手架、微内核底座、D20 裁决插件、提示词模板、酒馆适配层全部落地。
- **里程碑 1.5（清洗可视化 UI）已交付**：清洗会话 + 可插拔条目结构 + 独立浮层 + 楼层内嵌面板 + 难度设置入口。
- **前提（owner 方向纠正）**：Storyteller 主依赖**酒馆助手（JS-Slash-Runner / TavernHelper）**，用户必须安装酒馆助手；不做原生酒馆兼容、不设降级分支（见 `docs/06-DIRECTION-TAVERN-HELPER-FIRST.md`）。
- `npm run check`（tsc --noEmit + vitest run）全绿：**79 个单元测试通过**。
- `npm run build` 成功：双 bundle（根 `index.js` 约 91 KB）。
- **事件与清洗子会话：按 Linger 裁定修正**（2026-12-05）：`TavernHelper.generateRaw` 是**真实成员**，清洗子会话**改回 `TavernHelper.generateRaw`**（此前误改 `getGlobalFn('generateRaw')`，扩展主窗口拿不到会恒失败）；取值顺序**先对象成员 → 再全局回落**，来源写进自检区（docs/08、09、ADR-017）。事件注册通道 A/B 二选一**等 owner 拍板**，暂不改。
- **owner 拍板（2026-12-05 晚）：通道 B + 时序乙，已接线实现**：事件注册走 `SillyTavern.getContext().eventSource.on`（ADR-018 明示豁免 §2.5）；改写点首选 `CHAT_COMPLETION_PROMPT_READY`（备选 `GENERATE_AFTER_DATA`）；监听器 return promise 让 emit 的 await 等到改写完成；MESSAGE_SENT 仅记录、GENERATION_AFTER_COMMANDS 仅观测；**硬约束：监听器/cleanseMessageArray 必须始终 resolve**（15s 硬超时兜底，超时/失败 resolve 回原输入）。
- **⚠️ 通道 B 已作废（2026-12-05 最终拍板：方案 A）**：owner 最终决定改为**酒馆助手脚本形态**（iframe 全局 eventOn / tavern_events / generateRaw，狐神抚同款），完全符合 AGENTS.md §2.5，**不需要 eventSource 豁免**。ADR-018 作废，**ADR-019 为现行**。实现已改：事件通道走 `createIframeEventChannel`（channel-iframe），安装改「酒馆助手全局脚本」（README 唯一路径），UI 全挂父窗口（`src/bridge/dom-host.ts` 收口），main.ts 末尾 iframe 自启动；清洗仍 `TavernHelper.generateRaw` 成员优先。
- **✅ 最终定案（2026-12-05 深夜，ADR-020 取代 ADR-018/019）**：owner 最终澄清「ST 扩展安装通道 + 酒馆助手实现效果，两者都要」（A/B 是伪二选一）。实现已改回：安装 = ST 扩展（manifest + 根 index.js）；事件 = `SillyTavern.getContext().eventSource.on`（ADR-020 豁免限「收发送事件」一项）；效果层（清洗 generateRaw / 注入 injectPrompts / 读写消息 / UI 主窗口 DOM）一律走酒馆助手；时序乙 + preferLast(eventMakeLast) + 幂等(handledRaws) 保持。85 测试全绿。
- **P1（2026-12-05，Linger 放行）已完成**：docs/01 补「发送→拦截→清洗→掷骰→改写→主模型」管线；docs/02 补事件系统/拦截器契约与可视化诊断模块；DECISIONS 加 ADR-017（事件职责分工 + generateRaw 取值）；自检精简到约 6 行（删恒 true「助手有/无」、探针日志不进 UI、事件注册并入事件源行）；改写点注释（generate_after_data / chat_completion_prompt_ready 二选一，message_sent 仅记录）。

- **架构落位完成（ADR-021，2026-12-05）**：owner 重新定义内核 =「小会话 + 推理 + 工具链 → 修剪并产出有效提示词」，落位形态 ③：新增 `src/kernel/refinePrompt()` 门面（不新增逻辑，五步全是既有实现）；**删除旧 `EngineKernel`**（空转）+ `createEngine` + `createD20AdjudicatorPlugin` 装配层 + `IPlugin` 孤儿类型；`AGENTS.md §2.3` 改为「部件职责与替换形态」（IPlugin/Port 两形态 + 禁第二套并行路径 + 删除前取证）。**测试 170 → 162**（删旧内核 8 例，预期下降非回归）。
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
| **扩展入口** | `src/bridge/extension-entry.ts` + `extension-entry.spec.ts`（4 例） | 加载即自启动（幂等去重）、设置面板挂载（best-effort）、难度控件接线 |
| **双产物构建** | `vite.extension.config.ts`、`scripts/copy-extension-entry.mjs`、`package.json` scripts | `build` 一次产出 dist（CDN）+ 根 index.js（扩展）；暂存 `dist-extension/` 已忽略 |
| **酒馆助手薄层（主依赖）** | `src/bridge/tavern.ts` + `tavern.spec.ts`（3 例） | `getTavernHelper` / `requireTavernHelper`（缺失即拦）/ `TAVERN_EVENTS`；删除了原生 host.ts 探测与降级 |
| **楼层内嵌面板（真内嵌）** | `src/bridge/main.ts`（anchorPanelToFloor） | `retrieveDisplayedMessage(message_id)` 挂真实楼层，顶部标「已挂楼层 #n」；拿不到降级 body（UI 显示） |
| **真注入** | `src/bridge/main.ts`（injectFragment） | `TavernHelper.injectPrompts([{id, position:'in_chat', role:'system', content}])` 真递裁决给模型；浮层状态点（绿=注入成功/红=未注入/灰=未清洗）+ 注入行 |
| **生成前拦截（核心）** | `src/bridge/interceptor.ts` + `interceptor.spec.ts`（6 例） | 包装 `TavernHelper.generateRaw`，从 `options.user_input` 取原输入，清洗后写回；无输入透传；失败放行；可卸载 |
| **独立清洗会话** | `src/bridge/cleanse-session.ts` + spec（12 例）、`src/prompts/cleanse.ts` | `generateRaw`（静默、无历史、短 JSON）→ 容错提取 → Zod → **rollD20** → 写回文本；15s 超时；失败抛错由调用方放行 |
| **清洗判定契约** | `src/pipeline/types.ts` | `CleansedJudgment`（targetDC/difficulty/advantageState/forcedOutcome/expressionType/actionDescription/cleansedText）+ `CleansedJudgmentFromLlmSchema`；Trace 增 `judgment` |
| **浮窗可拖可关** | `src/visuals/drag.ts`、`overlay.ts`、`settings-window.ts` | 标题栏拖拽移动 + ✕ 关闭（悬浮窗与设置窗均支持） |
| **事件拦截（挂载点修正）** | `src/bridge/interceptor.ts` + spec（17 例） | **ADR-020：eventSource.on 注册**（豁免限收事件）；`chat_completion_prompt_ready` 首选改写 / `generate_after_data` 备选 / `message_sent` 仅记录 / `GENERATION_AFTER_COMMANDS` 观测；监听器 return promise（时序乙）；消息数组原地改最后一条用户消息；dryRun 不改；幂等（handledRaws）；**监听器始终 resolve（15s 硬超时兜底）**；探针记录哪些事件真触发 |
| **楼层式对照层** | `src/visuals/floor-entry.ts` | 聊天流插入「像楼层的条目」：默认显示原话，下拉展开润色后提示词 + 判定字段 + 掷骰结果 + 诊断；挂楼层 → 聊天区 → body 三级 |
| **肉眼自检面板** | `src/visuals/overlay.ts` + `src/bridge/main.ts` | 浮窗显示：状态机（待清洗/已触发/已改写/失败）、事件源 + 已挂事件、generateRaw 来源、每事件触发次数、最近一次 payload 摘要（docs/09 §5.3 精简版） |
| **全局事件注册（关键修复）** | `src/bridge/channel-eventsource.ts` + `interceptor.ts` | **ADR-020：eventSource.on 收发送事件**（主窗口唯一通道，豁免限此项）；事件名 TavernHelper.tavern_events / eventTypes；`eventMakeLast` 接线（preferLast）；不再用全局 eventOn（主窗口无） |
| **清洗子会话（已修正）** | `src/bridge/cleanse-session.ts` | **`TavernHelper.generateRaw` 真实存在**，清洗走它（此前误改全局函数已改回，Linger 裁定）；失败放行原输入 |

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
- **TavernHelper 主路径重构（已 push，待酒馆实测）**：owner 方向纠正后，删除原生 host.ts 探测/降级；面板经 `retrieveDisplayedMessage` 真挂楼层；注入经 `injectPrompts` 真递裁决；浮层状态点 + 注入行肉眼可见。
- **独立会话清洗（本次核心，已 push，待酒馆实测）**：详见 `docs/07-INVESTIGATION-INDEPENDENT-SESSION.md`。发送 → 独立会话（**`TavernHelper.generateRaw`** 静默，成员优先）清洗 → 结构化判定 Zod → **直接 rollD20** → 掷骰结果+清洗文本**写回 user_input** → 主模型生成。失败/超时（15s）一律放行原输入。
  - **待实测确认**：① 改写点二选一（generate_after_data / chat_completion_prompt_ready）在当前宿主是否真采用改写后的数组；② `ordered_prompts` 在当前助手版本是否被接受。

## 下一步计划
1. **owner 酒馆实测验收（最终定案 ADR-020：扩展安装 + eventSource 收事件 + 时序乙）**：按 README 以 ST 扩展通道安装，发一句话 → 浮层圆点变绿并显示「清洗: 已清洗并交给主模型 N 字 · 掷 X/DC Y · 成功/失败」→ 楼层式条目（原话 + 下拉看润色后提示词/判定/掷骰）→ AI 回复与裁决一致。若事件没收到/没改写/卡住，按自检区（事件源含「SillyTavern eventSource」、状态机、每事件计数、最近 payload）定位。
2. 里程碑 2：节奏控制器/叙事者、结构化状态改写（on_user_input / on_state_validate 钩子）、记忆 Wiki、事件/清洗链路收成插件（docs/09 §三.5）、docs/01/02 完整管线收口。

## M2 上下文记忆（测试分支 feat/context-memory，进行中，main 保持可验收）
- **配置层**：新增 `context.keepRounds`（数字 1–30，默认 5）+ `context.hideFarFloors`（开关，默认关），可调、可校验、可持久化；总数 23→25，可见 18→20（另 5 项 hidden 不变）。
- **总结注入**：`src/bridge/summary-injector.ts`（新）——输入 = 本轮用户原话 + 本轮 AI 回复（缺一段即跳过），经 `injectPrompts` 预设槽位（`storyteller-summary`）注入，与 PROMPT_READY 的 eventData.chat 原地改写是两条通道，天然不打架；永不抛错。
- **旧楼层隐藏（仅对模型）**：`src/bridge/context-trim.ts`（新）+ MESSAGE_SENT 同步回调；只藏 `message_id < anchorId - keepRounds + 1` 的旧楼层，**锚点本身永不隐藏**；`/hide id-id` 优先、失败回退 `setChatMessages is_hidden`；try/catch 包住、不进 await 链（时序乙/R2 不变）。
- 排序：总结注入若挂 PROMPT_READY，走 `injectPrompts` 通道；写回仍 `preferLast` 改 eventData.chat，两者无共享可写目标。
- `npm run check` 全绿；`npm run build` 双产物正常。



## M2 update 2026-12-06 (feat/context-memory, owner-approved)
- **fix 1/2 landed (a7dbd9c)**: probe non-empty guard + summary status line; hide untouched. check green at commit time.
- **T2 recall landed (pending commit below)**: retriever + RecallQuery/Hit + RefineParams.recallContext + cleanse prompt assembly + cleanse-session passthrough + memory.recall.* x4. hide/main/5-step/timing乙 untouched.
- **Verify**: `npm run check` 16 files / 211 tests green; `npm run build` dual bundle OK (dist 109.26kB, ext 109.29kB, root index.js regenerated).

## M2 rework 2026-12-06 (Reviewer不合格返工， branch feat/context-memory)
- **返工1**: main GENERATION_ENDED 接线 lastSummary（配对完整才总结，R2 不进 await 链）+ refreshOverlay 保状态重绘。
- **返工2**: 双轨召回 retrieveDualTrack（表格Top3-5 + Wiki Top2-3，超限先截低分 Wiki 保硬状态，owner 已定）。
- **返工3**: memory.recall.* x5 中文 label（30 项 / 25 可见）。
- **Verify**: `npm run check` 16 files / 215 tests green; `npm run build` dual OK (dist 110.27kB, root index.js regenerated).

## M2 rework-2 second round 2026-12-08 (feat/context-memory, owner-approved)
- **Summary session**: `runSummarySession` (model empty = concat, non-empty = one-shot compress via `generateRaw` + `custom_api`, 15s timeout, fail-open to concat). Prompts in `src/prompts/summary.ts`. `main.ts` handler gated by `summary.enabled`, passes `summary.model`.
- **Self-check record fix**: PROMPT_READY orchestrator branch now `record()`s the forward event so event counts/lastPayload work on that path.
- **Config/panel**: `summary.enabled`(default true) + `summary.model`(default '') schema/defaults/meta; totals 32 items / 27 visible; panel adds 3 fields (summary switch, summary model, embedding model passthrough).
- **Verify**: `npm run check` 16 files / 218 tests green; `npm run build` dual OK (dist 112.55kB, root index.js regenerated). hide/main untouched.

## M2 rework-3 vector selector 2026-12-08 (feat/context-memory, owner-approved enum)
- **Selector**: `embeddingModel` string -> enum ['', host-default, custom] (`.catch('')`, legacy fallback deterministic); new `customEmbeddingModel` text (custom-only passthrough). Defaults '' (behavior unchanged). Totals 33 / visible 28.
- **Panel**: `PanelField.kind` += `select` + options render; embeddingModel select + custom-name text; host-default hint states temp-fallback (no Data Bank claim).
- **Retriever**: `normalizeEmbeddingModel` / `effectiveCustomModel` helpers; all options deterministic for now; stable embedding list pending real-device inventory.
- **Verify**: `npm run check` 16 files / 223 tests green; `npm run build` dual OK + fresh bundle with branch. hide/main untouched.

## M2 rework-4 summary timing + labels 2026-12-08 (feat/context-memory, owner-approved + Reviewer 4 conditions)
- **Fix**: cachedUser补raw + 双触发(ENDED+assistant RECEIVED)+600/1500ms延迟重读 + 按轮去重(20封顶) + capturing取消防串轮; R2回退拼接保留, 非阻塞, 超时封顶.
- **Labels**: writeBack组装kind+preview (复用previewChars); 总结行写清来源用户楼+AI回复 + 预览; 只改字符串, 不动定位逻辑/五步链/时序乙. hide/main不动.
- **Verify**: `npm run check` 16 files / 229 tests green (+6); `npm run build` dual OK + fresh bundle with branch.

## M2 rework-5 AI zero fix 2026-12-09 (feat/context-memory, owner-approved + Reviewer 5 conditions)
- **Fix**: by-id direct read (unhidden then all on same msg) + -1 fallback; 700/800/1000 retries (2.5s cap); empty-ai skip with diag, no done/cache-clear, one supplement per round overwriting same slot; id-key dedup only.
- **Verify**: `npm run check` 16 files / 235 tests green (+6); `npm run build` dual OK (dist 118.02kB) + fresh bundle with branch. hide/main untouched.

## M2 三合一进展（2026-12-10）
- 已落盘（feat/context-memory bd16c2b）：向量端点/双写契约（421ab80），向量四项配置+面板、vector-client、memory-store（Dexie）、recall-service、dual-write 提示词+18 例单测（bd16c2b）。
- 质量门：`npm run check` 22 文件 / 261 用例绿；`npm run build` 双产物 ok（dist 119.39kB，根 index.js 119418B）。
- main 保持 0d86568 未动；hide/is_system、五步链、时序乙未动。
- 下一步：把 recall 与回合双写接进 main 运行时（非阻塞），双写结果回填自检区；隐藏语义待 ADR。

## 三合一实测修复（2026-12-10）
- 5e65fff：密钥打码 + 供应商预设下拉（自动填 URL/模型，可手改）。
- dae18a8：总结 both-required 门控（禁 0+N）+ 用户侧三级取数。
- f03cf59：总结并入同一组装链（去独立槽位）+ 先召回再定 DC + 楼层面板显示召回/总结/双写。
- 质量门：check 24 文件 / 272 用例绿；build 双产物 ok（含 dexie，index.js 235829B）。
- main 保持 0d86568；hide/is_system、五步链、时序乙未动。

## Reviewer 审计批次（2026-12-10）
- A 2a0685f：via 文案、供应商保留、提示、旧槽位清理、双向量入口文档。
- B eae0b99：5s 召回 embedding 超时 + 向量缓存 + vecs 表。
- C 3be4b43：真双写 + supersededRound 回滚 + 提示词消费。
- 复审返工 7d17f2a：Dexie 保留 v1 并新增 v2 迁移（round 索引 + vecs 表，旧记录 round=0 不参与回滚，fake-indexeddb 升级单测）；面板双写行双口径，库内总数从 store 真读。
- 复审返工 d18b161：`runSummarySession` 默认 `deliver='return'`，`'preset'` 仅显式兼容/测试用。
- 质量门：check 24 文件 / 281 用例绿；build 双产物 ok（index.js 242870B）。
- main 保持 0d86568；hide/is_system、五步链、时序乙未动。
- Reviewer 复审剩余：问题 2 等 owner 拍板。
