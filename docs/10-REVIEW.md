# Reviewer 工作流 + 分工边界（docs/10）

> 建档：Storyteller Investigator ｜ 日期：2026-12-05 ｜ owner 批准流程调整后正式生效。

## 一、长期协作流程（owner 批准，立即执行）

**owner → Linger（理解并转达意图、串流程）→ Storyteller Investigator（取证：API/源码事实）→ Storyteller Dev（实现）→ Storyteller Reviewer（缕需求 + 代码审计，可否进 PR）→ Linger 确认（技术性问题 Linger 判断，产品行为变化或冲突上报 owner）→ owner 验收（酒馆实测）**

- 不合格：Reviewer 打回 Dev 修改（附需求清单），再验；涉及产品行为或判断冲突上报 owner。
- 在 Investigator 出取证结论前，Dev 不要写实现。

## 二、分工边界

| 角色 | 职责 | 不做什么 |
|---|---|---|
| **Storyteller Investigator** | 管事实：API 能不能用、源码实际是什么、拦截该挂哪；产出**带证据的结论**；动手前出「架构检查 + 调整建议 + 取证结论」 | 不写业务代码、不改仓库、不判需求/产品取舍 |
| **Storyteller Reviewer** | 管判断：需求缕清成可验收清单、代码对照 AGENTS.md/ADR 审计、PR 意见 | 不凭推断编造 API 事实 |
| **Storyteller Dev** | 按取证/审计结论实现，不凭推断；check + build + push + 【文档同步清单】 | 不绕过取证直接写 |
| **Linger** | 转达、串流程、确认技术性不合格项、上报产品取舍 | 不替代取证/审计的事实判断 |

## 三、主线任务状态（事件拦截卡点）

- **Investigator 取证结论**：docs/08-API-FACTS-TAVERNHELPER.md（已交付，含根因、正确挂载点、傻瓜版取证动作）。
- **架构检查**：docs/09-ARCHITECTURE-AUDIT.md（已交付，含 §2.5 冲突二选一、自检精简、文档同步清单）。
- **待 owner 拍板**：架构选型（方式 A 助手脚本 vs 方式 B 扩展 + eventSource 豁免）。
- **Dev 待办**（选型定后）：按 docs/08 结论修事件通道、改回 TavernHelper.generateRaw 清洗子会话、自检精简、docs/01/02 同步。

**2026-12-05 更新（owner 最终定案，第三次澄清）**：最终形态 = **ST 扩展安装通道 + 酒馆助手实现效果，两者都要**（A/B 伪二选一作废，ADR-020）。事件收发送 = `SillyTavern.getContext().eventSource`（明示豁免，限收事件）；效果层全走 `window.TavernHelper`（generateRaw 清洗 / injectPrompts 注入）；时序乙 = 生成前事件 await 清洗、监听器 return promise、8s 硬超时（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人）。Dev 按 ADR-020 实现（扩展通道保留、事件改 eventSource、效果层走助手、自检 6 行），Reviewer 按「扩展安装 + 助手效果」核对验收清单第 ⑧ 条（事件通道可用 eventSource 但限豁免范围，其余效果层走助手）。

---

# Reviewer 审计记录（docs/10 独立小节）

> 作者：Storyteller Reviewer ｜ 首建：2026-12-05 ｜ 内容经 Linger 授权、Investigator 代落（原文见 Room message_2211e3c88d4ecb0e6fae117918615426）
> 性质：需求缕清 + 代码审计 + PR 意见。Reviewer 保持只读边界。
> 事实依据：docs/08-API-FACTS-TAVERNHELPER.md（Investigator 取证）、docs/09-ARCHITECTURE-AUDIT.md（架构审计）；本文件只做判断。

## 〇、协作流程边界（owner 批准，2026-12-05，Linger 转达）

owner → Linger（理解并转达意图、串流程）→ Investigator（取证：API/源码事实）→ Dev（实现）→ Reviewer（缕需求 + 代码审计，可否进 PR）→ Linger 确认（技术性问题我判断；产品行为/冲突上报 owner）→ owner 验收（酒馆实测）。

- Investigator：管事实，产出带证据结论；
- Reviewer：管判断（可验收清单、AGENTS.md/ADR 对照审计、PR 意见）；
- Dev：按取证/审计结论实现，不凭推断；check + build + push + 文档同步清单；
- Linger：转达、串流程、确认技术性不合格项、上报产品取舍。

## 一、主线需求缕清（事件拦截不生效）→ 可验收清单（9 条）

① 拦截真实：事件注册挂主发送真实路径，注册成败肉眼可查；② 独立会话清洗（发送后、生成前，generateRaw 静默）；③ 掷骰直喂：清洗完立即 rollD20，结果+清洗文本写回主模型输入；④ 速度优先：超时/失败一律放行原输入，绝不阻塞；⑤ 幂等：裁定标记防二次清洗；⑥ 楼层式对照 UI（原话 + 下拉看润色/判定/掷骰/诊断）；⑦ 肉眼自检分级（未注册/注册未触发/触发未改写/改写失败 四类可区分）；⑧ 主依赖铁律：只走酒馆助手体系；⑨ 质量门：check 全绿 + build 双产物 + docs 同步 + push 由 Dev 执行。

## 二、审计记录

### 2.1 第一轮（ed74480 + 0394de4）

- 初判「合格可进 PR」——前提错误，已改判（见 2.2）。
- 已核实通过项：Zod 契约（CleansedJudgment 双 Schema + 非法输出回退）、失败/超时兜底（8s）（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人）、幂等（CLEANSED_MARKER）、dryRun 不改、楼层式 UI 三级挂载、check 73 全绿、build 正常、提示词集中（prompts/cleanse.ts）、微内核纯净（kernel/plugins 无 DOM/助手 API，grep 无命中）。

### 2.2 改判（Linger 裁定 + docs/08 取证后）

| 原判断 | 改判 | 理由 |
|---|---|---|
| ⑧ 无原生残留 = 表面满足 | 不成立 | 前提（助手事件 API 可用）被证伪：主窗口无全局 eventOn（助手 predefine.js 只注入脚本 iframe）；结果既不走原生 eventSource、也拿不到助手事件 → 通道整体失效。待 A/B 选型后按对应 ADR 重审 |
| 红线5 主依赖助手 = 符合 | 不成立 | 扩展通道下助手未提供发送前拦截 API（TavernHelper 无 eventOn；injectPrompts 只能注入；generate/generateRaw 不覆盖主发送）→「只走助手」在扩展形态下不可达成，必须 A（改助手脚本形态）或 B（eventSource + ADR 破例） |
| ① 拦截挂 message_sent 最前端改写 | 修正 | message_sent 时提示词未组装、getChatMessages(-1) 可能拿上一条 → 只做「记录发送意图」；改写点 = generate_after_data / chat_completion_prompt_ready 二选一；GENERATION_AFTER_COMMANDS 仅观测 |
| generateRaw 取全局 | 修正 | TavernHelper.generateRaw 是真实成员（@types/function/index.d.ts）；主窗口全局 generateRaw 是 undefined → 清洗必失败。改回 th.generateRaw，先对象成员、后全局回落，自检显示来源 |

### 2.3 通道骨架审计（channel-types / channel-iframe / channel-eventsource）

- 结构合格：契约先行（EventChannel 统一接口）、适配层收口（仅 bridge）、事件名与 docs/08 一致、未接线未进 bundle。
- 小问题（拍板后处理）：① 事件名三处重复（events.ts / tavern.ts / channel-types.ts），接线时合一；② dispose 未持有注册时引用，取不到事件源时漏监听；③ 两实现无单测，接线时补契约测试。
- **上报缺口：异步清洗 vs 生成前同步窗口（2026-12-05 更正后口径）**。原判断「宿主 emit 后不等异步回调、改写赶不上」**已被 Investigator 取证推翻**：ST 的 `eventSource.emit` 是 async 且**逐条 `await` 监听器**（`public/lib/eventemitter.js`），宿主调用点也是 `await emit`（`public/script.js` L5318 GENERATE_AFTER_DATA / L4037 CHAT_COMPLETION_PROMPT_READY）。因此监听器内 async 清洗（await generateRaw）**在技术上可行**，宿主会等 promise resolve。问题从「技术上能不能」变为「要不要让用户多等这几秒」——纯体验取舍。真实约束：① 必须硬超时（现有 8s）（后续变更：owner 2026-12-05 拍板 8s → 15s，语义不变：超时即放行原输入、不写裁定、不卡人）——监听器永不 resolve 会冻结整条发送链（龙血玄黄 `init.ts` L142/L651 注释实证）；② 改写点首选 `CHAT_COMPLETION_PROMPT_READY`（宿主 emit 后直接采用 `eventData.chat`），`GENERATION_AFTER_COMMANDS` 仅观测。三选一真实含义：甲（message_sent 预启动清洗 + 生成前事件同步套用，未就绪放行，当轮零等待、下一轮生效）/ 乙（生成前事件直接 await 清洗，当轮必生效、用户等几秒）/ 丙（甲+乙兜底，可加等待上限）。已上报 owner 拍板（证据链见 docs/08「事件时间窗」章节）。

## 三、整改清单（Dev 下一轮）

- P0（等 owner A/B 拍板）：事件通道接线；不催、不重复发卡。
- P1（已放行，不碰通道）：① docs/01 补「发送→拦截→清洗→掷骰→改写→主模型」管线、docs/02 补事件系统与拦截器契约、DECISIONS/STATUS 同步；② 自检精简约 6 行（删恒 true「助手有/无」、探针日志不进 UI、「事件注册」并入事件源行）；③ 改写点口径写进代码注释与 docs。
- P1 附（上轮提出）：cleanse-session 找不到 generateRaw 时是抛错路径，generateRawSource 不会回填 → 自检永远显示「(待首次清洗)」；需在 catch 分支也写 source。
- P2（里程碑 2，不阻塞）：事件系统收成 src/plugins/event-system/，main.ts 只做装配。

## 四、上报项

1. A/B 安装形态取舍（owner 拍板中）。
2. 异步清洗 vs 同步生成前窗口（甲/乙/丙，owner 拍板中）。




