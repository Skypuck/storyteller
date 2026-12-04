# 架构审计 + 自检区条目审计（第一次）

> 作者：Storyteller Investigator ｜ 日期：2026-12-05
> 性质：架构审计记录（docs/ 首次建档）。后续每次审计在此追加。
> 依据：`E:\Storyteller\AGENTS.md`（宪法）、`docs/01-ARCHITECTURE.md`、`docs/02-MODULES-SPEC.md`、`docs/DECISIONS.md`（ADR-001~016）、当前 `src/` 源码。

---

## 〇、长期固定协作工作流（owner 确认，2026-12-05）

1. **动手前审计**（调查员）：出「架构检查 + 调整建议 + API 取证结论」——项目是否仍符合 AGENTS.md 与既定设计，实现该怎么落。
2. **Dev 实现**：按调查员结论写，不凭推断。
3. **写完审计**（调查员）：对照既定架构核对——是否漂移、是否引入新问题、自检面是否精简。
4. **PR 判断**：
   - 审计合格 → 进 PR。
   - 审计不合格 → 先由 Linger 确认一次（技术性问题：架构漂移、自检冗余、代码写法偏离 AGENTS.md）→ Dev 修改 → 调查员再验。
   - 涉及产品行为变化（用户看得见的效果变了）或调查员与 Linger 判断冲突 → 上报 owner 拍板。
5. **owner 验收**：酒馆实测。不过则退回调查员重新取证，一轮闭环。

角色分工：Linger（转达意图/串流程/确认技术性不合格项/上报产品取舍）；Investigator（动手前审计 + API 取证 + 写完审计 + 自检项精简核查）；Dev（按结论实现 + check/build/push + 【文档同步清单】）；owner（酒馆实测验收 + 产品取舍拍板）。

---

## 一、审计结论（先给答案）

**1. 微内核纯净性红线（§2.1）——当前通过。** `src/kernel/`、`src/plugins/` 未见任何 `window` / `document` / DOM / 酒馆全局 API 引用（逐文件 grep 无命中；`EngineKernel.ts` 的 `Math.random` 与 `Date.now` 属 JS 标准库，不违反「不得出现酒馆全局 API」）。

**2. 适配层收口红线（§2.2）——总体通过，有一处越界。** DOM 与酒馆交互集中在 `src/bridge/` + `src/visuals/`；但 `src/bridge/extension-entry.ts` 通过 `SillyTavern.getContext()` 拿 `renderExtensionTemplateAsync` 渲染 settings.html，且 `main.ts` / `events.ts` 直接读 `globalThis['parent']`、`window` 级全局——**这些是 bridge 层，允许**。真正的问题在「事件注册通道」本身（见四）。

**3. 一切皆插件红线（§2.3）——部分漂移。** 当前插件只有一个 D20 裁决器（`src/plugins/d20-adjudicator/`），符合。但**清洗会话**（`src/pipeline/`）、**掷骰注入/改写**（`src/bridge/cleanse-session.ts`、`interceptor.ts`）、**楼层 UI**（`src/visuals/`）都游离在插件体系之外，由 `main.ts` 直接串联——它们是「主链路组件」不是「插件」，与 §2.3「D20 裁决、节奏控制、叙事者、事件系统及扩展玩法必须作为独立插件」有出入（事件系统本应是插件，现在是 main.ts 里的一堆事件监听）。**属轻微漂移，建议在里程碑 2 把事件系统收成插件**（不阻塞当前修复）。

**4. 提示词集中管理（§2.4）——通过。** `src/prompts/cleanse.ts`、`d20-inject.ts` 集中存放；未发现硬编码散落。

**5. 主依赖酒馆助手（§2.5）——事件通道有明示豁免（最终定案，owner 2026-12-05 第三次澄清）。** 最终形态 = **ST 扩展安装 + 酒馆助手实现效果**（owner 原话「我要的是能通过酒馆插件系统安装，但是通过酒馆助手实现效果的」）。主窗口有 `window.TavernHelper`（含 generateRaw/injectPrompts/tavern_events 常量），但无全局 eventOn/tavern_events（仅 iframe predefine 注入）；因此**事件收发送 = `SillyTavern.getContext().eventSource`（唯一豁免，限收事件一项，ADR-020）**，其余效果层（清洗/注入/读改写消息/UI）全走助手。ADR-018/019 作废，以 ADR-020 为准。

**5b. 时序可行性（第二条待拍板项，2026-12-05 Investigator 取证补充）——「异步清洗赶不上同步窗口」在 ST 1.19.1 上不成立。** Reviewer 曾担忧「监听器里 await 清洗，改写会发生在主模型读走之后」；取证推翻了这一前提：ST 的 `eventSource.emit` 是 `async` 且**逐条 `await` 监听器**，宿主调用点也 `await emit`。因此监听器里 `return` 一个 promise（await 清洗）**可行，宿主会等它 resolve**。问题从「技术上能不能」变为「要不要让用户多等这几秒」——纯体验取舍。证据：
   - `public/lib/eventemitter.js`：`EventEmitter.prototype.emit = async function (event) { ... await listeners[i].apply(this, args); ... }`（逐条 await；注意 `emitAndWait` 是**不 await** 的同步版，ST 生成流程用 async `emit`）；
   - `public/script.js` L5318：`await eventSource.emit(event_types.GENERATE_AFTER_DATA, generate_data, dryRun);` 之后才 `finishGenerating()` 读 prompt 调 API；
   - `public/script.js` L4037：`await eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY, eventData); prompt = eventData.chat;` 之后**直接采用** eventData.chat，并带 `eventAbortController.signal.throwIfAborted()` 兜底。
   - 因此**改写点首选 `CHAT_COMPLETION_PROMPT_READY`**（宿主直接采用 eventData.chat），`GENERATION_AFTER_COMMANDS` 仅观测。
   - **两条硬约束（实现必须遵守）**：① 必须硬超时（当前 15s）——监听器永不 resolve 会冻结整条发送链（龙血玄黄 `init.ts` L142/L651 注释实证）；② 超时/失败一律放行原输入。
   - **（2026-12-05 最终定案）**：owner 澄清 A/B 是伪二选一，最终形态 = **ST 扩展安装 + 助手实现效果**。事件收发送经 `SillyTavern.getContext().eventSource`（ADR-020 明示豁免，限收事件），效果层全走 `window.TavernHelper`（generateRaw 清洗 / injectPrompts 注入 / getChatMessages 读改写）；时序乙 = 生成前事件 await 清洗、监听器 return promise、15s 硬超时。ADR-018/019 作废，以 ADR-020 为准。

**6. 自检区条目——存在冗余（见五），建议精简。**

---

## 二、架构漂移细项（本轮改动 vs 既定设计）

### 2.1 「拦截/清洗/注入」几轮改动是否偏离 AGENTS.md 红线

| 改动 | 是否偏离 | 说明 |
|---|---|---|
| generateRaw 钩子（ADR-013，已废弃） | 方向性偏离 → 已废弃 | docs/07 §九实测：主发送不走 generateRaw；拦截点选错 |
| 事件拦截（ADR-014/015，当前） | **通道错误（事实）** | 挂了 4 个事件名都对，但注册入口 `getGlobalFn('eventOn')` 在主窗口不存在 → 全注册失败（docs/08 结论一）。这解释了 owner 两次「0 触发」 |
| 楼层式对照层（owner 要求，非漂移） | 无偏离 | 属 UI 需求，落在 visuals/ |
| 自检区（owner 要求，非漂移） | 无偏离 | 诊断 UI；但条目数量膨胀（见五） |

### 2.2 与 docs/01、02 的一致性

- `docs/01-ARCHITECTURE.md` 描述的执行管线（快照→掷骰→注入）与 `src/pipeline/` 实现一致；但 **`docs/01`/`docs/02` 里没有「事件拦截」与「独立会话清洗」的架构描述**——ADR-013/014/015 已经改了核心链路（拦截→清洗→掷骰→改写→主模型），**文档未同步**。这是文档腐化，需在本次交付一并更新（见「调整需求」）。

---

## 三、调整需求（供 Storyteller Dev 实现时遵循）

1. **事件注册通道修复（最高优先）**：`src/bridge/events.ts` 的 `registerEvent` 改为从 `SillyTavern.getContext().eventSource` 注册（`eventSource.on` / `makeLast` / `once`），事件名用 `eventTypes` 或 docs/08 第二节枚举；`getGlobalFn('eventOn')` 保留仅作「助手脚本模式（iframe）」兼容探测，**扩展模式不再依赖它**。挂载点按 docs/08 结论：`GENERATE_AFTER_DATA` 或 `CHAT_COMPLETION_PROMPT_READY` 做改写，`MESSAGE_SENT` 只做记录，`GENERATION_AFTER_COMMANDS` 只做观测。
2. **§2.5 冲突二选一（owner 拍板后执行）**：A. 改造成助手脚本（走 iframe 全局 eventOn，完全合规）；B. 扩展通道 + eventSource 豁免（需 ADR 明确「事实妥协」）。**在 owner 拍板前，Dev 按 1 先修（eventSource 是两条路都要用到的收事件能力：A 的 iframe eventOn 内部也是 eventSource.on，B 直接就是 eventSource.on）。**
3. **文档同步**：本次修复后更新 `docs/01-ARCHITECTURE.md`（加入「发送→拦截→清洗→掷骰→改写→主模型」管线）、`docs/02-MODULES-SPEC.md`（事件系统/拦截器契约）、`docs/DECISIONS.md`（新增 ADR：eventSource 通道决策）、`docs/STATUS.md`（进展 + 自检精简）。
4. **自检区精简**（见五），按「精简后设计」实现。
5. **里程碑 2 方向**：把事件系统收成 `src/plugins/event-system/` 插件（对齐 §2.3）；`main.ts` 只做装配，不再手写一串事件监听。

---

## 四、与 docs/07 的结论差异（勘误）

docs/07 §十/§十一 的结论「eventOn 不在 TavernHelper 上，而是父窗口/window 的全局函数，狐神抚实证可用」**部分正确、前提缺漏**：

- ✅ 正确：`window.TavernHelper` 上确实没有 eventOn；`eventOn` 确实是全局函数声明（@types/iframe/event.d.ts）。
- ❌ 缺漏：**这个全局 eventOn 只存在于助手创建的脚本 iframe 里**（`src/iframe/predefine.js` 注入），狐神抚能取到是因为它是**助手脚本**（运行在 iframe）；ST 扩展通道的 Storyteller 运行在主窗口，`getGlobalFn('eventOn')` 恒 undefined → 注册全失败。**docs/07 把「狐神抚在 iframe 里能用」误推广成「扩展模式也能用」。**
- **勘误定案（2026-12-05 owner 拍板后）**：扩展模式下正式改走 `SillyTavern.getContext().eventSource`（ADR-018 明示豁免），不再依赖全局 `eventOn`；`getGlobalFn('eventOn')` 仅保留作「助手脚本模式（iframe）」兼容探测。docs/07 的「狐神抚方式可推广到扩展模式」结论**作废**。
- 修正：扩展模式下正确通道是 `SillyTavern.getContext().eventSource`（龙血玄黄插件模式实证）。

---

## 五、自检区条目审计（owner 反馈：自检项越来越多、怀疑冗余）

### 5.1 当前自检区条目来源清单（文件+位置）

自检区渲染在 `src/visuals/overlay.ts` L121-131（`selfCheckHtml`），数据来自 `src/bridge/main.ts` 的 `SelfCheckState`：

| # | 自检条目 | 产生代码 | 性质 |
|---|---|---|---|
| 1 | 助手：有/无 | `main.ts` L162 `selfCheck.tavernHelper = true`（**恒 true**，因为 `requireTavernHelper` 失败早退，能走到这里必然有助手） | **冗余（恒 true）** |
| 2 | 状态机：待清洗/已触发/已改写/失败 | `main.ts` L178 `setStateMachine`；置位点：`cleanseHandler` 成功置「已改写」、失败置「失败」、事件回调置「已触发，待清洗」、初始「待清洗」 | 真诊断（反映清洗链路走到哪） |
| 3 | 事件触发次数（每事件一行） | `main.ts` L166-176 `bumpEvent` + `interceptor.ts` 探针 `record()` | 真诊断（区分注册成功不触发 vs 触发） |
| 4 | 最近一次事件收到（payload 摘要） | `main.ts` L171 `lastPayload`；`interceptor.ts` 各 `record(event, detail)` | 真诊断（看出事件 payload 结构） |
| 5 | 事件注册结果（成功（…）/失败） | `main.ts` L179-184 `setEventRegSummary` → 拼进 `lastPayload` | **有信息量但位置错**：塞进 `lastPayload` 字符串，污染「最近一次事件收到」行；应独立成一行 |

**另**：`interceptor.ts` 探针 `records` 数组最多 50 条（`records.shift()`），`main.ts` `getInterceptDiagnostics().records` 返回全部——**这个 50 条探针日志不进 UI**（UI 只显示计数 + lastPayload），是纯 console 日志，**属「只输出不看」，可删或降级**。

### 5.2 逐项判断（真诊断 / 冗余）

| 条目 | 判断 | 理由 |
|---|---|---|
| 助手：有/无 | **冗余** | 恒 true（无助手直接早退显示错误浮层，不会走到自检）。删 |
| 状态机 | **真诊断，保留** | 能区分「待清洗/已触发/已改写/失败」四态，owner 一眼看出链路断点 |
| 每事件触发计数 | **真诊断，保留** | 核心：区分「注册失败(0) / 注册成功不触发(0) / 触发了(n>0)」 |
| 最近一次事件 payload 摘要 | **真诊断，保留** | 看出 payload 结构（如「找到用户消息（12 字）」） |
| 事件注册结果 | **保留，但独立成行** | 修复 eventSource 通道后，注册几乎必成功，此项应显示「事件源：eventSource / 已挂 N 个事件」，与「触发计数」解耦 |
| 50 条探针日志 | **冗余，删/降级** | 不进 UI，仅 console；owner 不看控制台 |

### 5.3 精简后设计（供 Dev 实现）

```
自检
· 事件源：eventSource（已挂 4 个：generate_after_data / chat_completion_prompt_ready / message_sent / GENERATION_AFTER_COMMANDS）
· 状态：已触发，待清洗
· 事件触发次数：
  · generate_after_data：3 次
  · chat_completion_prompt_ready：2 次
  · message_sent：1 次
  · GENERATION_AFTER_COMMANDS：0 次   ← 0 但注册成功 = 该事件没被宿主派发（区别于注册失败）
· 最近一次事件收到：找到用户消息（12 字）
```
（6 行左右；删「助手：有/无」；「事件注册结果」并入第一行事件源；探针日志不进 UI。）

---

## 六、仍未核实

1. **owner 安装方式**：README 方式 A（ST 扩展通道，主窗口）还是方式 B（助手全局脚本，iframe）？方式不同，事件通道结论相反（方式 B 下全局 eventOn 存在）。需 owner 确认。
2. **实际酒馆 ST 版本**：是否 ≥1.13.15（影响 `GENERATE_AFTER_DATA` 的 dry_run 参数）。
3. **改 prompt/chat 数组后宿主是否采用**：需真实酒馆实测（docs/08「仍未核实」第 3 条）。



