# 技术调查：为什么清洗完全没跑 + 独立会话清洗方案

> 日期：2026-12-04 ｜ 优先级最高（owner 架构要求）
> 状态：调查完成 → owner 拍板三项 → 已编码 push（§七）→ **12-05 实测灰点跟进：generateRaw 钩子未被正常发送调用，需换真实挂载点（§九）**。

## 一、最新实测确认的问题
- 浮层圆点**灰**（未清洗/未注入）、楼层下面无面板、**发送后直接进入模型回合、没有任何清洗发生**。
- 结论：不是 UI 显示问题，是**清洗链路根本没跑**。

## 二、根因定位（读源码逐条核实）

### 根因 A：现有设计是「事后会话」，不是「事前拦截」
- 当前 `main.ts` 的事件是 `USER_MESSAGE_RENDERED`（**楼层渲染完成**才触发），此时：
  1. 用户消息已经发出去、楼层已创建；
  2. 主模型生成已经带着**原始输入**开始（或即将开始）；
  3. 我们才跑 `CleansingSession`（纯本地模拟：读说明→难度提取→掷骰→组装字符串），产出 `promptFragment` 再 `injectPrompts`。
- 问题：`injectPrompts` 在生成**已开始后**才注入，且注入的是「裁决描述」，**根本没有改写用户输入**，也**没有把清洗后的输入交给主模型**。这就是「没有清洗发生」的机制根因 —— 我们做的是旁观，不是拦截。

### 根因 B：CleansingSession 是「演示/本地模拟」，不是「独立会话调 LLM」
- 现有 `src/pipeline/session.ts`：`read_instructions → preprocess（DifficultyExtractor 固定返回）→ call_tool（rollD20 纯函数）→ assemble → return`。全程**零 LLM 调用、零工具链调用**，就是本地拼字符串。
- owner 要求：**独立会话（读取说明 → 初步处理 → 调用系统工具链）清洗用户输入**，速度优先（轻量/快速通道）。当前实现不满足。

### 根因 C：事件名与「拦截点」不匹配
- 我们挂 `USER_MESSAGE_RENDERED`（`user_message_rendered`），这是**渲染后**事件；真正能拦截的是**生成前**事件/钩子：龙血玄黄用的是 `TavernHelper.generateRaw` 钩子（包一层，改写 options.user_input）+ `GENERATION_AFTER_COMMANDS`/`GENERATE_AFTER_DATA`。
- 我们的事件在时间线上晚于主模型取输入，所以无论会话跑不跑，都拦截不了。

## 三、参考实现核实（源码级）

### 龙血玄黄（github.com/AlbusKen/shujuku）—— 剧情推进 = 事前拦截 + 独立会话改写
- `src/service/plot/plot-orchestrator.ts`：
  - `extractUserMessageFromOptions_ACU(options)`：从 `options.user_input` / `options.prompt` / `injects[0].content` 取用户消息；
  - `orchestrateTavernHelperHook_ACU(options, runPlanning)`：**拦截 TavernHelper.generateRaw 的 options**，调用规划子会话，成功后 `applyPlanningResultToOptions_ACU` 把规划结果**写回 `options.user_input`**（或 `prompt` / `injects`）；
  - 主模型随后用**改写后的 user_input** 生成 —— 这就是「独立会话清洗 → 交给主模型」的完整机制。
- `src/data/gateways/ai-gateway.ts`：
  - `isGenerateRawAvailable_ACU()`：检测 `TavernHelper.generateRaw`；
  - `generateRaw_ACU(options)`：调 `TavernHelper.generateRaw(options)` —— 独立子会话用**宿主当前连接/自定义 API** 快速生成。
- `src/presentation/bootstrap/init.ts`：安装发送意图捕获（DOM click/Enter）+ 包 `TavernHelper.generateRaw` / `GENERATION_AFTER_COMMANDS` 钩子。
- 结论：**拦截点 = TavernHelper.generateRaw 钩子（改写 options.user_input）+ 独立子会话 = generateRaw（轻量/静默）**。

### 狐神抚预设（reference/preset-v19.7.7-fox.json）—— 狐忆 = 独立会话修补用户提示词
- 预设内 `<fox_memory>` / 狐忆注入：把长期记忆作为 system 注入；狐裁：额外调用一次 API 的独立思考层（轻量化模型跑思考、高性能模型跑正文）。
- owner 对应：我们的「清洗」≈ 狐忆 —— **独立会话把用户输入清洗/修补后再给主模型**。

## 四、酒馆助手可用的「独立会话」接口（官方类型核实）
- `TavernHelper.generate(config)`：用当前预设生成；`generateRaw(config)`：**自定义提示词顺序**（ordered_prompts），可 `custom_api` 指定**轻量模型**（速度优先）。
- 均支持 `should_silence`（静默，不打扰用户）、`should_stream`、`max_chat_history`。
- `TavernHelper.injectPrompts` / `uninjectPrompts`：注入（但我们不再用它做「拦截」，只作可选展示）。
- 结论：**独立清洗会话 = `TavernHelper.generateRaw({ user_input, ordered_prompts: [system 说明 + 用户输入], should_silence: true, custom_api?: 轻量模型 })`**，返回清洗后的文本。

## 五、修复方案（待 owner 确认后编码）

### 1. 真正拦截 + 独立会话清洗（核心）
- 挂 **TavernHelper.generateRaw 钩子**（wrap，等价龙血玄黄）：用户在酒馆发送 → 钩子拿到 `options.user_input`；
- 用独立会话清洗：`generateRaw({ user_input: raw, ordered_prompts: [清洗系统说明, raw], should_silence: true, max_chat_history: 0 })`（速度优先：不带历史、静默、可用 custom_api 轻量模型）；
- 清洗结果写回 `options.user_input` → 主模型用**清洗后的输入**生成；
- 同时把清洗轨迹（原输入/清洗步骤/结构化结果/清洗后输入）交给可视化（浮层 + 楼层面板）。

### 2. 独立会话实现细节（速度优先）
- `src/bridge/cleanse-session.ts`（新）：封装 `runCleansingSession(rawInput): Promise<CleansedOutput>` —— 调 `TavernHelper.generateRaw`（静默、无历史），失败降级为原输入直通（**绝不阻塞主模型**，速度优先：超时/失败直接放行原输入）。
- 提示词：`src/prompts/cleanse.ts`（新）：清洗系统说明（把用户自然语言表述整理成结构化行动意图 + 难度/行为/变量提案，简洁、要求 JSON/短输出，控制 token 小）。

### 3. 清洗轨迹可视化（复用现有 UI，接新数据）
- 浮层圆点/注入行改为「清洗状态」：清洗中（黄）→ 已清洗并交给主模型（绿，显示清洗后输入长度）→ 直通未清洗（红）。
- 楼层面板展示：原输入 / 清洗后输入（可展开）/ D20 结果 / 注入片段。

### 4. 浮窗可拖动、可关闭（owner UI 要求）
- `settings-window.ts` / `overlay.ts`：加拖拽（mousedown→mousemove→mouseup 改 top/left）+ 关闭按钮（display:none + 保留重建）。

### 5. 文档与交付
- `docs/07-INVESTIGATION-INDEPENDENT-SESSION.md`（本调查）+ STATUS + DECISIONS ADR-013（独立会话清洗，拦截点=generateRaw 钩子，改写 user_input）。
- check 全绿 + build + push 由我执行；给 owner 傻瓜版验证指引。

## 六、关键取舍（owner 已拍板，2026-12-04）
1. ✅ 清洗子会话默认用**当前主模型**；设置浮窗可换轻量模型（custom_api）。
2. ✅ **修改**：清洗输出必须能**直接喂给 D20 掷骰器**（不仅仅是改写文本）。→ 已定契约 `CleansedJudgment`（targetDC / difficulty / advantageState / forcedOutcome / expressionType / actionDescription / cleansedText），Zod 校验，失败放行原输入；清洗完**直接 rollD20**，掷骰结果连同清洗文本一起写回主模型。
3. ✅ MVP **所有消息都拦**（简单好验证），以后再做只拦有难度的。

## 七、实施记录（2026-12-04）
- `src/pipeline/types.ts`：新增 `CleansedJudgmentSchema`（含 difficulty）+ `CleansedJudgmentFromLlmSchema`（LLM 只产出不含 difficulty 的部分，difficulty 由全局设置注入）；`CleansingTrace` 增加 `judgment` 字段。
- `src/prompts/cleanse.ts`（新）：清洗系统提示词（短、严格单 JSON）+ 写回文本组装 `composeCleansedUserInput`。
- `src/bridge/cleanse-session.ts`（新）：`runCleansingSession` —— `TavernHelper.generateRaw`（should_silence、max_chat_history:0、ordered_prompts）→ JSON 容错提取 → Zod → **rollD20** → 写回文本；超时（8s）/失败一律抛错（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人）。
- `src/bridge/interceptor.ts`（新）：`installGenerateInterceptor` —— 包装 `TavernHelper.generateRaw`，从 `options.user_input`/`prompt` 取原始输入，清洗后**写回**；无 user_input（内部静默生成）透传；失败放行原输入；可卸载。
- `src/bridge/main.ts`：主链路改为拦截驱动（不再依赖渲染后事件沾边）；浮层状态点改为「清洗状态」（绿=已清洗并交给主模型 / 红=失败已直通 / 灰=待清洗）；面板数据接新 `judgment`。
- `src/visuals/drag.ts`（新）+ `overlay.ts` / `settings-window.ts`：浮窗与浮层可拖动（标题栏）可关闭（✕）。
- 单测 45 → 63（新增 cleanse-session 12 + interceptor 6）；check 全绿，build 双产物正常。

## 八、仍待酒馆实测确认
- 包装 `TavernHelper.generateRaw` 后，酒馆原生发送是否确实经过它（若不经过，需改包 `GENERATION_AFTER_COMMANDS` + eventSource.emit 中止重生成，已在调查中留方案）。
- `generateRaw` 的 `ordered_prompts` 在用户的酒馆/助手版本上是否被接受。

---

## 九、实测跟进（2026-12-05）：圆点灰，generateRaw 钩子没被调用 —— 真实发送链路

### 9.1 现象
- owner 实测：圆点**灰色、不动** → 拦截器（包装 `TavernHelper.generateRaw`）**从未被调用**。
- 结论：酒馆正常聊天发送**不走 `generateRaw`**（那是自定义/静默生成接口），而是走主生成流程。

### 9.2 证据链（读酒馆助手官方类型 + 龙血玄黄源码）
- 助手 `@types/iframe/event.d.ts` 提供的生成前事件（按时间序）：
  - `GENERATION_AFTER_COMMANDS`（`GENERATION_AFTER_COMMANDS`，签名含 `type, option{...}`）—— 生成前、Slash 命令处理后；
  - `GENERATE_BEFORE_COMBINE_PROMPTS`（`() => void`）—— 提示词合并前；
  - `GENERATE_AFTER_COMBINE_PROMPTS`（`(result: { prompt: string; dryRun: boolean }) => void`）—— 提示词合并后、**可改写 prompt**；
  - `GENERATE_AFTER_DATA`（`(generate_data: { prompt: SendingMessage[] }, dry_run) => void`）—— 数据组装后；
  - `CHAT_COMPLETION_PROMPT_READY`（`(event_data: { chat: SendingMessage[]; dryRun }) => void`）—— 聊天补全提示词就绪（可改 chat）。
- 龙血玄黄（shujuku）真实做法：
  - `plot-orchestrator.ts` 从 `options.user_input / prompt / injects[0].content` 取用户消息；
  - `plot-send-event-gate.ts` `installPlotSendEventGate_ACU`：**包装宿主 eventSource.emit**，命中目标事件先 await 原 emit，再用 `redirectPlotSendEvent_ACU` 在下一任务**中止本次生成（抛 AbortError）**，然后携带规划结果重新发送 —— 这是「拦截后重生成」的可靠机制；
  - `ai-gateway.ts` 用 `TavernHelper.generateRaw` 跑规划子会话，并把结果写回 `options.user_input`。
- 结论：**`generateRaw` 适合做「子会话/静默快通道」，但不适合做「主聊天发送的拦截点」**。主发送要拦截，必须挂在事件（`GENERATE_AFTER_COMBINE_PROMPTS` / `GENERATE_AFTER_DATA` / `GENERATION_AFTER_COMMANDS`）或包装宿主 eventSource.emit 上。

### 9.3 下一步（挂载点选择，待 owner 确认后实施）
- 候选 A：**`GENERATE_AFTER_COMBINE_PROMPTS`** —— 拿到 `result.prompt`（合并后完整提示词字符串），可原地改写；事件回调需同步/短，否则阻塞生成。
- 候选 B：**`GENERATE_AFTER_DATA`** —— 拿到 `generate_data.prompt`（SendingMessage[]，含用户消息项），可改该项 content 后放行。
- 候选 C（龙血玄黄式）：包装 `eventSource.emit` + AbortError 中止 → 清洗 → 重发。
- 均需**先探针**：在酒馆实际触发后打日志确认哪个事件真的到、签名是什么（owner 不看控制台，诊断也画进 UI）。

### 9.4 新要求：楼层式对照 UI（狐忆式）
- owner：「参考狐神抚预设的拦截方案和 UI —— 拦截后润色提示词，新增一个类似楼层的层：先显示原话，点下拉按钮查看润色后的提示词。」
- 预设机制核实（reference/preset-v19.7.7-fox.json）：
  - 「狐忆」= 长期记忆 system 注入；「狐裁」= 额外一次 API 的独立思考层（轻量模型思考、高性能模型正文）；
  - 提示词中「润色边界」明确：只让动作/句子更顺，**不补**用户没写的心理/动机/后续；括号内设定视为高权重元指令；
  - `<fox_memory>` / `<fox_selc>` 等结构化标签 + `{{setvar}}` 变量外部解析 —— 主模型只管正文，变量/状态交外部。
- 对应 UI 设计：在聊天流插入**一个看起来像楼层的条目**，默认只显示**原话**；旁边一个下拉/展开按钮，点开显示**润色后的提示词** + 清洗判定 + 掷骰结果。

### 9.5 待补充文档
- 本次未成文结论已并入本 §九（真实链路证据、generateRaw 定位、正确挂载点候选、楼层式 UI 设计）；06 号方向文档维持主依赖结论不变。

---

## 十、关键突破（2026-12-05）：eventOn 不在 TavernHelper 上，而是父窗口/window 的全局函数

### 10.1 现象与结论
- owner 两次实测：自检区「没有任何数字涨、状态一直待清洗、事件没收到」→ 拦截从未生效。
- 根因：我们一直调 `th.eventOn(...)`（即 `window.TavernHelper.eventOn`），**但 TavernHelper 对象上根本没有 eventOn 方法** → 四个事件一个都挂不上。

### 10.2 证据一：官方类型里 eventOn 是独立全局声明，不在 TavernHelper 接口内
- `@types/iframe/event.d.ts`：`declare function eventOn<T extends EventType>(event_type: T, listener: ListenerType[T]): EventOnReturn;`
  —— 是**全局函数声明**，不在 `tavern_events` 也不在 TavernHelper 对象里。
- `@types/function/index.d.ts`：`interface Window { TavernHelper: { ... } }`，其内部成员逐项为
  audio / builtin / character / chat_message / displayed_message / extension / file / generate /
  global / import_raw / lorebook / macro_like / persona / preset / raw_character / script / slash /
  tavern_regex / util / variables / version / worldbook —— **通篇无 eventOn / eventEmit / eventMakeLast**。

### 10.3 证据二：狐神抚预设内嵌脚本的取法与用法（最直接）
从 `reference/preset-v19.7.7-fox.json` 提取（脚本在预设里内嵌）：
```js
let D, R;
try {
  D = window.parent !== window ? window.parent : window;   // iframe 时取父窗口
  R = D.document;
} catch (e) { D = window; R = document; }

function getFn(e) { return D?.[e] || window?.[e]; }        // 从父窗口或 window 拿全局
const eventOn = (...e) => getFn("eventOn")?.(...e);
const eventEmit = (...e) => getFn("eventEmit")?.(...e);
const K = getFn("tavern_events") || { GENERATION_STARTED: "generation_started", ... };
```
注册处（同文件）：
```js
const e = getFn("eventOn");
const t = getFn("tavern_events") || K;
if (typeof e !== "function" || !t?.MESSAGE_SENT) { log("[发送时分析] 注册失败：缺少 eventOn 或 MESSAGE_SENT"); return; }
ge = e(t.MESSAGE_SENT, (...) => { ... });
```
- 结论：狐神抚也是「从 `parent`/`window` 拿全局 `eventOn` + `tavern_events`」，
  且它监听的是 **`tavern_events.MESSAGE_SENT`（'message_sent'）** —— 用户点发送那一刻。

### 10.4 证据三：龙血玄黄用酒馆原生 eventSource（另一条路，不采用）
- `init.ts`：`SillyTavern_API_ACU.eventSource.on(SillyTavern_API_ACU.eventTypes.X, fn)`、`eventSource.makeLast(...)`。
- 这是**原生酒馆**事件源，违反 AGENTS.md §2.5（主依赖助手），因此**不采用**。

### 10.5 修正实施
- 新增 `src/bridge/events.ts`：`getGlobalFn(name)`（父窗口 → window → globalThis 逐级取，狐神抚同款）、
  `getTavernEvents()`、`registerEvent(name, cb)`、`probeEventApi()`。
- `interceptor.ts`：改用 `registerEvent`；挂载点按 owner 要求**最前端优先**：
  `message_sent`（点发送即触发）→ `chat_completion_prompt_ready` / `generate_after_data`（改消息数组）→ `GENERATION_AFTER_COMMANDS`（观测）。
- `tavern.ts`：从 `TavernHelperLike` **移除 eventOn**（它不属于 TavernHelper 接口）。
- 自检区新增「事件注册：成功（…）/ 失败」——刷新即可区分「注册失败」与「注册成功但不触发」。
- 单测 70 → 73（全局事件系统 + MESSAGE_SENT 拦截）；check 全绿，build 双产物正常。

---

## 十一、方向再调整（2026-12-05，owner 指示）：放弃官方事件定义，直接用助手可用 API

### 11.1 owner 指示
「不要优先尊重官方事件定义。优先使用能够直接用的酒馆助手的 API」——
不再拘泥官方 ST 事件该怎么定义；优先用酒馆助手（TavernHelper / JS-Slash-Runner）里现成能直接调用的接口。

### 11.2 实际核实的助手可用 API（均来自官方类型 + 参考项目源码，非凭印象）
| API | 位置 | 作用 / 时机 | 证据来源 |
|---|---|---|---|
| `eventOn`（全局函数） | 父窗口 / window | 监听酒馆事件（`message_sent` 点发送即触发等） | 狐神抚 `getFn("eventOn")`；官方 iframe/event.d.ts `declare function eventOn` |
| `tavern_events`（全局常量） | 父窗口 / window | 事件名字典（MESSAGE_SENT / GENERATE_AFTER_DATA / CHAT_COMPLETION_PROMPT_READY…） | 狐神抚 `getFn("tavern_events")`；官方 iframe/event.d.ts |
| `generateRaw` | **TavernHelper 真实成员**（`@types/function/index.d.ts` readonly generateRaw；`src/function/index.ts` getTavernHelper 返回它） | 静默子会话（ordered_prompts / custom_api / should_silence / max_chat_history）——**清洗子会话主通道** | Linger 裁定 + docs/08 最终版（狐神抚 ssGenerateRaw 用 getFn("generateRaw") 是因为它在 iframe；TavernHelper 上也真实存在） |
| `generate`（全局/TavernHelper 均有） | 父窗口 / window + TavernHelper | 用当前预设生成 | 官方 function/index.d.ts |
| `getChatMessages` | TavernHelper | 读消息（MESSAGE_SENT 时拿刚发的用户文本） | 狐神抚 `getFn("getChatMessages")`；官方 |
| `getLastMessageId` | TavernHelper | 最新楼层号 | 狐神抚 |
| `injectPrompts` / `uninjectPrompts` | TavernHelper | 注入提示词（可选展示层） | 官方 |
| `setChatMessages` / `createChatMessages` | TavernHelper | 改写/创建消息（可把清洗结果写回楼层） | 官方 |
| `triggerSlash` | TavernHelper | 执行 slash 命令 | 官方 |

关键事实：**狐神抚的拦截是「全局 eventOn 监听 message_sent + 全局 generateRaw 静默清洗 + getChatMessages 读消息」，清洗子会话与事件都走全局函数**。

### 11.3 本次落地调整
- `cleanse-session.ts`：`generateRaw` 从 `getGlobalFn("generateRaw")`（误改，扩展主窗口拿不到）**改回 `TavernHelper.generateRaw`**（Linger 裁定 2026-12-05：TavernHelper.generateRaw 是真实成员）。
- 事件注册：`getGlobalFn('eventOn')` 在扩展主窗口**恒 undefined**（docs/08 实证：eventOn 只在助手脚本 iframe 里注入）→ 注册全失败。**通道 A/B 二选一由 owner 拍板，拍板前不改事件实现。**
- 挂载点：`message_sent` 只做「记录发送意图」（此时提示词未组装，改 chat 时序不可靠）；真正改写点候选 `GENERATE_AFTER_DATA` / `CHAT_COMPLETION_PROMPT_READY`（docs/08 结论）。
- 单测 73 全绿；自检区显示事件注册成功/失败 + 每事件触发计数。

### 11.4 勘误（2026-12-05，Linger 裁定）
- 11.2 表内「generateRaw 全局函数」**错误**：`TavernHelper.generateRaw` 真实存在，清洗子会话走它；`getGlobalFn('generateRaw')` 在扩展主窗口拿不到，会恒失败。
- 「eventOn 是父窗口/window 全局函数、狐神抚实证可用」**前提缺漏**：狐神抚能取到是因为它是**助手脚本（iframe）**；ST 扩展通道跑在主窗口，`getGlobalFn('eventOn')` 恒 undefined（docs/08 结论一）。


