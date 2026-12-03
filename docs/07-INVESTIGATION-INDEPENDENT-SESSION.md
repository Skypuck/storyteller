# 技术调查：为什么清洗完全没跑 + 独立会话清洗方案

> 日期：2026-12-04 ｜ 优先级最高（owner 架构要求）
> 状态：调查完成 → owner 已拍板三项取舍 → **已编码并 push**（见 §七/§八）。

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
- `src/bridge/cleanse-session.ts`（新）：`runCleansingSession` —— `TavernHelper.generateRaw`（should_silence、max_chat_history:0、ordered_prompts）→ JSON 容错提取 → Zod → **rollD20** → 写回文本；超时（8s）/失败一律抛错。
- `src/bridge/interceptor.ts`（新）：`installGenerateInterceptor` —— 包装 `TavernHelper.generateRaw`，从 `options.user_input`/`prompt` 取原始输入，清洗后**写回**；无 user_input（内部静默生成）透传；失败放行原输入；可卸载。
- `src/bridge/main.ts`：主链路改为拦截驱动（不再依赖渲染后事件沾边）；浮层状态点改为「清洗状态」（绿=已清洗并交给主模型 / 红=失败已直通 / 灰=待清洗）；面板数据接新 `judgment`。
- `src/visuals/drag.ts`（新）+ `overlay.ts` / `settings-window.ts`：浮窗与浮层可拖动（标题栏）可关闭（✕）。
- 单测 45 → 63（新增 cleanse-session 12 + interceptor 6）；check 全绿，build 双产物正常。

## 八、仍待酒馆实测确认
- 包装 `TavernHelper.generateRaw` 后，酒馆原生发送是否确实经过它（若不经过，需改包 `GENERATION_AFTER_COMMANDS` + eventSource.emit 中止重生成，已在调查中留方案）。
- `generateRaw` 的 `ordered_prompts` 在用户的酒馆/助手版本上是否被接受。

---
请回复「确认」或对上述 3 项取舍表态；确认后我开始编码。
