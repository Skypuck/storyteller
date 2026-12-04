# Storyteller — 关键架构决策记录（ADR）

> 本文件按 AGENTS.md 要求记录每次重要技术选型或规则取舍的「背景、决定、原因」，
> 防止后续 Agent 盲目推翻既定设计。新决策请追加编号条目。

---

## ADR-001：MVP 固定难度 standard + DC=12，但预留自然语言难度清洗插件接口

- **背景**：里程碑 1 目标是最小端到端闭环，不接入轻量 LLM 提取，需要跑通「打包 → 微内核 → D20 → 酒馆注入/状态栏」链路。
- **决定**：MVP 阶段由桥接层 `createFixedDifficultyExtractor`（实现 `DifficultyExtractor` 标准契约）固定返回 `standard + DC=12`，不进行任何自然语言解析；同时在 `src/plugins/d20-adjudicator/types.ts` 定义 `DifficultyExtractor` 接口与 `FALLBACK_DIFFICULTY_EXTRACTION` 兜底默认值，作为未来轻量 LLM 清洗插件的标准适配点。
- **原因**：先跑通管线、后接智能清洗，避免 MVP 被 LLM 提取的不可靠性拖累；固定值可让端到端行为完全确定，便于验收与测试。

## ADR-002：index.html 作为酒馆助手（JS-Slash-Runner）的 UI 加载入口

- **背景**：JS-Slash-Runner 以文件/页面形式加载单文件产物，需要明确的挂载入口。
- **决定**：保留项目根目录 `index.html`，以 `<script src="/dist/narrative-engine.js">` 方式加载单文件 IIFE 产物，并附使用说明注释。
- **原因**：给不熟悉前端工程的项目发起人一个可直接挂到酒馆助手的入口，降低验证门槛；产物仍可被纯 `<script>` 直接加载，两种方式兼容。

## ADR-003：类型/接口定义按模块拆分维护（kernel / plugins / bridge 各自契约分文件）

- **背景**：原规划把所有契约堆在一个 `src/kernel/types.ts`，会导致后续插件/桥接类型混杂、文档腐化。
- **决定**：契约文件按模块边界拆分——
  - `src/kernel/types.ts`：微内核底座 + 跨模块共享契约（难度等级、D20 数据、世界状态、快照、引擎上下文、插件生命周期）；
  - `src/plugins/d20-adjudicator/types.ts`：D20 裁决插件专属契约（`DifficultyExtractor`、`DifficultyExtraction`、兜底默认值）；
  - `src/bridge/types.ts`：适配层专属契约（`BridgeConfig`、`StatusBarState`、`StatusBarRenderer`）。
- **原因**：遵循「一切皆插件 + 适配层收口」的隔离红线，让每个模块的契约就近维护、边界清晰，未来新增插件只需新增对应 `types.ts` 而不污染内核。

## ADR-004：DiceRequest 扩展 expressionType 字段（确定性/非确定性表达）

- **背景**：规格书 02 模块 B 的掷骰输入契约为 `difficulty / targetDC / advantageState / forcedOutcome`；但三档难度矩阵的裁决规则（休闲/标准档确定性表达默认大成功、铁人档强制掷骰）依赖「表述是否确定」这一信息。
- **决定**：在 `DiceRequest` 中新增 `expressionType: 'deterministic' | 'uncertain'` 字段，由难度提取器填充（MVP 固定为 uncertain），掷骰器按三档规则读取。
- **原因**：把「表述类型」显式纳入契约，使三档规则的差异可在纯函数掷骰器内被确定性判定，无需在桥接层散落特判；未来 LLM 提取器直接产出该字段即可接入。

## ADR-005：钩子输出统一经 Zod 校验，非法输出回退默认值

- **背景**：外部 LLM 输出不可信、插件输出也可能非法（AGENTS.md「严禁偷懒」铁律）。
- **决定**：`EngineKernel.runHook` 对每个钩子结果用 `HOOK_RESULT_SCHEMAS` 做 Zod 校验，校验失败记入 `lastHookErrors` 并跳过该插件输出；无有效 `on_dice_roll` 输出时回退 `DEFAULT_DICE_RESULT`（失败、finalRoll=1、delta=0、critType=none）。
- **原因**：保证微内核在任何插件/外部输入下都不会持有未校验状态，管线可确定性降级。

## ADR-006：MVP 管线仅执行「快照 → 掷骰 → 提示词注入」三个钩子

- **背景**：任务书 03 限定 MVP 交付范围，`on_user_input / on_state_validate / on_pacing_check / on_storyteller_tick / on_assistant_output` 属后续里程碑。
- **决定**：`EngineKernel.runTurn` 在 MVP 阶段依次执行 `on_pre_turn_snapshot`（快照）、`on_dice_roll`（裁决）、`on_prompt_build`（注入）；其余钩子的契约与校验 Schema 已在 types.ts 定义但未接入管线。
- **原因**：先验证核心闭环，把提取/拦截/节奏/记忆留到里程碑 2 以后，避免 MVP 范围膨胀。

---

## ADR-007：清洗可视化 UI 采用「双面板 + 可插拔条目」架构

- **背景**：owner（无编程经验）需要直观看到「用户输入 → 引擎清洗 → 结构化结果 → 注入模型/界面」的全过程；且明确要求清洗功能与结果显示分离、后续可增设条目（如节奏锁、事件、状态项）。
- **决定**：
  - **独立浮层**（`src/visuals/overlay.ts`）：承载清洗进行中状态与难度设置入口，浮层 = 有序 `VisualEntry[]`，可插拔；
  - **楼层内嵌面板**（`src/visuals/result-panel.ts`）：承载清洗结果（原始输入常显 / 清洗后输入可展开 / D20 结果 / 注入片段），面板 = 有序 `VisualEntry[]`，可插拔；
  - **条目结构**（`src/visuals/types.ts` 的 `VisualEntry`）：`id / kind / label / value / collapsible / meta`，渲染器按 kind 分发，未知 kind 落入通用文本渲染（不崩）；
  - **难度设置入口**作为浮层的一个可插拔条目（`kind:'difficulty'`，三档下拉 + DC 输入），后续优劣势/强制成败等设置项可同样追加。
- **原因**：双面板满足「进行中状态浮层 + 结果内嵌」的直观分离；条目化让新增展示项只 push 一个条目、不改面板骨架，满足可拓展性要求。

## ADR-008：清洗会话对接既有契约，不新造清洗规则

- **背景**：owner 明确「只管 UI」——清洗逻辑（原输入 → 会话读取说明 → 初步处理 → 调用系统工具链 → 返回清洗结果）应按已有实现/预留接口对接，本任务聚焦可视化。
- **决定**：`src/pipeline/session.ts` 的 `CleansingSession` 把链路封装为可观察会话（`ICleansingSession`：`start / subscribe / getState`），内部全部对接既有契约——难度提取用 `DifficultyExtractor`（MVP 固定 standard+DC=12）、工具链用 `rollD20`、注入用 `buildD20InjectionFragment`；逐步把中间产物写入 `CleansingTrace`（Zod 校验）供 UI 展示。不新增任何清洗规则。
- **原因**：避免 UI 任务越界改清洗逻辑；会话与 UI 解耦（会话纯逻辑、UI 只管渲染），未来轻量 LLM 清洗器替换 `DifficultyExtractor` 实现即可，会话与 UI 无感知。

---

## ADR-009：酒馆扩展安装通道（manifest + 根自启动 bundle），CDN 路保留作备选

- **背景**：owner 用酒馆助手全局脚本粘贴 import CDN 链接测试，无任何脚本被安装的迹象，测试卡住。排查确认 `src/bridge/main.ts` 只导出启动函数、加载后不自启动，且仓库无 `manifest.json`，扩展安装器无法识别。
- **决定**：
  - 新增仓库根 `manifest.json`（ST 扩展规范：`display_name` / `loading_order: 200` / `requires` / `optional` / `js: "index.js"` / `css: "style.css"` / `author` / `version`（与 package.json 同步）/ `homePage` / `auto_update`），让「扩展 → 安装扩展程序 → 粘贴仓库地址」可识别安装；
  - 新增 `src/bridge/extension-entry.ts`（bridge 层，允许 DOM）：import 既有 `startStorytellerBridge`，经 `ensureBridgeStarted()` 幂等自启动（`window` 守卫 + `__storyteller_bridge_started` 去重，重复加载不重复挂载），并防御式挂载 `settings.html`（无模板 API 则跳过，浮层难度入口不受影响）；
  - 构建一次产出双 bundle：`dist/narrative-engine.js`（CDN/助手脚本路，不变）与根 `index.js`（扩展通道，经 `vite.extension.config.ts` → `dist-extension/` 暂存 → `scripts/copy-extension-entry.mjs` 跨平台复制，避免 outDir 直指仓库根的覆盖风险）；
  - `main.ts` 仅做桥接层内小改：新增 `STORYTELLER_VERSION` / `ensureBridgeStarted` / `getStorytellerRuntime`，难度设置改为活对象引用（`liveConfig` + `sessionOptions` 按引用读取，浮层/设置面板修改后下次清洗真正生效——顺带修复 1.5 难度入口改完不生效的 latent bug）；kernel / plugins / pipeline / visuals 零改动。
- **原因**：扩展通道是 ST 原生安装路径（安装器 clone 仓库即读 manifest），加载即运行，owner 无需手写调用代码；CDN 路保留作备选，两条路共用同一套 bridge 逻辑，不分叉。

---

## ADR-010：UI 挂载修复（自建 DOM + 宿主就绪探测 + 原生事件优先 + 独立设置浮窗）

- **背景**：清洗可视化 UI 在酒馆中完全不显示（调查见 `docs/04-INVESTIGATION-UI-MOUNT.md`）。根因：① 渲染容器只存在于从不被加载的 `index.html`，酒馆里恒为 null 而静默跳过；② 事件只认未经证实的 `TavernHelper.eventOn('message_sent')`；③ `kernel.runTurn` 全仓零调用，注入未接线；④ 设置区挂载用了错误 API 来源且从未 append。
- **决定**：
  - `src/visuals/containers.ts` 新增 `ensureContainer()`（有则复用、无则创建并 append 到 body），渲染器统一走它 —— 学 shujuku「自己建 DOM 挂到主窗口」；
  - `src/bridge/host.ts` 新增宿主探测（`probeHostCapabilities` / `waitForHostReady`，ST 核心轮询 + TavernHelper 宽限 + 超时降级）与 `readLastUserMessage`，事件挂载改原生 `eventSource`/`eventTypes` 优先（运行时枚举 + 优先级试挂 + 打日志），TavernHelper 只作备选；
  - `hookSendMessage` 接回 `kernel.runTurn`（快照→掷骰→注入片段），片段经 `deliverPromptFragment` 落盘 extensionSettings + 日志 + 面板 + 运行时句柄（全自动注入请求体待实测确认后二期收口，不静默）；
  - 难度设置持久化进 `extensionSettings` + `saveSettingsDebounced`（启动载入），设置区挂载改官方写法（`getContext()` 取模板函数 → append `#extensions_settings2`，双参/单参级联）；
  - owner 补充要求落实：独立设置浮窗（`src/visuals/settings-window.ts`，标题栏/难度下拉/DC 输入/状态行/关闭，浮层 ⚙ 打开），设置区挂载保留作兜底 —— 与既有浮层方向一致，无冲突。
- **原因**：挂载与事件必须走酒馆原生机制（shujuku 与官方文档双重印证），TavernHelper 只作增强；所有「是否执行/容器是否存在/事件是否挂上」全部变成酒馆控制台可见日志，未验证项不再靠假设。

---

## ADR-012：主依赖 = 酒馆助手（JS-Slash-Runner / TavernHelper），撤销原生兼容（owner 方向纠正）

- **背景**：owner 原话「我们的主要依赖中间层是酒馆助手。不要认为需要尊重兼容原生酒馆。他钻牛角尖了。」此前 ADR-010 为兼容原生酒馆设计了 `host.ts` 探测/宽限/降级与原生事件优先——owner 明确不需要这种兼容。
- **决定**：
  - **前提写进文档**：Storyteller 必须依赖酒馆助手（JS-Slash-Runner / TavernHelper）运行，用户必须安装；不做原生酒馆兼容、不设降级分支。
  - 删除 `src/bridge/host.ts` 与 `host.spec.ts`（原生 getContext 探测/轮询/宽限/降级、原生 eventSource 优先试挂）。
  - 新增 `src/bridge/tavern.ts`（薄层）：`getTavernHelper()` / `requireTavernHelper()`（缺失即拦，抛可读错误提示装助手）/ `TAVERN_EVENTS` 常量（`USER_MESSAGE_RENDERED` / `MESSAGE_SENT` / `GENERATION_AFTER_COMMANDS`）。
  - **楼层内嵌面板**：`anchorPanelToFloor` 经 `TavernHelper.retrieveDisplayedMessage(message_id)` 把面板 append 进真实楼层，顶部标「已挂楼层 #n」；拿不到仅降级 body 且 UI 显示（不再做 #chat 选择器原生绕路）。
  - **真注入**：`TavernHelper.injectPrompts([{id:'storyteller-d20-inject', position:'in_chat', depth:0, role:'system', content}], {once:false})` 真递裁决给模型（同名 id 覆盖避免多轮堆积）；弃用原生 setExtensionPrompt。
  - **事件**：`th.eventOn(TAVERN_EVENTS.USER_MESSAGE_RENDERED, message_id => …)` 主路径（楼层渲染完成天然给楼层号），备选 `MESSAGE_SENT`（仍走助手）。
  - **肉眼信号**：浮层状态点（绿=注入成功 / 红=未注入 / 灰=未清洗）+ 注入行 `注入: 已注入 N 字 · 掷 X/DC Y · 成功/失败`，注入失败显示「未生效」，不依赖控制台。
- **原因**：遵守 owner 方向，简化架构、去掉为兼容付出的复杂度；助手是既定中间层，所有交互直接走其 API，调试事实直接可见。

---

## ADR-013：清洗改为「生成前拦截 + 独立会话」，输出结构化判定直接进掷骰器

- **背景**：owner 实测「点发送直接进入模型回合，没有任何清洗发生」，浮层圆点恒灰。调查（`docs/07-INVESTIGATION-INDEPENDENT-SESSION.md`）确认三个根因：① 事件挂在 `USER_MESSAGE_RENDERED`（渲染后才触发，主模型已带原输入跑）；② `CleansingSession` 是本地模拟，零 LLM；③ `injectPrompts` 从不改写用户输入。owner 架构要求：清洗必须由「一个独立会话」在发送后、主模型生成前完成，速度优先；且（拍板 ②）清洗输出必须能**直接喂 D20 掷骰器**。
- **决定**：
  - **拦截点**：`installGenerateInterceptor` 包装 `TavernHelper.generateRaw`（对标龙血玄黄 plot-orchestrator），从 `options.user_input`/`prompt` 取原输入，处理完**写回**再调原函数；无 `user_input`（内部静默生成）直接透传（防递归）；可卸载（pagehide 时恢复）。
  - **独立清洗会话**：`runCleansingSession` 调 `TavernHelper.generateRaw({ should_silence: true, max_chat_history: 0, ordered_prompts: [清洗系统说明, 原始输入] })`——静默、无历史、输出短 JSON，速度优先；默认用当前主连接，可传 `custom_api` 轻量模型。
  - **输出契约（owner 拍板 ②）**：`CleansedJudgment` = `{ targetDC, difficulty, advantageState, forcedOutcome, expressionType, actionDescription, cleansedText }`，Zod 严格校验；LLM 只产出不含 `difficulty` 的部分（`CleansedJudgmentFromLlmSchema`），`difficulty` 由全局设置注入，保证 UI 难度设置生效。
  - **直接掷骰**：清洗完立即 `rollD20`，把 `DiceResult` 与清洗文本一并由 `composeCleansedUserInput` 组装成写回文本（含「已完成的裁定（必须遵守）」）。
  - **失败即放行**：非 JSON / Zod 不通过 / 8s 超时 / 无 `generateRaw`（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人） → 抛错，拦截器放行**原输入**，绝不阻塞主模型（浮层圆点变红提示「已直通原输入」）。
  - **所有消息都拦**（owner 拍板 ③），只拦非确定性的优化留后续。
  - **UI**：浮层状态点语义改为清洗状态（绿=已清洗并交给主模型 / 红=失败已直通 / 灰=待清洗）；浮层与设置窗均可拖动（标题栏）+ 关闭（✕）。
- **原因**：不拦截就没有清洗；不改写 `user_input` 主模型就用不到清洗结果；不做结构化判定就无法「清洗结果直接进掷骰器」。三件事必须同时成立。

---

## ADR-014：挂载点修正 —— 事件拦截替代 generateRaw 钩子（实测驱动）

- **背景**：ADR-013 用包装 `TavernHelper.generateRaw` 拦截，owner 实测圆点恒灰 → 拦截器从未被调用。调查（docs/07 §九）证实：酒馆正常聊天发送**不走 generateRaw**（那是自定义/静默生成接口），而是主生成流程。
- **决定**：
  - 拦截改挂**酒馆助手 tavern_events**（符合 AGENTS.md §2.5 主依赖铁律）：`chat_completion_prompt_ready`（`event_data.chat: SendingMessage[]`，可改）+ `generate_after_data`（`generate_data.prompt: SendingMessage[]`，可改）+ `generate_after_combine_prompts`（`result.prompt: string`，观测兜底）+ `GENERATION_AFTER_COMMANDS`（观测）；
  - 在消息数组里找**最后一条用户消息**，清洗后**原地改写其 content**（对象引用，宿主侧即生效）；dryRun 不改（避免污染试算）；`【已完成的裁定…】` 标记防二次清洗（幂等）；
  - **探针**：记录每个事件是否真触发、最近命中事件（诊断写进 UI 楼层条目的「诊断」行，owner 不看控制台）；
  - **失败一律放行原输入**（超时/非 JSON/Zod 不过）。
  - **楼层式对照 UI**（owner 要求，参考狐忆）：聊天流插入一条像楼层的条目，默认显示**原话**，下拉展开**润色后提示词** + 判定字段 + 掷骰结果 + 诊断；挂载 楼层 → 聊天区 → body 三级。
- **原因**：挂点必须是主发送真的经过的路径；事件数组改写是酒馆助手给的、能真正影响主模型生成的最直接机制；探针把「哪个事件真触发」变成事实而非猜测。

---

## ADR-015：事件注册必须用父窗口/window 的全局 eventOn（不在 TavernHelper 对象上）

- **背景**：ADR-014 改挂 tavern_events 事件后，owner 两次实测仍全灰、自检区无事件触发。证据（docs/07 §十）：官方 `@types/function/index.d.ts` 的 `TavernHelper` 接口**没有 eventOn**；`@types/iframe/event.d.ts` 里 `eventOn` 是**全局函数声明**；狐神抚预设内嵌脚本的写法是 `getFn = (e) => D?.[e] || window?.[e]`，其中 `D = window.parent !== window ? window.parent : window`，然后 `const eventOn = (...e) => getFn("eventOn")?.(...e)`。
- **决定**：
  - 新增 `src/bridge/events.ts`：`getGlobalFn(name)` 按 **父窗口 → window → globalThis** 逐级取（狐神抚同款），提供 `getTavernEvents()` / `registerEvent(name, cb)` / `probeEventApi()`。
  - 从 `TavernHelperLike` 接口删除 `eventOn`（本就不存在，留着会误导）。
  - 拦截挂点按 owner「点发送那一刻」要求：**`message_sent` 为最前端**，`chat_completion_prompt_ready` / `generate_after_data` 负责原地改写消息数组，`GENERATION_AFTER_COMMANDS` 仅观测。
  - 自检区新增**事件注册结果**（成功列出事件名 / 失败提示），刷新即区分「注册失败」与「注册成功但不触发」。
  - 不采用龙血玄黄的 `SillyTavern.getContext().eventSource.on`（原生酒馆，违 AGENTS.md §2.5）。
- **原因**：事件注册位置弄错，后面所有链路（探针、清洗、改写、UI）都无从谈起；先用镜像实证把注册打通，才能让自检从「全灰」变为可区分。

---

## ADR-016：放弃官方事件定义路线，优先用酒馆助手现成可用的 API（全局函数）

- **背景**：owner 指示「不要优先尊重官方事件定义。优先使用能够直接用的酒馆助手的 API」。上一轮虽把事件改成全局 eventOn 注册，但清洗子会话仍走 `TavernHelper.generateRaw`（同样不在 TavernHelper 上），且官方事件定义思路易再绕。
- **决定**（证据见 docs/07 §十一，狐神抚预设内嵌脚本实证）：
  - **事件监听**：`registerEvent`（全局 `eventOn`，父窗口 → window → globalThis 逐级取），挂 `message_sent`（点发送最前端）→ `chat_completion_prompt_ready` / `generate_after_data`（改消息数组）→ `GENERATION_AFTER_COMMANDS`（观测）。
  - **清洗子会话**：`getGlobalFn("generateRaw")`（狐神抚 `ssGenerateRaw` → `getFn("generateRaw")` 同款），静默 + 无历史 + ordered_prompts；失败/超时抛错由调用方放行原输入。
  - **读消息**：`getChatMessages(-1)` / `getLastMessageId`（TavernHelper，MESSAGE_SENT 时拿刚发文本）。
  - 不采用龙血玄黄的 `SillyTavern.getContext().eventSource.on`（原生酒馆，违 §2.5）。
- **原因**：狐神抚是「在真实酒馆里跑通」的同类实现，它的取法（全局 eventOn + 全局 generateRaw + getChatMessages）就是「能直接用的助手 API」；照它走最不容易错。

---

## ADR-017：事件职责分工 + 清洗子会话 generateRaw 取值（Linger 裁定，2026-12-05）

- **背景**：ADR-015/016 基于 docs/07 §十/§十一 误把 `eventOn`/`generateRaw` 当成「父窗口/window 全局函数」。Investigator 取证（docs/08）纠正：`eventOn` **只在助手脚本 iframe 里存在**（`src/iframe/predefine.js` 注入），扩展主窗口无全局 `eventOn`；`generateRaw` 则是 **TavernHelper 真实成员**（`@types/function/index.d.ts` `readonly generateRaw: typeof generateRaw`），主窗口无全局 `generateRaw`。
- **决定**：
  - 清洗子会话走 **`TavernHelper.generateRaw`**（对象成员，两种形态都有）；`resolveGenerateRaw` 取值顺序「**先对象成员 → 再全局回落**」，来源写进自检区显示。
  - 事件职责：`message_sent` **仅记录发送意图**（提示词未组装、时序不可靠；`getChatMessages(-1)` 可能拿到上一条）；改写点 = `generate_after_data` / `chat_completion_prompt_ready` **二选一**（候选优先 `generate_after_data`）；`GENERATION_AFTER_COMMANDS` 仅观测。
  - 事件注册通道 A/B（助手脚本 iframe eventOn vs 扩展 `getContext().eventSource`）**等 owner 拍板**，拍板前不实现、不接线。
  - 自检区精简（docs/09 §5.3）：删恒 true「助手：有/无」；探针日志不进 UI；「事件注册」并入事件源行。
- **原因**：facts 以 docs/08 取证为准（勿凭推断）；事件职责让改写点选在宿主真正组装好消息数组的时刻；generateRaw 用成员优先保证两种形态都可用。


## ADR-018：eventSource 豁免 —— ST 扩展通道下用 SillyTavern 原生 eventSource 收发送事件（owner 拍板，2026-12-05）

> **⚠️ 已作废（2026-12-05 被 ADR-019 取代）**：owner 最终拍板改为方案 A（助手脚本形态），不再需要 eventSource 豁免。本条仅留档备查，不作为现行决策。

- **背景**：ADR-015/016/017 曾试图「只用酒馆助手 API 收发送事件」，但 Investigator 取证（docs/08）确认：扩展通道（ST 扩展安装，主窗口）下助手**没有**提供发送前拦截 API——`TavernHelper` 无 `eventOn`，全局 `eventOn` 只在助手脚本 iframe 里存在（`src/iframe/predefine.js` 注入），`generate`/`generateRaw`/`injectPrompts` 都不覆盖主聊天发送。唯一能收到发送事件的路是 `SillyTavern.getContext().eventSource`（原生酒馆事件源，龙血玄黄插件模式同款）。
- **决定**（owner 拍板「乙 + 通道 B」原文）：
  - **保留 ST 扩展安装通道（方式 B）**，不改为助手脚本形态。
  - **事件通道 = `SillyTavern.getContext().eventSource.on(...)`**（主窗口唯一能收事件的通道）。
  - 本条作为 AGENTS.md §2.5「不读、不尊重、不兼容原生酒馆实现」的**明示豁免**：**仅「收发送事件」这一项允许用原生 eventSource**，其余（楼层变量、注入、静默生文、UI 等）一律仍走酒馆助手 API。
  - 挂载点：`GENERATE_AFTER_DATA`（改 `generate_data.prompt` 消息数组）或 `CHAT_COMPLETION_PROMPT_READY`（改 `eventData.chat`，**首选**——宿主 emit 后直接采用 `eventData.chat`，并带 `throwIfAborted` 兜底）；`MESSAGE_SENT` 仅记录发送意图；`GENERATION_AFTER_COMMANDS` 仅观测。
  - 时序方案「乙」：在生成前事件里 **await 清洗**（监听器必须 `return` promise，让 emit 的 await 真正等到改写完成；当轮必生效，用户等几秒）；**保留 8s 硬超时**，超时/失败放行原输入。（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人）
- **原因**：owner 拍板；这是扩展形态下唯一可行路径（证据见 docs/08 结论 + 事件时间窗章节）。此豁免必须写进 ADR，避免后续 Agent 误当「兼容原生」扩大化。

## ADR-019：通道选型 = 酒馆助手脚本形态（方案 A）+ 时序乙（owner 拍板，2026-12-05）

> **⚠️ 已作废（2026-12-05 被 ADR-020 取代）**：owner 最终澄清「扩展安装 + 助手效果两者都要」，方案 A（纯助手脚本形态）作废。本条仅留档备查。

- **背景**：owner 先拍「通道 B（扩展 + eventSource 豁免）」，随即**最终拍板改为方案 A**（原话转达：「通道 = 酒馆助手脚本（方案 A）：改成助手脚本形态，运行在助手创建的 iframe 环境里，用 iframe 全局 eventOn / tavern_events / generateRaw（狐神抚同款路径）。完全符合 AGENTS.md 主依赖酒馆助手铁律，不需要原生 eventSource 豁免」）。ADR-018 作废。
- **决定**（以本条为准，取代 ADR-018）：
  - **安装形态改为「酒馆助手全局脚本」**（README 方式 B：`import 'https://.../narrative-engine.js'`），不再走 ST 扩展 manifest 通道。运行环境 = 助手创建的隐藏 iframe。
  - **事件通道 = iframe 全局 `eventOn`**（`tavern_events.MESSAGE_SENT` 等；狐神抚同款 `getFn` 写法）。**不需要、不使用** `SillyTavern.getContext().eventSource` —— 无 §2.5 冲突、无豁免。
  - **挂载点**：`CHAT_COMPLETION_PROMPT_READY`（改 `eventData.chat`，首选）/ `GENERATE_AFTER_DATA`（改 `generate_data.prompt`，备选）；`MESSAGE_SENT` 仅记录发送意图；`GENERATION_AFTER_COMMANDS` 仅观测。
  - **时序乙**：生成前事件里 **await 清洗**，监听器 return promise；8s 硬超时，超时/失败放行原输入。（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人）
  - **清洗子会话**：`TavernHelper.generateRaw`（iframe 里对象成员与全局都有；先对象成员 → 再全局回落，来源写自检）。
  - **UI 挂载**：脚本 iframe 隐藏（`v-show="false"`），所有 DOM 走 `parent.document`（狐神抚 `D = window.parent; R = D.document` 同款）。
- **原因**：owner 最终拍板；方案 A 完全符合 AGENTS.md §2.5「只走助手、不碰原生」，无需豁免；狐神抚为同形态活样板。

## ADR-020：最终定案 = ST 扩展安装通道 + 酒馆助手实现效果（owner 最终澄清，2026-12-05，取代 ADR-019）

- **背景**：owner 先后拍过「通道 B（扩展+eventSource 豁免）」→「方案 A（助手脚本形态）」，最终澄清（原话）：「我要的是一个能够通过酒馆插件系统安装，但是通过酒馆助手实现效果的。现在又回去一开始的设计了。」即 A/B 是伪二选一，最终形态 = **ST 扩展安装通道 + 酒馆助手实现效果，两者都要**。ADR-018/019 均作废。
- **决定**（以本条为准）：
  - **安装 = ST 扩展**（manifest.json + 根 index.js 保留，「扩展 → 安装扩展程序 → 粘贴仓库地址」可识别）。
  - **运行 = 酒馆主窗口**。主窗口**有** `window.TavernHelper`（`src/function/index.ts` `initTavernHelperObject()` 在主窗口 `globalThis.TavernHelper = getTavernHelper()`），**无**全局 `eventOn`/`tavern_events`（仅 iframe predefine 注入，已 grep 实证）。
  - **事件 = `SillyTavern.getContext().eventSource.on(...)`**（龙血玄黄插件模式同款，L624 MESSAGE_SENT / L942 GENERATION_AFTER_COMMANDS）。事件名用 `window.TavernHelper.tavern_events` 或 `getContext().eventTypes`。**这是唯一需要原生 eventSource 的部分——ADRG §2.5 明示豁免（限「收发送事件」一项）**。
  - **效果层全走助手**：清洗子会话 `window.TavernHelper.generateRaw`；注入 `injectPrompts`；读/写消息 `getChatMessages`/`setChatMessages`；UI 主窗口 DOM 直接操作。
  - **挂载点**：`CHAT_COMPLETION_PROMPT_READY`（首选，宿主 emit 后直接采用 eventData.chat）/ `GENERATE_AFTER_DATA`（备选，改 generate_data.prompt）；`MESSAGE_SENT` 仅记录；`GENERATION_AFTER_COMMANDS` 仅观测。
  - **时序乙**：生成前事件 await 清洗，监听器 return promise；8s 硬超时，超时/失败放行原输入。（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人）
  - 自检精简约 6 行；check 全绿 + build + push；文档同步；owner 傻瓜版验证步骤。
- **原因**：owner 最终澄清；与龙血玄黄模式一致（插件形态安装、大量能力通过助手/脚本机制提供）；唯一同时满足「扩展安装 + 助手效果」的路径。

---

## ADR-021：内核重新定义 + 落位形态③（kernel 门面）+ 删旧 EngineKernel（owner 拍板，2026-12-05）

- **背景**：审计发现旧 `EngineKernel`（快照/回滚/钩子调度）**完全空转** —— `main.ts` 曾 `void createEngine(config)` 丢弃实例，`runTurn` 全仓零调用，主链直接走 `cleanse-session` 的 `rollD20`。owner 裁定「旧内核完全无用可不考虑接回」，并给出新定义：「**内核的意义在于实现小会话通过一定的推理和工具链调用修剪并回复有效的提示词**」。
- **决定**：
  - **内核 = 现有清洗链**：`src/kernel/refinePrompt(rawInput, params, deps) => Promise<RefinedPrompt>`，串「推理（清洗提示词）→ 小会话（注入 generateRaw）→ 修剪（parseJudgment + Zod）→ 工具链（rollD20）→ 产出有效提示词（composeCleansedUserInput）」。**不新增逻辑**（五步全是既有实现，原先被拆成 cleanse/adjudicate/writeBack 三个注入点在编排器里串）。
  - **落位形态 ③**：不搬目录、不接回旧内核；新增 `src/kernel/{refine-prompt,generate-capable,index}.ts` 作门面。**纯净性靠注入**：`KernelDeps.generateRaw` 是最小能力接口，bridge 侧 `th` 结构化满足（Linger 裁定方案 A；不用 type-only import，保证可 grep 验证）。
  - **删除旧内核**：`EngineKernel.ts` + spec（8 例）、`createEngine`、`createD20AdjudicatorPlugin` 装配层；**测试 170 → 162**（预期下降，非回归）。
  - **删除 IPlugin 孤儿类型**：`IPlugin`/`PluginMeta`/`PluginMetaSchema`/`HookFn`/`HookName`/`HOOK_RESULT_SCHEMAS` + 只服务钩子的 Schema（`UserInputExtraction`/`PacingCheckResult`/`StoryEvent`/`WorldState`/`EngineContext`/`SnapshotEntry`/`TurnInput`/`TurnResult`）。**保留** `DiceRequest`/`DiceResult`/`DifficultyLevel` 等在用契约。
  - **`AGENTS.md §2.3` 改写**：「一切皆插件」→「部件职责与替换形态」（3.1 边界清晰可替换 / 3.2 `IPlugin` 或 `Port` 两形态按是否需要内核调度分流 / 3.3 内核定义 + 3.3a 插件为预留形态、当前无调度器、不得声称支持注册 / 3.3b D20 归内核工具链 / 3.4 外壳 / 3.5 禁第二套并行路径 / 3.5a 删除前 grep + Reviewer 复核）。
  - **编排（orchestrator）与 UI 是壳**：零推理、零修剪、零产提示词（`OrchestratorDeps` 五项全注入可证）。
- **原因**：让「内核」从文档概念变成代码里真实存在的一个函数，消除「文档说一套、代码另一套」的漂移根因；同时保留纯净性可机械验证（kernel 不 import bridge / DOM / 酒馆 API）。
