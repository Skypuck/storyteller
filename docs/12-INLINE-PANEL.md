# 楼层内嵌可展开清洗面板（回归修复方案）— docs/12

> 作者：Storyteller Investigator ｜ 日期：2026-12-05 ｜ 状态：取证完成，方案待 Dev 实现
> 起因：owner 复测 R1 通过 ✅，但发现**回归**——「楼层中间可展开的清洗结果」不见了。owner 需求：**每条用户输入都应有一层可展开的中间层**，能看「清洗结果」与「清洗后的提示词」。
> 关联：docs/08（取法/写回取证）、docs/11（拆分方案，P6 为 UI 部件）、R3 新验收项。

---

## 一、根因（我们自己的回归，已定位到具体一步）

**根因 = S5 提炼 Orchestrator 时，P6 楼层条目挂载没有接到 `onState`，成了死代码。**

证据链：

1. **`mountFloorEntry` 仍存在且功能完好**：`src/visuals/floor-entry.ts:119` `export function mountFloorEntry(th, data)`，内部 `th.retrieveDisplayedMessage(data.messageId)` 挂楼层（L140-143）。
2. **但主链路已不走它**：`src/bridge/interceptor.ts:340-341` 在 `orchestrator` 存在时 `return orchestrator.handlePromptReady({...})`，直接走 Orchestrator；`cleanseHandler`（唯一调用 `mountFloorEntry` 的地方，`main.ts:327/350/488`）**已成死路径**。
3. **Orchestrator 的 `onState` 只接自检区/浮层**：`main.ts:416-440` 的 `onState` 里只更新 `selfCheck` / `renderOverlayNow`，**没有 `mountFloorEntry`、没有任何楼层 DOM 操作**。
4. **commit 对照**：`9e0f0c6`（S4.5 接线）之后楼层条目还能挂；`651367f`「feat(S5): extract Orchestrator + all 24 config params wired」把它切断——旧 handler 被旁路，新编排器没补挂载。

**一句话**：S5 做「行为等价重构」时，等价的是**清洗/写回逻辑**，漏掉了**UI 副作用（楼层条目挂载）**。

---

## 二、狐神抚的实现取证（可直接参考的活样板）

来源：`reference/preset-v19.7.7-fox.json` → `extensions.tavern_helper.scripts[1].content`（`🦊玄狐·狐神撫` 脚本）。它在助手 iframe 里运行，DOM 操作一律经 `R = D.document`（`D = window.parent`）。

### 2.1 定位到对应楼层（关键）

```js
// 来源：content @4566357 / @4569604
const o = R.querySelector(`#chat > .mes[mesid="${messageId}"] .mes_text`);
```

**要素**：
- 容器选择器固定为 **`#chat > .mes[mesid="<id>"]`**（酒馆楼层的稳定结构：`mesid` 属性 = 消息 id）；
- 注入点是 **`.mes_text`**（楼层正文区）；也可用 `.mes_block`。
- `R` 是**主窗口 document**（iframe 场景 `window.parent.document`；我们扩展主窗口场景直接用 `document`）。

### 2.2 生命周期绑定（能扛流式/重生成/滚动加载的关键）

```js
// 来源：content @1018134 附近
const e = getFn("eventOn"); const t = getFn("tavern_events") || K;
for (const n of ["MESSAGE_RECEIVED","GENERATION_ENDED","CHAT_CHANGED",
                 "MESSAGE_EDITED","MESSAGE_UPDATED","MESSAGE_SWIPED","MESSAGE_DELETED"]) {
  const o = e(t[n], () => {
    [350, 1500].forEach(ms => setTimeout(() => { try { reconcile(); } catch {} }, ms));
  });
  hn.push(o);
}
// 外加 MutationObserver 兜底
const n = R.getElementById("chat");
const obs = new (D?.MutationObserver || window.MutationObserver)(() => {
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => { try { reconcile(); } catch {} }, 450);
});
obs.observe(n, { childList: true, subtree: true });
```

**四层保障**（缺一不可）：
1. **7 个事件**：`MESSAGE_RECEIVED`（新楼层）、`GENERATION_ENDED`（流式结束）、`CHAT_CHANGED`（切聊天）、`MESSAGE_EDITED` / `MESSAGE_UPDATED` / `MESSAGE_SWIPED`（编辑/更新/重 roll）、`MESSAGE_DELETED`（删除）。
2. **双延时重试** `[350, 1500]ms`：酒馆渲染是异步的，事件到达时 DOM 可能还没就绪；两次尝试覆盖快/慢设备。
3. **`MutationObserver` 兜底**：监听 `#chat` 的 `childList + subtree`，450ms 防抖——覆盖「滚动加载历史」「其它扩展插入 DOM」等事件没覆盖到的情况。
4. **幂等 reconcile**：每次只做「该有而没有 → 补；已有 → 更新内容」，不重复插入（狐神抚用 `_floorSig` Map 存每楼签名）。

### 2.3 交互形态（折叠面板）

```html
<!-- 来源：content 中的 xh-prompt-editor -->
<details class="xh-prompt-editor" style="...">
  <summary style="cursor:pointer;padding:10px 14px;font-size:12px;...list-style:none;">
    <span>✏️</span><span>标题 · 副标题</span>
    <span style="margin-left:auto;font-size:10px;...">点击展开</span>
  </summary>
  <div>...展开后的内容...</div>
</details>
```

**要点**：原生 `<details>/<summary>` 实现折叠（零 JS）、**默认折叠**（无 `open` 属性）、`list-style:none` 去三角、右侧「点击展开」提示。

### 2.4 流式期间的处理

```js
// 来源：@4566357 foxFrontReconcile
if (foxFrontIsStreaming()) return;   // 流式中不 reconcile，避免抖动
```

### 2.5 幂等签名（防止重复插入/重复重建）

```js
// 来源：@4566654 foxFrontReconcile
const r = a.swipe_id ?? 0;                              // 当前 swipe 序号
const s = foxImageGetMessageText(a);                    // 当前文本
const i = o.querySelectorAll(`${Ir}.fox-front-slot`).length;
const c = `${r}:${s.length}:${o.childNodes.length}:${i}:${l}`;   // 签名
if (!force && Lr._floorSig.get(e) === c) return;        // 签名未变 → 直接返回（不重建）
Lr._floorSig.set(e, c);
```

**要点**：用「swipe_id + 文本长度 + 子节点数 + 槽位数」拼签名，**签名未变就完全跳过**。这是「能反复 reconcile 又不抖动」的关键——否则 MutationObserver 会自触发死循环。

### 2.6 面板数据从哪里恢复（重渲染/切聊天后）

**重要结论：狐神抚的面板数据不存 `message.extra`，也不存变量；它的数据来自「重新计算」+ 幂等 overlay。**

证据：
- `extra.` 全部 14 处均为**自定义 API 配置**（`extra.includeHeadersYaml` 等），与楼层面板无关（@151903 附近）；
- `\\.extra\\b`（即 `message.extra` 属性访问）= **0 次**；
- 它的数据来自 `getFn("getChatMessages")(e, {include_swipes:true})[0]` —— **每次 reconcile 都重新从 chat 数组读当前楼层内容**，算完再渲染。

**对我们的启示（关键取舍）**：
- 我们的面板数据（清洗判定/掷骰/写回文本）是**运行时算出来的，不在 chat 里**，重渲染后会丢；
- 所以必须选一种持久化：（a）`setChatMessages` 写进 `message.extra.storyteller`（跟随楼层持久，重渲染可恢复，推荐）；（b）模块内存 Map（`messageId → data`，刷新页面丢，但重渲染可恢复——因为 reconcile 从内存 Map 读）。
- **推荐 (a) 为主 + (b) 为辅**：`extra` 跟随聊天保存（切聊天/刷新都在），内存 Map 做快速读取缓存。

---

## 三、给 Dev 的挂载方案（可直接实现）

### 3.1 数据流（关键：接在 `onState` 的 `done` 分支）

```
orchestrator.onState({ phase:'done', ... })   ← 已有
   └─> 新增：mountInlinePanel({ messageId, rawInput, judgment, diceResult, writeBackText })
```

**必须有的新状态字段**：Orchestrator 目前 `emit({phase:'done', ...})` 不带 `messageId`。**P1 输入捕获的 `capture()` 已返回 `messageId`**（`docs/11` P1 契约），把它一路带到 `onState` 的 `done` 事件里即可。

### 3.2 面板内容（owner 要求的最低集）

默认折叠时只显示一行摘要（如 `🜂 清洗：撬开木门 · 掷 7/DC14 失败 · 展开看详情`）；展开后显示：
1. **原话**（玩家输入）
2. **清洗结果**：结构化判定（`actionDescription` / `expressionType` / `advantageState` / `forcedOutcome` / `difficulty` / `targetDC`）
3. **掷骰**：`finalRoll` / `success` / `delta` / `critType`
4. **清洗后写回给主模型的提示词全文**（`writeBackText`）

### 3.3 挂载实现（复用现有 `floor-entry.ts`）

现有 `src/visuals/floor-entry.ts` 已有 `renderFloorEntryHtml(data)` + `mountFloorEntry(th, data)`，**改造点**：

| 现状 | 改造 |
|---|---|
| `renderFloorEntryHtml` 生成 HTML（是否已用 `<details>` 需确认，未用则改） | 改为 `<details>` 默认折叠 + `<summary>` 摘要行 |
| `mountFloorEntry` 每次 `Math.random()` 生成 id，**每次都新建**（会重复插入） | 改为**幂等**：容器 id 固定为 `st-floor-<messageId>`，已存在则**更新 innerHTML**，不新增 |
| 只挂「最新一条」（main.ts 用单个 `lastEntry`） | 改为**每条用户楼层各自一个面板**（按 `messageId` 定位，互不影响） |
| 无生命周期监听（只有 `USER_MESSAGE_RENDERED` 一次性挂） | 加**7 事件 + 双延时 + MutationObserver**（见 §2.2） |

### 3.4 精确定位与插入（扩展主窗口场景，`R = document`）

```ts
const host = document.querySelector<HTMLElement>(`#chat > .mes[mesid="${messageId}"]`);
if (!host) return;                                  // 楼层还没渲染 → 等下一次 reconcile
const anchor = host.querySelector('.mes_text') ?? host.querySelector('.mes_block') ?? host;
let panel = host.querySelector<HTMLElement>(`#st-floor-${messageId}`);
if (!panel) {
  panel = document.createElement('details');
  panel.id = `st-floor-${messageId}`;
  panel.className = 'st-inline-panel';
  anchor.appendChild(panel);                        // 或 anchor.insertAdjacentElement('afterend', panel)
}
panel.innerHTML = renderSummaryAndBody(data);       // 已有则更新（幂等）
```

**注意**：
- 只对 **`role === 'user'` 的楼层**挂（owner 要求「每条用户输入」）；`getChatMessages(messageId)` 可判 `role`。
- 面板放 `.mes_text` **之后**（`insertAdjacentElement('afterend')`）比放里面更安全，不会被酒馆的正则/Markdown 重渲染冲掉；如放里面，需在 reconcile 时检查是否被清除并补回（狐神抚就是靠 reconcile 反复补）。

### 3.5 与浮层的关系（不重复冲突）

- 浮层（`visuals/overlay.ts`）：保留**圆点 + 一行摘要 + 自检区**（全局视角，最新一次）。
- 楼层面板（本方案）：**每条用户楼层各一份**（历史视角，可回看任意一轮）。
- 两者数据同源（`orchestrator.onState`），但渲染目标不同，互不覆盖。

### 3.6 「一次性挂」vs「监听渲染生命周期重挂」——取舍建议

| 方案 | 优点 | 致命缺陷 | 结论 |
|---|---|---|---|
| **一次性挂**（只在 `USER_MESSAGE_RENDERED` 挂一次） | 简单、开销小 | 1) 只对新消息有效，历史楼层永远无面板；2) 重生成/swipe/切聊天后面板丢失；3) owner 要求「**每条**用户输入都有」→ 本质上做不到 | ❌ 不采用 |
| **监听 7 事件 + 双延时** | 覆盖新消息/编辑/swipe/切聊天 | 滚动加载历史楼层时**不触发这些事件**（酒馆只重新渲染 DOM，不发事件）→ 仍会漏 | ⚠️ 不够 |
| **7 事件 + MutationObserver + 幂等签名**（狐神抚方案） | 覆盖全部场景（事件 + DOM 变动双重保险） | 实现复杂度高；需幂等签名防抖动/防死循环 | ✅ **采用** |

**推荐组合**：
1. **主路径**：7 事件监听 + `[350, 1500]ms` 双延时重试（对齐狐神抚）；
2. **兜底**：`MutationObserver` 监听 `#chat`（`childList + subtree`，450ms 防抖）——**这是滚动加载历史/其它扩展插 DOM 的唯一保险**；
3. **幂等**：固定容器 id `st-floor-<messageId>` + 内容签名（`writeBackText.length + phase`）未变则跳过；
4. **数据源**：`message.extra.storyteller`（持久，重渲染可恢复）+ 内存 Map 缓存；
5. **流式**：`generation_started → generation_ended` 之间**跳过重建**（只保留已存在的面板）。

| 坑 | 说明 |
|---|---|
| 每次 `Math.random()` 造 id | 会重复插入；必须用 `st-floor-<messageId>` 固定 id 做幂等 |
| 只挂最新一条 | owner 明确「每条用户输入都要有一层」 |
| 只在 `USER_MESSAGE_RENDERED` 挂 | 流式/重生成/滚动加载都不会触发它，面板会丢 → 必须 7 事件 + MutationObserver |
| 流式中反复 reconcile | 会抖动；`generation_started → generation_ended` 之间跳过（或只更新不重建） |
| 用 iframe 的 `document` | 扩展主窗口场景 `document` 就是主窗口；若将来切 iframe，需改 `window.parent.document` |

---

## 四、Reviewer R3 验收项（建议写进固定清单）

**R3：楼层内嵌可展开中间层**
1. **每条用户输入楼层都有**（不是只有最新一条）——连发 3 条，3 个楼层各有一个面板；
2. 默认折叠，不干扰阅读；
3. 展开后含：原话 / 清洗判定 / 掷骰 / **清洗后写回给主模型的提示词全文**；
4. 重新生成（swipe/regenerate）后，面板跟着更新且不重复堆叠；
5. 滚动加载历史楼层后，历史用户楼层也有面板（MutationObserver 兜底生效）；
6. 删除楼层后面板不残留（`MESSAGE_DELETED` 处理）；
7. 浮层圆点/摘要仍正常，与楼层面板不冲突。

---

## 五、仍未核实

1. `visuals/floor-entry.ts` 现有 `renderFloorEntryHtml` 是否已用 `<details>`（需 Dev 确认后改造）；
2. 酒馆在**扩展主窗口**场景下，重新生成/滚动加载是否都会重建 `.mes` DOM（若重建，面板需靠 reconcile 重建——狐神抚的 MutationObserver 方案已覆盖）；
3. `retrieveDisplayedMessage(messageId)` 在我们场景返回的容器结构（`append` 方法是否可用）——`floor-entry.ts:140-143` 已在用，需确认它对 `.mes_text` 的包裹关系。
