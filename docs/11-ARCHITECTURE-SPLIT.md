# 链路拆分方案（docs/11）

> 作者：Storyteller Investigator ｜ 日期：2026-12-05 ｜ 状态：**方案待 owner 过目，不动代码**
> owner 指示（原话）：「链路尽可能拆分，不要做成单个插件。」→ 拆成**多个边界清晰、可独立替换的部件**。
> 依据：`AGENTS.md` §2.3「一切皆插件」、§2.1 微内核纯净、§2.2 适配层收口；现有实现（src/bridge/interceptor.ts 358 行、cleanse-session.ts 199 行、main.ts 356 行 的实测边界）；docs/08 取证结论。
> 硬约束（不可违背）：**① 扩展安装（ST 扩展通道）② 助手实现效果（除事件订阅外全走 window.TavernHelper）③ 时序乙（生成前 await 清洗、监听器 return promise）④ 15s 硬超时放行原输入**（2026-12-05 owner 拍板：8s → 15s）。

---

## 一、拆分总览（7 个部件）

```
                ┌─────────────────────────────────────────────────────────┐
                │  Orchestrator（编排/时序控制）                          │
                │  只做「按顺序调用 + 超时/失败降级 + 状态广播」           │
                └───┬──────────┬──────────┬──────────┬──────────┬─────────┘
                    │          │          │          │          │
        ┌───────────▼──┐  ┌────▼─────┐  ┌─▼──────┐  ┌▼────────┐  ┌▼────────────┐
        │ P1 输入捕获源 │  │ P2 清洗  │  │P3 判定 │  │P4 掷骰  │  │P5 写回注入   │
        │ (adapt)      │  │ 会话     │  │ 解析   │  │ (pure)  │  │ (adapt)      │
        └──────────────┘  └──────────┘  └────────┘  └─────────┘  └──────────────┘
                    │          │          │          │          │
                ┌───▼──────────▼──────────▼──────────▼──────────▼─────────┐
                │  P6 UI/自检面（Observe only，只读订阅，不参与决策）    │
                └──────────────────────────────────────────────────────────┘
                    │
        ┌───────────▼──────────────────────────────────────────────┐
        │  P0 事件通道（channel：eventSource 订阅 = 唯一原生豁免）   │
        └──────────────────────────────────────────────────────────┘
```

**依赖方向**：P0 → P1 → P2 → P3 → P4 → P5，Orchestrator 串起来，P6 旁路只读。**禁止反向依赖**（P2 不得知道 P5 存在，P4 不得 import 任何 bridge/酒馆 API）。

---

## 二、逐部件规格

### P0 事件通道（`src/bridge/channel/`，adapt 层）

| 项 | 内容 |
|---|---|
| **职责** | 只负责「订阅/退订酒馆事件」，把回调原样转出。不解析、不判断、不清洗。 |
| **输入** | `on(eventName, handler)`；`dispose()` |
| **输出** | 回调原样透传（`MessageSentAnchor` / `PromptReadyPayload`） |
| **依赖方** | 酒馆 **eventSource**（唯一原生豁免，ADR-020 限「收发送事件」） |
| **降级** | 订阅失败（getContext 不可用）→ `isAvailable()=false`，Orchestrator 直接进入「无拦截模式」，只出提示不阻塞。 |
| **现状** | `channel-eventsource.ts`（已有）+ `channel-types.ts` 契约。channel-iframe 标注作废留档。 |

**必须共用运行时上下文**（要真实的 `eventSource` 对象）。

### P1 输入捕获源（`src/bridge/input-source/`，adapt 层）

| 项 | 内容 |
|---|---|
| **职责** | 回答唯一问题：**本轮玩家原话是什么、来源是什么**。实现 docs/08 三级取法 + 锚点单调性校验。 |
| **输入** | `MessageSentAnchor{ chatId }`（来自 P0 的 MESSAGE_SENT）、`getChatMessages` 能力（注入，不直接 import TavernHelper） |
| **输出** | `CapturedInput { text: string; source: 'anchor'\|'latest-user'\|'none'; messageId: number\|null }` |
| **依赖方** | `TavernHelper.getChatMessages`（注入进来，便于单测 mock） |
| **降级** | 三级全空 → `source:'none'`，Orchestrator 直通原输入，自检显示「未取到」。 |
| **现状** | 现在在 `interceptor.ts` 的 `fetchUserInput`（需抽出）。 |

**可高度纯函数化**：核心判定（锚点单调性、优先选哪条）是纯函数；只有 `getChatMessages` 一次调用需要注入。

### P2 清洗会话（`src/bridge/cleanse/`，adapt 层）

| 项 | 内容 |
|---|---|
| **职责** | 拿玩家原话 → 调助手 `generateRaw` 静默子会话 → 返回**原始文本**。解析交给 P3。 |
| **输入** | `{ rawInput: string; difficulty; timeoutMs }` + `GenerateRawFn`（注入） |
| **输出** | `{ rawText: string; generateRawSource: 'tavernHelper'\|'global'\|'missing' }` |
| **依赖方** | `window.TavernHelper.generateRaw`（成员优先→全局回落，已实现） |
| **降级** | 无 generateRaw / 超时（15s）/ 抛错 → 抛 `CleanseError`（带 source），Orchestrator 捕获后**直通原输入**。 |
| **现状** | `cleanse-session.ts`（199 行，需拆出 P3 的解析部分）。 |

### P3 判定解析/结构化（`src/pipeline/parse/`，**纯函数**）

| 项 | 内容 |
|---|---|
| **职责** | LLM 原始文本 → `CleansedJudgment`（Zod 校验）。不碰网络、不碰 DOM。 |
| **输入** | `{ rawText: string; difficulty }` |
| **输出** | `CleansedJudgment`（合法）或抛 `ParseError` |
| **依赖方** | 无（纯 Zod + 字符串处理） |
| **降级** | 解析失败 → 抛错 → Orchestrator 直通原输入（绝不猜）。 |
| **现状** | `cleanse-session.ts` 的 `extractJsonObject` + `pipeline/types.ts` 的 Schema。 |

**纯函数、零依赖、最好单测**（已有 12 例基础）。

### P4 掷骰（`src/plugins/d20-adjudicator/`，**纯函数**）

| 项 | 内容 |
|---|---|
| **职责** | `CleansedJudgment` → `DiceRequest` → `DiceResult`（0-20 差值、自然 1/20、优劣势）。 |
| **输入/输出** | `DiceRequest` → `DiceResult`（Zod 已定义） |
| **依赖方** | 无（纯代码确定性，RNG 可注入） |
| **降级** | 不会失败（纯计算）；输入非法由 Zod 拦。 |
| **现状** | `plugins/d20-adjudicator/`（已是独立插件，21 例单测）。**已符合目标形态，无需改**。 |

### P5 写回注入（`src/bridge/write-back/`，adapt 层）

| 项 | 内容 |
|---|---|
| **职责** | （a）把裁定文本写进 `eventData.chat` 的目标条（前缀匹配定位）；（b）产出给 UI 的注入片段。 |
| **输入** | `{ chat: SendingMessage[]; rawInput: string; writeBackText: string }` |
| **输出** | `{ written: boolean; hitIndex: number; hitPreview?: string }` |
| **依赖方** | 纯数组操作（纯函数）+ 可选 `injectPrompts`（若走注入路线）。 |
| **降级** | 未定位到目标 → `written:false`，Orchestrator 直通 + 自检标注「未定位到写回目标」。 |
| **现状** | `interceptor.ts` 的 `findWriteBackIndex` + `setMessageText`（纯函数，已可抽）。 |

**可纯函数化**：`findWriteBackIndex` 已是纯函数。

### P6 UI/自检面（`src/visuals/`，adapt 层）

| 项 | 内容 |
|---|---|
| **职责** | **只读订阅** Orchestrator 广播的状态，渲染浮层/楼层面板/自检区。**不参与任何决策**。 |
| **输入** | `StorytellerState`（状态机 + 自检快照） |
| **输出** | DOM（主窗口 document） |
| **依赖方** | 主窗口 `document` + `retrieveDisplayedMessage` |
| **降级** | DOM 不存在（测试环境）→ 全部 no-op。 |
| **现状** | `visuals/*`（已独立，只需把数据源从 main.ts 内部变量改为 Orchestrator 广播）。 |

**必须共用主窗口 DOM 上下文**。

### Orchestrator（`src/bridge/orchestrator.ts`，adapt 层，唯一的「编排」）

| 项 | 内容 |
|---|---|
| **职责** | 唯一知道「顺序」的地方：`P0 收到事件 → P1 取输入 → P2 清洗（await，15s 超时）→ P3 解析 → P4 掷骰 → P5 写回 → P6 广播`。失败任一步 → **直通原输入**（R2）。 |
| **输入** | 各部件实例（构造注入，便于替换/测试） |
| **输出** | `Promise<void>`（resolve 即放行，**绝不 reject 阻塞宿主**——时序乙 + R2） |
| **降级** | 全部 try/catch 包住，任何异常都 resolve。15s 硬超时。 |
| **现状** | `main.ts` 的 `startStorytellerBridge` + `cleanseHandler`（需提炼成独立 orchestrator）。 |

---

## 三、部件间接口契约（可独立替换的关键）

```ts
// ---------- 数据契约（跨部件边界，Zod 校验） ----------
interface MessageSentAnchor { chatId: number; at: number }
interface PromptReadyPayload { chat: SendingMessage[]; dryRun: boolean }

interface CapturedInput {
  text: string;
  source: 'anchor' | 'latest-user' | 'none';
  messageId: number | null;
}

interface CleanseRawResult {
  rawText: string;
  generateRawSource: 'tavernHelper' | 'global' | 'missing';
}

interface WriteBackResult {
  written: boolean;
  hitIndex: number;     // -1 = 未定位
  hitPreview?: string;
}

// ---------- 部件接口（每个都是可替换的 ports） ----------
interface InputSourcePort  { capture(anchor: MessageSentAnchor | null): CapturedInput }
interface CleansePort      { run(input: string, opts: CleanseOpts): Promise<CleanseRawResult> }
interface ParsePort        { parse(raw: string, difficulty: Difficulty): CleansedJudgment }
interface DicePort         { roll(req: DiceRequest): DiceResult }
interface WriteBackPort    { write(payload: PromptReadyPayload, rawInput: string, text: string): WriteBackResult }
interface UiPort           { render(state: StorytellerState): void; dispose(): void }

// ---------- 编排（依赖注入，便于替换与单测） ----------
interface PipelineDeps {
  input: InputSourcePort; cleanse: CleansePort; parse: ParsePort;
  dice: DicePort; writeBack: WriteBackPort; ui: UiPort;
  timeoutMs: number;  // 15s（15000）
}
```

**调用顺序固定**：`input → cleanse(await+timeout) → parse → dice → writeBack → ui`。
**错误传播规则**：任一步抛错 → Orchestrator 捕获 → 记 `failReason` → 广播 UI（失败态）→ **回写原输入**（不写裁定）→ `resolve()`。**任何情况都不 throw 到宿主**。

---

## 四、共用上下文 vs 可纯函数化

| 部件 | 级别 | 原因 |
|---|---|---|
| P3 判定解析 | **纯函数**（首选） | 只有字符串 + Zod |
| P4 掷骰 | **纯函数**（已是） | 确定性计算 + 可注入 RNG |
| P5 写回定位（`findWriteBackIndex`） | **纯函数**（数组进出） | 无外部依赖 |
| P1 输入优先判定 | **纯函数**（决策部分） | 只有 `getChatMessages` 一次调用需注入 |
| P2 清洗会话 | **必须共用运行时** | 要真实 `TavernHelper.generateRaw`（网络/宿主） |
| P0 事件通道 | **必须共用运行时** | 要真实 `eventSource` 对象 |
| P6 UI | **必须共用主窗口 DOM** | 渲染到 `document` |
| Orchestrator | 必须共用（组合根） | 注入各部件实例 |

**设计原则**：纯函数部件（P3/P4/P5 定位/P1 决策）**不 import 任何 bridge 或酒馆 API**，可 `vitest` 直接测；只有 P0/P2/P6 需要宿主。

---

## 五、迁移顺序（每步可验证、不破坏已跑通链路）

> 原则：**先抽纯函数（零风险）→ 再抽带注入的适配件 → 最后换组合根**。每步都 `npm run check` 全绿 + 保留现有 105 测试。

| 步 | 动作 | 验证方式 | 风险 |
|---|---|---|---|
| **S1** | 抽 P5 写回定位（`findWriteBackIndex` / `setMessageText` / `WRITE_BACK_PREFIX_LEN`）到 `bridge/write-back/`，原位置 re-export 保持兼容 | 现有测试不变仍绿；新增写回单测 | 极低（纯移动） |
| **S2** | 抽 P3 解析（`extractJsonObject` + Schema 校验）到 `pipeline/parse/` | 现有 12 清洗测试拆到 parse 测试，仍绿 | 极低（纯移动） |
| **S3** | 抽 P1 输入捕获（`fetchUserInput` 三级取法 + 单调性）到 `bridge/input-source/`，`getChatMessages` 改为**参数注入** | 新增 input-source 单测（mock getChatMessages，覆盖锚点/陈旧锚点/无锚点/P3 风险） | 低 |
| **S4** | 定义 7 个 Port 接口 + `PipelineDeps`（纯类型文件，不改行为） | tsc 通过 | 极低 |
| **S5** | 把 `main.ts` 的 `cleanseHandler` 提炼为 `orchestrator.ts`（行为等价重构），main.ts 只保留启动 + 注入 | 现有行为不变（105 测试 + owner 复测 R1/R2） | 中（需 owner 复测） |
| **S6** | P6 UI 数据源改为 Orchestrator 广播（订阅式），去掉 main.ts 内部状态变量 | UI 显示不变；自检三行仍在 | 中（需肉眼验证） |
| **S7** | P2 清洗会话与 P0 通道按 Port 收口（去重 `events.ts`/`tavern.ts`/`channel-types.ts` 三处事件名表） | 全绿 + owner 复测 | 中 |
| **S8** | 清理作废文件（channel-iframe 标注留档），补 CLAUDE/AGENTS 的拆分说明 | 全绿 + docs 同步 | 低 |

**回滚点**：每步独立 commit，任何一步 owner 复测不过即回退该步。

---

## 六、四条硬约束如何被保持（逐条对照）

| 约束 | 拆分后如何保证 |
|---|---|
| **① 扩展安装** | 不变：manifest.json + 根 index.js 保留；P0/P1/P2/P5/P6 都在主窗口运行。 |
| **② 助手实现效果** | P2=`TavernHelper.generateRaw`；P1=`TavernHelper.getChatMessages`；P6=`retrieveDisplayedMessage`；**豁免仅限 P0 的 eventSource 订阅**（写进 channel Port 注释，一旦有人往别的部件加 eventSource 用法即审计打回）。 |
| **③ 时序乙** | Orchestrator 在 PROMPT_READY 的 handler 里 `await` 整条 P1→P5，**handler 返回 promise**，宿主 `await emit` 会等（docs/08 事件时间窗证据）。 |
| **④ 15s 超时放行** | Orchestrator 用 `withTimeout(cleanse, 15000)`；超时/任何异常 → **catch 后回写原输入并 resolve**，绝不 reject（R2 回归项）。 |

---

## 七、这个拆分如何满足 owner「不要单个插件」

- **7 个部件各自有独立 Port 接口**，任一可单独替换（例：把 P2 从 generateRaw 换成别的清洗实现，只改 `CleansePort` 实现，Orchestrator 与其余部件零改动）。
- **4 个可纯函数化**（P3/P4/P5 定位/P1 决策）→ 可独立单测、无宿主依赖。
- **只有 3 个必须共用运行时**（P0/P2/P6），且各自职责单一。
- **Orchestrator 是唯一的「编排」点**，任何部件失败都只影响本步 + 降级，不影响其余。
- P4 掷骰**已经是独立插件**（`plugins/d20-adjudicator/`），未来可把 P3 判定解析也做成插件（`on_user_input` 钩子）——这正是 kernel 的 `IPlugin` 8 钩子契约（`on_user_input` / `on_dice_roll` / `on_prompt_build`）的落点，与 §2.3 对齐。
- **微内核纯净**：P3/P4 在 kernel/plugins 侧，零 DOM/酒馆 API；P0/P1/P2/P5/P6 在 bridge/ 侧（§2.2 收口）。

---

## 八、部件总览表（速查）

| 编号 | 部件 | 层 | 纯函数？ | 依赖 |
|---|---|---|---|---|
| P0 | 事件通道 | bridge (adapt) | ✗ | eventSource（唯一豁免） |
| P1 | 输入捕获 | bridge (adapt) | 决策部分✓ | getChatMessages（注入） |
| P2 | 清洗会话 | bridge (adapt) | ✗ | generateRaw |
| P3 | 判定解析 | pipeline | **✓** | 无（Zod） |
| P4 | 掷骰 | plugins | **✓** | 无 |
| P5 | 写回 | bridge | **✓**（定位/改数组） | 无 |
| P6 | UI/自检 | visuals | ✗ | 主窗口 document |
| — | Orchestrator | bridge (组合根) | ✗ | 注入全部 Port |

---

## 九、逐条对应 Reviewer 的 S1–S4 硬核对项

### S1 结构可独立替换 —— 满足

| 检查点 | 本方案如何做到 | 对应章节 |
|---|---|---|
| 每部件有明确接口契约 | 7 个 Port 接口（`InputSourcePort` / `CleansePort` / `ParsePort` / `DicePort` / `WriteBackPort` / `UiPort` + `ChannelPort`）以类型定义固定 | §三 |
| 只通过契约调用、不跨部件读私有状态 | **依赖注入**：Orchestrator 只持有 Port 接口，看不到任何部件内部字段；部件之间零 import（P2 不 import P5，P4 不 import 任何 bridge） | §一依赖方向、§三 |
| 单测能按部件隔离跑 | 4 个纯函数部件（P3/P4/P5 定位/P1 决策）零宿主依赖，可 `vitest` 直接测；P0/P2/P6 用 stub 注入即可隔离测（现状已这么做：cleanse-session.spec 就是 stub generateRaw） | §四 |

### S2 无退回单体 —— 满足，且有明确「职责混杂」判定线

- **判定线**：一个文件/模块只能有一个 Port 的职责。`main.ts` 拆完后**只剩启动 + 依赖装配**（预期 < 120 行，现 356 行），不再含清洗/解析/掷骰/写回逻辑。
- 现状的「单体」正是在拆的对象：`interceptor.ts`（358 行，混了：事件注册 + 输入捕获 + 写回定位 + 探针）→ 拆成 P0/P1/P5；`cleanse-session.ts`（199 行，混了：调 generateRaw + 解析 + 掷骰触发）→ 拆成 P2/P3/P4 调用；`main.ts`（356 行，混了：启动 + 编排 + UI 状态 + 运行时句柄）→ 拆出 Orchestrator + P6。
- **禁止清单**（审计会打回）：任何部件文件里出现另一部件的实现逻辑；任何 `import` 跨越职责边界（如 P4 里出现 `TavernHelper`）。

### S3 纯函数化程度 —— 满足（4 个部件纯函数 + 零依赖）

- **P3 判定解析**：纯函数，import 仅 `zod` + 本模块 Schema。
- **P4 掷骰**：已是纯函数插件（`plugins/d20-adjudicator/`），import 无 DOM/TavernHelper/eventSource（已 grep 验证）。
- **P5 写回定位**（`findWriteBackIndex`）：纯数组进出，零依赖。
- **P1 决策部分**（锚点单调性 + 优先选哪条）：纯函数；仅 `getChatMessages` 一次调用以参数注入。
- **硬性检查**：这 4 个部件的 import 里**不得出现** `document` / `window` / `TavernHelper` / `eventSource` / `SillyTavern`——迁移时直接在 spec 里加一条 import 断言（可用 `grep` 或 ESLint `no-restricted-imports`）。

### S4 四约束不破 —— 逐条见 §六表格（扩展安装 / 助手效果 / 时序乙 / 15s 超时放行），下面重点说时序乙。

---

## 十、重点回应：拆分后「时序乙」的 promise 链路如何不断

**Reviewer 的担心完全成立**：把编排拆出去后，最容易变成 `handler() { orchestrator.run(); }` 这样 **fire-and-forget**，宿主 `await emit` 等不到清洗完成，时序乙就废了。

### 本方案的硬性设计（唯一允许的写法）

```ts
// channel-eventsource 注册时（P0）——监听器必须 return 编排的 promise
channel.on('chat_completion_prompt_ready', (eventData) => {
  return orchestrator.handlePromptReady(eventData);   // ← return，不是 void，不接 .then
});

// orchestrator（组合根）——同时是 async，且内部 await 到写回完成
async handlePromptReady(eventData: PromptReadyPayload): Promise<void> {
  try {
    const cap  = this.input.capture(this.lastAnchor);          // P1 同步
    if (cap.source === 'none') return;                          // 取不到 → resolve 放行（R2）
    const raw  = await withTimeout(this.cleanse.run(cap.text, ...), this.timeoutMs);  // P2 await（15s）
    const j    = this.parse.parse(raw.rawText, this.difficulty); // P3 同步
    const dice = this.dice.roll(toRequest(j));                   // P4 同步
    const wb   = this.writeBack.write(eventData, cap.text, compose(j, dice));  // P5 同步写回
    this.ui.render(...);                                         // P6 旁路
  } catch (err) {
    // 任何异常：直通原输入（不写裁定），然后正常 return（resolve）→ 不阻塞、不 reject
    this.ui.renderFailed(err);
  }
}
```

**三条不变式（迁移后必须审计）**：
1. **P0 的监听器一律 `return orchestrator.<async fn>(...)`**，不得 `void orchestrator.run()`、不得 `.then()`、不得 `setTimeout`。
2. **`handlePromptReady` 必须是 `async` 且 `await` 到 P5 写回完成**（写回是同步函数，await 后即为完成）。
3. **永不 reject**：整个函数 try/catch 包住，catch 里写回原输入后正常 return——这样宿主 `await emit` 正常结束，不是异常中止（R2）。

**为什么这能成立（证据）**：ST `EventEmitter.emit` 是 `async` 且**逐条 `await listeners[i].apply(...)`**（`public/lib/eventemitter.js`），监听器返回 promise 时宿主会等它 resolve（docs/08「事件时间窗」）。只要 P0 监听器 `return` 这个 promise，整条 P1→P5 都在宿主的等待窗口内——**编排拆成独立模块不影响这条链，关键是「返回而不是丢弃」**。

**审计手段（可机械检查）**：grep `channel.on(` / `eventSource.on(` 的 RETURN 语句，必须是 `return ` 而不是 `void `；或加一个单测：mock channel，断言 `on` 的回调返回值为 Promise。

---

## 十一、R1/R2 永久回归基线在拆分中的保障

| 基线 | 拆分后保障点 |
|---|---|
| **R1 连发两句不串** | ① 锚点每轮由 MESSAGE_SENT 重置（P1）；② 幂等键用**真实原话文本**（不是位置）；③ Orchestrator 在 `handlePromptReady` 开头 `if (this.inFlight) return;`（同一时刻只处理一轮，避免并发串）+ 结尾 `finally` 复位；④ 锚点 `message_id` 单调性校验（防 swipe/regenerate 陈旧锚点）。 |
| **R2 失败/超时直推原输入不卡人** | ① Orchestrator 全 try/catch，catch 后**不写裁定**（保持原输入）、正常 return；② `withTimeout` 到 15s（15000ms）抛错 → 进同一 catch；③ **永不 reject**（不变式 3）；④ P1 `source:'none'` 直接 return；⑤ P5 `written:false` 也不抛。 |


## 十二、与 Dev 现状盘点的对齐（确认边界一致）

Dev 提供了一份现状部件盘点，与本案划界**逐项一致**，且精确定位了「唯一真正需要重构的对象」：

| 部件 | 现状位置（Dev 盘点） | 本案编号 | 可函数化程度 | 拆分动作 |
|---|---|---|---|---|
| 输入捕获 | `interceptor.ts` 的 `fetchUserInput`（三级取法 + 锚点单调性） | P1 | 可函数化，注入 `getChatMessages` | 移文件 + 参数化（S3） |
| 清洗会话 | `cleanse-session.ts` 的 `runCleansingSession` | P2 | 纯逻辑 + 一个 `generateRaw` 注入 | 移文件（拆出 P3）（S2/S7） |
| 判定解析 | `extractJsonObject` + Zod schema | P3 | **已纯函数** | 移文件（S2） |
| 掷骰 | `plugins/d20-adjudicator` | P4 | **已是独立插件 / 纯函数 / 21 例** | **不动** |
| 写回 | `findWriteBackIndex` + `setMessageText` | P5 | **纯函数** | 移文件（S1） |
| UI / 自检 | `visuals/*` | P6 | DOM | 数据源改订阅（S6） |
| **编排 / 时序** | `main.ts` 的 `cleanseHandler` + `installPromptInterceptors` | Orchestrator + P0 | **当前耦合最重** | **主要重构对象**（S5/S7） |

**对齐结论**：
- **③判定解析 ④掷骰 ⑤写回** 已纯函数 → 拆分成本几乎为零（纯移动 + 加接口），直接满足 S3。
- **①输入捕获** 只需依赖注入（`getChatMessages` 参数化），主体逻辑可纯函数化。
- **②清洗会话** 一个 `generateRaw` 注入点，已可单测。
- **⑦编排是唯一真正需要重构的部分**（与 docs/09 §三.5 记的「事件/清洗链路未插件化」漂移同源）——本案 S5/S7 就是针对它，§十 已专门回答「拆出后如何不断 promise 链路」。

**对 Dev 盘点的唯一补充**：Dev 未单列 **P0 事件通道**。本案单列它，因为它是**唯一需要原生 eventSource 豁免**的地方（ADR-020），单独成 Port 才能机械保证「豁免不外溢」（S1「只通过契约调用」）。当前 `interceptor.ts` 把「事件注册」与「输入捕获 + 写回」混在一起，正是要拆开的地方。

---

## 十三、配置层与 UI 入口预留（2026-12-05 owner 追加约束）

> owner 原话：「既然还没开始动，我再补充一下，像这些难度、延迟时间等内容，应该保留未来在 UI 中提供手动配置的入口。」
> 目标：**所有可调参数集中到配置层，零散魔数禁止**；本轮不做 UI，但配置层必须已是「UI 能直接读写」的形态。

### 13.1 参数表（**已对齐 `src/config/settings.ts` 实际实现**，2026-12-05 复核）

> **统一口径（Linger 定义）**：「用户可调项」= `SETTINGS_FIELD_META` 条目数，`difficulty.dcByLevel` 算 **1 项**（3 个子值归一个 UI 分组）。
> **总项数：25 项**（`SETTINGS_FIELD_META` 实测 25 条；`StorytellerConfigSchema` 也 25 个字段，一一对应）。**注**：原第 24 项 `difficulty.targetDC`（单值 DC）已在 `8a844bd` 作为 DC 双源缺陷收敛移除（单一来源 = `difficulty.dcByLevel[level]`，见 `targetDCFor()`）；M2 上下文记忆新增 `context.keepRounds` + `context.hideFarFloors` 2 项。
> **面板可见 20 项**：25 项中有 **5 项**标 `hidden: true`（面板不展示、配置能力保留、schema 不变），**实测名单**（`settings.ts:165` + `:181-184`）：
> - `difficulty.dcByLevel`（L165，owner 2026-12-05 拍板从面板移除：targetDC 由清洗判定给出，配置不参与掷骰；配置保留以备将来改「偏移量模式」）
> - `writeBack.prefixLen`（L181）
> - `idempotency.cacheMax`（L182）
> - `probe.previewChars`（L183）
> - `selfCheck.previewChars`（L184）
>
> 即：**配置共 25 项，面板显示 20 项**——两个数字以本节为准，且已由 `settings.spec.ts:59` 的断言 `total - hidden === 20` 机械防护。
>
> **📐 口径声明（权威裁决依据）**：面板可见项数 = `CONFIG_META.length` − `hidden` 项数，由 `settings.spec` 断言守护（当前 25 − 5 = 20）。**若本文档数字与测试断言不一致，以测试为准并立即修正本文档。**（本项目项数已反复变过 18→14→24→23→19→18→20，人工同步极易腐化，故以此条为准。）
> **接入状态实测（2026-12-05 `b589e1e` 后）：已接入 25/25，全部生效。**
> **接入状态实测（2026-12-05 `b589e1e` 后）：已接入 25/25，全部生效。** 逐项 grep 业务代码（排除 config 目录与 spec）核实：全部 25 项均已在 `main.ts` / `orchestrator.ts` / `interceptor.ts` / `settings-window.ts` / `overlay.ts` / `cleanse-session.ts` 中被实际读取，**无未接入项**。
> ⚠️ `d20.advantageRule` **已传入 d20 但未参与判定逻辑**（`rollD20` 里只用了 nat20/nat1/leisureImmuneNat1，advantageRule 仅在 `D20Rules` 类型/默认值里）→ 语义待 S5 落实（见下方裁定）。

#### A. 已接入调用点（25 项，全部生效）

| 参数名 | 默认 | 范围 | 接入点 |
|---|---|---|---|
| `cleanse.timeoutMs` | 15000 | 3000–60000 | cleanse-session.ts / main.ts / settings-window.ts |
| `cleanse.enabled` | true | — | orchestrator.ts / settings-window.ts |
| `cleanse.model` | '' (空=主模型) | 自由文本 | main.ts / settings-window.ts |
| `cleanse.temperature` | null | 0–2 | main.ts |
| `cleanse.maxChatHistory` | 0 | 0–50 \| 'all' | main.ts |
| `cleanse.failureStrategy` | passthrough | enum | orchestrator.ts |
| `difficulty.level` | 1 | 0–2 | main.ts / settings-window.ts |
| `difficulty.dcByLevel` | `{casual:10,standard:12,ironman:15}` | object（**算 1 项**，**唯一 DC 来源**） | main.ts（`targetDCFor`）/ settings-window.ts |
| `d20.advantageRule` | normal | enum | main.ts（→ `defaultAdvantageState` 兜底，判定优先） |
| `d20.nat20` | crit_success | enum | main.ts（→ d20Rules，生效） |
| `d20.nat1` | crit_fail | enum | 同上 |
| `d20.leisureImmuneNat1` | true | boolean | 同上 |
| `writeBack.enabled` | true | boolean | orchestrator.ts / settings-window.ts |
| `intercept.scope` | all | enum | orchestrator.ts |
| `context.keepRounds` | 5 | 1–30 | interceptor.ts（MESSAGE_SENT 同步隐藏，默认关时跳过） |
| `context.hideFarFloors` | false | boolean | interceptor.ts（同上；开关） |
| `selfCheck.show` | true | boolean | main.ts / overlay.ts / settings-window.ts |
| `selfCheck.lineLimit` | 6 | 3–20 | main.ts / overlay.ts / settings-window.ts |
| `selfCheck.showProbe` | false | boolean | main.ts / overlay.ts / settings-window.ts |
| `writeBack.prefixLen` | 10 | 3–50 | interceptor.ts / main.ts |
| `idempotency.cacheMax` | 20 | 4–200 | interceptor.ts / orchestrator.ts |
| `probe.previewChars` | 20 | 5–200 | interceptor.ts |
| `selfCheck.previewChars` | 40 | 5–200 | main.ts / overlay.ts |
| `dice.dcMin` | 1 | 1–20 | main.ts |
| `dice.dcMax` | 20 | 1–20 | main.ts |

**合计 25 项，全部已接入；无未接入项。**

#### B. 尚未接入（0 项）

无。所有 25 项参数均已接入业务代码（`b589e1e` 后实测 25/25）。

#### ⚠️ DC 单一来源（`8a844bd` 收敛）

- **唯一 DC 来源 = `difficulty.dcByLevel[levelKey(difficulty.level)]`**，通过 `targetDCFor(cfg)` 取（`settings.ts:190`）。
- 原 `difficulty.targetDC`（单值）已删除（grep 零残留）；`liveConfig.targetDC` **仅为派生镜像**（`main.ts:154` 初算、`:266` 改档重算，均调 `targetDCFor(configPort.all())`）。
- `handleDifficultyChange`（`main.ts:244-252`）只写 `difficulty.dcByLevel[该档]`，**不再写单值**。
- 配置项总数 **24 → 23**（移除 `difficulty.targetDC`）。

#### ⚠️ `d20.advantageRule` 语义优先级（Linger 裁定，S5 前置约束）

**判定产出优先，配置项只在判定缺失时兜底。**
- 本轮实际优劣势由 `DiceRequest.advantageState`（清洗判定产出）承载时，**一律以它为准**；
- `d20.advantageRule` **仅在判定没有给出有效值时才作为默认兜底**；
- 配置默认值**绝不覆盖**判定产出结果。

理由：核心价值是「清洗判定 → 掷骰」，配置默认值若能吃掉判定，等于掷骰白算、链路失去意义。
**当前状态**：`rollD20` 尚未消费 `advantageRule`（只用 `request.advantageState`），**天然已符合「判定优先」**；S5 接入时只需加「`advantageState` 缺失时回退到 `advantageRule`」的兜底分支，**不得反转优先级**。此规则需同步写入 `docs/02`（Reviewer S5 核）。另有 `DC_RANGE = Object.freeze({min:1,max:20})` 作为代码级常量源（schema 内部引用，不作为 UI 可调项单列）。

#### 两点关键提醒（Reviewer 提出，写作硬约束）

1. **`WRITE_BACK_PREFIX_LEN` 已合并为 `writeBack.prefixLen`**（默认 10，在 `interceptor.ts` 已接入）——原 `write-back/index.ts` 与 `interceptor.ts` 两处重复定义已消除，后续拆 P5 时不得再各定义一份。
2. **「规则」不等于「纯数据」**：自然 20/1 的**判定逻辑**留在 `d20.ts`，但**阈值与开关必须从配置读**（`d20.nat20` / `d20.nat1` / `d20.advantageRule` / `d20.leisureImmuneNat1`，目前**尚未接入**）。S5 接入时把 `rollD20` 改为接受规则配置参数（**纯函数不变，只参数化**），否则「休闲档默认大成功」将来调不了。

### 13.2 配置层接口形态（**已落地，与 `src/config/settings.ts` 一致**）

实际实现比方案更完整，直接可用：

```ts
// 已实现（src/config/settings.ts）
export interface SettingsCenter {
  get(): Readonly<Settings>;                                  // 取当前全部（只读快照）
  listFields(): readonly SettingsFieldMeta[];                  // 枚举元信息（UI 生成表单）
  set<K extends keyof Settings>(key: K, value: Settings[K])
      : { ok: true } | { ok: false; error: string };           // 单字段（Zod 校验，失败旧值不变）
  replace(next: Partial<Settings>)
      : { ok: true } | { ok: false; error: string };           // 批量（整体 Zod 校验）
  subscribe(listener: (s: Readonly<Settings>) => void): () => void;  // 变更订阅
  persist(): void;                                            // 写存（store 未注入时 no-op）
}

export interface SettingsStore {                              // 持久化端口，已留位
  load(): Partial<Settings> | null;
  save(settings: Settings): void;
}
export function createMemorySettingsStore(): SettingsStore   // 本轮内存实现
```

**四条硬约束全部满足**：
1. **单一来源**：`SettingsSchema` + `DEFAULT_SETTINGS` + `SETTINGS_FIELD_META` 三表都在 `config/settings.ts`，其余代码只读 `SettingsCenter`。
2. **可枚举**：`listFields()` 返回 `{key,label,description,kind,min,max,options}`，UI 可自动生成表单。
3. **校验后写回**：`set()/replace()` 内置 Zod，**非法值返回 `{ok:false}` 且旧值不变**（不抛给调用方）。
4. **变更安全**：`cleanseTimeoutMs` 限 1000–120000（防误设无限等）；改参数不需改代码。

**微内核纯净**：`settings.ts` 只 import `zod`，零 DOM/window/酒馆 API（已符合 §2.1）。

### 13.3 将来 UI 与持久化怎么接（本轮已留位，符合实现）

- **UI**：`settingsCenter.listFields()` 生成表单 → `set(key,value)` 回写（失败提示 error）→ `subscribe()` 刷新浮层/自检区。UI 层（P6）**只调 SettingsCenter**，不直接读写存储。
- **持久化（已留 `SettingsStore` 接口，本轮 `createMemorySettingsStore`）**：将来接：
  1. `extensionSettings['storyteller']`（ST 扩展设置，贴合「扩展安装」）；
  2. `localStorage['storyteller.settings']`；
  3. `getContext().extensionSettings`。
- **接入方式**：只新增一个 `SettingsStore` 实现（`load/save`），注入 `createSettingsCenter`；**其余部件零改动**。

### 13.4 排进 S 步骤（建议新增 S4.5）

原顺序：S1 写回 → S2 解析 → S3 输入捕获 → **S4 定 Port 类型** → S5 提炼 Orchestrator → …

**新增 S4.5：配置层（ConfigPort）落地**——紧跟 S4（Port 类型定完）之后、S5（提炼编排）之前。理由：
- S4 刚把 Port 契约定好，正好把 `ConfigPort` 一并定型；
- S5 提炼 Orchestrator 时要读 `timeoutMs` / `difficulty`，提前有配置层就**不会把魔数带进新编排器**；
- S5 之后才改会造成「先写魔数再拆一遍」，浪费一轮。

调整后：S1 → S2 → S3 → S4 → **S4.5（配置层）** → S5（提炼编排，用配置层） → S6 → S7 → S8。

**S4.5 验收点**：
- `grep` 无魔数（15000 / 12 / 0–2 档位字面量等只出现在 `config/settings.ts`）；
- `listFields()` 能列出全部 **25 项**参数（口径：`SETTINGS_FIELD_META` 条目数，`difficulty.dcByLevel` 算 1 项）；
- **`cleanse.timeoutMs` 已接入 `runCleansingSession`**（否则「改参数生效」不成立）+ 补一个「注入不同 timeout → 实际窗口随之变化」的单测；
- 单测：`set()` 非法值被拒、合法值生效、`subscribe` 被触发；
- 现有 R1/R2 仍绿。

> **其余 13 项** 已在 S5 全部接入（现状 23/23，S5 完成时；现为 25/25）。

---

## 十四、配置设置面板规格（2026-12-05 owner 拍板：现在就加）

> owner 原话：「关于要不要现在就给配置加一个小设置面板，现在加吧」。
> 位置：现有可拖动设置浮窗（`src/visuals/settings-window.ts`）内。
> 核心要求：**无编程经验也能自己调、不出错**；改完下一轮发送即生效；有中文人话校验。

### 14.1 第一版项清单（7 组，其余留配置层后续补）

> **数字口径**：配置层共 **25 项**，设置面板**展示 20 项**。5 项 `hidden: true`（实测：`difficulty.dcByLevel` + `writeBack.prefixLen` / `idempotency.cacheMax` / `probe.previewChars` / `selfCheck.previewChars`）。下列 7 组中，**第 4 组「各档 DC」已按 owner 拍板从面板移除**（见 §14.1 表注）。
> 自防漂移：`settings.spec.ts:59` 已断言 `total - hidden === 20`，改漏了会直接测试失败。
>
> **📐 口径声明（权威裁决依据）**：面板可见项数 = `CONFIG_META.length` − `hidden` 项数，由 `settings.spec` 断言守护（当前 23 − 5 = 18）。**若本文档数字与测试断言不一致，以测试为准并立即修正本文档。**

| # | 中文标签 | 键名 | 控件 | 范围/默认 | 说明文案（直接给 UI 用） |
|---|---|---|---|---|---|
| 1 | 清洗超时（秒） | `cleanse.timeoutMs` | 数字 | 3–60，默认 **15** | 「清洗最多等这么久，超时就直通你的原话，不会卡住」 |
| 2 | 启用清洗 | `cleanse.enabled` | 开关 | 默认**开** | 「关掉后完全不动你的话（只保留界面观察）」 |
| 3 | 启用写回 | `writeBack.enabled` | 开关 | 默认**开** | 「关掉后只看不改：界面显示清洗结果，但不修改发给 AI 的内容」 |
| ~~4~~ | ~~各档 DC~~ | `difficulty.dcByLevel` | — | — | **owner 2026-12-05 拍板：从面板移除**（targetDC 实际由清洗判定给出，配置 DC 不参与掷骰；配置项保留并标 `hidden: true`，将来若改「偏移量模式」可直接启用） |
| 5 | 清洗模型 | `cleanse.model` | 文本（自由填写） | 留空 = 用主模型 | 「留空就用你当前的主模型；也可以填模型名（更快）」 |
| 6 | 自检区 | `selfCheck.show` / `selfCheck.lineLimit` / `selfCheck.showProbe` | 开关 + 数字(1–20) + 开关 | 开 / 6 / 关 | 「界面上那块“自检”信息的显示控制」 |
| 7 | 恢复默认 | — | 按钮 | — | 「一键把所有设置还原成默认值」 |

**两处 schema 对齐（owner 已拍板，Dev 按此改）**：
1. **难度档位保持现有 3 档，不扩 4 档**（owner 明确：「我从未说过面板要四档」）。面板只展示 **休闲 / 标准 / 铁人** 三档及其 DC；`difficulty.level` 范围（0–2）与 d20 三档权限矩阵**一律不动**。`difficulty.dcByLevel` 保持 `{casual, standard, ironman}` 三键，范围 1–20。
2. **`cleanse.model` 改为自由文本**（从 enum `main|light|custom` 改为 `string`，**空字符串 = 用主模型**）。面板为文本输入框 + 说明「留空就用当前主模型」。校验：无限制（空合法）；若非空可作提示性校验（如含空格时提醒「模型名通常不含空格」），但不阻断。

### 14.2 持久化方案与键名（必须写明，owner 明确要求）

**首选：`localStorage`**
- 键名：**`storyteller.settings.v1`**
- 值：`JSON.stringify(StorytellerConfig)`（与 `DEFAULT_CONFIG` 同形）
- 理由：酒馆扩展的 `extensionSettings` 需服务端保存（`saveSettingsDebounced`），而 `localStorage` 在浏览器端即时可用、无需等服务器、刷新即保留；且不污染酒馆的设置文件。
- 读写时机：启动时 `load()` 合并默认值（缺字段用默认，多余字段丢弃）；每次 `set()` 成功后立即 `save()`。
- 兼容：`v1` 后缀便于将来结构升级（读到旧版本号则丢弃重来，不崩）。

**备选（若 owner 要求跟随账号/跨设备）：`extensionSettings['storyteller']`**
- 通过 `SillyTavern.getContext().extensionSettings` 读写 + `saveSettingsDebounced()`；键名 `storyteller`。
- 代价：依赖酒馆保存机制，刷新可能滞后；且需扩展已在 `manifest.json` 声明。

**实现方式**：扩展 `SettingsStore` 接口（`src/config/settings.ts` 已有 `load()/save()`），新增一个 `createLocalStorageSettingsStore()` 实现即可，**其余部件零改动**（这正是 docs/11 §13.3 预留位的价值）。

### 14.3 校验规则（中文人话提示，不静默不崩）

| 键 | 校验 | 失败提示（直接给 UI） |
|---|---|---|
| `cleanse.timeoutMs` | 3000–60000 整数 | 「超时应在 3–60 秒之间」 |
| `difficulty.dcByLevel.*` | 1–20 整数 | 「目标值应在 1–20 之间」 |
| `selfCheck.lineLimit` | 1–20 整数 | 「行数应在 1–20 之间」 |
| `cleanse.enabled` / `writeBack.enabled` / `selfCheck.show` / `showProbe` | boolean | 开关控件天然合法 |
| `cleanse.model` | 自由文本，空合法 | 空 = 主模型；非空时若含空格可提示「模型名通常不含空格」（不阻断） |

**实现**：复用 `SettingsCenter.set()`（已内置 Zod，失败返 `{ok:false,error}` 且**旧值不变**）。UI 把 `error` 转成上表的中文文案即可，**不要**直接把 Zod 英文错误抛给用户。

### 14.4 立即生效的保障（关键，owner 硬要求）

| 参数 | 生效方式 | 证据 |
|---|---|---|
| `cleanse.timeoutMs` | `runCleansingSession` 每次调用都 `readConfig('cleanse.timeoutMs')` | main.ts:271（已是运行时读） |
| `d20.*` | 每次调用 `readConfig` | main.ts:274-277 |
| `difficulty.*` | `configPort.get` | main.ts:146-147 |
| `writeBack.enabled` | **待接入**（S6/S7 时接） | — |
| `cleanse.enabled` | **待接入** | — |
| `selfCheck.*` | **待接入** | — |

**结论**：超时与难度已是「改完下轮即生效」；其余 6 项需在接入后才能做到「立即生效」——**面板实现时若某项还没接入，必须禁用或标注「待接入」，不得让用户改了没效果**。

### 14.5 面板 UI 要求

1. **默认收起**（与现有设置浮窗一致，点⚙展开）；
2. **可拖动、可关闭**（复用 `visuals/drag.ts`）；
3. **不遮挡聊天**（固定在右上，`z-index` 合适，宽度 ≤ 420px）；
4. **样式与现有浮窗一致**（背景 `#1f2430`、边框 `#3a4152`、字号 13px）；
5. **中文标签，不出现变量名**（写「清洗超时」不写 `cleanse.timeoutMs`）；
6. **每组下方有说明文案**（用 §14.1 的文案）；
7. **恢复默认按钮**需二次确认（避免误点丢失配置）。

### 14.6 与 R1/R2/R3 的关系（不得破坏）

| 基线 | 面板改动后的保障 |
|---|---|
| **R1 连发不串** | 面板只改配置，不碰锚点/幂等逻辑；`inFlight` 互斥不变 |
| **R2 失败直推** | `fallbackPolicy` 默认 `passthrough` 不变；超时放宽后仍 catch 后直通 |
| **R3 楼层内嵌层** | 面板只控制显隐（`selfCheck.show`），不删楼层条目；楼层面板由 `message.extra` 恢复，不受配置面板影响 |

---

## 十五、给 owner 的一句话总结

拆成 **7 个部件 + 1 个编排**：事件通道、输入捕获、清洗会话、判定解析、掷骰、写回、UI 各管一件事，4 个能纯函数化单独测试，3 个必须连着酒馆跑。任一部件坏了或要换实现，只动它自己、其余不动，且任何失败都直推原输入不卡人。迁移分 8 步，先动零风险的纯函数，最后换组合根，每步都跑测试 + 可回退。

**S1-S4 一句话复核**：S1 七个 Port 接口 + 依赖注入，部件间只走契约；S2 拆分后 main.ts 只剩装配、每个文件单一职责（有禁止清单）；S3 四部件纯函数零依赖（import 断言可验证）；S4 四约束逐条见 §六，时序乙的 promise 链路见 §十（监听器 `return` 编排 promise，永不 reject）。R1/R2 保障见 §十一。


