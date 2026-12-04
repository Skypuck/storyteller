# 02 - 核心模块与插件详细规格书

## 模块 A：微内核数据库与快照系统（Kernel Storage & Snapshot）
1. **数据类目创建器（Category Registry）：**
   - 允许插件在初始化时动态注册命名空间与字段 Schema，并为每个字段标注权限标签（`whitelist` / `blacklist` / `system_only`）。
2. **默认全局基础层（创建即生效、始终成立）：**
   - `world_info`：当前时间、历法、地点、环境标签、当前节奏锁状态。
   - `character_profiles`：`{{user}}` 与重要 NPC 的外貌、经历、性格特质、动态状态与关系网。
   - `resource_inventory`：背包物品、货币、技能列表及冷却状态。
   - `story_tracker`：任务进度、每轮 Wiki 摘要记录、对话流水日志。
3. **悔棋一步（One-Step Undo）：**
   - 依托酒馆楼层变量绑定机制，同时在微内核维护状态快照栈。当用户在前端重新生成（Swipe）或撤回消息时，状态、事件池及记忆游标同步回退至上一轮起点。

## 模块 B：轻量提取与 D20 裁决器（Extractor & D20 Adjudicator）
1. **三档难度权限矩阵：**
   - `0 - 休闲（Casual）`：确定性表达默认视作大成功（Nat 20）；非确定性表达进行优势掷骰（2d20取高）且从不触发大失败；允许改写任意世界状态。
   - `1 - 标准（Standard）`：确定性表达视作大成功；非确定性表达进行常规或优劣势掷骰；仅允许在合理范围内改写白名单状态。
   - `2 - 铁人（Ironman）`：无论是否为确定性表达，强制进入 D20 掷骰检定；禁止通过输入直接改写任何世界状态。
2. **D20 掷骰器输入/输出契约：**
   - 输入：`difficulty (0|1|2)`、`targetDC (1-20)`、`advantageState ('normal'|'advantage'|'disadvantage')`、`forcedOutcome ('none'|'auto_success'|'auto_fail')`。
   - **targetDC 的单一来源（`8a844bd` 收敛）**：targetDC **不是独立配置项**，而是按当前档位从 `difficulty.dcByLevel[levelKey(difficulty.level)]` 派生（`config/settings.ts` 的 `targetDCFor(cfg)`）；**无单独的「目标 DC」配置、无 override 概念**。`liveConfig.targetDC` 仅为每轮从 `configPort.all()` 重算的派生镜像。
   - **优劣势优先级（Linger 裁定）**：`advantageState` 以清洗判定产出为准；仅当判定未给出有效值时，才用配置 `d20.advantageRule` 兜底（配置绝不覆盖判定）。
   - 输出：`success (boolean)`、`delta (number)`、`finalRoll (number)`、`critType ('none'|'nat20'|'nat1')`。
3. **0-20 程度量级提示词刻度（随裁决注入主会话）：**
   - `0-2`：微弱波澜 / 勉强收场
   - `3-6`：明确占优或受损
   - `7-12`：显著胜负 / 格局变动
   - `13-17`：压倒性大胜或惨败
   - `18-20`：载入史册的颠覆性奇迹或毁灭

## 模块 C：节奏控制器与叙事者事件引擎（Pacing & Storyteller）
1. **事件三分类：**
   - `Boon（恩惠）`：可选、纯有利（如赠礼、增益）。
   - `Opportunity（机会）`：可选、中性/博弈（如交易、委托、潜入）。
   - `Fate（命运）`：强制、无论利害必须接受（如敌袭、商战、天灾），触发后立即激活**节奏锁定**。
2. **节奏锁定（Pacing Lock）硬约束：**
   - 叙事者触发重大命运事件后，节奏模块将状态锁定在对应场景标签（如 `STATE_COMBAT`），屏蔽所有无关宏观事件。
   - 锁定期间，事件准入切换为**严格白名单制**（仅放行绑定当前场景标签的微事件）。
   - **临时事件自举生成器：** 进入锁定态时若当前白名单池为空，立即调用轻量 LLM 格式化生成包含**有利、中立、有害**三种倾向的简易场景事件填入临时池，状态解锁时自动销毁。
   - **双通道退出：** 监听主会话返回的特定结束标记解锁；若达到最大锁定轮次上限仍未结束，引擎强制执行收尾 D20 检定并注入结算结果（如 `商战平息了，{{user}}优势，程度 4`）。
3. **玩法热插拔与准入/退出：**
   - 离开特定生涯后，注销对应标签的事件池。
   - 检测到新玩法前置条件（如成功开店、建立组织）时，通过 UI 弹窗询问玩家确认，确认后才初始化该玩法的专属数据表与事件池。

## 模块 D：记忆与 Wiki 清洗系统（Memory & Wiki Archiver）
1. **混合检索：** 结构化表格存储硬状态（属性、关系、物品）；IndexedDB + 轻量向量/标签检索存储历史片段。
2. **Wiki 规范清洗：** 每轮结束后由轻量模型将本轮对话压缩为标准 Wiki 条目（含时间、地点、关联实体 `[[名称]]`、核心事实与状态变更），严格约束“只归纳已发生事实，禁止脑补未发生情节”。

## 模块 E：事件系统与提示词拦截器（Event System & Interceptor）

> 新增（2026-12-05，docs/08/09 实证 + Linger 裁定 + **owner 最终澄清：ADR-020**）。

1. **事件注册（已定：eventSource，ADR-020 豁免限此项）**：
   - `SillyTavern.getContext().eventSource.on(...)`（主窗口唯一能收发送事件的通道；
     **ADR-020 明示豁免** §2.5，限「收发送事件」一项；龙血玄黄插件同款）。
   - 事件名：优先 `window.TavernHelper.tavern_events`，回落 `getContext().eventTypes`，再回落内置常量（`resolveEventName`）。
2. **事件职责（Linger 裁定）**：
   - `message_sent` —— **仅记录发送意图 + 锚点 chat_id**（回调参数是 chat 数组下标，docs/08 L5917），不是改写点。
   - `chat_completion_prompt_ready` —— **唯一写回点**（宿主 emit 后直接采用 `eventData.chat`；早于 GENERATE_AFTER_DATA）。
   - `generate_after_data` —— **仅观测，不写回**（与 PROMPT_READY 改的是同批数据副本，写回会双重改写）。
   - `GENERATION_AFTER_COMMANDS` —— 观测（quiet_prompt）。
3. **消息数组改写契约**：
   - **取文本两形态兼容**：`messageText` = `content ?? mes`；实测 prompt 数组元素为 `{role, content}`（owner 探针 `#0{role,content}`），chat 数组用 `{is_user, mes}`；`setMessageText` 两边都写。
   - **玩家原话唯一可靠来源 = ST chat 数组**（docs/08 最终版，Investigator 取证）：`getChatMessages(range, { role:'user', hide_state:'unhidden' })` 返回 `{message_id, role, message, is_hidden}`；**prompt 数组没有玩家原话**（只有 role/content，注入模板也标 role:user，区分不了）。
   - **三级取法**（按 docs/08）：一级 = MESSAGE_SENT 锚点 chat_id（ST script.js L5917 回调参数即 chat 数组下标，最可靠）精确取这条；二级 = `getChatMessages(-1, {role:'user', hide_state:'unhidden'})` 最新用户楼；三级 = 都没有 → 直通不阻塞。
   - **防陈旧锚点**（Reviewer 观察点 2）：swipe / regenerate / continue 不触发 MESSAGE_SENT 会沿用上轮锚点 → 锚点需过「message_id 单调性校验」（锚点楼 id 必须 ≥ 最新用户楼 id），否则弃用走二级；清洗处理完（finally）把锚点置 -1，下轮强制走二级。
   - **写回目标（docs/08 B，不能用内容全等）**：chat 原始 mes 会经用户正则/文件内容/reasoning 追加才进 prompt 数组 → 按「**倒数第一条 `role:user` 且文本含原话前 10 字**」位置定位（`findWriteBackIndex`，前缀 `WRITE_BACK_PREFIX_LEN=10`）；命中则改写，**未命中直通**并在自检标注「未定位到写回目标，已直通」。
   - **只挂 `CHAT_COMPLETION_PROMPT_READY` 写回（docs/08 C，避免双重改写）**：它早于 `GENERATE_AFTER_DATA`、两者改的是同批数据副本；→ `GENERATE_AFTER_DATA` **降为仅观测（不写回）**，`message_sent` 仅记录锚点，`GENERATION_AFTER_COMMANDS` 仅观测。
   - **取证可见性**：自检区显示「本次读到的输入」（40 字）+ 来源标注（「MESSAGE_SENT 锚点 #id」/「最新用户楼」/「未取到」）+ 「写回」（「命中 #id」/「未定位到写回目标，已直通」）；`lastReadInput()` / `lastReadSource()` / `lastWriteBack()` 暴露；探针 detail 记录数组摘要 + 读到的输入。
   - 清洗后**原地改写其文本**（对象引用，宿主侧即生效）；dryRun 跳过（避免污染试算）；幂等标记 `【已完成的裁定（必须遵守，不得改写结局）】` 防二次清洗。
   - **监听器必须 `return` promise**（宿主 emit 逐条 await → 时序乙：当轮必生效）。
   - **preferLast 接线**：改写事件注册时传 `{ preferLast: true }` → `eventMakeLast`（保证改写最后跑、不被后续监听器覆盖），取不到回落 `eventSource.on`。
   - **幂等**：`handledRaws` 集合（按原话记录本回合已清洗，不依赖改写标记）；`MESSAGE_SENT`（新回合）清空；上限 20 条。
   - **硬约束：监听器/`cleanseMessageArray` 必须始终 resolve**（绝不 reject 撒手，否则宿主 `await emit(...)` 永久挂起）；15s 硬超时，超时/失败 resolve 回原输入。
4. **效果层一律走助手**：清洗子会话 `TavernHelper.generateRaw`（成员优先 → 全局回落，来源写自检）；注入 `injectPrompts`；读/写消息 `getChatMessages`/`setChatMessages`；楼层读取 `retrieveDisplayedMessage`。

4.1 **优劣势语义优先级（Linger 裁定，S5）**：**判定产出优先** —— `DiceRequest.advantageState` 以清洗判定的 `advantageState` 为准；配置 `d20.advantageRule` **仅在判定未给出有效值时才兜底**，绝不覆盖判定结果。理由：链路核心价值是「清洗判定 → 掷骰」，配置默认若吞掉判定，掷骰就白算了。
5. **UI**：主窗口直接 DOM（扩展在主窗口；`dom-host.ts` 收口，主窗口返回自身）。
6. **探针**：记录每个事件是否真触发、最近命中事件、最近 payload 摘要（诊断写进 UI，owner 不看控制台）；50 条探针日志不进 UI（docs/09 §5.2 降级）。

## 模块 F：可视化诊断（Visuals / Self-Check）

> 新增（2026-12-05，docs/09 §5.3 精简版，owner 不看控制台）。

1. **浮层自检区**（约 6 行）：
   - 状态机：待清洗 / 已触发 / 已改写 / 失败。
   - 事件源 + 已挂事件（如「已挂 4 个：…」/「未挂上事件（等通道选型）」）。
   - generateRaw 来源：TavernHelper 成员 / 全局函数（回落）/ 未找到 / (待首次清洗)。
   - 事件触发次数（每事件一行）。
   - 最近一次事件收到（payload 摘要）。
2. **楼层式对照条目**：默认显示**原话**，下拉展开润色后提示词 + 判定字段 + 掷骰结果 + 诊断；挂载楼层 → 聊天区 → body 三级。
3. **已删除项**（docs/09 §5.2）：恒 true 的「助手：有/无」；不进 UI 的 50 条探针日志；「事件注册结果」不再污染「最近一次事件收到」行。

