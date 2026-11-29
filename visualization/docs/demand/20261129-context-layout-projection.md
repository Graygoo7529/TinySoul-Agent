# 需求：情景语境布局投影与段预算配置字段

日期：2026-11-29 · 提出方：前端（visualization） · 状态：pending · 建议 owner：kernel/context（投影），agent services + gateway/endpoint（路由与契约）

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

建议响应（字段名以后端最终契约为准）：

```json
{
  "generation_id": "generation_3",
  "scenario": "user",
  "window": {
    "reference_window_tokens": 200000,
    "config_limit_tokens": 262144,
    "model_limit_tokens": 200000,
    "trigger_ratio": 0.8,
    "target_ratio": 0.5,
    "trigger_tokens": 160000,
    "reserved_overhead_tokens": 16384
  },
  "segments": [
    {
      "id": "session",
      "owner": "session",
      "slot": "background",
      "shape": "map",
      "order": 20,
      "capabilities": ["inspect", "query", "reclaim", "search"],
      "budget": {
        "mode": "pool_share",
        "max_tokens": 24576,
        "pool_share": 0.25,
        "min_tokens": 4096,
        "target_ratio": 0.65,
        "global_reclaim": true,
        "config": {
          "mode": "session.context.mode",
          "pool_share": "session.context.pool_share",
          "min_tokens": "session.context.min_tokens",
          "max_tokens": "session.context.max_tokens",
          "target_ratio": "session.context.target_ratio"
        }
      }
    },
    {
      "id": "workspace",
      "owner": "workspace",
      "slot": "working",
      "shape": "state",
      "order": 20,
      "capabilities": [],
      "budget": {
        "mode": "fixed",
        "max_tokens": 3000,
        "pool_share": null,
        "min_tokens": 0,
        "target_ratio": 1.0,
        "global_reclaim": false,
        "config": { "max_tokens": "workspace.max_context_tokens" }
      }
    },
    {
      "id": "identity",
      "owner": "context",
      "slot": "background",
      "shape": "state",
      "order": 10,
      "capabilities": [],
      "budget": {
        "mode": "exempt_unbounded",
        "max_tokens": null,
        "pool_share": null,
        "min_tokens": 0,
        "target_ratio": 1.0,
        "global_reclaim": false,
        "config": null
      }
    }
  ]
}
```

要点：

- `window.reference_window_tokens` 是后端实际采用的有效窗口。`config_limit_tokens`（未声明时为 `null`）与 `model_limit_tokens` 分别给出两个来源，前端在草稿修改窗口上限时按 `min(草稿上限, model_limit_tokens)` 预览，不复制任务链与模型的查找逻辑。
- `segments` 按装配顺序（slot → order → id）排列，与同情景 Turn 的 installed overview 一致。
- `budget` 是**未解析的声明值**（spec），不是 `effective_max_tokens`。弹性池的解析依赖运行时基线，空闲态由前端按已文档化的公式做「配置估算」，并明确标注为估算。

### B. 段预算配置字段映射（替换单一 `config_path`）

在 `SegmentBudgetSpec` 的 JSON 投影中，用 `config` 字段映射替换 `config_path`：键为 spec 的语义字段（`mode`、`pool_share`、`min_tokens`、`max_tokens`、`target_ratio`），值为对应的配置路径。只列出确实可配置的字段；豁免段为 `null`。

- **A 的布局投影**和**现有 installed overview**（`segments[].budget`）共用这一投影，不保留 `config_path` 兼容别名，前端同步迁移。
- 前端的跳转锚点规则为 `config.mode ?? config.max_tokens`，草稿替换按字段逐项读取。
- 建议在后端增加守卫测试：所有段的 `config` 路径都存在于 `GET /v2/config/catalog` 的字段描述中。

### C. installed overview 标明情景（小项）

`GET /v2/requests/{id}/context` 增加 `scenario` 字段（`user | home_reflection | memory_reflection`）。前端据此把实时视图与对应情景的布局配对，并在 Reflection Turn 的抽屉中标明情景。

## 为什么前端投影不够

| 信息 | 前端能否独立得到 | 原因 |
| --- | --- | --- |
| 有效参考窗口 | 否 | 依赖任务链首模型窗口与全局上限的组合，属于 agent composition 逻辑 |
| 各情景段集合与顺序 | 否 | 由 PluginProfileExtension 按情景装配 |
| 弹性池归一分母 | 否 | 只在已安装的 `pool_share` 段之间归一 |
| 固定段的配置字段 | 只能硬编码 | 各 owner 命名不一，部分字段不可配置 |
| 段的显示颜色与本地化名称 | 是 | 纯呈现语义，由前端维护，**不需要后端提供** |

## 非目标

- 不需要「带草稿的预算预览」接口：草稿预览由前端用 A 的声明值与 B 的字段映射计算，后端不必为未保存候选重建段描述。
- 不需要后端提供段的颜色、标题或说明文案。
- 不新增持久化字段或配置项，不新增事件。布局只在 Generation 激活时变化，前端在 `generation_id` 变化后重新读取。

## 验收

- `docs/endpoint/configuration.md` 增加查询说明，`docs/endpoint/contracts/` 增加 schema 与真实样例；`context-overview` schema/样例改用 `budget.config`，并增加 `scenario`。
- 同一情景下，布局的段 id 与顺序和一次真实 Turn 的 installed overview 一致；`window.reference_window_tokens` 与该 Turn overview 的 `window.reference_window_tokens` 一致。
- 每个 `budget.config` 路径都能在配置 catalog 中找到。

## 前端侧配合（后端交付后）

- `ContextWindowBreakdown` 统一实时与配置两种视图：配置视图按「预留 / 固定上限 / 弹性池份额 / 压缩阈值」画分配，实时视图画实际占用；移除 `ContextPage` 中硬编码的段列表、默认值与 owner 矩阵。
- Settings → Context 增加情景切换（User / Home Reflection / Memory Reflection）。
- 抽屉跳转、owner 设置页回链与草稿预览统一读取 `budget.config`。
