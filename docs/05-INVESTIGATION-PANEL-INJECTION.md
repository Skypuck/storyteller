# 排查记录：楼层内嵌面板不出现 + 注入不可见

> 状态：排查完成，修复待 owner 确认后编码。日期：2026-12-03。
> 关联：docs/04-INVESTIGATION-UI-MOUNT.md（上一轮根因）+ 本轮 owner 实测回传。

## 一、owner 实测结果
- ✅ 浮层出现（清洗器浮层 + 独立设置浮窗正常）→ ensureContainer 路径通了。
- ✅ 扩展设置区能看到 Storyteller 设置片段 → 官方挂载兜底也通了。
- ❌ **楼层内嵌面板没出现**（重点 A）。
- ❌ **注入看不到、无法确认掷骰是否真作用**（重点 B）。

## 二、重点 A：楼层内嵌面板为何不出现（panelContainerId 链路逐项查）

### A1. 调用时机：命中与否
- 面板只在 `createVisualizationBinding` 的订阅回调里，当 `state.status === 'done' && state.trace` 时调用 `renderResultPanel(vizConfig.panelContainerId, panel)`。
- 会话 `start()` 结束必然置 `done` 且有 trace → 回调**应该**被触发。但**浮层回调与面板渲染在同一个订阅里**：浮层出现了，说明订阅触发了、`done` 分支也执行了。
- 结论：调用时机命中，断点不在时机，而在「渲染到哪 / 是否可见」。

### A2. 面板容器挂载位置与可见性
- `renderResultPanel` 经 `ensureContainer('storyteller-cleanse-panel')` 拿到容器：**有则复用，无则 append 到 `document.body`**。
- 关键问题：**酒馆主体是滚动容器，body 末尾（`</body>` 前）正好在聊天区可视区域之外**；即使渲染成功，owner 看的是聊天窗口，body 底部新增的 div 在滚动区下方/屏幕外 → **渲染了但看不见**。
- 另：`#storyteller-cleanse-panel` 在 `style.css` 只有 `margin:6px 0`，无 height/display 问题（浮层能出现已证明容器创建与 CSS 无碍）。
- 结论：**不是没渲染，是挂错了地方** —— 挂在 body 末尾对「楼层内嵌」语义不对。owner 要的是紧贴消息楼层的内嵌面板。

### A3. 楼层内嵌的正确挂法（决定：改这里）
- 方案：把面板容器挂到**当前消息楼层 DOM 节点**（`#chat .mes` 里最后一条用户消息的 mes 块，或楼层容器 `#chat` 内用户消息后追加）。
- 依赖：需要一个「消息出现后楼层节点可定位」的时机。当前只有消息事件回调（触发时新楼层可能刚插入或即将插入）。
- 保底：**找不到楼层节点时**，挂到 `#chat`（聊天容器）内末尾，而非 body 末尾 —— 至少落在聊天滚动区里可见。若 `#chat` 也不存在，再回退 body（且 UI 上显示「面板位置：降级」）。
- 触发时机：优先在事件回调里用 `requestAnimationFrame`/短延时找楼层节点（等 DOM 更新），再渲染；找不到就挂 `#chat`。全部打日志 + UI 状态行可见。
- 明确答复 owner 的问题：现在的实现就是「挂 body 的普通 div」，所以不是他要的位置；改成**优先挂消息楼层节点、回退 #chat、再回退 body**，并且每一步在面板顶部显示当前挂载位置（「已挂楼层 / 已挂聊天区 / 降级 body」）。

### A4. 其余排查项（结论：非根因，但一并加固）
- CSS 0 高度 / display:none：无（浮层能出现已证）。
- 遮挡 / 层级：浮层 position:fixed 正常；面板挂对位置后无遮挡问题。

## 三、重点 B：注入不可见、验证不了

### B1. 注入机制核实（ST 官方，源码确认）
- `setExtensionPrompt(source, name, text, position, role)` 是 ST 扩展注入主会话 prompt 的标准 API；`extension_prompt_types`（IN_PROMPT=0 / IN_CHAT=1 / BEFORE_PROMPT=2）与 `extension_prompt_roles`（SYSTEM=0 / USER=1 / ASSISTANT=2）配套；`extensionPrompts` 是现存注入表。
- 两者都经 `SillyTavern.getContext()` 暴露（`st-context.js` 源码确认 `setExtensionPrompt` / `extensionPrompts` 在返回对象里）。
- 结论：**有官方注入机制，我们之前只落盘/日志/面板，没真注入**。修复用 `getContext().setExtensionPrompt(...)`。

### B2. 注入接入点（决定）
- 在 `deliverPromptFragment` 处（`kernel.runTurn` 完成后，已有片段）调用：
  - 若 `getContext()` 可用 → `setExtensionPrompt('storyteller', 'd20-inject', fragment, extension_prompt_types.IN_PROMPT, extension_prompt_roles.SYSTEM)`，并置标志 `注入成功`；
  - 若不可用（CDN/Node）→ 保持落盘 + 面板展示，UI 显示「注入未生效（宿主不可用）」而非静默。
- 每次新片段覆盖旧注入（同名 key，ST 机制天然覆盖），避免多轮堆积。

### B3. 肉眼可见信号（不依赖控制台）
- 浮层/面板加状态行，恒定显示：`注入: 已注入 N 字 · 掷 X/DC Y · 成功/失败`；注入失败显示 `注入: 未生效（原因）`。
- 面板顶部加诊断行：`宿主: ok/降级 · 事件: native:XXX/tavern-helper/none · 面板: 已挂楼层/已挂聊天区/降级 body`。
- 角标：浮层标题旁加一个小圆点（绿=注入成功、红=未注入、灰=待清洗），不依赖控制台一眼可见。
- owner 验证法（不用 F12）：发一句话 → 看浮层标题旁圆点变绿 + 面板状态行显示「已注入 N 字 · 掷 X/DC Y」；AI 回复会明显受裁决约束（成败与程度贴合裁决）。若圆点红/灰、状态行显示未生效，回传那句话即可。

## 四、修复方案（确认后编码）
1. `visuals/result-panel.ts`：新增「楼层定位 + 挂载」——渲染前尝试挂到消息楼层节点（`#chat .mes` 最后用户消息块），回退 `#chat`，再回退 body；顶部状态行显示挂载位置；保留原容器 id 逻辑。
2. `visuals/overlay.ts` + `settings-window.ts`：加注入状态角标与诊断行（宿主/事件/面板三态）。
3. `bridge/main.ts`：
   - `deliverPromptFragment` 接 `getContext().setExtensionPrompt(...)`（IN_PROMPT + SYSTEM），置成功/失败标志；
   - 把宿主/事件/面板挂载状态汇总成 `DiagnosticsState`，随每次渲染注入浮层/面板。
4. 新增强逻辑单测（挂载位置决策、注入参数组装），DOM 挂载靠酒馆实测。
5. `npm run check` 全绿 + build；docs（本记录 + STATUS + DECISIONS ADR-011）；push 由我执行。
6. 给 owner 的极简验证法（不用 F12，只看 UI 圆点/状态行）。

## 五、待酒馆实测确认（编码时探针日志 + UI 状态行双保险）
- `#chat .mes` 选择器与消息插入时机的实际表现（若选择器失效，面板落 `#chat` 并显示「已挂聊天区」，后续再调）。
- `setExtensionPrompt` 实际注入是否被主会话采用（看 AI 回复是否贴合裁决；若未贴合，改 IN_CHAT 或 BEFORE_PROMPT 再试）。
