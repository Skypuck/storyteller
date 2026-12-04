# 新内核落位方案（docs/14，v2 — 按 Reviewer 硬要求修订）

> 作者：Storyteller Investigator ｜ 日期：2026-12-05 ｜ 状态：**方案，本轮不改代码**
> 裁剪已执行：`af37a88` 已推送，**170 测试全绿**，`result-panel.ts` / `channel-iframe.ts` / `pipeline/session.ts` 已删除。
>
> ## 本文三条自我约束（Reviewer 硬要求，逐条遵守）
> 1. **不把新旧内核混为一谈**：新内核 = **把现在跑通的这条链正名为内核**；**不是**改造 `EngineKernel`、**不是**恢复 `runTurn` 调度。
> 2. **五要素逐项对应现有部件**，不凭空重写。
> 3. **`orchestrator` 归不归内核 —— 明说 + 给理由**（见 §2.2）。

---

## 一、五要素 → 现有部件（逐项对应，可直接核对）

owner 定义（唯一依据）：「内核的意义在于实现**小会话通过一定的推理和工具链调用修剪并回复有效的提示词**。」

| # | 要素 | 现有部件（文件） | 关键证据 | 纯净性 |
|---|---|---|---|---|
| 1 | **小会话** | `src/bridge/cleanse-session.ts` `runCleansingSession` → `generateRaw`（`should_silence:true`、`max_chat_history:0`、`ordered_prompts`） | `cleanse-session.ts:143-210`；`resolveGenerateRaw` 成员优先→全局回落 | **碰宿主**（唯一） |
| 2 | **推理** | 同上：`CLEANSE_SYSTEM_PROMPT` + `buildCleanseUserPrompt` → LLM 产出 `CleansedJudgment` | `src/prompts/cleanse.ts:12/31`；`cleanse-session.ts` 组装与 Zod | 模板纯 |
| 3 | **工具链调用** | `src/plugins/d20-adjudicator/d20.ts` `rollD20(request, rng, rules)` | `cleanse-session.ts:210` 实际调用；纯函数、21 例测试 | **纯** |
| 4 | **修剪** | `src/pipeline/parse/`（`extractJsonObject` 容错提取 + `parseJudgment` Zod 校验） | `pipeline/parse/index.ts`（67 行，只 import zod+types，已核实） | **纯** |
| 5 | **回复有效的提示词** | `src/bridge/write-back/`（`writeBack` 前缀定位改写）+ `composeCleansedUserInput`（裁定文本组装） | `write-back/index.ts:83`；`prompts/cleanse.ts:47` | **纯** |

**即：新内核 ≡ 这 5 项组成的链，无一项需要新写逻辑。**

## 二、边界裁定（Reviewer 要求逐条回应）

### 2.1 明确不属于内核

| 部件 | 结论 | 理由 |
|---|---|---|
| `orchestrator.ts` | **不属于内核 =「内核的调用者 / 壳」** | 看 `OrchestratorDeps` 实际定义（`orchestrator.ts:22-42`）：它把能力全部**注入进来**：`capture`（P1）/ `cleanse`（P2）/ `adjudicate`（P3+P4+P5 合成）/ `writeBack`（P5）/ `config` / `onState`（UI 广播）。**编排器自己一行推理/修剪/工具链逻辑都没有**——它只做 for 循环、try/catch、超时、inFlight 互斥、emit。按 owner 定义「内核 = 修剪并产出提示词」，它落在定义之外。**且必须在外**：内核要保持可单测（`refinePrompt` 纯注入），编排天然依赖时序与 UI 广播，属外壳。 |
| `visuals/*`（UI/自检/楼层面板/设置面板） | **不属于内核** | 旁路展示；owner 已明确排除 |
| `channel-eventsource.ts` / `interceptor.ts` | **不属于内核** | 纯传输/拦截（收事件、转发 payload、探针），无内核语义 |

### 2.2 需要说明的两个

| 部件 | 结论 | 理由 |
|---|---|---|
| `input-source/` | **不属于内核，是「内核的入口适配器」** | 它只回答「本轮玩家原话是什么」（三级取法 + 锚点单调性），**不推理、不修剪、不产提示词**。但它是内核的天然上游入口——建议在 `RefinedPrompt` 的调用方（orchestrator）里调用它，然后把它产出的 `CapturedInput.text` 喂给 `refinePrompt()`。**即：input-source 在「壳」侧，是内核的输入适配器。** |
| `config/settings.ts` | **横切关注点，不属于内核** | 参数供给。内核**通过 `KernelDeps`/入参**接收所需参数（timeout、规则、prefixLen 等），自己不 import config——这样内核可脱离配置单测。 |

### 2.3 边界图（一句话记住）

```
[事件通道] → [input-source] → ┌──────────── 内核 runKernel/refinePrompt ────────────┐
   (壳)          (壳/入口适配)  │ prompts(推理) → 小会话 → parse(修剪) → d20(工具链) → write-back(产提示词) │
                              └──────────────────────────────────────────────────────┘
                                        ↑ 由 orchestrator(壳) 调用，deps 注入 generateRaw
                              [orchestrator 编排] → [visuals UI]
                                   (壳)                  (壳)
```

---

## 三、三选一（按 Reviewer 的判断细化）

### ① 仅文档定义 —— 代价最低，**但不推荐**

| 利 | 弊（Reviewer 指出的正是要害） |
|---|---|
| 半天文档、零代码风险 | **代码里找不到「内核」的对应物**；后续 Agent grep `kernel/` 只会找到旧 `EngineKernel`（若保留）或空目录 → **再次困惑 → 再次漂移**。这几轮的漂移根因就是「文档说一套、代码是另一套」。 |

### ② 目录归位 —— **有硬伤，不推荐**

| 利 | 硬伤（Reviewer 指出，我核实成立） |
|---|---|
| 边界可被 grep/lint 强制 | **`cleanse-session.ts` 依赖 `TavernHelper.generateRaw`（bridge 能力）**，搬进 `src/kernel/` 直接**违反 §2.1 微内核纯净性**（§2.1 明文禁 `window`/DOM/酒馆全局 API）。要合规必须同时做**接口倒置**（把 `generateRaw` 抽成 Port 从外部注入）——那是大改，且与本次「低风险收口」的目标相悖。 |

### ③ kernel 门面 + **语义明确的单一入口** —— **推荐**

**关键：不是 `export *`，而是一个真正串起五要素的函数。**

```ts
// src/kernel/index.ts
export { refinePrompt } from './refine-prompt';
export type { KernelDeps, RefinedPrompt, RefineError } from './refine-prompt';

// src/kernel/refine-prompt.ts
export interface KernelDeps {
  /** 唯一宿主能力：静默独立小会话。由桥接层注入（TavernHelper.generateRaw 成员优先→全局回落）。 */
  generateRaw(config: GenerateRawConfigLike): Promise<unknown>;
}

export interface RefinedPrompt {
  /** 修剪后的结构化判定（parse + Zod 的产物） */
  judgment: CleansedJudgment;
  /** 工具链结果（d20） */
  diceResult: DiceResult;
  /** 产出的有效提示词（将写回主模型的文本） */
  writeBackText: string;
  /** 诊断：实际使用的 generateRaw 来源 */
  generateRawSource: GenerateRawSource;
}

/** 内核唯一入口：小会话 + 推理 + 工具链 → 修剪并产出有效提示词。 */
export async function refinePrompt(
  rawInput: string,
  params: RefineParams,     // difficulty / targetDC / d20Rules / timeoutMs / temperature / customApi
  deps: KernelDeps,
): Promise<RefinedPrompt>;
// 内部：buildCleanseUserPrompt(推理) → deps.generateRaw(小会话) → parseJudgment(修剪)
//       → rollD20(工具链) → composeCleansedUserInput(产出提示词)
```

**满足 Reviewer「不得形式主义」的要求**：`refinePrompt` 的名字、签名、返回类型都直接表达 owner 定义的那句话；调用方（orchestrator）只需 `const r = await refinePrompt(text, params, { generateRaw })`。

> **重要实证（反驳「新增抽象层」质疑的最有力证据）**：现在 `orchestrator` 的 `adjudicate` 老早就把「P3 解析 + P4 掷骰 + P5 组装写回文本」**合成一步**了（`orchestrator.ts:27` 注释原文：「合成一步，避免编排器知道数据结构细节」）——这恰好说明：**它们本来就是一条内核链，只是现在被拆成 `cleanse`/`adjudicate`/`writeBack` 三个注入点在编排器里串**。
> 所以 `refinePrompt` **只是把这三个合成回一个语义函数、不新增任何逻辑**；它**不是**「新增一层抽象」，而是**把已存在的三个注入点合回它们本来的整体**。代码量：现有五步全部复用，新增的只是函数签名与参数传递（约 80–120 行胶水，无新业务逻辑）。

| 利 | 弊 |
|---|---|
| **「内核」有实体**（`src/kernel/refine-prompt.ts` + 单一入口），语义与 owner 定义一字对应 | 需新增一个 `refine-prompt.ts`（约 80–120 行，**只是把现有 5 步串起来，无新逻辑**） |
| **不违反 §2.1**：`src/kernel/` 内只 import 纯部件（`prompts` / `pipeline/parse` / `plugins/d20` / `write-back`），唯一宿主能力 `generateRaw` 以 `deps` 注入 | `orchestrator` 需要改一次：把原本分别注入的 `cleanse`/`adjudicate`/`writeBack` 三段**收拢为一次 `refinePrompt` 调用**（这是**提炼、不是新增**，见上方实证） |
| **零回归**：现有部件位置与测试全部不动（170 测试不改） | — |
| **现有 `cleanse-session.ts` 降级为「宿主适配器」**：只提供 `generateRaw` 的解析与注入（`resolveGenerateRaw`），不再承担编排 | 需保留其单测（改成测 `deps` 注入正确） |

---

## 四、推荐（①/②/③ 择一）

**推荐 ③，并且明确拒绝 ①②**：
- **拒绝 ①**：代码无实体 → 漂移会重演（本轮漂移的根因）。
- **拒绝 ②**：`cleanse-session` 碰宿主 → 违反 §2.1，需大改接口倒置，风险高。
- **选 ③**：内核有实体（`refinePrompt`）、语义明确、内核目录纯净（deps 注入）、零回归、且天然为将来「升级到 ②」留路（届时只把纯部件挪进 `kernel/`，`refinePrompt` 签名不变）。

---

## 五、旧 `EngineKernel.ts` 处置 —— **删除（同步删 spec，170 → 162）**

| 选项 | 结论 | 理由 |
|---|---|---|
| **删除**（推荐） | ✅ | owner：「旧内核完全无用就可以不考虑接回」。实测：`runTurn` 零调用、`createEngine` 返回值已丢。**Reviewer 指出的风险成立**：保留＝留一个「看起来能用其实没用」的东西，正是这次要裁掉的毛病。 |
| 保留但标注 | ❌ | 同上，标注也挡不住误用 |
| 只留契约 | ⚠️ 部分采用 | `kernel/types.ts` 的 Zod 契约**必须保留**（`DiceRequest`/`DiceResult`/`DifficultyLevel` 被 d20、parse、cleanse-session、visuals 使用）——但这属于「保留契约」，不是「保留内核」。 |

**删除范围（精确，Dev 下一轮执行）**：
- 删 `src/kernel/EngineKernel.ts`（191 行）
- 删 `src/kernel/EngineKernel.spec.ts`（**实测 8 例**）
- 删 `src/bridge/main.ts` 的 `createEngine` 函数 + `EngineKernel` import + `createD20AdjudicatorPlugin` import/装配（实测仅 main.ts:3/87 使用）
- 删 `src/plugins/d20-adjudicator/index.ts` 的 `createD20AdjudicatorPlugin`（`IPlugin` 装配层，仅服务旧内核；见 §六 3.3a）；**保留 `d20.ts`（内核工具链纯函数）**
- **保留** `src/kernel/types.ts`（Zod 契约）+ `src/plugins/d20-adjudicator/d20.ts`（内核工具链）
- **测试数：170 → 162**（-8，预期下降、非回归，交付说明必须写明）

---

## 五之二、`IPlugin` 孤儿类型处置（落位执行的**第二动作**，非阻塞）

> 前置：旧 `EngineKernel.ts` 删除后，一组「只为钩子调度服务」的类型会变成零使用方的孤儿。
> **Linger 裁定：采纳 Reviewer 选项 A（一并删除）**——理由与删旧内核一致：留着就是留一个「看起来能用其实没用」的东西，而未来 Agent 会真的去写 `IPlugin`。
> **列为第二动作（在删旧内核之后），非阻塞**：owner 可先拍板落位形态 ③，此项随后执行。

### 实测使用方（逐项 grep 确认，非照抄清单）

| 类型 | 使用方（实测） | 删 `EngineKernel.ts` 后 | 处置 |
|---|---|---|---|
| `IPlugin` | `EngineKernel.ts` / `EngineKernel.spec.ts` / `types.ts`（定义）/ **`plugins/d20-adjudicator/index.ts:1,55`** | 后者是 `createD20AdjudicatorPlugin` 装配文件，**也在必删清单里** | **删** |
| `PluginMeta` | `EngineKernel.ts` / `types.ts` | 零使用 | **删** |
| `PluginMetaSchema` | `EngineKernel.ts` / `types.ts` | 零使用 | **删** |
| `HookFn` | `types.ts`（定义）/ **`plugins/d20-adjudicator/index.ts:1,50`** | 随 d20 装配文件删 | **删** |
| `HookName` | `EngineKernel.ts` / `types.ts` | 零使用 | **删** |
| `HOOK_RESULT_SCHEMAS` | `EngineKernel.ts` / `types.ts` | 零使用 | **删** |
| `TurnInput` / `TurnResult` | `EngineKernel.ts` + `EngineKernel.spec.ts` / `types.ts` | 零使用 | **删** |
| `UserInputExtractionSchema` | **仅 `types.ts`**（3 处均为定义/自引用） | 零使用 | **删**（仅服务钩子的契约） |
| `PacingCheckResultSchema` | **仅 `types.ts`** | 零使用 | **删** |
| `StoryEventSchema` | **仅 `types.ts`**（7 处均在本文件） | 零使用 | **删** |
| `StateMutationProposalSchema` | **仅 `types.ts`**（3 处） | 零使用 | **删** |

### ⚠️ 必须保留的契约（实测被广泛使用，**删了会编译失败**）

| 类型 | 实测使用方数 | 使用方 |
|---|---|---|
| `DiceResult` | **80 处** | cleanse-session / main / orchestrator / ports / d20 / entries / floor-entry / d20-inject 等 |
| `DiceRequest` | **31 处** | cleanse-session / ports / d20 / d20-inject / index 等 |
| `DifficultyLevel` | **15 处** | cleanse-session / ports / settings-window / index 等 |
| `EngineContext` | 9 处 | `EngineKernel.ts`(必删) / `types.ts`(定义) / **`d20-adjudicator/index.ts:1`**(必删) → 删完零使用 |

> `EngineContext` 需单独判定：实测只在（将删的）旧内核与 d20 装配文件中使用 → 随二者一并删；若执行时发现残留引用，则保留并标注。

### §2.3 的 3.3 改写（替换原文，消除「承诺无法兑现的能力」）

> 3.3 **内核（Kernel）**：定义 =「小会话通过推理与工具链调用，修剪并产出有效提示词」。唯一入口 `src/kernel/refinePrompt()`；内核内**严禁** `window`/`document`/DOM/酒馆全局 API，宿主能力一律以依赖注入（`KernelDeps`）提供。
>
> 3.3b **插件是一种预留形态**：当前**无插件调度器**（`EngineKernel` 已删）。未来若需要内核调度型扩展（节奏控制 / 叙事者 / 记忆 Wiki），**先由 ADR 决定是否重建 `IPlugin` 调度**。**在此之前不得声称支持 `IPlugin` 注册。**

**为什么必须这么改**：原 3.3 写「可按 `IPlugin` 契约注册」，而删掉 `EngineKernel` 后代码里**已无调度器** → 文档承诺了无法兑现的能力，这是比重复代码更危险的陷阱（未来 Agent 会真的照文档写 `IPlugin`，然后发现挂不上）。

---

## 六、`AGENTS.md §2.3` 改写（按 Reviewer 要求，不写成空话）

### 改写文本（建议直接替换 §2.3 原文）

> **3. 部件职责与替换形态**
>
> 3.1 **一切有业务逻辑的部件，必须边界清晰、可独立替换**——即：只通过显式接口被调用，不跨部件读写对方私有状态，可单独替换实现与单独测试。
>
> 3.2 达标有两种形态，**按是否需要内核调度选择**：
> - **`Port` 形态**（走编排器显式调用）：**当前唯一可用的形态**——适用于「输入 → 修剪 → 产出」这条链上的部件（事件通道、输入捕获、清洗会话、判定解析、掷骰、写回、可视化）。
> - **`IPlugin` 形态（预留，当前不可用）**：适用于**需要内核调度**的玩法（节奏控制、叙事者、事件系统、记忆 Wiki）。⚠️ **当前无插件调度器**（`EngineKernel` 已删）；未来若需要，先由 ADR 决定是否重建 `IPlugin` 调度。**在此之前不得声称支持 `IPlugin` 注册**（见 3.3b）。
>
> 3.3 **内核（Kernel）**：定义 =「小会话通过推理与工具链调用，修剪并产出有效提示词」。唯一入口 `src/kernel/refinePrompt()`；内核内**严禁** `window`/`document`/DOM/酒馆全局 API，宿主能力一律以依赖注入（`KernelDeps`）提供。
>
> 3.3a **D20 的归属（消除第二套说法）**：D20 掷骰作为**内核工具链**，其纯函数实现 `plugins/d20-adjudicator/d20.ts` **归内核**；而 `IPlugin` 装配层 `createD20AdjudicatorPlugin` **仅服务于旧 `EngineKernel`**（实测仅 `main.ts:3/87` 的 `createEngine()` 内使用），**随旧内核一并删除**。即：D20 不再以「插件」身份存在，而是「内核工具链 + 纯函数」。
>
> 3.4 **外壳（Host/Shell）**：事件通道、输入捕获、编排（orchestrator）、UI。只负责「何时调内核、失败如何降级、结果如何展示」，**不得包含推理/修剪/工具链逻辑**。
>
> 3.5 **禁止第二套并行路径**：任何主链能力只允许一个装配点（`bridge/main.ts`）与一个内核入口（`refinePrompt`）；被替代的旧实现必须删除，不得保留「看起来能用」的影子实现。（本条针对历史回归：S5 提炼编排时曾因旧 handler 与新编排并存导致楼层面板失效。）
>
> 3.5a **删除前取证程序（强制）**：删除任何代码前，必须有 **grep 证据证明零生产引用**（排除 spec/注释），并经 Reviewer 独立复核，**不得凭「看起来没用」判断**。——来自本次裁剪的实战教训：`lastEntry`（`main.ts:445` 活路径仍在用）、`describeSource`（`main.ts:385` capture 在用）都差点被误删。

### 为什么这样改（回应 Reviewer 的三点）

| Reviewer 要求 | 本文写法 |
|---|---|
| 「必须作为 IPlugin」→ 改为「边界清晰、可独立替换」 | ✅ 3.1 就是这句 |
| 说明两种达标形态 | ✅ 3.2 明确 `IPlugin`（内核钩子）或 `Port`（编排调用） |
| 保留「禁止插件间直接读写私有状态」 | ✅ 3.1 明确写入「不跨部件读写对方私有状态」 |
| 未来节奏/叙事者/记忆优先 `IPlugin`；输入→修剪→产出天然适合 `Port` | ✅ 3.2 按「是否需要内核调度」分流，正是这个判断 |
| 禁止写成「一切皆模块」空话 | ✅ 没有用空泛口号；每条都有可检查的边界与禁止项 |

---

## 七、落位执行结果与遗留待办（2026-12-05 交付后回填）

### 7.1 执行结果（实测确认）

| 项 | 结果 |
|---|---|
| `npm run check` | **162 全绿**（170 → 162，-8 = `EngineKernel.spec.ts`，预期下降非回归） |
| 内核纯净性 | `src/kernel/*.ts` 中 `from '../bridge'` **零命中** ✅ |
| 旧内核删除 | `EngineKernel.ts` / `EngineKernel.spec.ts` 已删；`createEngine` / `createD20AdjudicatorPlugin` 非测试代码**零命中** ✅ |
| 孤儿类型删除 | `IPlugin` / `HookFn` / `HOOK_RESULT_SCHEMAS` 仅剩 `types.ts:14` 一行注释（记录「已随旧内核移除」）✅ |
| 在用契约保留 | `DiceRequest` / `DiceResult` / `DifficultyLevel` 正常使用 ✅ |

### 7.2 遗留待办（**不阻塞**，等 owner 定节奏，勿自行动）
| # | 待办 | 性质 | 建议时机 |
|---|---|---|---|
| 1 | `orchestrator` 的 `cleanse` / `adjudicate` / `writeBack` 三段注入点合并为单次 `refinePrompt` 调用 | **形式收口**（底层已委托内核，无第二套逻辑） | owner 定，或下次改 orchestrator 时顺带 |
| 2 | `write-back`（纯函数零依赖）目前物理上位于 `src/bridge/`，**语义上属管线纯函数** → 迁到 `src/pipeline/` 更一致（纯移动 + 改 import，风险极低） | **目录摆放**（非功能问题） | 将来可迁到 `src/pipeline/` |

> 两条均**不影响** R1–R4、不影响运行时行为；记录在此避免下次接手时丢失上下文。
>
> **⚠️ 勘误（2026-12-05 实测）**：原文误写为「kernel 反向 import bridge 的 write-back」——**不成立**。实测 `src/kernel/*.ts` 对 `write-back` **零引用**（grep 命中仅 `refine-prompt.ts` 的变量名 `writeBackText`，其来源是 `composeCleansedUserInput`，位于 `src/prompts/cleanse.ts:47`）。kernel 的实际 import 仅：`../pipeline/types`、`../pipeline/parse`、`./types`、`../plugins/d20-adjudicator/d20`、`./generate-capable`——**完全干净，无 kernel→bridge 反向依赖**。

---

## 八、DC 取值链取证 + 待办合并视图（2026-12-05）

### 8.1 owner 的问题：目标 DC 到底由谁决定？

**结论：由清洗会话（LLM 判定）给出，不是配置钉死。但配置的 `dcByLevel` 目前完全闲置（连兜底都不是）。**

完整取值链（逐环标注实际字段）：

```
main.ts:144  params.targetDC = targetDCFor(configPort.all())   ← 传入了，但……
  ↓
orchestrator.handlePromptReady → refinePrompt(rawInput, params, deps)
  ↓
refine-prompt.ts   deps.generateRaw(...)  → LLM 输出 JSON
  ↓
parseJudgment(rawText, difficulty)          // Zod: targetDC 必填、int、1–20
  ↓
refine-prompt.ts:162  DiceRequest.targetDC = judgment.targetDC   ← ★ 真正生效的就是这个
  ↓
rollD20(request, rng, rules)                                        // 内部只用 request.targetDC
```

| 环 | 用的字段 | 证据 |
|---|---|---|
| `main.ts` 传参 | `params.targetDC = targetDCFor(...)` | `main.ts:144` |
| `refinePrompt` 声明 | `params.targetDC`（注释「兜底」） | `refine-prompt.ts:50` |
| **`refinePrompt` 实际构造** | **`targetDC: judgment.targetDC`** | **`refine-prompt.ts:162`** |
| LLM 输出约束 | `targetDC: z.number().int().min(1).max(20)`（`CleansedJudgmentFromLlmSchema` 必填） | `pipeline/types.ts:34` |
| 解析门槛 | 不合法即 `ParseError` → 直通原输入 | `pipeline/parse/index.ts:65-70` |
| 掷骰 | 只用 `request.targetDC` | `d20.ts:103,113` |

**`params.targetDC` 是否闲置？—— 是，彻底闲置。** 全文 grep 仅 `refine-prompt.ts:50` 一处**声明**，无任何 `params.targetDC` 引用。

### 8.2 配置 `dcByLevel` 何时真正生效？

**答：对真实掷骰——从未生效。**
- `dcByLevel` → `targetDCFor()` → `params.targetDC` → **无人读取** → 不进 `DiceRequest`；
- 它目前只用于：① 设置面板展示；② 自检/浮层的 `liveConfig.targetDC` 镜像（`main.ts:256`）。
- 由于 LLM 必须给合法 `targetDC`（Zod 必填 + 1–20），**不存在「判定缺失」的情况**，所以连「兜底值」的角色也没轮到。

**这是一个需要 owner 决定的产品问题**（不是 bug）：
- 若希望「档位 DC 作为基准/兜底」→ 需在 `refine-prompt` 显式引入 `params.targetDC` 作为 fallback，或改为「judgment.targetDC 为偏移量，叠在档位 DC 上」；
- 若希望「DC 完全由 LLM 定」→ 应在面板/文档里明确「各档 DC 仅作参考/展示」，避免用户误以为调了有效。

### 8.3 难度档位除 DC 外还通过什么影响掷骰？（实测差异表）

| 维度 | 休闲 (0) | 标准 (1) | 铁人 (2) |
|---|---|---|---|
| **DC** | 判定给出 | 判定给出 | 判定给出 |
| **确定性表达** | 视作 Nat 20 大成功 | 视作 Nat 20 大成功 | **仍强制掷骰** |
| **非确定性表达** | **强制优势 2d20 取高** | 按判定 `advantageState` | 同标准 |
| **自然 1 大失败** | **免疫**（默认 true） | 会触发 | 会触发 |
| **forcedOutcome** | 生效 | 生效 | **忽略** |

证据：`d20.ts:102-150`（三分支）；`d20.ts:138-143`（休闲强制 `'advantage'`）。

> ✅ **owner 期望的「休闲 = 必定优势（两骰取高）」已经实现**（`d20.ts:139` 硬编码 `advantage`）。三档并非「只差 DC」——但 **DC 确实三档无差**，差异全在规则上，与 owner 原话「难度设置本身不影响目标掷骰难度，而是通过其他方式落位难度」完全一致。

### 8.4 DC 有无随机成分？

**没有。** `rollD20` 与 `refinePrompt` 中不存在任何 `targetDC ± n` / jitter / 随机浮动代码（grep 零命中）；唯一随机性是掷骰本身（`rng()`）。

> 🟡 **已搁置（非缺陷）**：owner 期望的「**DC 含随机构成**」（「包含某些随机成分的难度构成」）**尚未实现**，但 **owner 2026-12-05 拍板「先不做，等基础稳定」**。当前 DC 完全由 LLM 单次给出、全程无浮动。将来要做时形如「判定 DC ± 随机幅度」。

### 8.5 待办合并视图（供 owner 排优先级）

| # | 事项 | 类别 | 影响 | 结论 / 建议 |
|---|---|---|---|---|
| **D1** | 配置 `dcByLevel` 对掷骰完全无效（`params.targetDC` 零使用） | 🔴 → ✅ **已结案** | 面板改 DC 实际无效，已避免误导 | **owner 2026-12-05 拍板：面板移除该组 + 配置标 `hidden: true`（配置能力保留）**；`targetDC` 由清洗判定给出，属定案非缺陷 |
| **F1** | DC 无随机构成（owner 期望「含随机成分的难度构成」） | 🟡 **已搁置** | 当前 DC 由 LLM 单次给出、无浮动 | **owner：「先不做，等基础稳定」**；将来要做时形如「判定 DC ± 随机幅度」 |
| 3 | `orchestrator` 三段注入点未合并为单次 `refinePrompt` | ⚪ 形式收口 | 无运行时影响 | 下次改 orchestrator 时顺带 |
| 4 | `write-back` 物理位于 `bridge/`（语义属管线） | ⚪ 目录摆放 | 无运行时影响 | 可迁 `src/pipeline/` |
| 5 | `IPlugin` 孤儿类型已删，插件调度器当前无 | ⚪ 已处理 | 无 | 已在 3.3b 声明「预留，当前不可用」 |
| 6 | 三档规则差异（确定性 / 优劣势 / 自然 1 / 强制成败） | ✅ **已实现，无需行动** | — | owner 期望的「休闲必定优势」已生效（`d20.ts:139`）|

> **区分提醒**：第 6 项（三档规则）是 **✅ 已实现**；F1（DC 随机）是 **🟡 已搁置（owner 决定暂不做）**；两者极易混淆——下次看到「档位/随机」字样时请先对照本表，不要当成缺陷。

---

## 九、给 owner 的一段话（简短版）
**新内核就是你现在跑通的这条链**，不用改代码逻辑：拿原话对照——「小会话」（静默 generateRaw）、「推理」（清洗提示词 + LLM）、「工具链」（D20 纯代码算）、「修剪」（JSON+Zod）、「产出有效提示词」（写回主模型），五件事现在都在做。

**推荐做法（③）**：不搬目录、不接回旧内核，只新增一个 `src/kernel/refinePrompt()` —— 名字就是你的定义，内部把上面五步串起来，唯一碰酒馆的 `generateRaw` 靠参数传进去（内核本身保持纯净）。这样「内核」从概念变成代码里真实存在的一个函数，而且现有测试一个都不用改（170 绿不变）。

**同时删掉旧 `EngineKernel.ts`**（你说的「完全无用」）：连同它的 8 个测试一起删，测试数 170 → 162 属预期下降（删的是空转内核的用例，非回归）。`kernel/types.ts` 的 Zod 契约保留（D20 还在用）。

**再改一条宪法**：`AGENTS.md §2.3`「一切皆插件」改成「**边界清晰、可独立替换**，分 `IPlugin`（需内核调度）和 `Port`（编排调用）两种形态」，并明确写入「禁止第二套并行路径」——这几轮出问题的根源就是新旧两套并存。
