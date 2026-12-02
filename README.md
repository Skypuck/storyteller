# Storyteller（环世界式 LLM 叙事引擎）

一个在 SillyTavern 中运行的《环世界（RimWorld）》风格模块化 LLM 叙事引擎。
由 TypeScript 编写，通过酒馆助手（JS-Slash-Runner / Tavern Helper）加载运行。

## 安装前提

- SillyTavern **1.13.0** 及以上
- 已安装 **酒馆助手（JS-Slash-Runner）** 扩展（安装方法见其官方文档：https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/关于酒馆助手/安装与更新.html）

## 安装步骤（30 秒）

1. 打开 SillyTavern，点顶栏 **扩展** 图标
2. 进入 **酒馆助手** 面板 → **全局脚本** → **新建脚本**
3. 粘贴下面这一行，保存并启用：

```js
import 'https://testingcf.jsdelivr.net/gh/Skypuck/storyteller/dist/narrative-engine.js'
```

4. 刷新酒馆页面（输入 `/reload-page` 回车，或 F5）

## 使用说明

- 引擎挂载后，发送任意消息即触发 **D20 检定**（MVP 固定难度「标准」、DC=12）
- 控制台打印裁决日志、向主会话注入裁决提示词
- 楼层下方渲染 HTML 状态栏（难度 / 点数 / 成败 / 程度值）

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
