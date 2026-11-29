# Context 统一预算与 Session 多级压缩前端执行计划

- 日期：2026-11-27（2026-11-28 结合后端落地与精修计划修订）
- 状态：`ready`（前置后端精修与 HTTP 样例已交接；前端尚未实施）
- 核对基线：`62e695fb`
- 上游依赖：
  - [Context 统一预算与 Session 多级压缩后端执行计划](done/20261127-done-Context统一预算与Session多级压缩后端执行计划.md)
  - [Context 呈现精修与归档工作区披露对齐后端执行计划](done/20261128-done-Context呈现精修与归档工作区披露对齐后端执行计划.md)
  - [真实 Overview 样例](../endpoint/contracts/examples/context-overview.json)、[真实 Preset 样例](../endpoint/contracts/examples/preset.json) 与 [Inspection / 资源解析协议](../endpoint/inspection.md)
  - `reference/design/delta-context.png`（视觉与信息层级参考）
- 依据：
  - [AGENTS.md](../../AGENTS.md)（前端仅修改 `visualization/` 目录，消费 Endpoint 结构化协议与配置目录）

---

## 0. 设计目标与界面体验总览

对齐后端统一的 **Token 预算模型、双水位冰山自压缩、无状态目录树折叠摘要与 `SessionMap` v2**，前端在 `visualization/` 内完成四项升级：

1. **Delta 风格 Context 窗口总览卡片与抽屉升级**：在 `Settings -> ContextPage` 顶部及 `Context Drawer -> OverviewPanel` 中，以统一 `tokens` 标尺呈现**总有效窗口分段进度条、预留开销区（Reserved）、全局压缩触发刻度线（`Compact at 80%`）、各槽位/各段的“当前占用 / 段有效上限（占比）”、冰山压缩摘要徽章**，并在存在非零受保护基线的弹性段（如 `Home` 的默认项 + 技能目录 vs 动态加载区）支持展开双层明细。
2. **跨 Owner 预算配置双向联动跳转**：在 Context 页面的段分解列表中基于后端返回的 `budget.config_path` 为每个有配置源的段提供一键跳转至所属 Owner 设置页（`Context`、`Session`、`Home`、`Workspace`、`Execution/Jobs`、`ACP Subagents`），同时在各 Owner 设置页清晰展示并编辑该段的 Token 预算模式（`pool_share` 比例 vs `fixed` 固定上限）与 `target_ratio`。
3. **`SessionMap` v2 历史与解释视图同步**：适配 `SemanticNode.turn_refs`、移除 `covers` 边以及可选短 `edge.body` / 空直接证据 `edge.source_refs` 的新结构，优化会话历史浏览器（`SessionMapPanel` / `SessionRefPanel`）的话题成员与关系拓扑展示。
4. **Trace 中 `core.session.organize` 动作卡片适配**：同时解析动作请求 `params` 与执行结果 `result`，清晰展示 `upsert_nodes[].turn_refs` 成员轮次与精简关系边。

进度检查项：

- [ ] CF1：API v2 `ContextOverview`（含 `window`、`budget`、`compaction`）与 `Session` 注释类型同步
- [ ] CF2：Context 窗口可视化组件（分段进度条 + 预留/阈值刻度 + 段预算分解与基线子项展开 + Owner 跳转）
- [ ] CF3：`ContextPage`、`SessionPage`、`HomePage`、`ExecutionPage`、`AcpPage` 等预算控件、`pages.ts` 路由清理、双语词条与配置文档同步
- [ ] CF4：History `SessionMap` v2 解释渲染与 Trace `SessionOrganizeView` 视图同步
- [ ] CF5：相关设置/预设单测夹具迁移、Vitest、类型检查（`tsc`）与构建门禁验收

---

## 1. 已核实的前端受影响文件清单

1. **API 类型与契约层**：
   - `visualization/src/api/v2/context.ts`（`ContextOverview` 新增 `window: ContextWindowOverview`、`measurement: "estimated_tokens" | (string & {})`；`SegmentView` 新增 `tokens: number`、`budget: SegmentBudgetView`、`compaction: SegmentCompactionView`）
   - `visualization/src/api/v2/types.ts`（重导出新类型）
2. **Context 监控抽屉与共享模型（`features/context/`）**：
   - `visualization/src/features/context/OverviewPanel.tsx`（抽屉首屏概览接入 `<ContextWindowBreakdown />`，以 Token 窗口占比 + 段预算进度 + 压缩摘要为主，保留字符数与图像字节作次级辅助信息）
   - `visualization/src/features/context/segments.ts` & `segments.test.ts`（`usageLine`、`segmentStatusLine`、`classifyRef` 适配 `tokens`、`budget`、`compaction` 及 `workspace_archive:` 前缀识别）
   - `visualization/src/features/context/SegmentPanel.tsx`（段详情页 `SegmentDetails` 补充解析后的预算策略、全局豁免标记、受保护基线/动态拆分与 `compaction.summary`；`RootRefs` 天然支持 Memory Reflection 下 `workspace_archive` 段的 `root_refs` 检查入口）
3. **Settings 配置页、路由表、相关单测夹具与配置文档（`features/settings/`、`visualization/docs/design/`）**：
   - `visualization/src/features/settings/pages.ts`（第 10、230 行：更新注释并从 `context.pathPrefixes` 移除已废弃的 `"session.max_background_chars"` 与 `"home.max_skill_catalog_chars"`，确保全部 7 类 `budget.config_path` 经 `pageForPath` 100% 路由至真实所属页）
   - `visualization/src/features/settings/editors/ContextPage.tsx`（顶部 `ContextUsageCard` 升级为 `<ContextWindowBreakdown />` + 段级跳转；移除旧 Background 字符段；新增 `context.reserved_overhead_tokens`、`context.plan_max_tokens`、`context.plan_target_ratio`；`Trace` 段接入 `<SegmentBudgetControl prefix="context.trace" />`，并将旧键 `context.trace_chunk_chars` 替换为新键 `context.trace.chunk_tokens`）
   - `visualization/src/features/settings/editors/SessionPage.tsx`（移除旧 `session.max_background_chars` 只读跳链卡片，直接编辑 `[session.context]` 比例/固定预算与 `target_ratio`，并提供回跳 `ContextPage` 总览链接）
   - `visualization/src/features/settings/editors/HomePage.tsx`（移除旧 `home.max_skill_catalog_chars` 只读跳链卡片，直接编辑 `home.max_skill_catalog_tokens` 与 `[home.context]` 动态加载区预算控件，并提供回跳 `ContextPage` 总览链接）
   - `visualization/src/features/settings/editors/WorkspacePage.tsx`（与 Workspace 前端计划协同复用 `workspace.max_context_tokens`，不重复建项）
   - `visualization/src/features/settings/editors/ExecutionPage.tsx`（`Jobs` 分组补充 `jobs.max_context_tokens` 与 `jobs.context_target_ratio`）
   - `visualization/src/features/settings/editors/AcpPage.tsx`（`Delegation Limits` 分组补充 `capabilities.subagent.max_connections_tokens` 与 `capabilities.subagent.connections_target_ratio`）
   - `visualization/src/i18n/catalog/zh-CN.ts`（清理 `home.max_skill_catalog_chars`、`session.max_background_chars`、`context.trace_chunk_chars` 旧键，补齐全部新增 Token 预算配置项中文词条）与 `visualization/src/i18n/messages/{zh-CN,en-US}/{context,settings,history,trace}.ts`
   - **残留旧配置键的 4 个测试夹具同步**（注：`presetsModel.ts` 生产代码已是动态遍历 `definition.values`，无需改生产逻辑，仅需将单测夹具对齐 `preset.json` 新键）：
     - `visualization/src/features/settings/editors/DataPages.test.tsx`（第 53–205 行）
     - `visualization/src/features/settings/behavior/BehaviorPages.test.tsx`（第 89–148 行）
     - `visualization/src/features/chat/composer/PresetEntry.test.tsx`（第 54 行）
     - `visualization/src/features/settings/presets/presetsModel.test.ts`（第 44–51 行）
   - `visualization/docs/design/config-coverage.md`（第 181–374 行：同步 Context / Session / Home / Jobs / ACP Subagents 的 Token 预算配置字段说明，移除旧 `*_chars` 条目）
4. **Session 历史地图与 Trace 展示（`features/history/`、`features/trace/`）**：
   - `visualization/src/features/history/disclosure.ts` & `disclosure.test.ts`（`AnnotationNodeView` 新增 `turnRefs: string[]`；`AnnotationEdgeView` 兼容空 `body` 与空 `sourceRefs`）
   - `visualization/src/features/history/SessionRefPanel.tsx` & `SessionMapPanel.tsx` & `SessionMap.test.tsx`（展示 `thread` 节点的 `turn_refs` 可点击轮次芯片，空 `edge.body` / 空 `sourceRefs` 时紧凑渲染不留空框）
   - `visualization/src/features/trace/views/resultSession.tsx`（`SessionOrganizeView` 解构 `{ result, params, nav }`，支持展示 `params.upsert_nodes[].turn_refs`、精简 `upsert_edges` 与 `result.created_refs` / `changed_refs`）

---

## 2. 详细界面与契约对齐设计

### 2.1 API v2 类型精确定义（对齐后端 `context-overview.json` 真实结构）

在 `visualization/src/api/v2/context.ts` 中严格映射后端 `installed_overview` 输出：

```ts
export type SegmentBudgetMode = "fixed" | "pool_share" | "exempt_unbounded" | (string & {});

export interface ContextWindowOverview {
  reference_window_tokens: number;
  trigger_ratio: number;
  target_ratio: number;
  trigger_tokens: number;
  reserved_overhead_tokens: number;
  fixed_baseline_tokens: number;
  elastic_pool_tokens: number;
  used_message_tokens: number;
}

export interface SegmentBudgetView {
  mode: SegmentBudgetMode;
  effective_max_tokens: number | null;
  target_tokens: number | null;
  pool_share: number | null;
  target_ratio: number | null;
  global_reclaim: boolean;
  config_path: string | null;
}

export interface SegmentCompactionView {
  compressed: boolean;
  summary: string;
  baseline_tokens: number | null;
  dynamic_tokens: number | null;
}
```

### 2.2 Delta 风格 Context 窗口分解视图（`<ContextWindowBreakdown />`）

抽取可复用组件同时服务于 `Settings -> ContextPage` 顶部实时卡片与右侧 `Context Drawer -> OverviewPanel`：

1. **顶部总窗口计量条**：
   - 左侧主数字：`{window.used_message_tokens.toLocaleString()} / {window.reference_window_tokens.toLocaleString()} tokens`，明确标注为已安装段的确定性**估算值**（`estimated_tokens`）。绝不把配置预留开销或上一次调用的工具定义拼入当前已用数；无活动 Turn 时正常编辑配置，不虚构实时读数。
   - 右侧阈值与弹性池提示：`Compact at {window.trigger_tokens.toLocaleString()} ({Math.round(window.trigger_ratio * 100)}%) · Elastic pool {window.elastic_pool_tokens.toLocaleString()}`。
   - 分段进度条：按 `Background`、`Trace`、`Working` 三个槽位的实际 `tokens` 之和着色填充；将 `reserved_overhead_tokens` 以浅斜纹/虚线独立标示为预留区（不计入已用），并在 `trigger_ratio` 位置绘制清晰阈值刻度线。固定段只计实际渲染占用，不把未用配额涂成已占。
2. **段级明细列表（按后端返回的 `Background → Trace → Working` 装配顺序排列，驱动自描述符而非硬编码段名，天然兼容 User Turn 与 Home/Memory Reflection Turn）**：
   - **左侧标识**：槽位色条、段 `id`、形状徽章（`State` / `Heap` / `Stack` / `Map`）及预算模式徽章：
     - `mode === "pool_share"`：显示 `Pool {Math.round(pool_share * 100)}%`；
     - `mode === "fixed"` 且 `!global_reclaim`：显示 `Fixed · Exempt`；
     - `mode === "exempt_unbounded"`：显示 `Exempt`。
   - **中部冰山状态摘要**：当 `segment.compaction.summary !== ""` 时动态渲染紧凑状态徽章（统一兼容有状态段的 `L1: 3 turns, L2: 6 turns`、`2 cold branches, 4 folded reads`、`2 finished jobs folded` 以及无状态 `workspace` / `workspace_archive` 段已交付的 `1 dir collapsed` 等摘要，不将特定英文文案硬编码为前端解析协议）。
   - **右侧额度读数**：
     - 若 `budget.effective_max_tokens !== null`：对齐展示 `{tokens} / {effective_max_tokens}`（注意：对含非零受保护基线的段如 `home`，其动态水位上限约束的是 `compaction.dynamic_tokens`，行级展示总 `tokens` 的同时在展开子项中分别呈现基线实占与 `dynamic_tokens / effective_max_tokens` 水位比；接近上限 `> 85%` 时数值高亮预警）；
     - 若 `budget.effective_max_tokens === null`（如 `identity`、`inputs`、`memory`）：展示 `{tokens} tokens` 及占参考窗口百分比。
   - **可展开基线/动态子项（精确判定条件）**：
     后端对所有 `global_reclaim === true` 的段（`session`、`home`、`trace`）均返回非 `null` 的 `baseline_tokens` 与 `dynamic_tokens`，其中 `session` 与 `trace` 的 `baseline_tokens` 为 `0`。前端仅当 **`compaction.baseline_tokens !== null && compaction.baseline_tokens > 0`**（或 `segment.id === "home"`）时提供展开行，清晰展示：
     - `Protected Baseline (Defaults + Skill Catalog)`：`{baseline_tokens} tokens`（受保护，不参与逐出）；
     - `Dynamic Loaded Tops`：`{dynamic_tokens} / {effective_max_tokens} tokens`（超限时按 `target_ratio` LRU 逐出）。
   - **一键配置跳转**：读取 `segment.budget.config_path`，非 `null` 时经 `pageForPath(config_path)` 解析目标 `SettingsPageId` 并调用 `navigateTo(page.id, config_path)`：
     - `context.trace.mode` / `context.plan_max_tokens` → `context` 页对应分组定位；
     - `session.context.mode` → `session` 页；
     - `home.context.mode` → `home` 页；
     - `workspace.max_context_tokens`（含 `workspace` 与 `workspace_archive`）→ `workspace` 页；
     - `jobs.max_context_tokens` → `execution` 页；
     - `capabilities.subagent.max_connections_tokens` → `acp` 页；
     - `config_path === null`（`identity`、`inputs`、`journal`、`memory`）时不渲染跳转按钮。

### 2.3 比例预算 / 固定预算双模式配置控件（`<SegmentBudgetControl />`）

在 `ContextPage`（管理 `context.trace`）、`SessionPage`（管理 `session.context`）、`HomePage`（管理 `home.context`）复用统一的 `<SegmentBudgetControl prefix="..." />` 组合控件：

- 模式切换枚举读取 `{prefix}.mode`（`"pool_share"` | `"fixed"`）；
- 当 `mode === "pool_share"` 时：主滑块/数字框编辑 `{prefix}.pool_share` 与 `{prefix}.target_ratio`，并在折叠高级项或同行并列编辑 `{prefix}.min_tokens`（保底）与 `{prefix}.max_tokens`（大窗口封顶）；
- 当 `mode === "fixed"` 时：主输入框编辑固定的 `{prefix}.max_tokens` 与 `{prefix}.target_ratio`（隐藏当前模式下不生效的 `pool_share` / `min_tokens`，保持界面清爽）；
- 在 `ContextPage` 汇总展示三个弹性段（`context.trace`、`session.context`、`home.context`）在 `pool_share` 模式下的权重分布条（如 `Trace 60% · Session 25% · Home 15%`），当部分段切为 `fixed` 或权重之和不为 `1.0` 时动态显示归一化实际份额提示。

### 2.4 `SessionMap` v2 与 Trace `SessionOrganizeView` 同步

1. **`visualization/src/features/history/disclosure.ts`**：
   - `AnnotationNodeView` 增加 `turnRefs: string[]`（解析 `item.turn_refs` 字符串数组）；
   - `parseAnnotation` 中对 `AnnotationEdgeView` 允许 `body === ""` 及 `sourceRefs` 为空数组（同样适用于 `node → node` 边）：无直接证据时不渲染空的“直接证据”区块，也不把两端节点各自的 `source_refs` 冒充为该边的直接证据；显式 `source_refs` 非空时正常渲染证据芯片。
2. **`SessionRefPanel.tsx` / `SessionMapPanel.tsx`**：
   - 渲染 `thread`（及带关联轮次的 `note`）节点卡片时，直接渲染 `turnRefs` 的可点击轮次芯片（点击进入对应 Turn 对话详情），不再依赖已移除的 `covers` 关系边；
   - 渲染 `edge` 关系项时，若 `edge.body === ""` 仅紧凑渲染 `source → [relation] → target` 单行拓扑胶囊，消除冗余空白框。
3. **`visualization/src/features/trace/views/resultSession.tsx`**：
   - `SessionOrganizeView` 签名升级为 `({ result, params, nav }: ResultViewProps)`；
   - 除展示 `result.created_refs` 与 `result.changed_refs` 外，若 `params` 中含 `upsert_nodes` / `upsert_edges` / `retract_refs`，以紧凑列表呈现本次新增/修订节点的标题、`kind`、`turn_refs` 芯片以及关系的 `source → relation → target`（可选短 `body`）。

---

## 3. 分阶段实施步骤与验证门禁

| 阶段 | 工作内容 | 验证重点 |
| --- | --- | --- |
| **CF1：类型与解析同步** | 更新 `api/v2/context.ts`、`api/v2/types.ts`、`history/disclosure.ts` 及对应解析单测 | 新字段类型严格匹配 `context-overview.json`；无活动 Turn 或已关闭快照优雅展示 |
| **CF2：窗口分解组件** | 实现 `<ContextWindowBreakdown />` 并接入 `ContextPage`、`OverviewPanel`、`SegmentPanel`、`segments.ts` | 分段进度条、Reserved 预留标示、`80%` 阈值刻度线、`Home` 非零基线/动态展开、非空 `compaction.summary` 徽章及 7 条 `config_path` 跨页跳转全部准确 |
| **CF3：各页预算编辑器与文档** | 实现 `<SegmentBudgetControl />`，更新 `pages.ts`、`ContextPage`、`SessionPage`、`HomePage`、`ExecutionPage`、`AcpPage`、双语词条及 `visualization/docs/design/config-coverage.md` | `context.trace.chunk_tokens` 等新键生效，无残留旧 `*_chars` 死键；草稿修改、`PATCH /v2/config`、`apply` 校验及运行计划预设（Plans）读写正常 |
| **CF4：SessionMap v2 与 Trace 视图** | 更新 `SessionMapPanel.tsx`、`SessionRefPanel.tsx`、`resultSession.tsx` 及测试夹具 | `thread.turn_refs` 跳转正常，空 `edge.body` / 空 `sourceRefs` 无空框，`SessionOrganizeView` 清晰展示节点成员与关系 |
| **CF5：测试夹具迁移与门禁验收** | 迁移 `DataPages.test.tsx`、`BehaviorPages.test.tsx`、`PresetEntry.test.tsx`、`presetsModel.test.ts` 中的旧配置键，补充窗口分解与双模式预算单测 | 通过全部前端单测、类型检查与构建门禁 |

前端验证命令（在 `visualization/` 目录下执行）：

```powershell
pnpm test
pnpm exec tsc --noEmit
pnpm run build
```

---

## 4. 合理性与可行性分析

1. **信息架构与后端所有权高度一致**：各插件仍在各自配置命名空间持有持久预算字段，前端 `ContextPage` 聚合实时 `ContextOverview` 并利用 `budget.config_path` -> `pageForPath` 实现双向直达，既有 `delta-context.png` 式的全局掌控感，又无跨模块配置复制。
2. **与前置后端及 Workspace 前端计划顺畅咬合**：
   - 后端已提供 `workspace.compaction.summary`、`GET /v2/resources/resolve` 归档解析与最新 `preset.json` / `context-overview.json` 真实样例；`<ContextWindowBreakdown />` 对有状态与无状态段的提示遵循同一 `compaction.summary !== ""` 规则；
   - 与 Workspace 前端计划共享 `api/v2/types.ts`、`WorkspacePage.tsx`（共用单一 `workspace.max_context_tokens`）、`i18n/catalog/zh-CN.ts` 及 `visualization/docs/design/config-coverage.md`，按 **Workspace 前端计划 → Context 前端计划** 顺序依次实施并通过门禁即可平滑收敛。
