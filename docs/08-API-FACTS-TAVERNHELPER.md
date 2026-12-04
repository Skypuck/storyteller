# 技术取证：JS-Slash-Runner（酒馆助手）可用 API 与「发送前拦截」真实挂载点

> 作者：Storyteller Investigator ｜ 日期：2026-12-05（据源码仓库 HEAD 326fb95b5dad16594e8f39bdafe325ee59fbb64f，2026-12-03 发布）
> 性质：取证结论（一手材料：助手源码 + 官方类型 + 龙血玄黄源码 + 狐神抚预设内嵌脚本），供 Storyteller Dev 实现时遵循。
> 关联：docs/07（此前调查，部分结论在此修正）、docs/09-ARCHITECTURE-AUDIT.md（架构审计）。

---

## 问题

Storyteller（酒馆扩展）在酒馆里「用户点发送 → 生成前」拦截不到任何事件：先后挂了 `chat_completion_prompt_ready` / `generate_after_data`（小写）和 `GENERATION_AFTER_COMMANDS`（大写），一次都没触发；自检区事件触发次数 0、状态一直「待清洗」，owner 实测「点发送后直接进入主模型回合」。

### 核心现象（跨版本稳定复现，2026-12-05 owner 最新实测原文）

- 「我的检查是没有任何数字涨。状态一直是待清洗。事件触发次数是没有收到事件。也没有事件收到。」
- 「仍然是直接进入了主会话的模型回合。」

即：**发送后拦截依然完全没生效**——事件触发次数 0、状态停在「待清洗」、消息直接进主模型回合。此现象跨多个版本稳定复现，是本次取证必须解释的第一事实。

要回答：
1. JS-Slash-Runner 实际可用的 API 清单（`window.TavernHelper` 或其它全局上真实存在哪些成员），特别是发送前/生成前可介入的接口；
2. 事件名的准确写法与触发时机；
3. 参考项目（龙血玄黄、狐神抚）实际怎么注册发送拦截；
4. 「发送 → 拦截 → 独立会话清洗 → 掷骰 → 改写后交给主模型生成」唯一/最可行的挂载点。

---

## 结论（先给答案）
**事件一个都收不到的直接根因（已实证）：Storyteller 的扩展包（manifest.json 通道）运行在酒馆主窗口里，而酒馆助手提供的 `eventOn` 全局函数只在「助手创建的脚本 iframe」里存在。主窗口没有 `window.eventOn` 这个全局，`getGlobalFn('eventOn')` 返回 undefined → `registerEvent` 一律返回 null → 四个事件全部注册失败 → 当然 0 触发。**

证据链（每一条都有文件+行号）：
- 助手把 `eventOn` 挂成 iframe 全局：`src/iframe/predefine.js` 第 9-13 行 `result = result.merge(...Object.entries(window.parent.TavernHelper._bind).map(([key,value]) => ({[key.replace('_','')]: value.bind(window)})))` —— **只发生在脚本 iframe 里**，主窗口没有这一步；
- `@types/iframe/event.d.ts` 的 `declare function eventOn(...)` 属于 **iframe 类型声明**（`@types/iframe/` 目录），不是主窗口全局；
- `@types/function/index.d.ts` 的 `interface Window { TavernHelper: {...} }` **没有 eventOn 成员**（TavernHelper 对象上确实没有 eventOn）；
- Storyteller 的 `src/bridge/extension-entry.ts` 走的是 **ST 扩展安装通道**（manifest.json → 根 index.js），按 README 方式 A 安装时运行在**主窗口**——此时 `getGlobalFn('eventOn')` 只能得到 undefined；
- 狐神抚预设内嵌脚本能收到 `message_sent`，是因为它**是酒馆助手的「脚本」**，被助手装进 iframe（`src/panel/script/iframe.ts` 的 `createSrcContent` 明确把 `predefine.js` 塞进每个脚本 iframe），所以它的 `eventOn` 存在。**Storyteller 的扩展包不是助手脚本，没有这个 iframe 环境。**

**其次（第二层根因）：就算把事件挂上了，`message_sent` 这类「发送事件」在事件源里是 `SillyTavern.eventSource` 发的，助手的 `eventOn` 只是包了一层 `eventSource.on`。扩展模式想收酒馆事件，正确入口是 `SillyTavern.getContext().eventSource`（龙血玄黄、狐神抚都是这么收的），不是虚构的全局 eventOn。**

**唯一/最可行挂载点结论（最终定案，owner 2026-12-05 第三次澄清：ST 扩展安装 + 酒馆助手实现效果，两者都要）**：

| 方案 | 可行性 | 依据 |
|---|---|---|
| **最终定案：ST 扩展安装通道 + 主窗口运行，事件经 `SillyTavern.getContext().eventSource`（豁免），效果层全走 `window.TavernHelper`** | ✅ 与龙血玄黄插件模式完全一致：插件形态安装、大量能力通过助手/脚本机制提供。**这是唯一同时满足「扩展安装 + 助手效果」的路径** | 龙血玄黄 `entry-extension.ts`（插件模式）+ `init.ts`（eventSource.on）；本取证 §一/§二 |
| ~~方案 A（助手脚本形态）~~ | ❌ **作废**（owner 澄清：「我要的是能通过酒馆插件系统安装…又回到一开始的设计了」） | ADR-019 作废，见 ADR-020 |
| ~~方案 B（扩展 + eventSource 豁免）~~ | ❌ 作废（owner 澄清 A/B 是伪二选一） | ADR-018 作废 |
| 包 `TavernHelper.generate`（不是 generateRaw）改写 options | ⚠️ 只拦「卡片/第三方主动调助手生成」，不拦用户点发送 | docs/07 §九实测 |

**最终定案正确实现路径（主窗口，复核结论）**：
1. **运行环境 = ST 扩展主窗口**（manifest.json + 根 index.js 保留，ST 扩展安装器识别）。主窗口**有** `window.TavernHelper` 对象（含 `tavern_events` 常量、`generateRaw`、`injectPrompts`、`getChatMessages` 等——助手 `src/function/index.ts` `initTavernHelperObject()` 在主窗口 `globalThis.TavernHelper = getTavernHelper()`）；主窗口**没有**全局 `eventOn` / `tavern_events`（那是 iframe predefine 注入的，主窗口无赋值——已 grep 实证）。
2. **事件注册**：`SillyTavern.getContext().eventSource.on(...)`（龙血玄黄插件模式实证 L624/L942）。事件名用 `window.TavernHelper.tavern_events`（主窗口 TavernHelper 上有此常量！）或 `SillyTavern.getContext().eventTypes`。**这是唯一需要原生 eventSource 的部分（ADR-020 明示豁免）**。
3. **清洗子会话**：`window.TavernHelper.generateRaw`（对象成员，主窗口直接可用）。
4. **注入/读消息/其他效果层**：`window.TavernHelper.injectPrompts` / `getChatMessages` / `setChatMessages` 等，主窗口直接可用。
5. **UI 挂载**：主窗口直接 DOM 操作（无 iframe 隐藏问题；ST 扩展本来就在主窗口，`document` 就是主窗口 document）。
6. **时序乙**：`CHAT_COMPLETION_PROMPT_READY`（首选，宿主 emit 后直接采用 eventData.chat）或 `GENERATE_AFTER_DATA`（备选）回调 await 清洗 + return promise + 15s 硬超时。

**给 Dev 的最短可行路径（最终定案）**：保留 manifest.json + 根 index.js（扩展通道不变）；事件注册改为 `SillyTavern.getContext().eventSource.on(...)`（挂 `CHAT_COMPLETION_PROMPT_READY` 首选 / `GENERATE_AFTER_DATA` 备选，`MESSAGE_SENT` 仅记录）；清洗子会话 `window.TavernHelper.generateRaw`；效果层全走 TavernHelper；DOM 直接用主窗口 document；自检 6 行。

### 主窗口（ST 扩展）下「各效果层能否走助手」逐项实证（源码级）

主窗口调用 `window.TavernHelper.X(...)` 与 iframe 调用的唯一差别是 `this` 绑定（`predefine.js` 在 iframe 里做 `value.bind(window)`）。所以关键看每个 API **是否依赖 `this`/iframe 上下文**。逐个核实：

| 效果层 | 接口 | 主窗口可用？ | 证据（源码） |
|---|---|---|---|
| 清洗子会话 | `TavernHelper.generateRaw(config)` | ✅ 可用 | `src/function/generate/generateRaw.ts` 无 `this:` / `_getIframeName` 引用，用模块级 `eventSource`/`oai_settings` 等；不依赖 iframe |
| 读楼层 | `TavernHelper.getChatMessages(range)` | ✅ 可用 | `src/function/chat_message.ts` `getChatMessages` 是普通函数，用模块级 `chat`，无 `this` |
| **读楼层 DOM** | `TavernHelper.retrieveDisplayedMessage(id)` | ✅ 可用 | `src/function/displayed_message.ts`：内部 `` $(`#chat > .mes[mesid="${id}"]`, window.parent.document) `` —— **显式指向 `window.parent.document`**（主窗口里 parent===window，等价；iframe 里指向酒馆主窗口），两形态都安全 |
| 注入 | `TavernHelper.injectPrompts(prompts, opts)` | ✅ 可用 | `src/function/inject.ts` 普通函数，用模块级 `setExtensionPrompt`/`extension_prompts`，无 `this` |
| 写消息 | `TavernHelper.setChatMessages(...)` | ✅ 可用 | `src/function/chat_message.ts` 普通函数，用模块级 `chat` |
| UI 挂载 | 直接 DOM（`document`） | ✅ 可用（更简单） | ST 扩展本来就在主窗口，`document` 即主窗口 document，无需 `parent.document` |
| **事件收发送** | `SillyTavern.getContext().eventSource.on(...)` | ⚠️ **必须原生（唯一豁免）** | 主窗口无全局 `eventOn`/`tavern_events`（只有 `window.TavernHelper.tavern_events` 常量，无 `eventOn` 方法）；`eventSource` 是 ST 原生事件源。龙血玄黄插件模式实证 |

**结论**：除「事件收发送」一项外，**其余所有效果层在主窗口都能直接走 `window.TavernHelper`**（因为助手把公开 API 都挂在主窗口 `window.TavernHelper` 上且它们不依赖 iframe 上下文）。所以「扩展安装 + 助手实现效果」完全成立且不矛盾。唯一必须用原生的是**事件订阅**（`getContext().eventSource`）——这就是 ADR-020 的豁免范围（限「收发送事件」，不扩大到其他效果层）。

---

## 一、`window.TavernHelper` 真实成员（官方类型 @types/function/index.d.ts，源码 src/function/index.ts 一致）

`window.TavernHelper` 是**对象**，成员（按源码 `getTavernHelper()` 返回对象逐项）：`_th_impl`、`_bind`（供 iframe 绑定）、`audio*`、`builtin`、`character*`、`chat_message*`、`displayed_message*`、`extension*`、`file*`、`import_raw*`、`inject`（`injectPrompts`/`uninjectPrompts`）、`generate`（`generate`/`generateRaw`/`getModelList`/`getProxyPresetNames`/`stopGenerationById`/`stopAllGeneration`）、`global*`、`lorebook*`、`macro_like*`、`persona*`、`preset*`、`raw_character*`、`script*`、`slash`（`triggerSlash`）、`tavern_regex*`、`util*`、`variables*`、`version*`、`worldbook*`。

**关键否定事实：TavernHelper 对象上没有 `eventOn` / `eventOnce` / `eventEmit` / `eventMakeLast` / `tavern_events` 这几个「事件 API」**（`@types/function/index.d.ts` 全文无；源码 `src/function/index.ts` 返回对象无；`_bind` 里有 `_eventOn` 等，但那是给 iframe 绑定用的私有绑定表，不是 TavernHelper 的公开成员）。

**可用于「生成/发送」的 TavernHelper 成员**（官方类型 + 源码）：

| 成员 | 签名（类型定义出处） | 作用 / 时机 |
|---|---|---|
| `TavernHelper.generate(config)` | `@types/function/generate.d.ts`：`generate(config: GenerateConfig & { should_return_reasoning?: false; tools?: [] \| undefined }): Promise<string>`；config 含 `user_input?` / `should_stream?` / `should_silence?` / `image?` / `overrides?` / `injects?` / `max_chat_history?` / `custom_api?` | 用**当前预设**生成一段文本（可作独立子会话；静默用 `should_silence`）。会依次发 iframe 事件 GENERATION_REQUESTED → GENERATION_STARTED → (流式) → GENERATION_ENDED |
| `TavernHelper.generateRaw(config)` | 同上：config 额外支持 `ordered_prompts?`（自定义提示词顺序），`custom_api?` 可指定轻量模型 | 自定义提示词顺序的静默子会话——**清洗子会话主通道**（docs/07 已确认） |
| `TavernHelper.injectPrompts(prompts, options?)` | `@types/function/inject.d.ts`：`(prompts: InjectionPrompt[], options?: {once?}) => { uninject: () => void }`；`InjectionPrompt = { id; position: 'in_chat'\|'none'; depth; role; content; filter?; should_scan? }` | 注入提示词（`position:'in_chat'` 进聊天、发给 AI）——**展示层/注入**，不是拦截 |
| `TavernHelper.uninjectPrompts(ids)` | 同文件 | 取消注入 |
| `TavernHelper.getChatMessages(range)` | `@types/function/chat_message.d.ts` | 读消息 |
| `TavernHelper.setChatMessages / createChatMessages / deleteChatMessages / rotateChatMessages` | 同文件 | 改写/创建/删除消息（可把清洗结果写回楼层） |
| `TavernHelper.getLastMessageId()` | `@types/function/util.d.ts` | 最新楼层号 |
| `TavernHelper.triggerSlash(cmd)` | `@types/function/slash.d.ts` | 执行 slash 命令 |
| `TavernHelper.getTavernHelperVersion / getTavernVersion` | `@types/function/version.d.ts` | 版本自检 |

**「事件 API」只在 iframe 全局，不在 TavernHelper**：`@types/iframe/event.d.ts`（iframe 专属）声明全局函数 `eventOn` / `eventOnce` / `eventEmit` / `eventEmitAndWait` / `eventMakeFirst` / `eventMakeLast` / `eventRemoveListener` / `eventClearEvent` / `eventClearListener` / `eventClearAll` + 全局常量 `iframe_events`、`tavern_events`。**这些只有在酒馆助手创建的脚本 iframe 里才存在**（`src/iframe/predefine.js` 把 `_bind` 里的 `_eventOn` 等绑定到 iframe 的 `window`）。主窗口 `window` 上没有 `eventOn`（助手源码全仓库无任何 `window.eventOn = ...` 或 `globalThis.eventOn = ...` 赋值）。

---

## 二、事件名准确写法（官方枚举原文，来自 `src/function/event.ts` 的 `tavern_events` 常量）

**大小写是混用的，这是设计事实**：蛇形小写为主，`GENERATION_AFTER_COMMANDS` 是**全大写**（值就是 `'GENERATION_AFTER_COMMANDS'`），个别是驼峰（`charManagementDropdown`、`characterDeleted`）。

与本项目相关的准确写法（枚举键 → 值）：

| 键 | 值（字符串） | 触发时机（结合 ST 源码行为 + 助手类型注释） |
|---|---|---|
| `MESSAGE_SENT` | `'message_sent'` | **用户点发送、消息已创建/入数组后**触发（最前端，但消息已落楼） |
| `MESSAGE_RECEIVED` | `'message_received'` | 消息接收（含 quiet/regenerate/impersonate/continue/swipe 等类型） |
| `USER_MESSAGE_RENDERED` | `'user_message_rendered'` | 用户楼层渲染完成后（**晚**，主模型可能已开始） |
| `GENERATE_BEFORE_COMBINE_PROMPTS` | `'generate_before_combine_prompts'` | 提示词合并前 |
| `GENERATE_AFTER_COMBINE_PROMPTS` | `'generate_after_combine_prompts'` | 提示词合并后（`result: {prompt: string; dryRun}`）——可原地改 `result.prompt` |
| `GENERATE_AFTER_DATA` | `'generate_after_data'` | 数据组装后（`generate_data: {prompt: SendingMessage[]}`，`dry_run`）——**可改消息数组，生成前** |
| `CHAT_COMPLETION_PROMPT_READY` | `'chat_completion_prompt_ready'` | 聊天补全提示词就绪（`event_data: {chat: SendingMessage[]; dryRun}`）——**可改 chat 数组，生成前** |
| `CHAT_COMPLETION_SETTINGS_READY` | `'chat_completion_settings_ready'` | 补全设置就绪（`generate_data.messages` 等） |
| `GENERATION_AFTER_COMMANDS` | `'GENERATION_AFTER_COMMANDS'` | **Slash 命令处理后、生成前**（`(type, option, dry_run)`）——观测用，无消息数组可改 |
| `GENERATION_STARTED` | `'generation_started'` | 生成开始（`(type, option, dry_run)`） |
| `GENERATION_ENDED` | `'generation_ended'` | 生成结束（`message_id`） |
| `GENERATION_STOPPED` | `'generation_stopped'` | 生成停止 |

关键澄清（对应本项目之前挂的四个名字）：
- `chat_completion_prompt_ready` ✅ 真实存在（值对），是**提示词就绪后、发送前**，可改 chat；
- `generate_after_data` ✅ 真实存在（值对），是**数据组装后、发送前**，可改 prompt 数组；
- `GENERATION_AFTER_COMMANDS` ✅ 真实存在（键与值都是大写），但回调**只有 `(type, option, dry_run)`，没有消息数组**，改不了输入；是观测/注入位点；
- 所以**事件名本身没写错**。收不到不是名字问题，是**注册入口（eventOn）在主窗口不存在**（结论一）。

---

## 三、参考项目实证

### 3.1 龙血玄黄（github.com/AlbusKen/shujuku，HEAD 4a18861，2026-11-30）

**运行形态**：酒馆插件（manifest.json / src/entry-extension.ts），跑在**主窗口**（`_forceExtensionMode()` 强制插件模式；`runtime-env.ts` 区分 Userscript=iframe 与 Extension=主窗口）。

**发送拦截 = 收宿主事件源 + 事件回调里改写/中止重发**（不是 eventOn，不是 generateRaw 包装）：
- `src/presentation/bootstrap/init.ts`：
  - L624 `SillyTavern_API_ACU.eventSource.on(SillyTavern_API_ACU.eventTypes.MESSAGE_SENT, async (messageId) => recordLastUserSend_ACU(messageId))` —— **点发送即记录**（MESSAGE_SENT 收发送意图）；
  - L942 起 `if (SillyTavern_API_ACU.eventTypes.GENERATION_AFTER_COMMANDS) { ... source.on(eventType, async (type, params, dryRun) => { ... params.prompt = result.finalMessage; ... }) }` —— **在 GENERATION_AFTER_COMMANDS 回调里改写 params.prompt / 输入框 / 楼层**，把规划结果写回；
  - `installHostEventWaitGate_ACU(source, GENERATE_AFTER_DATA, ...)` / `installPlotSendEventGate_ACU(source, GENERATION_AFTER_COMMANDS)` —— 包一层 `eventSource.emit`：命中目标事件先 await 原 emit，再 `redirectPlotSendEvent_ACU` 于下一任务 `AbortError` 中止本次生成、然后携带规划结果重发（`src/presentation/bootstrap/plot-send-event-gate.ts`）。
- `src/service/plot/plot-orchestrator.ts`：`extractUserMessageFromOptions_ACU(options)` 从 `options.user_input / prompt / injects[0].content` 取用户消息；`applyPlanningResultToOptions_ACU` 写回 `user_input / prompt / injects`。
- **子会话**：`src/data/gateways/ai-gateway.ts` 用 `TavernHelper.generateRaw`（`isGenerateRawAvailable_ACU()` 检测）跑规划子会话；**独立会话清洗/规划 = TavernHelper.generateRaw，主发送拦截 = 宿主 eventSource + GENERATION_AFTER_COMMANDS 回调改写 + 发送门中止重发**。

**结论：龙血玄黄在插件（主窗口）模式下，收发送事件用的是 `SillyTavern.getContext().eventSource`（原生事件源），不是助手的 eventOn。** 它包 generate/generateRaw 只拦「卡片/第三方主动调助手」的请求，不拦主聊天发送。

### 3.2 狐神抚预设（E:\Storyteller\reference\preset-v19.7.7-fox.json）

**运行形态**：预设内嵌的酒馆助手**脚本**（`extensions.tavern_helper.scripts` 数组，2 条）→ 助手把脚本内容包进 iframe 运行（`src/panel/script/iframe.ts` `createSrcContent`：`<script src=parent_jquery> <script src=predefine> <script type=module>${content}</script>`）。

**拦截机制**（脚本 `🦊玄狐・狐神撫` content，`getFn` 段）：
```js
let D, R;
try { D = window.parent !== window ? window.parent : window; R = D.document; } catch (e) { D = window; R = document; }
function getFn(e) { return D?.[e] || window?.[e]; }
const eventOn = (...e) => getFn("eventOn")?.(...e);
...
const K = getFn("tavern_events") || { GENERATION_STARTED: "generation_started", ... };
```
- **它是 iframe 脚本，所以 `eventOn` 能取到**（`predefine.js` 在 iframe 里注入的全局）。
- 另有 **agent-marker-guard 段**（content 开头）用的是 `getTopWin()?.SillyTavern?.getContext?.()` 拿 `eventSource`/`eventTypes`，`t.on?.(o, fixNow)` 挂 `APP_READY / OAI_PRESET_CHANGED_AFTER / CHAT_COMPLETION_SETTINGS_READY / CHAT_COMPLETION_PROMPT_READY / GENERATION_STARTED` 等——**也走 getContext().eventSource**。
- 预设主脚本大量用 `getFn("generateRaw")` 做静默子会话（狐裁/狐忆）。

**结论：狐神抚两条腿都走——iframe 里有全局 eventOn（因为它是助手脚本），主逻辑也大量用 `SillyTavern.getContext().eventSource`。** docs/07 §十/§十一把狐神抚当成「全局 eventOn 可行」的样板，**忽略了它之所以有 eventOn 是因为它运行在助手 iframe 里**；这个前提对 ST 扩展通道的 Storyteller 不成立。

---

## 四、对 Storyteller 的影响（给 Dev 的实现约束）

1. **事件注册入口必须换**：扩展模式下 `getGlobalFn('eventOn')` 恒为 undefined，`registerEvent` 全失败。改成 `SillyTavern.getContext().eventSource`（`eventSource.on` / `makeLast` / `once`），事件名用 `SillyTavern.getContext().eventTypes` 或本取证第二节的枚举字符串。
2. **挂载点取舍（按「发送 → 拦截 → 清洗 → 掷骰 → 改写 → 主模型」目标）**：
   - 首选 **`GENERATE_AFTER_DATA`（`generate_after_data`）**：回调 `(generate_data, dry_run)`，`generate_data.prompt` 是 `SendingMessage[]`，**含最后一条用户消息**，可在宿主读走前**同步**改写 `prompt[i].content`（替换为清洗后输入）。注意 dry_run 时不动。
   - 次选 **`CHAT_COMPLETION_PROMPT_READY`（`chat_completion_prompt_ready`）**：`event_data.chat` 同理可改，且它在补全设置就绪后、更接近发送前；与 `GENERATE_AFTER_DATA` 二选一即可，不必重复挂。
   - **`MESSAGE_SENT` 只用于记录发送意图/拿新消息文本，不是改写点**（此时提示词未组装，改 chat 数组后续不生效；且 ST 在 MESSAGE_SENT 后自己再读 chat 组装，行为不可靠）。
   - **`GENERATION_AFTER_COMMANDS` 回调无消息数组**，只能观测/注入（injectPrompts），不能做「清洗改写输入」。
3. **清洗子会话保持 `getGlobalFn('generateRaw')` 或 `TavernHelper.generateRaw`**：脚本/扩展模式都拿得到（TavernHelper 对象上有 generateRaw），做静默独立会话是对的；**不要**用它做发送拦截（docs/07 §九已实证主发送不走它）。
4. **自检区要能区分「注册失败」与「注册成功不触发」**：现在 `attached.length===0` 全归为失败，但对 eventSource 通道，注册本身几乎不会失败（on 总是可用），重点是显示**每个事件是否被宿主真的派发**（计数）。建议把「事件注册」一行改成「事件源：eventSource / 已挂事件列表」。
5. **架构层面二选一（见结论）**：改造成助手脚本（走 iframe 全局 eventOn，完全符合 AGENTS.md §2.5）或扩展通道 + eventSource 豁免（龙血玄黄同款）。**本取证结论不替你拍板**；若走 eventSource，请在 AGENTS.md/ADR 里明示这是「事实妥协」而非「兼容原生」。

---

## 傻瓜版取证动作（owner 无编程经验，先看界面，F12 备用）

**第 1 步（零 F12，先看自检区）**：刷新酒馆页面后，看右上角浮窗的「自检」区，把**「最近一次事件收到」那一行的文字原样发给调查员**。
- 预期当前版本显示：`事件注册：失败（无全局 eventOn / 事件名不识别）`（藏在那一行里，L180-184 + L321-326 的实现）。
- 若显示「失败」→ 直接确认根因 = **注册失败**（扩展模式主窗口没有全局 eventOn，docs/08 结论一），无需再开控制台。
- 若显示「成功（…）」但事件计数不涨 → 注册成功但不触发（事件源/通道问题，走第 2 步）。

**第 2 步（必要时一行 console，一次性教会）**：
1. 按键盘 `F12`（笔记本可能要 `Fn+F12`）；
2. 点顶部「Console」标签；
3. 在下方空白处**粘贴这一行**（不要改任何字），按回车：
```js
typeof window.TavernHelper + ' | eventOn=' + typeof window.eventOn + ' | parent.eventOn=' + typeof (window.parent && window.parent.eventOn) + ' | ctx.eventSource=' + typeof (window.SillyTavern && window.SillyTavern.getContext && window.SillyTavern.getContext().eventSource)
```
4. 把输出的那一行字复制发我。
- 输出里 `eventOn=undefined` + `parent.eventOn=undefined` → **主窗口扩展模式**（结论一成立，需走 eventSource 或改助手脚本）；
- 输出里 `eventOn=function` → **其实运行在助手 iframe**（安装方式是方式 B/CDN 全局脚本），现象需要按另一条路解释（此时狐神抚的 eventOn 写法应该成立，需进一步查为何仍 0 触发）。

---

## 事件时间窗：`eventSource.emit` 是否 await 监听器（关键取证，决定甲/乙/丙取舍）

**结论：会 await。ST 的 `EventEmitter.emit` 是 `async` 函数，内部逐条 `await listeners[i].apply(...)`；宿主调用点也是 `await eventSource.emit(...)`。因此「监听器里做 async 清洗（await generateRaw）」在时间窗上是可行的——宿主会等监听器 promise resolve 后才继续。**

证据（SillyTavern v1.19.1，commit 82b64a45）：

1. **`emit` 实现逐条 await 监听器**：`public/lib/eventemitter.js` ↓
```js
EventEmitter.prototype.emit = async function (event) {
    ...
    for (i = 0; i < length; i++) {
        try {
            await listeners[i].apply(this, args);   // ← 逐条 await
        }
        catch (err) { console.error(err); console.trace('Error in event listener'); }
    }
};
```
（注：`emitAndWait` 是**不 await** 的同步版，本项目的挂点不用它。）

2. **`GENERATE_AFTER_DATA` 调用点 await + 之后才读 prompt 发请求**：`public/script.js` L5318 ↓
```js
await eventSource.emit(event_types.GENERATE_AFTER_DATA, generate_data, dryRun);

if (dryRun) { return Promise.resolve(); }
...
async function finishGenerating() {
    if (power_user.console_log_prompts) { console.log(generate_data.prompt); }
    console.debug('rungenerate calling API');   // ← 监听器全部 resolve 后才走到这里
```

3. **`CHAT_COMPLETION_PROMPT_READY` 更干净：emit 后立即读回 chat**：`public/script.js` L4037 ↓
```js
if (Array.isArray(prompt)) {
    const eventData = { chat: prompt, dryRun: false };
    await eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY, eventData);
    prompt = eventData.chat;                  // ← 改 eventData.chat 即改发给模型的数组
}
eventAbortController.signal.throwIfAborted();  // ← 监听器内抛 AbortError 可中止本次生成
```

**可选改写点对比（均实测 await 监听器）**：

| 挂点 | 回调入参 | 能否改写用户消息 | 备注 |
|---|---|---|---|
| `GENERATE_AFTER_DATA` | `(generate_data: {prompt: SendingMessage[]}, dryRun)` | ✅ 改 `generate_data.prompt` 里最后一条 user 的 `content` | 在 `finishGenerating` 之前；dryRun 时不发请求 |
| `CHAT_COMPLETION_PROMPT_READY` | `(eventData: {chat: SendingMessage[], dryRun})` | ✅ 改 `eventData.chat[i].content` | **最干净**：emit 后宿主 `prompt = eventData.chat` 直接采用；后面还有 `throwIfAborted` 可中止 |
| `MESSAGE_SENT` | `(messageId: number)` | ❌ 消息已入 chat，提示词未组装 | 只做「记录发送意图 / 读刚发的文本」 |
| `GENERATION_AFTER_COMMANDS` | `(type, option, dryRun)` | ❌ 无消息数组 | 只能观测 / injectPrompts |

**另一关键事实**：`emit`（async）与 `emitAndWait`（sync）行为不同；要 await 就必须用 `eventSource.emit`（ST 内部就是这么调的），但本项目注册的监听器**不需要**自己调 emit，只需在回调里 `return` 一个 promise。

---

## 如何可靠定位「玩家本轮真正发出的那一条消息」（2026-12-05 owner 探针实测后新增）

### 背景：owner 探针数据揭示的坑

提示词消息数组（`generate_data.prompt`，chat-completion 路径）实测长这样（9 条，多条 `role:user`）：
```
#0 role=system  content=13614字（系统提示）
#1 role=user 228字    #2 role=user 44字    #3 role=system 18字
#4 role=user 11字    #5 role=user 10字    #6 role=user 53字
#7 role=user 12字    #8 role=user 117字  is_user=? 读不到  mes=无此字段
```
- **坑 1**：SendingMessage（`generate_data.prompt` 的元素）**只有 `{role, content}`，没有 `is_user` / `mes` / `name` / `message_id`**（owner 探针 `#8 is_user=? mes=无此字段` 正是此因；`setOpenAIMessages` 也只产出 role/content）。**不能靠数组元素的字段判定玩家消息**。
- **坑 2**：多条 `role:user` 里混有**预设注入的模板文本**（如「玩家要求开始本回合，未声明叶云的具体行动…」——117 字那条就是注入的，不是玩家原话）。
- **坑 3**：本轮玩家消息**可能在提示词数组里**（`MESSAGE_SENT` 在 `chat.push(message)` 之后触发，L5917，此时消息已入 chat；提示词组装读 chat），但**位置不一定是最后一条**（可能被注入/其他消息挤在后面），也不一定以 `role:user` 形式出现（`extra.type === system_message_types.NARRATOR` 会变 role=system）。

### 结论：不要在 `generate_data.prompt` 里找玩家消息，去 chat 数组找

**`generate_data.prompt` 是给模型的最终提示词，不是聊天记录**；玩家本轮原话的**唯一可靠来源是 ST 的 chat 数组**（`getChatMessages` 返回的结构带 `role` / `is_hidden` / `message_id` / `message`）。

### 判定依据（哪个字段可靠）

| 字段 | 在 chat 数组（getChatMessages 返回） | 在提示词数组（generate_data.prompt） | 判定可靠性 |
|---|---|---|---|
| `is_user` | ❌ getChatMessages 不返回（返回 `role`，`role==='user'` 等价） | ❌ 不存在（只有 role/content） | 用 `role==='user'` 在 chat 数组可靠 |
| `role` | ✅ `'system'|'assistant'|'user'` | ✅ 有 | chat 数组 `role==='user'` 可靠；提示词数组不可靠（注入也可标 user） |
| `message_id` | ✅ 有 | ❌ 没有 | 只 chat 数组有 |
| `name` | ✅ 有 | ❌ 没有 | chat 数组有，可辅助 |
| `is_hidden` | ✅ 有 | ❌ 没有 | chat 数组可过滤隐藏 |

### 三级取法（给 Dev，明确优先级 + 依据）

**第一级：`TavernHelper.getChatMessages(-1, { role: 'user', hide_state: 'unhidden' })`**
- 签名（@types/function/chat_message.d.ts）：`getChatMessages(range, { role?, hide_state?, include_swipes? })`，`-1` = 最新楼层；`role:'user'` 只筛用户；`hide_state:'unhidden'` 排除隐藏。
- 返回 `ChatMessage[]`，取**最后一条**（`message_id` 最大的）。这就是玩家本轮发的原话（`MESSAGE_SENT` 后必然已在 chat，见 L5917）。
- **依据**：`MESSAGE_SENT` 在 `chat.push(message)` 之后触发；`getChatMessages` 读 chat 数组（助手 chat_message.ts 用模块级 `chat`）。

**第二级（第一级取到的是注入模板时的排除）**：对取到的文本做**模板排除**——玩家原话的特征：短、是自然语言第一人称/行动指令；注入模板的特征：以「玩家要求…」「玩家说…」「（…）」等第三人称预设句式开头、常含系统性套话。但**这不是可靠判定**，所以真正的可靠排除是：
- **优先取 `getChatMessages(-1)`（不带 role 筛选）的最后一条**，若它是 `role==='user'` 且非隐藏，就用它（这就是本轮最新楼层）；若最新楼层是 assistant（续写/regenerate 场景），则向前找最近的 `role==='user'`。
- **不要**用 `generate_data.prompt` 里的任何一条（它混注入）。

**第三级（兜底）：事件参数 `message_sent` 的 message_id**
- `MESSAGE_SENT` 回调参数是 `chat_id`（`public/script.js` L5917 `await eventSource.emit(MESSAGE_SENT, chat_id)`）——**它指向消息在 chat 数组的下标**。用它 `getChatMessages(chat_id)` 精确取这一条，**最可靠**（直接由 ST 告诉你是哪条）。
- 但注意：`MESSAGE_SENT` 是「仅记录发送意图」事件，用来**缓存 message_id**（在 `MESSAGE_SENT` 回调里记下 `lastSentChatId`），到 `CHAT_COMPLETION_PROMPT_READY` / `GENERATE_AFTER_DATA` 时用这个 id 从 chat 数组取原话。

**推荐实现**：
```
// MESSAGE_SENT 回调：记录本轮玩家消息的 chat 下标（最可靠锚点）
let lastSentChatId = -1;
eventSource.on('message_sent', (chat_id) => { lastSentChatId = chat_id; });

// 生成前事件（CHAT_COMPLETION_PROMPT_READY / GENERATE_AFTER_DATA）：取玩家原话
const raw = lastSentChatId >= 0
  ? getChatMessages(lastSentChatId, { role: 'user', hide_state: 'unhidden' })[0]?.message  // 第一级：精确锚点
  : getChatMessages(-1, { role: 'user', hide_state: 'unhidden' }).at(-1)?.message;         // 第二级：最新用户楼
if (!raw) return;  // 直通，不阻塞
// 清洗 raw → 写回
```

### 模板排除（可靠做法）

预设注入模板文本**无法用文本特征可靠排除**（它也是 role:user 的合法消息）。真正可靠的排除是**位置 + 锚点**：
1. 用 `lastSentChatId`（MESSAGE_SENT 给的 chat 下标）**精确指向玩家本轮那条**，不猜；
2. 若没锚点，用 `getChatMessages(-1)` 的最新用户楼（`role==='user'`），它就是 chat 数组最后一条用户消息——注入模板通常不在 chat 数组（它在提示词组装时被塞进 prompt），所以**从 chat 数组取天然排除注入模板**。
3. `message_sent` 的 `chat_id` 若与 `getChatMessages(-1)` 的 message_id 不一致（续写/regenerate），以锚点为准。

### 结论（给死，不模棱两可）

**问题不是「从数组里挑哪条」，而是「这个数组不承载玩家本句的区分信息」。**原因是一个静态可证的事实链（ST v1.19.1）：

1. `generate_data.prompt`（chat-completion）= `setOpenAIMessages(coreChat)`（`public/script.js` L4834），而 `coreChat = chat.filter(...)`（L4496）——**它是 chat 数组的副本，确实包含玩家本句**。
2. 但 `coreChat` 里同时含**注入项**：`coreChat.splice(..., 0, { mes: jailbreak, is_user: true })`（L4757）、`alignmentMessage = { mes: ..., is_user: true }`（L4826）等。
3. `setOpenAIMessages` 把它们统一转成 `{role, content}`（不保留 `is_user` / `mes` / `name` / `message_id`）——**这就是 owner 探针里 `#8 is_user=? mes=无此字段` 的根因**。
4. 所以转成 SendingMessage 后，**玩家本句与注入模板在结构上完全同构**（都是 `{role:'user', content}`），无任何字段可区分。

**给死的两条路（优先顺序严格）**：
- **主路（唯一可靠 = chat 数组，不猜）**：`getChatMessages(lastSentChatId)`（用 `MESSAGE_SENT` 给的 chat 下标精确锁）或 `getChatMessages(-1, { role:'user', hide_state:'unhidden' })`。chat 数组的 `ChatMessage` 带 `message_id` / `role` / `is_hidden`，天然能区分玩家消息；且**注入模板（jailbreak / alignment / 预设注入）不在 chat 数组**（它们在 prompt 组装时加入 `coreChat`，不写回 chat），**从 chat 数组取天然排除注入**。
- **不可用路（明确排除）**：`generate_data.prompt` / `eventData.chat` 的任何一条。**不是「挑错了」，是这个数组根本没有区分玩家本句的字段**。即使位置看似最后一条也不能用（可能是注入模板，如 owner 实测的 117 字那条）。

**因此 Dev 的实现约束（硬）**：清洗输入**必须**来自 `getChatMessages`（chat 数组），**禁止**从 `generate_data.prompt` 猜。写回时再改 `generate_data.prompt` / `eventData.chat` 里对应那条（因为那是宿主真正会发的数组）——但**读取原话与写回必须解耦**：读用 chat 数组（有锚点），写用提示词数组（找相同内容的那条改写，或按 role 位次改写）。

### 写回对象的实际难点（重要，Dev 必读）

chat 数组取到的原话 `mes` **不一定等于** `generate_data.prompt` 里的 content——因为 `coreChat` 在转 SendingMessage 前对 `mes` 做了处理（ST v1.19.1 `public/script.js` L4501-4529）：
- `getRegexedString(message, USER_INPUT, ...)`（L4506）——如果用户装了正则（狐神抚预设带大量「杀八股」正则），玩家原话**会被改写**；
- `appendFileContent`（L4507）、追加 media title（L4521）、追加 reasoning（L4532-4553）。

**因此不能靠「内容相等」在 prompt 数组里找目标条**。可实现的写回方案（按可靠度）：

1. **最可靠：改 chat 数组（`setChatMessages`）**——但必须在 **chat 数组被读取组装之前**。`MESSAGE_SENT` 后消息已入 chat，若此时同步把该楼 `message` 改成清洗后文本，后续组装自然带上。**但清洗是异步的（LLM 要几秒），MESSAGE_SENT 时还没出结果**——所以只能在生成前事件里改，而那时 coreChat 已构造完。
2. **生成前事件里改 prompt 数组**（`eventData.chat` / `generate_data.prompt`）：**用位置镇定**而非内容匹配——玩家本句在 chat-completion 数组里通常是**倒数第一条 role:'user'**（除非有注入项排在后面）。保守做法：从数组末尾向前找 `role:'user'` 且 `content` 与清洗前原话「高度相似」（包含原话前 10 个字 / 长度接近）的那条，命中则改写；命中不了就**放弃本轮（直通）」并自检标注「未定位到写回目标」。
3. **修正认知：`CHAT_COMPLETION_PROMPT_READY` 滞在 `generateRawData`（L4037）和 `prepareOpenAIMessages`（`openai.js` L1619）两处都发**——后者就是主聊天路径，`eventData.chat` 就是 `chatCompletion.getChat()` 的结果（最终发给模型的合并数组），且修改后 `return [chat, ...]` 会带回。**所以 PROMPT_READY 在主聊天是有效的、且比 GENERATE_AFTER_DATA 更早**（先 PROMPT_READY 后 GENERATE_AFTER_DATA）；两者改的是同一批 prompt 的不同阶段副本，**建议只用其中一个（PROMPT_READY）避免双重改写**。

---

## 仍未核实 / 需要实测确认

1. **本取证基于源码静态阅读**，未在真实酒馆运行。`SillyTavern.getContext().eventSource.on('generate_after_data', cb)` 在当前用户酒馆版本（ST ≥1.13.0）确实派发、回调签名确实 `(generate_data, dry_run)` —— 需要 owner 在酒馆控制台跑一行验证（或按自检区计数验证）。
2. **ST 具体版本对 `GENERATE_AFTER_DATA` 的 dry_run 支持**（助手类型注释：dry_run 只在 ST 1.13.15+）——若用户 ST 低于 1.13.15，dry_run 参数可能缺失，回调仍可用但判定要容错。
3. **改 `prompt[i].content` 后宿主是否原样采用**：ST 在 `GENERATE_AFTER_DATA` 之后是否还会对 prompt 数组做深拷贝/序列化（若拷贝则原地改写无效，需改其内部引用或改用 CHAT_COMPLETION_PROMPT_READY 的 chat）。需要实测。
4. **用户是否还有「方式 B：助手全局脚本」安装的实例**：若用户其实是用 CDN 全局脚本方式装的（README 方式 B），那它**就是助手脚本、在 iframe 里**，全局 eventOn 应该存在——此时现象不符，需确认安装方式。

---

# 终章：本轮定案与勘误（2026-12-05，owner 实测通过后定稿）

> 本节是 docs/08 的最终结论层，**优先于上文任何早期推断**。上文中与本节冲突的表述以本节为准。

## 一、owner 实测数据（本实现的最终证据）

```
本次读到的输入：『我想撬开这扇上锁的木门』   MESSAGE_SENT 锚点 #0
写回：命中 #4（已改写 80 字）
返回给 AI 的信息：
  【已完成的裁定（必须遵守，不得改写结局）】
  行动：撬开上锁的木门
  裁决：标准档 · 掷 7 vs DC 14 → 失败 · 程度 7
  会话返回内容：大概是我失败且被发现了
```

这条数据同时证明了三件事：
1. **读取正确**：取到的是玩家原话「我想撬开这扇上锁的木门」（不是预设模板），来源标注 `MESSAGE_SENT 锚点 #0` —— 证明「chat 数组 + MESSAGE_SENT 锚点」取法成立；
2. **写回正确**：在提示词数组里命中 `#4` 并改写 80 字 —— 证明「PROMPT_READY 的 eventData.chat 位置定位 + 前缀匹配」写回方案成立（不是从 prompt 数组猜玩家输入，而是拿已知原话去定位写回目标）；
3. **闭环成立**：清洗 → 掷骰（7 vs DC14 失败·程度7）→ 改写文本进入主模型提示词 → AI 回应体现裁决。

## 二、本轮根因（写给后续 Agent，避免重犯）

**根因 = 在错误的数组里找玩家输入。** 三轮返工（generateRaw 钩子 → 全局 eventOn → 提示词数组猜消息）的共同错误是「以为能从当前手上的数据直接拿到玩家本句」。事实：

1. **事件给的是整个提示词消息数组**（`generate_data.prompt` / `eventData.chat`），不是单条消息；
2. 该数组元素**只有 `{role, content}`**，没有 `is_user` / `mes` / `message_id`（ST `setOpenAIMessages` 只产出 role/content）；
3. 数组里 **`role:user` 有多条**（玩家本句 + jailbreak + persona alignment + 预设注入模板），转成 SendingMessage 后**结构完全同构，无字段可区分**；
4. 玩家本句的 `mes` 进数组前还被 `getRegexedString`（用户正则）/ `appendFileContent` / reasoning 处理过，**content ≠ chat 里的原始 mes**。

**结论：提示词数组「不承载」玩家本句的区分信息——不是挑哪条的问题，是这个数组没有可用的判定字段。**

## 三、正确取法（定案，Dev 实现已按此落地）

**读玩家原话 = 走 ST chat 数组（`getChatMessages`），不走提示词数组。**

三级取法（严格优先）：
1. **一级：`MESSAGE_SENT` 锚点**。`MESSAGE_SENT` 回调参数是 `chat_id`（ST `public/script.js` L5917：`chat.push(message)` 之后 `await eventSource.emit(MESSAGE_SENT, chat_id)`），即消息在 chat 数组的下标。用它 `getChatMessages(chat_id, { role:'user', hide_state:'unhidden' })` **精确锁**本轮玩家消息。
2. **二级：`getChatMessages(-1, { role:'user', hide_state:'unhidden' }).at(-1)`** —— 最新用户楼（锚点缺失/陈旧时）。
3. **三级：都取不到 → 直通原输入，不阻塞**，并在自检区标注「未取到」。

**锚点防陈旧（必修）**：`swipe` / `regenerate` / `continue` 不触发 `MESSAGE_SENT`，会沿用上轮锚点 → 取到旧消息。所以锚点须过**单调性校验**：锚点楼的 `message_id` 必须 ≥ 当前最新用户楼的 `message_id`，否则弃用锚点走二级。清洗完成后重置锚点。

## 四、如何排除预设模板文本（定案）

**不靠文本特征，靠数据来源**：
- 预设注入模板（jailbreak / persona alignment / 各种 `<tag>` 模板）是在**提示词组装时**塞进 `coreChat` 再转 SendingMessage 的，**它们不在 chat 数组**；
- 所以**从 chat 数组取 = 天然排除所有注入模板**；反过来，从提示词数组取 = 天然混入模板（这就是 owner 早前拿到 117 字模板文本的原因）；
- chat 数组的 `role:'user'` + `hide_state:'unhidden'` 双筛选，进一步排除隐藏楼层。

## 五、写回（定案）

- **唯一写回点 = `CHAT_COMPLETION_PROMPT_READY`** 的 `eventData.chat`（主聊天路径也发它：`openai.js` L1619，改完 `return [chat,...]` 带回）。
- **`GENERATE_AFTER_DATA` 仅观测**（晚于 PROMPT_READY、改同批数据副本，写回会双重改写）。
- **写回定位 = 用已知原话做前缀匹配**（取原话前 10 字在 `eventData.chat` 里找 `role:'user'` 且 content 含该前缀的那条），命中则改写 content；**未命中 → 直通并在自检标注「未定位到写回目标」**（owner 实测的「命中 #4」就是这个定位结果）。
- 不能靠「内容相等」定位（正则/追加处理会改变 content），只能靠「前缀包含」+ 位置就近。

## 六、勘误（上文早期结论，作废）

| 早期结论（已作废） | 更正 |
|---|---|
| 「改写点首选 CHAT_COMPLETION_PROMPT_READY，但只覆盖 generateRaw 路径」 | **错**。主聊天 `prepareOpenAIMessages`（`openai.js` L1619）也发 PROMPT_READY，是主路径且比 GENERATE_AFTER_DATA 更早。 |
| 「用全局 `getGlobalFn('eventOn')` 挂事件」 | **错**。扩展主窗口无全局 eventOn（仅 iframe predefine 注入）；改用 `SillyTavern.getContext().eventSource`（ADR-020 豁免，限收事件）。 |
| 「从 `generate_data.prompt` 找最后一条 role:user 当玩家输入」 | **错**（本轮根因）。该数组无区分字段、混注入模板；必须走 chat 数组 + MESSAGE_SENT 锚点。 |
| 「message_sent 是最前端改写点」 | **半错**。message_sent 只做「记录锚点 chat_id」，不是改写点；改写点 = PROMPT_READY。 |

## 七、「扩展安装 + 助手实现效果」的能力边界（以本次实证为准）

本实现 = **ST 扩展安装（manifest + 根 index.js，主窗口运行）+ 酒馆助手实现效果**（ADR-020）。主窗口能用到助手的能力范围，以本次实测与源码取证为准：

| 能力 | 主窗口可用 | 走哪 |
|---|---|---|
| 事件收发送 | ✅（**唯一需原生**） | `SillyTavern.getContext().eventSource`（明示豁免，限此项） |
| 清洗子会话 | ✅ | `window.TavernHelper.generateRaw` |
| 读聊天/楼层 | ✅ | `TavernHelper.getChatMessages`（带 role/hide_state 筛选） |
| 楼层 DOM | ✅ | `TavernHelper.retrieveDisplayedMessage`（内部指向 `window.parent.document`） |
| 注入 | ✅ | `TavernHelper.injectPrompts` |
| 写消息 | ✅ | `TavernHelper.setChatMessages` |
| UI 挂载 | ✅ | 主窗口 `document` 直接操作 |

即：**除「事件订阅」一项外，所有效果层在主窗口都能直接走 `window.TavernHelper`**（助手 `initTavernHelperObject()` 在主窗口挂了完整 API，且这些 API 不依赖 iframe 上下文）。「扩展安装」与「助手实现效果」不矛盾，本实现即为证明。

## 八、已知风险登记（P3，本轮不改，备查）

**风险**：若用户预设或其它插件用 `TavernHelper.setChatMessages` 把模板文本**写入 chat 数组**且标为 `role:'user'` / 非隐藏，则二级取法（`getChatMessages(-1, { role:'user', hide_state:'unhidden' })`）仍可能取到模板而非玩家原话。

**技术依据**：`setChatMessages(chat_messages: Array<{message_id} & Partial<ChatMessage>>, ...)` 接受 `Partial<ChatMessage>`，含 `role` / `message` 字段（`@types/function/chat_message.d.ts` + `src/function/chat_message.ts` L212 起），因此「往 chat 写一条 role:user 的模板」在技术上完全可行；而 `getChatMessages` 的 role 判定基于 `chat_message.is_user`（`src/function/chat_message.ts` L91-99 `get_role`），写入时若同时设 `is_user:true` 即可被当成用户楼。

**缓解现状**：一级（MESSAGE_SENT 锚点）不受影响——锚点是 ST 自己发的 `chat_id`，指向玩家真实发送的那条。**只有二级（最新用户楼兜底）暴露**。故：一级命中时安全；仅当锚点缺失/陈旧走二级时，才可能撞上此类模板。

**将来排查线索**：若 owner 报「读到的输入是套话/模板」，优先检查 ① 是否走了二级兜底（自检区「本次读到的输入」的来源标注不是 `MESSAGE_SENT 锚点`）；② 是否有插件往 chat 写了 role:user 的模板。


