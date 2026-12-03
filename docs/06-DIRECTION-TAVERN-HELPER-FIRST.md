# 方向纠正实施记录：以酒馆助手（JS-Slash-Runner / TavernHelper）为唯一主依赖

> 日期：2026-12-03 ｜ 决策来源：owner 原话「告诉 Dev 我们的主要依赖中间层是酒馆助手。不要认为需要尊重兼容原生酒馆。他钻牛角尖了。」
> 状态：已确认 → 已编码并 push（删除 host.ts、新增 tavern.ts 薄层、ADRs-012/013）；**主依赖铁律已写入 AGENTS.md §2.5**。

## 1. 纠正内容（owner 原话转达 + 含义）
1. **主要依赖层 = 酒馆助手（JS-Slash-Runner / TavernHelper）**，它是我们要依托的中间层，不是可选增强。
2. **不需要为了兼容「原生酒馆」绕路**。此前调查里「TavernHelper 只作可选、原生 getContext 为底座」的思路方向错了——那是为兼容性做的取舍，owner 明确不需要这种兼容。
3. **直接用酒馆助手提供的 API 和 UI 机制作为主路径**，简单直接；不要为「万一没有酒馆助手」设计降级分支，不要为原生兼容增加复杂度。
4. 前提写进文档：**用户必须安装酒馆助手**（JS-Slash-Runner）。

## 2. 现状需要撤销/简化的部分
- `src/bridge/host.ts`（原生 getContext 探测 + TavernHelper 宽限 + 超时降级）——整文件方向错误，删除（或降为极薄入口，仅读 `window.TavernHelper` 是否存在，不存在即报错提示装助手）。
- `src/bridge/main.ts` 中「等宿主就绪轮询」「原生 eventSource/eventTypes 优先试挂」「TavernHelper 备选」逻辑——全部去掉，改成**直接调 TavernHelper API**。
- `src/bridge/extension-entry.ts` 的官方设置区挂载（`#extensions_settings2` + `getContext().renderExtensionTemplateAsync`）——那套是原生兼容写法，保留与否以「酒馆助手渲染机制」为准（助手有自己的 UI 渲染方式）。
- 注入：弃用原生 `setExtensionPrompt`，改用 **`TavernHelper.injectPrompts`**（官方类型已确认：`{id, position:'in_chat', depth, role, content}` + `{once}`）。
- 楼层内嵌面板：弃用「#chat .mes 选择器 + body 回退」思路，改用 **`TavernHelper.retrieveDisplayedMessage(message_id)`** 拿楼层 DOM 直接内嵌（这是助手给的正规楼层锚点）。

## 3. 酒馆助手 API 核实（官方类型定义，已逐文件确认）
来源：`https://github.com/N0VI028/JS-Slash-Runner` 的 `@types/`（iframe/function）。
- `eventOn(tavern_events.MESSAGE_SENT, message_id => …)`；另有 `tavern_events.USER_MESSAGE_RENDERED`（用户消息渲染完成，拿 message_id）、`tavern_events.GENERATION_AFTER_COMMANDS`（生成前注入）。
- `injectPrompts(prompts, {once})`：注入提示词（当前聊天有效；`GENERATION_AFTER_COMMANDS` 可在生成前注入）。
- `retrieveDisplayedMessage(message_id)` → 该楼层的 JQuery（楼层 DOM 锚点）；`getLastMessageId()` → 最新楼层号；`getChatMessages(-1)` → 最后一条消息。
- `window.TavernHelper` 暴露全部上述能力（`index.d.ts` 确认 `retrieveDisplayedMessage` / `injectPrompts` / `uninjectPrompts` / `getLastMessageId` 均在其上）。
- 事件文档明言：`eventOn` 是**酒馆助手**的事件机制（监听 `tavern_events` 近百种酒馆事件），前端界面/脚本关闭时自动卸载——正是我们要的主路径。

## 4. 改动清单（编码时按此落地）
1. `src/bridge/host.ts` → 删除原生探测/降级；新增极薄 `tavern.ts`：`getTavernHelper()`（读 `window.TavernHelper`，缺失返回 null）+ 启动时若缺失直接抛/提示「需安装酒馆助手」。
2. `src/bridge/main.ts`：
   - 启动：不再轮询宿主；直接 `getTavernHelper()`，缺失即日志 + UI 提示，不静默。
   - 事件：`eventOn(tavern_events.USER_MESSAGE_RENDERED, message_id => 清洗(message_id))`（楼层 DOM 就绪后触发，天然有锚点）；备选 `MESSAGE_SENT`。
   - 面板：`retrieveDisplayedMessage(message_id)` 内嵌到该楼层；无 jQuery 环境降级 body（仅此一级，且 UI 显示）。
   - 注入：`injectPrompts([{id:'storyteller-d20', position:'in_chat', depth:…, role:'system', content: fragment}], {once:false})`，置成功/失败标志。
   - 诊断状态（宿主/事件/面板/注入）进 UI 状态行 + 角标。
3. `src/visuals/result-panel.ts`：锚点从「#chat .mes / body」改为「retrieveDisplayedMessage(message_id) 楼层」。
4. `src/bridge/extension-entry.ts`：设置区按助手渲染机制（如无助手原生扩展模板，则仅独立设置浮窗）。
5. 删除/降级 host.ts 相关测试；新增 tavern.ts 薄层测试（缺失处理）。
6. docs：本文件 + STATUS + DECISIONS ADR-012（主依赖酒馆助手，撤销原生兼容）+ 前提「用户必须安装酒馆助手」写进 README/STATUS。
7. check 全绿 + build + push 由我执行；给 owner 傻瓜版回传指引（不依赖 F12）。
