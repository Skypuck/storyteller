# 架构裁定 + 成果裁剪清单（docs/13）

> 作者：Storyteller Investigator ｜ 日期：2026-12-05 ｜ 状态：**方案与清单，本轮不改代码**
> owner 原话：「按丙执行，完成后要裁剪掉现有成果中的不必要部分，免得后续又偏离架构。」
> 全部结论均回源码核实，附文件:行号。**未核实的不写。**

---

# 第一部分：事实基线（先说实话，再谈选型）

## 1.1 内核空转 —— **确认成立**

| 事实 | 证据 |
|---|---|
| `createEngine(config)` 返回值被丢弃 | `src/bridge/main.ts:140` → `void createEngine(config);`（`void` 前缀即明确丢弃；函数体 `:86-89` 构造 kernel、注册 d20 插件后 `return kernel`） |
| 主链掷骰**不走** `kernel.runTurn` | `src/bridge/cleanse-session.ts:210` → `const diceResult = rollD20(request, undefined, options.d20Rules);` —— **直接调用纯函数**，不经过任何 kernel 调度 |
| `runTurn` **零业务调用** | 全仓 grep `.runTurn(`，仅 `src/kernel/EngineKernel.ts:160` 一处**定义**，无任何调用点 |
| `runTurn` 只调度 3/8 个钩子 | `EngineKernel.ts:168` `runHook('on_pre_turn_snapshot')`、`:173` `runHook('on_dice_roll')`、`:180` `runHook('on_prompt_build')`；`on_user_input` / `on_state_validate` / `on_pacing_check` / `on_storyteller_tick` / `on_assistant_output` **仅在类型与钩子名列表（:33-40）出现，无调度代码** |
| 即内核「空转」的准确含义 | 内核**可用但未被使用**：`main.ts` 创建后丢弃实例；实际链路（事件→捕获→清洗→掷骰→写回）全部在 `bridge/` 内手写串联。**D20 插件仍被复用**（`rollD20` 纯函数，`cleanse-session.ts:210`），只是没走 kernel 的钩子调度。 |

## 1.2 六模块实现覆盖率（对照 AGENTS.md / docs/01/02/03 蓝图）

| 模块 | 蓝图内容 | 现状 | 证据 |
|---|---|---|---|
| **A 内核/快照** | 微内核 + 钩子调度 + 快照/回滚 | **有实现但空转**（`EngineKernel` 191 行 + 8 钩子契约 + `saveSnapshot`/`rollbackLastStep`），runTurn 只接 3 钩子且零调用 | `src/kernel/EngineKernel.ts:160-190`；`main.ts:140` |
| **B 提取/D20** | 难度提取 + D20 裁决 | **D20 有实现且真在用**；难度提取只有契约（`DifficultyExtractor`），实现是「固定返回」桩 | `src/plugins/d20-adjudicator/`（103+56+48 行，21 例测试）；`cleanse-session.ts:210` 真调用 |
| **C 节奏/叙事者** | `on_pacing_check` + `on_storyteller_tick` 事件引擎 | **有契约无实现**：`PacingLockStateSchema` / `StoryEventSchema` / 钩子名存在，`src/plugins/` 下**无对应插件** | `kernel/types.ts`（pacing 15 处、storyteller_tick 4 处）；`src/plugins/` 只有 `d20-adjudicator` |
| **D 记忆/Wiki** | IndexedDB(Dexie) + 向量检索 + 长期记忆 | **完全没有**：`package.json` **无 dexie**（只有 zod）；全仓 `indexedDB`/`Dexie`/`vector`/`embedding` **各 0 命中** | `package.json`；全仓 grep 结果 0 |
| **E 事件/拦截** | 事件监听 + 发送前拦截 | **有实现且是主链**：`channel-eventsource`（eventSource 通道）+ `interceptor` + `orchestrator`（7 Port 部件） | `src/bridge/{channel-eventsource,interceptor,orchestrator,ports,cleanse-session,input-source,write-back}.ts` |
| **F 可视化** | 浮层 + 楼层面板 + 自检 | **有实现**：overlay / floor-entry / settings-window / entries / drag / containers | `src/visuals/`（7 文件，约 700 行）；另有 `result-panel.ts` **零引用（死代码）** |

**覆盖率概览**：A 空转、B 半实现（D20 真用/提取是桩）、**C 只有契约**、**D 完全空白**、E 主链、F 完整。

## 1.3 依赖与基础设施现状

| 项 | 状态 | 证据 |
|---|---|---|
| `dexie` | **无** | `package.json` dependencies 仅 `zod` |
| IndexedDB | **无代码** | 全仓 0 命中 |
| 向量检索 / embedding | **无代码** | 全仓 0 命中 |
| 楼层变量 | **无封装**（未用 `TavernHelper.getVariables`，全仓 0 命中） | 全仓 grep |
| 节奏状态机 | **仅契约**（`PacingLockStateSchema`），无运行时状态/调度 | `kernel/types.ts` |
| 事件池 | **仅契约**（`StoryEventSchema`），无实现 | `kernel/types.ts` |

## 1.4 AGENTS.md §2.3「一切皆插件」偏离清单

AGENTS.md §2.3 要求：*「D20 裁决、节奏控制、叙事者、事件系统及扩展玩法必须作为独立插件放在 `src/plugins/` 下」*。

| 应有插件 | 实际位置 | 偏离 |
|---|---|---|
| D20 裁决 | `src/plugins/d20-adjudicator/` | ✅ 合规 |
| **事件系统** | `src/bridge/{channel-eventsource,interceptor}.ts` | ❌ 在 bridge 层，非插件 |
| **清洗会话（提取/判定）** | `src/bridge/cleanse-session.ts` + `src/pipeline/parse/` | ❌ 在 bridge/pipeline，非插件 |
| **写回/注入** | `src/bridge/write-back/` | ❌ 非插件 |
| **UI/自检** | `src/visuals/` | ❌ 非插件（虽合理：UI 不宜做插件） |
| 节奏控制 / 叙事者 | **不存在** | 无从谈插件化 |
| 记忆 Wiki | **不存在** | — |

**即：§2.3 目前只有 1/1 已实现的插件（D20）合规；其余主链路部件全部在 bridge/。这是选型的核心矛盾。**

---

# 第二部分：两份方案（不替 owner 拍板）

## 方案甲：接回内核（`runTurn` 接入主链）

**做法**：`main.ts:140` 的 `void createEngine()` 改为持有 kernel 实例；把「清洗→掷骰→写回」改为通过 `kernel.runTurn()` 的钩子调度（`on_user_input` 做提取、`on_dice_roll` 掷骰、`on_prompt_build` 组文本），清洗/判定/写回各自做成 `IPlugin`。

**改动面**：
| 文件 | 改动 |
|---|---|
| `src/kernel/EngineKernel.ts` | `runTurn` 补齐 8 钩子调度（`on_user_input`/`on_state_validate`/`on_pacing_check`/`on_storyteller_tick`/`on_assistant_output`），或删掉不用的 5 个钩子 |
| `src/bridge/main.ts` | 持有 kernel；主链改为 kernel 驱动 |
| 新增 `src/plugins/{cleanse,write-back,event-system}/` | 3 个新插件 |
| `src/bridge/cleanse-session.ts` / `input-source/` / `write-back/` | 语义迁入插件，bridge 只留酒馆适配 |

**风险（重点）**：
1. **时序乙极易被破坏**：`runTurn` 是 async，必须保证 PROMPT_READY 监听器 `return orchestrator` 的 promise 链能贯穿 kernel 调度；一旦 kernel 内部有 fire-and-forget（现在 `runHook` 是 await 的，但要验证），R1/R2 会退化成「不生效」。
2. **R3/R4 回归风险高**：楼层面板数据源（`message.extra` + reconcile）与配置面板都要重新接一遍 UI 广播。
3. **8 钩子里 5 个当前没用**，接回后要么补实现（节奏/记忆），要么删——等于**要么真做六模块，要么先把契约裁掉**。
4. **工作量估计**：改造+回归测试约 **3–5 个阶段（S 级）**，且须 owner 每阶段复测 R1–R4。C/D 模块仍是空的，接回内核后它们**依然是空契约**。

**收益**：与 AGENTS.md §2.3/§2.1 完全对齐；未来加节奏/记忆有明确插槽。

## 方案乙：改认可当前部件化架构

**做法**：承认「Port 化部件管线（P0–P6）+ Orchestrator 编排」**就是**正式架构；把 `AGENTS.md §2.3` 与 `docs/01/02` 改写为对齐现状。

**要改的文本**：
| 文件 | 改动 |
|---|---|
| `AGENTS.md §2.3` | 「一切皆插件」改为「**核心业务逻辑部件化（Port 契约）+ 插件（可选扩展）**」；明确 `bridge/` 是适配层、`pipeline/` 是纯逻辑层、`plugins/` 用于**可插拔扩展**（D20 是范例） |
| `docs/01-ARCHITECTURE.md` | 用「P0–P6 + Orchestrator」替换/并列 Step 0–6 蓝图；**Step 0–6 蓝图降级为「未来路线图」并明确标注未实现**（避免误导） |
| `docs/02-MODULES-SPEC.md` | 六模块改为「已实现 / 契约待实现 / 未开始」三段 |
| `docs/DECISIONS.md` | 新增 ADR：**部件化架构为正式架构**，内核保留为「未来插件宿主」 |

**内核处置**：
- **保留**（推荐）：`EngineKernel` 作为「未来插件宿主」保留，但**明确标注 `runTurn` 当前未被主链使用**；或
- **删除**：删 `EngineKernel.ts` + 5 个未用钩子契约，只留 `types.ts` 的 Zod 契约（D20 仍用 `DiceRequest/DiceResult`）。

**如何防止「又长出第二套并行路径」**（关键）：
1. **单一装配点**：`main.ts` 是唯一组合根，加一条 lint/test 断言「只有 main.ts 可 new 各 Port 实现」；
2. **禁止旁路**：给 `interceptor` 加类型约束，必须传 orchestrator（现在 `orchestrator` 是可选参数——**这就是 S5 之前回归的成因**，必须改为**必填**）；
3. **删除死代码**（见第三部分），不留「看起来能用」的旧路径；
4. **每加一个「部件」必须走 Port 接口 + 登记在 docs/11**，否则审计打回。

**收益**：0 代码风险，R1–R4 不动；工作量主要在文档（约 1 阶段）。
**代价**：AGENTS.md 要改宪；六模块蓝图正式降级为路线图；C/D 依然空白（但诚实标注）。

## 推荐（供 owner 参考，不替拍板）

**先乙后甲（分两步）**：
1. **本轮走乙**：立刻消除「文档说一套、代码是另一套」的架构漂移（这正是 owner 说的「免得后续又偏离架构」），零代码风险；
2. **未来若要六模块**：在乙的基础上，把 kernel 作为插件宿主重新引入（那时 C/D 模块有真实需求，接回才有意义）。

**理由**：现在接回内核（甲）等于为**尚不存在的 C/D 模块**付改造代价，而当前主链（E/F + D20）已实测通过 R1–R4。先对齐文档、删死代码，风险最低、最能防止再跑偏。

---

# 第三部分：成果裁剪清单（逐条证据；"删了无影响"才可进清单）
> 每条标注：位置 / 为什么可删 / **对 R1–R4 与实测效果的影响**。

## 3.1 死代码 / 空转组件

| # | 项 | 位置 | 判断 | 影响 |
|---|---|---|---|---|
| 1 | **`createEngine` 返回值丢弃** | `main.ts:86-89`（定义）+ `:140`（`void createEngine(config)`） | **可删或接回**：若不接内核，`createEngine` 完整调用是纯浪费（构造 kernel + 注册插件后丢弃） | **无影响**：主链掷骰走 `cleanse-session.ts:210` 的 `rollD20` 纯函数，与 kernel 无关 |
| 2 | **`src/visuals/result-panel.ts`** | 80 行，**零引用**（全仓含 spec 只自身命中） | **可删** | **无影响**：渲染走 `overlay.ts` + `floor-entry.ts` |
| 3 | **`src/bridge/channel-iframe.ts`** | 89 行，零引用（ADR-019 已作废，注释自称「留档不引用」） | **可删**（若需留档放 docs） | **无影响**：ADR-020 后只走 `channel-eventsource.ts` |
| 4 | **`pipeline/session.ts` 的 `CleansingSession`** | `main.ts:292` `new CleansingSession(...)` → `:306` `vizSession.start(rawInput)` **只驱动浮层文案，结果丢弃** | **可删**（**仅删 `session.ts`；`pipeline/types.ts` 与 `parse/` 必须保留**，见 §3.5 Q2）；浮层文案由 `onState.phase` 提供 | **需确认**：若浮层显示「清洗中…当前步骤」，删后需由 onState.phase 接管（不算 R1–R4 破坏，但有视觉变化） |
| 5 | **`src/bridge/ports.ts` 是否重复** | 仅 `orchestrator.ts:20` 引用类型 | 保留（Port 契约） | 无 |

## 3.2 双路径并存

| # | 项 | 位置 | 判断 | 影响 |
|---|---|---|---|---|
| 6 | **`cleanseHandler` 死路径** | `main.ts:303` 定义、`:527` 仍作为参数传给 `installPromptInterceptors`；但 `interceptor.ts:340-341` 在 `orchestrator` 存在时**提前 return**，`cleanseHandler` 不再被执行 | **可删**（连同 `interceptor` 的 `handler` 必填参数一起清）；**但接口改动涉及 `interceptor.spec.ts`** | **无影响**：主链走 `orchestrator.handlePromptReady` |
| 7 | **三代事件通道残留（ADR-018/019/020）** | `channel-iframe.ts`（019 作废）、`events.ts`（仍被 `cleanse-session.ts:17` / `interceptor.ts:26` / `main.ts:27` 引用 —— `EVENTS` 常量与 `getGlobalFn`）、`channel-eventsource.ts`（020 现用） | **删 `channel-iframe.ts`**；`events.ts` **必须保留**（三处引用中：`EVENTS` 常量 + `getGlobalFn` 仍用于 generateRaw 回落），可考虑后续把 `EVENTS` 并入 `channel-types.CHANNEL_EVENTS` 去重 | 删 channel-iframe 无影响（零引用）；events.ts 不动 |
| 8 | **DC 双源尾巴** | 已收敛（`difficulty.targetDC` 零残留），但 `liveConfig.targetDC` 是派生镜像 | **保留**（派生镜像必要），但需注释明确「非配置项」 | 无 |

## 3.3 过度打磨

| # | 项 | 位置 | 判断 | 影响 |
|---|---|---|---|---|
| 9 | **23 项配置中 owner 可能用不到的** | `settings.ts` `SETTINGS_FIELD_META` | **不建议纯删任何一项**（详见 §3.5 Q3）：仅 `cleanse.temperature` / `cleanse.maxChatHistory` / `dice.dcMin` / `dice.dcMax` 属内部参数，建议**面板隐藏（hidden: true）**而非删除。`intercept.scope` 的 `nonTrivial` **已实现**（orchestrator.ts:128-129），保留 | 面板隐藏零影响；若真删需同步清 schema/meta/调用点 |
| 10 | **自检探针是否又长回来** | `overlay.ts:126-145` | 当前 6 行（状态/事件源/读到的输入/写回/generateRaw 来源/触发计数），**未膨胀** | 无（符合 docs/09 §5.3） |

## 3.4 文档腐化

| # | 项 | 位置 | 判断 | 影响 |
|---|---|---|---|---|
| 11 | **docs/01 Step 0–6 蓝图与 §2.5 实际链路并列** | `docs/01:17-52`（Step 0–6 八钩子蓝图）vs 同文档 §2.5 实际链路 | **误导**：Step 0–6 是未实现的蓝图，与真实链路并列会让人以为都做了。**建议：蓝图段落移到文末「未来路线图」并加「未实现」标注** | 无代码影响 |
| 12 | **STATUS.md 三代 ADR 并陈** | `docs/STATUS.md`（ADR-018/019/020 内容混在状态描述） | **建议收口为「现行（ADR-020）+ 历史（018/019 一行带过）」两段** | 无 |

---

## 3.5 删除前置条件与连带影响（Reviewer 三问，必读）

### Q1：删 `cleanseHandler` 的前置条件——**已核实成立**

| 检查点 | 证据 | 结论 |
|---|---|---|
| orchestrator 先于 interceptor 同步创建 | `main.ts:380` `const orchestrator = createOrchestrator({...})`；`:524` `installPromptInterceptors(...)` | 创建早于传入 |
| 两者间无异步窗口 | `main.ts:380-524` 区间**顶层无 `await`**（区间内 `await` 全在 `cleanse: async (rawInput) => {...}` **回调体内**，不阻塞外层） | 恒同步、恒非空 ✅ |
| interceptor 优先级 | `interceptor.ts:340-341` `if (orchestrator) return orchestrator.handlePromptReady(...)` | orchestrator 恒非空 → `cleanseHandler` 恒不执行 ✅ |

### Q2：`pipeline/types.ts` —— **明确保留**

`CleansedJudgment` / `CleansingTrace` 等 Schema 被 **5 处**使用，不可删：`bridge/cleanse-session.ts:3`、`bridge/main.ts:5`、`bridge/ports.ts:17`、`visuals/entries.ts:1`、`visuals/floor-entry.ts:3`。

**只删 `pipeline/session.ts`（`CleansingSession` 类）**；`pipeline/types.ts` 与 `pipeline/parse/` 全保留。

### Q3：23 项配置「owner 永远用不到」的判断

**我的结论：同意 Reviewer，不建议纯删任何一项；若要减负只“降级”不“删”。**

判断依据（三层）：
| 层 | 方法 | 结果 |
|---|---|---|
| ① 运行时是否真的读 | grep 业务代码（排除 config/spec） | 23 项全部命中 |
| ② 是否用户可感知 | 逐项看是否有 UI 或影响可见行为 | **仅 4 项属“内部实现参数”**：`cleanse.temperature`（默认 null 从不传）、`cleanse.maxChatHistory`（默认 0）、`dice.dcMin`/`dice.dcMax`（内部范围常量） |
| ③ 删了是否要重加 | 未来调优（长对话要携带历史、控温、改范围）即用到 | **会重加** |

**理由**：保留成本极低（一条 schema + 一条 meta，无运行开销），「用不到」往往只是「当前轮用不到」。
**若必须减负**：把这 4 项在 `SETTINGS_FIELD_META` 标 `hidden: true`（**面板隐藏、schema 与能力保留**）——面板项减少、零风险。
**另**：`intercept.scope` 的 `nonTrivial` **已实现**（`orchestrator.ts:128-129` 输入过短则跳过），**不是假选项，保留**。

### 连带影响清单（删 `cleanseHandler` 时必须一并处理，否则 tsc 报错）

| 符号 | 现状 | 处理 |
|---|---|---|
| `vizSession` | `main.ts:292` 创建、`:306` `.start()`，仅驱动浮层文案，结果丢弃 | **删除**（浮层文案由 `onState.phase` 提供） |
| `vizSessionOptions` | `main.ts:278` 定义、`:292` 使用 | **删除** |
| `CleansingSession` / `CleansingSessionOptions` import | `main.ts:4` | **删除** |
| **`lastEntry`** | `:159` 声明；**L341/351/364/374 在死路径、L445 在活路径（onState 的 messageId=null 分支）** | ⚠️ **不能全删**：保留声明与 L445 用法，只删死路径的 4 处 |
| `describeSource` | `input-source` 导出，**`main.ts:385` 活路径（capture）在用** | **保留**（不是死代码） |
| `floorEntries` Map | `onState` 活路径使用 | 保留 |

### 测试数预期变化（非回归，须在交付说明写明）

**实测基准：当前 `npx vitest run` = 178 tests / 14 files。**

| 动作 | 测试数 | 说明 |
|---|---|---|
| 现状 | **178** | 实测 |
| 删 `channel-iframe.spec.ts` | -4 | 实测该文件 4 例 |
| 删 `pipeline/session.spec.ts` | -4 | 实测该文件 4 例 |
| 删 `result-panel`（无 spec） | 0 | — |
| 删 `cleanseHandler`（需同步调整相关用例） | 以 Dev 执行后为准 | — |
| **合计预期** | **178 → 170**（-8） | — |

**交付说明必须写明：测试数从 178 → 170 是删除两个已作废文件的用例（各 4 例、共 -8），属**预期下降、非回归**，避免 owner 误判。**

---

# 第四部分：总结（给 owner 一段话）

**事实**：内核造好了但没用（`main.ts:140` 丢弃、`runTurn` 零调用、主链掷骰直接调纯函数）；六模块里只有 D20 裁决和事件/UI 真跑起来了，**节奏/叙事者只有契约、记忆/向量完全空白**（连 dexie 都没装）；§2.3「一切皆插件」目前只有 D20 合规，清洗/写回/事件/UI 全在 bridge。

**选型**：甲（接回内核）能让架构最"正统"，但要为尚不存在的节奏/记忆模块付 3–5 阶段改造代价，且时序乙与 R1–R4 风险高；乙（认可部件化）零代码风险、只需改文档，最符合 owner「免得后续又偏离架构」的意图。**建议先乙后甲**。

**裁剪**（删了不影响 R1–R4 的）：`result-panel.ts`（零引用）、`channel-iframe.ts`（作废）、`createEngine` 空转调用（若无甲）、`cleanseHandler` 死路径、`intercept.scope` 的假选项 `nonTrivial`。**需确认再删**：`pipeline/session.ts` 的 `CleansingSession`（浮层文案可能受影响）。**文档**：docs/01 蓝图降级标注、STATUS 三代 ADR 收口。
