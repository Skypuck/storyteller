# 技术调查记录：清洗可视化 UI 在酒馆中不显示

> 状态：调查完成 → 修复已编码并 push（见 §8 实施记录）。
> 日期：2026-12-03 ｜ 调查人：Storyteller Dev
> 触发：owner 在酒馆里没看到楼层内嵌面板和独立浮层。

## 1. 症状
- 酒馆中发送消息后，「清洗浮层」与「楼层内嵌面板」均未出现，无报错。
- 扩展通道本身安装成功（manifest 可读、index.js 可加载）。

## 2. 根因定位（已验证：读本地源码即定案）

### 根因 1（主因）：渲染容器在酒馆 DOM 中不存在，渲染函数静默跳过
- `src/visuals/overlay.ts` 与 `src/visuals/result-panel.ts` 的渲染入口都是
  `document.getElementById(containerId)`，找不到就直接 `return`，无任何日志。
- 三个容器 id（`storyteller-cleanse-overlay` / `storyteller-cleanse-panel` /
  `storyteller-statusbar`）只在 `index.html` 里定义。
- 但扩展通道下酒馆只加载 `index.js` + `style.css`，**`index.html` 从不被加载**。
- 结论：酒馆里容器恒为 null → 浮层、面板、状态栏全部静默不渲染。这与「都没出现、
  无报错」的症状完全吻合。

### 根因 2：事件挂载只有一条未经证实的路径
- `src/bridge/main.ts` 只认 `TavernHelper.eventOn('message_sent')`；该 API 与事件名
  均未经证实（酒馆助手的该方法是否存在、`message_sent` 是否为其事件名，手头无证据）。
- 若不存在 → 落入「控制台演示模式」，用假输入跑一次会话，且因根因 1 同样不可见。
- 结论：必须以酒馆原生事件为主路径，TavernHelper 只作可选增强。

### 附带发现：提示词注入链路当前未接线
- `kernel.runTurn` 在全仓库 `src/` 下**零调用方**（`void kernel` 佐证引擎被创建后弃置）。
- `hookSendMessage` 只跑 `session.start()`（驱动可视化），`promptFragment` 只进面板，
  从未注入主会话。MVP 看板里「注入」的验收项在此版本实际未生效。
- 结论：修 UI 的同时必须把 `runTurn` 接回消息链路，否则「返回给模型的东西」不存在。

## 3. 参考实现研究：龙血玄黄·数据库（shujuku）是怎么做的

资料：https://github.com/AlbusKen/shujuku（main 分支源码，逐文件核实）。

### 3.1 UI 挂载：自己创建 DOM，追加到酒馆主窗口 body
- `src/presentation/window/window-system.ts`：注释明写「始终挂载到酒馆主窗口」，
  `const targetWin = topLevelWindow_ACU || window`，窗口经 jQuery
  `$(targetDoc.body).append($window)` 挂载；样式由 `window-styles.ts` 注入。
- 关键差异：**从不依赖预先存在的容器**，入口自己建节点。这正是我们缺的。
- `src/shared/runtime-env.ts`：区分油猴 iframe 模式（`window.parent`）与插件主窗口
  模式，保证挂到正确的 window。

### 3.2 启动：等宿主就绪，而非假定 API 存在
- `src/entry-extension.ts`：`waitForTavernHelper()` 轮询探测
  `window.SillyTavern.getContext()` 返回的字段
 （`extensionSettings` / `eventSource`+`eventTypes` / `saveSettingsDebounced`），
  最长 15 秒；核心事实注释：「主窗口的 window.SillyTavern 只有 {libs, getContext}，
  所有真正的 API 都必须通过 getContext() 拿到」。
- TavernHelper 仅为可选：ST 核心就绪后给 5 秒宽限，缺席则进 host-compat 兼容模式
  （落到 SillyTavern 原生接口），功能降级而非整体罢工。
- 另有实例互斥标记（`__ACU_STAR_DB_III_LOADED__`），防油猴+插件双开。

### 3.3 设置面板与持久化：走酒馆原生机制
- 设置经 `extensionSettings[唯一键]` 存取，`saveSettingsDebounced()` 落盘。
- 与官方文档互相印证（见 §4）。

### 3.4 对我们的直接启示
| shujuku 做法 | 我们的现状 | 修复方向 |
|---|---|---|
| 入口自建 DOM 并 append 到主窗口 body | 依赖 index.html 预置容器 | 渲染器加 ensure-or-create |
| 探测 getContext() 字段等宿主就绪 | 假定 TavernHelper.eventOn 存在 | 探测 + 原生 eventSource 主路径 |
| TavernHelper 可选，host-compat 兜底 | 无 TavernHelper 即演示模式 | 原生优先，助手增强 |
| 实例互斥标记 | ensureBridgeStarted 已有去重（保留） | 保留并沿用 |

## 4. 官方文档核实：SillyTavern 扩展 UI 规范

资料：https://docs.sillytavern.app/for-contributors/writing-extensions/（已打开核实）。
- 设置面板：`const { renderExtensionTemplateAsync } = SillyTavern.getContext()`，
  渲染 `third-party/<扩展名>/settings.html`，追加到 `#extensions_settings2`；
  同步版 `renderExtensionTemplate()` 已废弃，一律用 Async 版。
- 持久化：`const { extensionSettings, saveSettingsDebounced } = getContext()`，
  扩展用唯一键存放 JSON 可序列化数据。
- 对照我们的 `extension-entry.ts`：错了两处 ——
  （1）从裸全局取 `renderExtensionTemplateAsync`（正确来源是 `getContext()`）；
  （2）从未 append 到 `#extensions_settings2`（即使模板取到也无处显示）。
  设置面板不显示的原因即在此。

## 5. owner 技术提示的评估（内置正则 / 助手 UI）
- **酒馆内置正则**：是「文本替换」机制（对消息正文做正则改写），适合做结果文本的
  附带展示，不适合承载可交互面板（三档下拉、DC 输入、可展开条目需要活的 DOM
  与事件监听）。结论：不作为主方案，可列为补充（例如把 D20 结果行经正则拼进
  楼层显示），修完主链路后再议。
- **酒馆助手 UI**：TavernHelper 只作为可选增强（事件/变量能力），不作为挂载底座，
  与 shujuku 的 host-compat 思路一致。
- **楼层内嵌面板的正确挂法**：监听原生消息事件（`eventSource`/`event_types`，
  成员名运行时枚举确认），在新消息 DOM 下追加可折叠结果块；若消息节点定位失败，
  降级为 body 追加。浮层沿用 body-fixed（shujuku 式）。

## 6. 修复方案（待确认，见 Room 规划消息）
1. `src/visuals/`：渲染器加 `ensureContainer()`（有则用、无则建并 append 到 body；
   index.html 预览不受影响）。
2. `src/bridge/main.ts`：宿主就绪探测（getContext 字段轮询 + 超时降级）；
   事件改原生 `eventSource`/`eventTypes` 为主、TavernHelper 为辅，全程打日志
   （把「是否执行、容器是否存在、事件是否挂上」变成酒馆控制台可见事实）；
   接回 `kernel.runTurn`，`promptFragment` 经核实后的 ST 机制注入主会话
   （机制在编码前做运行时枚举，选首个可用者；保底为面板展示 + 日志，不静默）。
3. `src/bridge/extension-entry.ts`：设置面板改官方写法
   （getContext 取模板函数 → append `#extensions_settings2`；
   难度持久化进 `extensionSettings` + `saveSettingsDebounced`）。
4. 测试：宿主探测/幂等/设置合并等纯逻辑单测（DOM 挂载靠酒馆实测 + 控制台探针日志）。
5. 文档：本记录 + STATUS/DECISIONS；push 由 Storyteller Dev 执行。
6. 待酒馆实测确认项：原生事件成员名、third-party 文件夹名、注入点行为。

## 7. 未验证项清单（编码时已转为运行时探针日志事实，待酒馆实测回填）
- [ ] ST 原生 `event_types` 中「用户发送消息」的确切成员名 → 已实现：启动时枚举全部成员名并打日志，按 `MESSAGE_SENT → MESSAGE_RECEIVED → CHAT_CHANGED` 优先级试挂，选中者打日志。
- [ ] `TavernHelper.eventOn('message_sent')` 是否存在 → 已实现：原生挂上则跳过 TavernHelper，否则试挂并打日志，去留以酒馆控制台为准。
- [ ] 扩展在 third-party 下的文件夹名是否为 `storyteller` → 已实现：模板调用按双参/单参级联尝试，settings.html 挂载另有独立浮窗兜底。
- [ ] `promptFragment` 注入主会话的最佳接入点 → 现状：runTurn 已接回（快照→掷骰→片段全跑通），片段落盘 extensionSettings + 控制台 + 面板 + 运行时句柄；全自动注入请求体的接入点待实测确认后二期收口。

## 8. 实施记录（2026-12-03，owner 确认后编码）
- `src/visuals/containers.ts`（新增）：`ensureContainer()` —— 有则复用，无则创建并 append 到 body（shujuku 式自建 DOM）。
- `src/visuals/overlay.ts` / `result-panel.ts`：渲染入口改走 `ensureContainer`；浮层标题栏加 ⚙ 按钮打开独立设置浮窗。
- `src/visuals/settings-window.ts`（新增）：独立设置浮窗（标题栏/难度下拉/DC 输入/状态行/关闭）+ 纯逻辑 `resolveSettingsState`（可单测）。
- `src/bridge/host.ts`（新增）：`probeHostCapabilities` / `waitForHostReady`（ST 核心轮询 + TavernHelper 宽限 + 超时降级）/ `readLastUserMessage` / `NATIVE_EVENT_PRIORITY`。
- `src/bridge/main.ts`：启动改浏览器/Node 分流；浏览器内等宿主就绪后挂原生事件（TavernHelper 备选），全程日志；`hookSendMessage` 接回 `kernel.runTurn`，片段经 `deliverPromptFragment` 落盘 + 日志 + 面板 + 运行时句柄；难度设置持久化进 `extensionSettings`（启动时载入）。
- `src/bridge/extension-entry.ts`：设置区挂载改官方写法（`getContext()` 取模板函数 → append `#extensions_settings2`，双参/单参级联）。
- 单测 37 → 50（新增 host 探测/就绪/读取 + 设置合并）；`npm run check` 全绿，`npm run build` 双产物正常。
