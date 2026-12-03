# Reviewer 工作流 + 分工边界（docs/10）

> 建档：Storyteller Investigator ｜ 日期：2026-12-05 ｜ owner 批准流程调整后正式生效。

## 一、长期协作流程（owner 批准，立即执行）

**owner → Linger（理解并转达意图、串流程）→ Storyteller Investigator（取证：API/源码事实）→ Storyteller Dev（实现）→ Storyteller Reviewer（缕需求 + 代码审计，可否进 PR）→ Linger 确认（技术性问题 Linger 判断，产品行为变化或冲突上报 owner）→ owner 验收（酒馆实测）**

- 不合格：Reviewer 打回 Dev 修改（附需求清单），再验；涉及产品行为或判断冲突上报 owner。
- 在 Investigator 出取证结论前，Dev 不要写实现。

## 二、分工边界

| 角色 | 职责 | 不做什么 |
|---|---|---|
| **Storyteller Investigator** | 管事实：API 能不能用、源码实际是什么、拦截该挂哪；产出**带证据的结论**；动手前出「架构检查 + 调整建议 + 取证结论」 | 不写业务代码、不改仓库、不判需求/产品取舍 |
| **Storyteller Reviewer** | 管判断：需求缕清成可验收清单、代码对照 AGENTS.md/ADR 审计、PR 意见 | 不凭推断编造 API 事实 |
| **Storyteller Dev** | 按取证/审计结论实现，不凭推断；check + build + push + 【文档同步清单】 | 不绕过取证直接写 |
| **Linger** | 转达、串流程、确认技术性不合格项、上报产品取舍 | 不替代取证/审计的事实判断 |

## 三、主线任务状态（事件拦截卡点）

- **Investigator 取证结论**：docs/08-API-FACTS-TAVERNHELPER.md（已交付，含根因、正确挂载点、傻瓜版取证动作）。
- **架构检查**：docs/09-ARCHITECTURE-AUDIT.md（已交付，含 §2.5 冲突二选一、自检精简、文档同步清单）。
- **待 owner 拍板**：架构选型（方式 A 助手脚本 vs 方式 B 扩展 + eventSource 豁免）。
- **Dev 待办**（选型定后）：按 docs/08 结论修事件通道、改回 TavernHelper.generateRaw 清洗子会话、自检精简、docs/01/02 同步。
