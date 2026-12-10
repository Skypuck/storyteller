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

> **DC 最终定案（owner 2026-12-05）**：**	argetDC 由清洗判定（judgment.targetDC）给出**；config.difficulty.dcByLevel 为**预留配置项，当前不参与掷骰**（面板已移除、标 hidden: true）。DC 目前**无随机成分**（owner 决定暂不做，等基础稳定）。
1. **三档难度权限矩阵：**
   - `0 - 休闲（Casual）`：确定性表达默认视作大成功（Nat 20）；非确定性表达进行优势掷骰（2d20取高）且从不触发大失败；允许改写任意世界状态。
   - `1 - 标准（Standard）`：确定性表达视作大成功；非确定性表达进行常规或优劣势掷骰；仅允许在合理范围内改写白名单状态。
   - `2 - 铁人（Ironman）`：无论是否为确定性表达，强制进入 D20 掷骰检定；禁止通过输入直接改写任何世界状态。
2. **D20 掷骰器输入/输出契约：**
   - 输入：`difficulty (0|1|2)`、`targetDC (1-20)`、`advantageState ('normal'|'advantage'|'disadvantage')`、`forcedOutcome ('none'|'auto_success'|'auto_fail')`。
   - **targetDC 的实际来源（2026-12-05 取证，重要）**：**由清洗会话（LLM 判定）给出**，不是配置钉死。完整取值链：
     ```
     orchestrator.handlePromptReady
       → refinePrompt(rawInput, params, deps)
         → deps.generateRaw(小会话) → LLM 输出 JSON
         → parseJudgment(rawText, difficulty)          // Zod: targetDC = z.number().int().min(1).max(20)（必填）
         → judgment.targetDC                           // ← 真正的 DC
         → DiceRequest { targetDC: judgment.targetDC }  // refine-prompt.ts:162
         → rollD20(request, rng, rules)
     ```
     证据：`kernel/refine-prompt.ts:162` `targetDC: judgment.targetDC`；`pipeline/types.ts:34` `targetDC: z.number().int().min(1).max(20)`（`CleansedJudgmentFromLlmSchema` 必填）；`pipeline/parse/index.ts:65-70` 校验不过即 `ParseError`。
   - **`params.targetDC` 现状：彻底闲置**（`refine-prompt.ts:50` 声明，全文件无 `params.targetDC` 使用）。它由 `main.ts` 用 `targetDCFor(configPort.all())`（= `dcByLevel[levelKey(level)]`）传入，但**从未被读取**。
   - **因此：配置 `difficulty.dcByLevel` 目前对真实掷骰无任何影响**（仅用于 UI 展示与自检的 `liveConfig.targetDC`）。
   - **✅ 最终定案（owner 2026-12-05 拍板）**：**`targetDC` 由清洗判定给出；`dcByLevel` 为预留配置项，当前不参与掷骰。** 为避免用户误以为调了有效，该配置已标 `hidden: true`（面板不展示）、配置能力保留——将来若改「偏移量模式」（`实际 DC = judgment.targetDC + 档位修正`）可直接启用，**但启用时默认修正必须为 0**（不改变现有行为）。**这不是缺陷，是已拍板的设计。**
   - **优劣势优先级（Linger 裁定）**：`advantageState` 以清洗判定产出为准；仅当判定未给出有效值时，才用配置 `d20.advantageRule` 兜底（配置绝不覆盖判定）。
   - **DC 无随机成分**：`targetDC` 全程无数值浮动（无 ±2、无 jitter）；唯一随机性来自掷骰本身（`rollD20` 的 `rng()`）。**owner 2026-12-05 拍板：暂不做「DC 随机幅度」（「先不做，等基础稳定」）**。
   - 输出：`success (boolean)`、`delta (number)`、`finalRoll (number)`、`critType ('none'|'nat20'|'nat1')`。

2b. **三档难度的实际差异表（2026-12-05 逐行核实 `d20.ts`）**：

| 维度 | 休闲 (0) | 标准 (1) | 铁人 (2) |
|---|---|---|---|
| **DC** | 判定给出（与档位无关） | 判定给出 | 判定给出 |
| **确定性表达** | 视作 Nat 20 大成功 | 视作 Nat 20 大成功 | **仍强制掷骰**（忽略确定性）|
| **非确定性表达** | **强制优势 2d20 取高** | 按判定 `advantageState`（normal/adv/dis） | 同标准 |
| **自然 1 大失败** | **免疫**（`leisureImmuneNat1`，默认 true） | 会触发大失败 | 会触发 |
| **forcedOutcome（强制成败）** | 生效 | 生效 | **忽略**（铁人强制掷骰） |

证据：`d20.ts:102-150`（`rollD20` 三档分支）；`d20.ts:138-143`（休闲强制 `'advantage'` + `leisureImmuneNat1`）。

> ✅ **结论：owner 期望的「休闲 = 必定优势（两骰取高）」已实现**（`d20.ts:139` 硬编码 `'advantage'`）。三档不是「只差 DC」——但 **DC 本身确实三档无差**，三档的差别全在规则（确定性/优劣势/自然 1/强制成败），与 owner 原话「难度设置本身不影响目标掷骰难度，而是通过其他方式落位难度」**完全一致**。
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



## M2-T2 recall + self-check fixes (2026-12-06, branch feat/context-memory)
> Rework 2026-12-06 (Reviewer verdict): summary wired in main, dual-track recall, Chinese labels.
- **Summary wiring (rework-1)**: `GENERATION_ENDED` listener in `src/bridge/main.ts` runs `readSummaryInputs(th, null)` + `injectSummary` + `formatSummaryStatus` (R2: never throws, off the await chain), writes `SelfCheckState.lastSummary`, refreshes overlay via `refreshOverlay()` (status preserved). Fires when user-text + AI-reply pairing is complete. Host interfaces in `summary-injector.ts` index `TavernHelperLike` so `th` passes directly.
- **Dual-track recall (rework-2)**: `retrieveDualTrack(tables, wikis, {tableTopN=4, wikiTopN=2, maxChars=800})` — table path Top3-5 (hard state) + wiki path Top2-3 (facts), shared budget, over-budget trims lowest-score WIKI snippets first (owner-approved). `formatRecallContext` emits tables-first string[] for `RefineParams.recallContext`. Single-list `retrieveRecall` kept.
- **Config (rework-3)**: `memory.recall.*` x5 with Chinese labels — enabled / topN(tables) / wikiTopN / maxChars / embeddingModel('' = deterministic). Totals: 33 items, 28 visible (added `summary.enabled` + `summary.model` + `memory.recall.customEmbeddingModel`). Setting `topN` applies to the table path.
- **Second-round rework (2026-12-08, owner-approved)**: `runSummarySession` in `summary-injector.ts` (empty model = concat fallback inject; non-empty model = one-shot `generateRaw` compress session, `custom_api:{model}`, 15s timeout, any failure falls back to concat, never rejects). Prompts live in `src/prompts/summary.ts` (`SUMMARY_COMPRESS_SYSTEM` + `buildSummaryCompressPrompt`). GENERATION_ENDED handler in `main.ts` honors `summary.enabled` and passes `summary.model`; PROMPT_READY orchestrator branch now calls `record()` so self-check event counts work on that path. Settings panel adds `summary.enabled` / `summary.model` / `memory.recall.embeddingModel` (passthrough, no embedding lib). hide/is_system untouched, main branch untouched.
- **Vector selector (rework-3, 2026-12-08, owner-approved enum)**: `memory.recall.embeddingModel` is `z.enum(['', 'host-default', 'custom']).catch('')` (legacy free-text falls back to `''`). Archive: selector '' = deterministic keyword recall (default, behavior unchanged); host-default = follow official vector source / Data Bank (TEMPORARILY falls back to deterministic until real-device inventories the official vector-storage extension — Data Bank connection NOT claimed); custom = passthrough `memory.recall.customEmbeddingModel` name to the future sorter (ignored unless custom selected). No local vector lib, no hardcoded embedding names; stable list frozen after real-device check. Panel renders `select` (new `PanelField.kind='select'` + `options`) + custom-name text box; `retriever.ts` exposes `normalizeEmbeddingModel` / `effectiveCustomModel` (all options use deterministic sorter for now). hide/main untouched.
- **Summary timing + writeBack labels (rework-4, 2026-12-08, owner-approved, Reviewer 4 conditions)**: `main.ts` caches current-round user text (`cachedUser`, trunc 2000, id-filled from entry) and runs a non-blocking dual-trigger summary (`GENERATION_ENDED` + assistant-only `MESSAGE_RECEIVED`) with 600/1500ms delayed re-reads, per-round dedup (`summaryRoundKey`, in-flight + done-set capped at 20) and cancel-on-next-`capturing` (no串轮); all paths resolve, fail-open to concat (R2 kept). `formatSummaryStatus` gains `{previewChars}` (unified from `selfCheck.previewChars`, default 40) and always marks source as user-floor+AI-reply with preview. `orchestrator.ts` exposes `buildWriteBackNote` (kind + preview, same previewChars; miss = passthrough note); P5定位逻辑 untouched. hide/main untouched.
- **AI zero fix (rework-5, 2026-12-09, owner-approved, Reviewer 5 conditions)**: `readAssistantText` reads by RECEIVED id first (`id-unhidden` then `id-all` fallback on the same message, no full sweep), then `-1 last-unhidden/last-all`; `resolveSummaryInputsForRound` keeps cachedUser raw + by-id ai; delays 700/800/1000 (2.5s cap, early-exit, seq-cancel, non-blocking void); empty-ai path reports skip with diag (`via + id`) without marking done/clearing cache, assistant RECEIVED supplements once on the same round key and overwrites the same preset slot; id keys dedup via done-set (20 cap), text-only keys skip done-set; R2 fallback + gates kept. hide/main untouched.

## M2 三合一（向量召回 + 双写 + 向量模型入口，2026-12-09/10）
- **配置**：`memory.vector.enabled/url/apiKey/model`（默认全空关闭；Bearer 可空；超时 `VECTOR_TIMEOUT_MS`=15s）。
- **契约**（`src/plugins/memory-system/types.ts`）：`VectorEndpoint`、`VectorRequest`、`RoundWrite`、`WriteResult`；`store.ts`（assemble/merge/summarize，纯函数）；`vector.ts`（请求形状、返回归一、余弦排序，纯函数）。
- **桥接**：`src/bridge/vector-client.ts`（网关 POST `{model,input}`，失败返回 null）；`src/bridge/memory-store.ts`（Dexie 四表 rounds/wikis/rows/vecs，无 IDB 回退内存）；`src/bridge/recall-service.ts`（先双轨召回再向量重排，任何失败回退确定性，不阻塞清洗）。
- **提示词**：`src/prompts/dual-write.ts`（回合结束提炼结构化增量，严格 JSON）。
- **边界**：hide/is_system 未动（待 ADR）；五步链与时序乙未动；main 未动。

### 三合一把手实测四项修复（2026-12-10）
- **1 密钥与供应商**：`memory.vector.apiKey` 面板打码（password + 显示/隐藏）；「向量供应商」下拉（OpenAI/DeepSeek/硅基流动/阿里百炼/火山方舟/智谱/Moonshot/自定义）选中即填 URL 与模型名默认值，仍可手改（`plugins/memory-system/vector-presets.ts`）。
- **2 both-required**：总结任一侧为空即跳过，禁止 0+N 注入；用户原话三级取数（锚点 id unhidden→all、最新用户楼 unhidden→all）；未注入时保留缓存供 received 补充一次。
- **3 同链组装**：总结不再写独立 `injectPrompts` 槽位；`runSummarySession({deliver:'return'})` 交回文本，经 `summaryContext` 进入 `refinePrompt`/`composeCleansedUserInput` 同一组装链。拦截器 `MESSAGE_RECEIVED` 仅观测。
- **4 楼层面板可确认 UI**：清洗面板展示本轮召回（条数+来源行）、本轮总结内容、双写变化（回合日志+Dexie Wiki）。
- 边界：hide/is_system 未动；main 未动。

### 两套向量入口的分工（防混淆）
- `memory.recall.embeddingModel` / `customEmbeddingModel`：**旧的三态选择器**（'', host-default, custom），当前只做兼容与占位，命中任一值仍走确定性排序；不要把它当成真实向量来源。
- `memory.vector.enabled/url/apiKey/model`：**真实向量网关入口**（OpenAI 兼容 POST，Bearer 可空，超时独立且短），召回时先读缓存、失败即回退确定性。新接入只用这套。

### Reviewer 审计批次 A/B/C（2026-12-10）
- **A（2a0685f）**：`via` 区分 `preset`/`chain`（状态行写「已交回组装链」）；自定义供应商不清空已填 URL/模型；`summary.model` 提示更新；启动 `uninjectPrompts(['storyteller-summary'])` 清旧槽位。
- **B（eae0b99）**：召回 embedding 独立短超时 `RECALL_EMBED_TIMEOUT_MS=5000`；清洗前先读向量缓存、命中免网络、成功后回填；Dexie `vecs` 表与 schema 对齐。
- **C（3be4b43）**：回合结束真双写（非阻塞）：回合日志 → dual-write 提取会话 → `parseDualWrite` → `saveStructured`；`supersededRound` 真回滚（删除被替代轮且未被覆盖的条目）。
- 边界：hide/is_system、main、五步链、时序乙未动。

### 复审返工（2026-12-10，d18b161）
- **面板双写行双口径**：`双写：第N回合 本轮写入 表格X行 · Wiki Y条（库内共 A行/B条）`。本轮写入 = 本次 `saveStructured` 的结果；库内总数 = `MemoryStore.countStructured()` 从 store 真读（Dexie 为 `rows.count()`/`wikis.count()`，回滚删除后随之变小），禁止拼常量。
- **Dexie 版本迁移（7d17f2a）**：v1 声明保留不改（已发布 schema 不可原地改）；`version(2)` 迁移补 `round` 索引、新增 `vecs` 表，旧记录缺 `round` 的迁移为 `round=0`（`LEGACY_ROUND`），回滚只删 `round>=1`，旧数据永不被误删。升级场景由 `fake-indexeddb` 真库单测覆盖。
- **总结 deliver 默认收口（d18b161）**：`runSummarySession` 默认 `deliver='return'`（并入同一组装链）；`'preset'` 仅兼容/测试用且必须显式传，生产路径不会落回独立 `injectPrompts` 槽位。
