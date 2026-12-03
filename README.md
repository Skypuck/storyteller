# Storyteller（环世界式 LLM 叙事引擎）

一个在 SillyTavern 中运行的《环世界（RimWorld）》风格模块化 LLM 叙事引擎。
由 TypeScript 编写，通过酒馆助手（JS-Slash-Runner / Tavern Helper）加载运行。

## 安装前提（必须）

- SillyTavern **1.13.0** 及以上
- **酒馆助手（JS-Slash-Runner / TavernHelper）** 扩展 —— **Storyteller 主依赖中间层，必须安装启用**（安装方法见其官方文档：https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/关于酒馆助手/安装与更新.html）；不兼容/不降级到无助手的原生酒馆

## 安装步骤（30 秒）

### 方式（唯一）：酒馆助手全局脚本（推荐）

> 方案 A（owner 2026-12-05 最终拍板）：引擎以**酒馆助手脚本**形态运行，
> 运行在助手创建的 iframe 里，事件用 iframe 全局 `eventOn`，完全符合
> 「只走酒馆助手」铁律，无需原生酒馆豁免。**不再走 ST 扩展通道安装。**

1. 进入 **酒馆助手** 面板 → **全局脚本** → **新建脚本**
2. 粘贴下面这一行，保存并启用：

```js
import 'https://testingcf.jsdelivr.net/gh/Skypuck/storyteller/dist/narrative-engine.js'
```

3. 刷新酒馆页面（输入 `/reload-page` 回车，或 F5）

> 旧版「ST 扩展通道安装（manifest.json）」已作废（主窗口没有 iframe 全局 eventOn，事件收不到）。

## 使用说明

- 引擎挂载后，发送任意消息即触发 **D20 检定**（MVP 固定难度「标准」、DC=12）
- 楼层下方渲染清洗面板（原始输入 / 清洗后输入 / D20 结果 / 注入片段）
- 右上角浮层：清洗中状态 + 注入状态点（绿=注入成功 / 红=未注入 / 灰=未清洗）+ 注入行；浮层 ⚙ 打开独立设置浮窗（难度 / DC）
- 裁决结果经酒馆助手 `injectPrompts` 注入主会话，AI 回复贴合裁决（成败 / 程度一致）

## 安全提示（重要）

本脚本会在酒馆浏览器沙盒中执行 JavaScript，请确认来源可信后再启用。
引擎不会收集任何个人信息，API 密钥由酒馆本身管理。

## 更新

重新刷新酒馆页面即可获取最新版本。
jsdelivr CDN 缓存约 12 小时刷新一次；可到 https://www.jsdelivr.com/tools/purge 手动刷新。

## 开发 / 构建

```bash
npm install
npm run check   # 类型检查 + 单元测试
npm run build   # 生成 dist/narrative-engine.js 单文件产物
```

## 架构（简）

- `src/kernel/` — 微内核：插件注册、钩子调度、快照回滚
- `src/plugins/` — 插件：D20 裁决器（含难度提取器契约，未来可扩展自然语言难度清洗）
- `src/prompts/` — 提示词模板集中管理
- `src/bridge/` — 酒馆助手适配层

## 许可证

MIT
