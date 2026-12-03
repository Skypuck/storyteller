# Storyteller（环世界式 LLM 叙事引擎）

一个在 SillyTavern 中运行的《环世界（RimWorld）》风格模块化 LLM 叙事引擎。
由 TypeScript 编写，通过酒馆助手（JS-Slash-Runner / Tavern Helper）加载运行。

## 安装前提（必须）

- SillyTavern **1.13.0** 及以上
- **酒馆助手（JS-Slash-Runner / TavernHelper）** 扩展 —— **Storyteller 主依赖中间层，必须安装启用**（安装方法见其官方文档：https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/关于酒馆助手/安装与更新.html）；不兼容/不降级到无助手的原生酒馆

## 安装步骤（30 秒）

### 方式（唯一）：ST 扩展安装通道（酒馆插件系统）

> 最终形态（owner 2026-12-05 拍板）：**ST 扩展安装通道 + 酒馆助手实现效果，两者都要**。
> 安装走酒馆插件系统（manifest.json + 根 index.js，扩展安装器识别）；
> 运行后的一切（事件、清洗、掷骰、注入、UI）靠**酒馆助手**能力实现，不依赖原生酒馆私有实现。
> 与龙血玄黄模式一致：插件形态安装，能力通过助手/脚本机制提供。

1. 打开 SillyTavern，点顶栏 **扩展** 图标 → **安装扩展程序**
2. 粘贴 `https://github.com/Skypuck/storyteller` → 安装并启用
3. 刷新酒馆页面（输入 `/reload-page` 回车，或 F5）

> 前提：必须已安装并启用**酒馆助手**（见上）。
> 历史：早期「助手全局脚本」形态（方案 A）与「扩展 + eventSource 豁免」（方案 B）均已作废，A/B 是伪二选一；现行 = 扩展安装 + 助手实现效果。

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
npm run build   # 双产物：dist/narrative-engine.js（CDN/脚本）+ 根 index.js（扩展入口）
```

## 仓库结构

- `src/kernel/` — 微内核（EngineKernel + Zod 契约）
- `src/plugins/` — 插件：D20 裁决器（含难度提取器契约，未来可扩展自然语言难度清洗）
- `src/prompts/` — 提示词模板（清洗 / D20 注入）
- `src/bridge/` — 酒馆适配层（助手主依赖 + 事件通道 + 拦截器 + 清洗会话 + DOM 宿主收口）
- `src/visuals/` — 可视化 UI（浮层 / 楼层条目 / 设置窗 / 拖动）
- `src/pipeline/` — 清洗会话纯逻辑
- `docs/` — 技术文档与决策记录（STATUS / ADR / 取证 / 审计）

## 文档

- 架构与管线：`docs/01-ARCHITECTURE.md`
- 模块规格：`docs/02-MODULES-SPEC.md`
- 进度看板：`docs/STATUS.md`
- 决策记录（ADR）：`docs/DECISIONS.md`
