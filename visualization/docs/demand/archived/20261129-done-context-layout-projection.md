# 需求：情景语境布局投影与段预算配置字段

日期：2026-11-29 · 提出方：前端（visualization） · 状态：done（后端 `e7a151ff` 交付，前端已完整对接） · owner：kernel/context（投影），agent services + gateway/endpoint（路由与契约）

## 背景与正常使用路径

Context 统一预算落地后，前端在 Context 抽屉与 `Settings → Context` 用同一套窗口图呈现「已用 / 预留 / 压缩阈值 / 各段预算」。用户最常在**没有活动 Turn** 时调整预算：打开 Settings → Context，修改窗口上限、触发比例、各段比例或固定上限，希望立即看到「这套配置会把窗口怎样分给各段」，并能一键跳到每段预算所属的 owner 设置页。

现有契约只在 Turn 执行期间提供 `GET /v2/requests/{id}/context`（installed overview）。空闲态下前端没有任何结构化来源，只能在 `ContextPage` 中硬编码段列表、配置路径和约 12 个后端默认值。复核时已确认以下实际偏差：

1. **参考窗口显示错误**：前端读取 `context.max_window_tokens` 作为窗口，但后端的有效窗口是 `min(context.max_window_tokens, Phase1/Phase2 任务链首模型的 context_window_tokens)`（`agent/composition/builder.py` 的 `preferred_window` → `ContextEngineBuilder.with_budgets`）。模型窗口较小时，蓝图上的窗口、阈值和池大小都是错的。
2. **段集合随情景变化**：User、Home Reflection、Memory Reflection 由 PluginProfileExtension 装配出不同的段（如 Memory Reflection 的 `workspace_archive`，subagent/jobs 只在部分情景存在）。弹性池权重只在**已安装**的 `pool_share` 段之间归一，所以同一份配置在不同情景下份额不同。前端无法复现这一装配。
3. **固定段的配置字段不规则**：`segments[].budget.config_path` 只是一个跳转锚点。固定段的上限与目标比例分布在命名不一的键上（`jobs.max_context_tokens` + `jobs.context_target_ratio`、`capabilities.subagent.max_connections_tokens` + `capabilities.subagent.connections_target_ratio`、`workspace.max_context_tokens` 且目标比例固定为 1、无配置项、`context.plan_max_tokens` + `context.plan_target_ratio`）。前端无法从锚点推导出草稿替换所需的字段，只能逐段硬编码。

## 需求

### A. 情景语境布局投影（新查询）

建议沿用 `GET /v2/config/actions?scenario=` 的形态：

`GET /v2/config/context?scenario=user|home_reflection|memory_reflection`

- 返回**当前 Runtime Generation** 指定情景的语境布局，不依赖活动 Turn；默认 `user`，未知情景返回 `422 config.invalid_scenario`。
- 只投影已激活配置下的静态声明，**不包含**实际占用、压缩状态或任何 Turn 事实。
- 由各情景已注册段的 `SegmentDescriptor` / `SegmentBudgetSpec` 与 ContextEngine 的窗口设置直接投影，不另建平行模型。

### B. 段预算配置字段映射（替换单一 `config_path`）

在 `SegmentBudgetSpec` 的 JSON 投影中，用 `config` 字段映射替换 `config_path`：键为 spec 的语义字段（`mode`、`pool_share`、`min_tokens`、`max_tokens`、`target_ratio`），值为对应的配置路径。只列出确实可配置的字段；豁免段为 `null`。

- **A 的布局投影**和**现有 installed overview**（`segments[].budget`）共用这一投影，不保留 `config_path` 兼容别名，前端同步迁移。
- 前端的跳转锚点规则为 `config.mode ?? config.max_tokens`，草稿替换按字段逐项读取。

### C. installed overview 标明情景（小项）

`GET /v2/requests/{id}/context` 增加 `scenario` 字段（`user | home_reflection | memory_reflection`）。前端据此把实时视图与对应情景的布局配对，并在 Reflection Turn 的抽屉中标明情景。

## 交付与对接记录

- 后端交付：`e7a151ff`（参见 `docs/analysis/done/20261129-done-情景语境布局投影与段预算配置映射后端执行计划.md`）。
- 前端对接：`docs/analysis/done/20261129-done-Context窗口呈现统一与段预算界面前端执行计划.md`（`ConfigClient.context`、`useContextLayout`、`WindowModel`、`ContextWindowBreakdown`、`ContextWindowCard`、`ContextBudgetSection`）。
