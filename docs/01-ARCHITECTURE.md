# 01 - 系统总体架构与执行管线

## 1. 核心定位
本引擎是一个非侵入式的**前置拦截-清洗-注入（Interceptor-Sanitizer-Injector）叙事中间件**。它依托 `JS-Slash-Runner` 挂载于酒馆前端，在不破坏原版酒馆及其他插件兼容性的前提下，提供确定性规则裁决、D20 检定、叙事节奏控制与结构化长期记忆。

## 2. 端到端单轮执行管线（Pipeline）

> 更新（2026-12-05，Linger 裁定 + docs/08/09）：实际链路已改为「**发送 → 拦截 → 清洗 → 掷骰 → 改写 → 主模型**」；
> 事件通道（A/B）等 owner 拍板后按选型接线（A：助手脚本 iframe 全局 eventOn；B：扩展 + `getContext().eventSource`）。
> 改写点 = `generate_after_data` / `chat_completion_prompt_ready` 二选一；`message_sent` 仅记录发送意图（时序不可靠，不改写）。

每当用户在酒馆前端发送消息时，引擎按严格顺序执行以下生命周期钩子：

```text
[用户发送输入]
   │
   ▼ Step 0: on_pre_turn_snapshot (快照保存)
   ├─► 保存当前完整世界状态、事件池与游标至快照栈，支持“悔棋一步（Undo / Swipe回退）”
   │
   ▼ Step 1: on_user_input (轻量 LLM 提取)
   ├─► 调用后台轻量 LLM（Strict Zod JSON 输出），解析用户输入：
   │    - 表述类型（确定性表达 vs 非确定性表达）
   │    - 目标难度 DC（1-20）
   │    - 优劣势状态（normal / advantage / disadvantage）
   │    - 强制成败信号（auto_success / auto_fail / none）
   │    - 候选状态变更提案（proposedMutations）
   │
   ▼ Step 2: on_state_validate (黑白名单硬拦截)
   ├─► 纯代码权限校验：
   │    - 休闲(0)：放行所有状态变更提案
   │    - 标准(1)：仅放行白名单字段且限制单次变更幅度，黑名单字段直接丢弃
   │    - 铁人(2)：丢弃所有输入侧直接改写提案，仅保留规则结算结果
   │
   ▼ Step 3: on_dice_roll (D20 确定性掷骰结算)
   ├─► 纯代码掷骰器：
   │    - 铁人(2)强制忽略 auto_success / auto_fail，一律掷骰
   │    - 休闲(0)确定性表达默认大成功，非确定性表达优势掷骰且免疫自然 1（大失败）
   │    - 优势：2d20 取高；劣势：2d20 取低；常规：1d20
   │    - 计算成败（success）与差值（delta = roll - DC，0-20 量级）
   │
   ▼ Step 4: on_pacing_check & on_storyteller_tick (节奏锁与事件调度)
   ├─► 节奏状态机检查：
   │    - 【若处于场景锁定（如战斗/商战）】：切换为严格标签白名单；若白名单池为空，调用临时事件生成器现编有利/中立/有害三类微事件；累加锁定轮次，若达到最大轮次上限则触发【保底收尾 D20 检定】。
   │    - 【若未处于锁定】：叙事者按风格周期配比，决定触发【1个命运】或【可选的恩惠+机会】。
   │
   ▼ Step 5: on_prompt_build (高约束提示词注入)
   ├─► 组装强约束系统指令（含已定成败、0-20 程度刻度尺、合法状态变更、本轮简短事件指令），注入主会话请求上下文。
   │
   ▼ Step 6: on_assistant_output (主会话输出监听与落盘)
   ├─► 拦截主会话 LLM 回复：
   │    - 扫描约定的【退出状态标记】（如 <SCENE_END>），命中则解除节奏锁定并销毁临时事件池
   │    - 扫描【新玩法里程碑】（如成功开店），向用户展示确认弹窗，确认后懒加载对应玩法插件
   │    - 刷新当前楼层的 HTML 状态栏 UI
   │    - 异步调用轻量模型将本轮故事按 Wiki 规范清洗并写入 IndexedDB 记忆库

## 2.5 实际链路（发送 → 拦截 → 清洗 → 掷骰 → 改写 → 主模型）

> 本小节描述当前 MVP 真正执行的链路（docs/08/09 实证 + Linger 裁定 + **owner 2026-12-05 最终澄清：ADR-020，取代 ADR-018/019**）。

```text
[用户在酒馆发送消息]
   │
   ▼ ① 事件注册（ADR-020：ST 扩展主窗口 + eventSource 收事件）
   └─► SillyTavern.getContext().eventSource.on(...)（唯一需原生 eventSource 的部分，豁免限此项）   │
   ▼ ② message_sent —— 仅记录发送意图 + **锚点 chat_id**（不改写）
   ├─► 回调参数 chat_id = 消息在 chat 数组的下标（ST script.js L5917），最可靠锚点
   │
   ▼ ③ 取玩家原话（唯一可靠来源 = ST chat 数组，docs/08 铁律）
   ├─► **禁止**从 `generate_data.prompt` 取（只有 role/content，玩家本句与注入模板同构、无字段可区分）
   ├─► 一级：MESSAGE_SENT 锚点 chat_id 精确取（需过 message_id 单调性校验）
   ├─► 二级：`getChatMessages(-1, {role:'user', hide_state:'unhidden'})` 最新用户楼
   └─► 三级：都没取到 → 直通不阻塞
   │
   ▼ ④ 写回点（**仅** CHAT_COMPLETION_PROMPT_READY，避免双重改写）
   ├─► chat_completion_prompt_ready（eventData.chat: SendingMessage[]，宿主 emit 后直接采用）
   ├─► 清洗（独立会话）→ 掷骰 → 按「倒数第一条 role:user 且含原话前 10 字」定位写回（未命中直通）
   ├─► GENERATE_AFTER_DATA / GENERATION_AFTER_COMMANDS：**仅观测，不写回**
   │    （监听器 **return promise**；宿主 emit 逐条 await → 时序乙：当轮必生效）
   │
   ▼ ⑤ 独立清洗子会话（TavernHelper.generateRaw，静默）
   ├─► user_input + ordered_prompts[system 清洗说明 + 用户输入]、should_silence、无历史
   ├─► 输出 JSON → 容错提取 → Zod（CleansedJudgmentFromLlm）→ 注入 difficulty → CleansedJudgment
   ├─► 直接 rollD20(request)（清洗结果直接进 D20，owner 拍板）
   ├─► composeCleansedUserInput（清洗文本 + 已定裁决 + 掷骰结果）写回
   ├─► 15s 硬超时 / 非 JSON / Zod 不过 → **一律 resolve 回原输入**（绝不阻塞/挂起主模型）
   │
   ▼ ⑥ 主模型生成
   └─► 楼层式对照 UI：默认显示原话，下拉展开润色后提示词 + 判定字段 + 掷骰结果 + 诊断
```

关键事实（docs/08/09 实证，勿再凭推断）：
- **内核定义（owner 2026-12-05，docs/14）**：「**小会话通过推理和工具链调用，修剪并回复有效的提示词**」= `src/kernel/refinePrompt()`。五步：推理（清洗提示词）→ 小会话（注入的 generateRaw）→ 修剪（parseJudgment + Zod）→ 工具链（rollD20）→ 产出有效提示词（composeCleansedUserInput）。内核内禁 `window`/DOM/酒馆 API；旧 `EngineKernel`（快照/钩子调度）已删除。
- **玩家原话取法（铁律）**：`generate_data.prompt` **禁止**用来取玩家输入；唯一可靠来源是 ST chat 数组（`getChatMessages` + MESSAGE_SENT 锚点，三级取法）。
- **运行形态**：ST 扩展安装（manifest + 根 index.js）→ **主窗口**；效果层（清洗 / 注入 / 读写消息 / UI）一律走酒馆助手 `TavernHelper`；仅「收发送事件」用原生 eventSource（ADR-020 豁免限此项）。
- `TavernHelper.generateRaw` 是**真实成员**（`@types/function/index.d.ts` readonly generateRaw）；清洗子会话走对象成员，取不到再回落全局（`resolveGenerateRaw`，来源写进自检区）。
- `eventOn` **只存在于助手脚本 iframe**（`src/iframe/predefine.js` 注入）；主窗口无全局 `eventOn` → 事件只能走 eventSource（ADR-020 豁免）。
- `message_sent` **不能当改写点**（提示词未组装）；只做「记录发送意图 + 锚点 chat_id」。
- **写回点唯一**：仅 `CHAT_COMPLETION_PROMPT_READY`（早于 GENERATE_AFTER_DATA、改同批数据副本）；后者仅观测，双重写回会重复改写。
- **硬约束（Reviewer 验收第 4 条）**：监听器/`cleanseMessageArray` 必须**始终 resolve**（绝不 reject 撒手），否则宿主 `await emit(...)` 永久挂起。清洗 15s 硬超时兜底，超时/失败一律 resolve 回原输入。

