# Context 统一预算与 Session 多级压缩前端执行计划

- 日期：2026-11-27（2026-11-29 完成实施、视觉打磨与门禁验证）
- 状态：`done`
- 核对基线：`bbd0bab5`
- 上游依赖：
  - [Context 统一预算与 Session 多级压缩后端执行计划](20261127-done-Context统一预算与Session多级压缩后端执行计划.md)
  - [Context 呈现精修与归档工作区披露对齐后端执行计划](20261128-done-Context呈现精修与归档工作区披露对齐后端执行计划.md)
  - [真实 Overview 样例](../../endpoint/contracts/examples/context-overview.json)、[真实 Preset 样例](../../endpoint/contracts/examples/preset.json) 与 [Inspection / 资源解析协议](../../endpoint/inspection.md)
  - `reference/design/delta-context.png`（视觉与信息层级参考）
- 依据：
  - [AGENTS.md](../../../AGENTS.md)（前端仅修改 `visualization/` 目录，消费 Endpoint 结构化协议与配置目录）

---

## 0. 设计目标与界面体验总览

对齐后端统一的 **Token 预算模型、双水位冰山自压缩、无状态目录树折叠摘要与 `SessionMap` v2**，前端在 `visualization/` 内完成四项核心能力与视觉打磨：

1. **Luminous × Delta 风格 Context 窗口总览卡片与抽屉升级**：在 `Context Drawer -> OverviewPanel` 及有活动 Turn 时的 `Settings -> ContextPage` 中，以统一 `tokens` 标尺呈现**多色分段窗口占用条、斜纹预留开销区（Reserved）、高对比压缩触发刻线（`Compact at 80%`）、`tabular-nums` 等宽遥测读数、柔和压缩胶囊**，并对含非零受保护基线的段（`Home` 的默认顶层 + 技能目录基线 vs 动态加载区）支持树状双层动画展开。
2. **空闲态友好的配置态弹性池蓝图与跨 Owner 双向直达**：针对用户常在无活动 Turn 时调整配置的真实场景，在 `Settings -> ContextPage` 提供实时响应草稿编辑的**弹性池权重蓝图（Configured Pool Blueprint）与全量跨 Owner 预算导航矩阵**（覆盖 `Context / Session / Home / Workspace / Execution(Jobs) / ACP Subagents`，色板与 `ContextWindowBreakdown` 完全一致）；同时从 Context Drawer 点击段配置时自动切换至 `settings` 顶层 Tab、收起抽屉并滚动高亮对应 `data-field-path` 行。
3. **`SessionMap` v2 拓扑阅读体验升级**：适配 `SemanticNode.turn_refs`、移除 `covers` 边及可选短 `edge.body` / 空 `edge.source_refs` 契约；优化 `SessionRefPanel` 与 `HintRow`，呈现清晰的成员 Turn 时间序胶囊流、短引用标识与分组拓扑关系芯片（`Source ──[relation]──▶ Target`）。
4. **Trace 中 `core.session.organize` 结构化变更视图**：解析请求 `params`（`upsert_nodes`、`upsert_edges`、`retract_ids`）与执行结果 `result`（`changed_refs`、`created_refs` 键值映射），直观展示新增/修订话题、成员轮次、拓扑关系与 `local:* → session:*` 引用分配。

进度检查项：

- [x] CF1：API v2 `ContextOverview`（含 `window`、`budget`、`compaction`）类型、契约测试夹具与 `Session` 注释解析同步
- [x] CF2：`<ContextWindowBreakdown />` 窗口可视化组件、`OverviewPanel`（格式化采集时间）、`SegmentPanel`（段色条延续、修复 `memory` 段引用展示与 `memory:current` 读取）及跨模块跳转动作
- [x] CF3：`<SegmentBudgetControl />`（含弹簧滑动模式胶囊与 `fixed` 模式 `max_tokens` 防 422 保障）、配置态弹性池蓝图、各 Owner 设置页（`Context / Session / Home / Execution / Acp`）、`pages.ts`、双语词条（含 `choiceText`）与前端设计文档同步
- [x] CF4：History `SessionMap` v2 拓扑渲染与 Trace `SessionOrganizeView`（`retract_ids` & `created_refs`）同步
- [x] CF5：相关单测与契约夹具迁移、Vitest（106 文件 / 915 用例）、类型检查（`tsc --noEmit`）、生产构建门禁与 Playwright 明暗双主题视觉验收通过

---

## 1. 落地实现与改动文件核对清单

1. **API 类型与契约测试夹具**：
   - `visualization/src/api/v2/context.ts`
   - `visualization/test/fixtures/contracts/context-overview.json` & `preset.json`
   - `visualization/src/api/v2/fixtures.test.ts`
2. **Context 监控抽屉与共享模型（`features/context/`）**：
   - `visualization/src/features/context/ContextWindowBreakdown.tsx` & `ContextWindowBreakdown.test.tsx`（Luminous × Delta 多色分段窗口条、斜纹预留区、触发刻线、悬停联动高亮、`Home` 双层平滑展开及配置定位按钮）
   - `visualization/src/features/context/OverviewPanel.tsx`（格式化 `captured_at` 展示并保留精确 ISO tooltip，承载 `<ContextWindowBreakdown />`）
   - `visualization/src/features/context/segments.ts` & `segments.test.ts`（适配 `tokens`、`budget`、`compaction` 及 `workspace_archive:` 分类）
   - `visualization/src/features/context/SegmentPanel.tsx` & `SegmentPanel.test.tsx` & `contextDrawer.test.tsx`（段色条与预算摘要卡片；`shape === "heap" || segment.loaded_refs.length > 0` 时展示已加载引用）
   - `visualization/src/features/context/OwnerResourcePanel.tsx` & `OwnerResourcePanel.test.tsx`（`memory:current` 路由至 `clients.memory.active({ day })`）
3. **Settings 配置页、组合控件、路由表、单测夹具与设计文档（`features/settings/`、`visualization/docs/design/`）**：
   - `visualization/src/features/settings/pages.ts` & `uiStore.ts`（清理废弃前缀，新增 `openSettingsPath` 跨模块直达定位）
   - `visualization/src/features/settings/editors/SegmentBudgetControl.tsx`（弹簧动画双模式切换、`fixed` 自动补齐 `max_tokens`、`min_tokens <= max_tokens` 提示）
   - `visualization/src/features/settings/editors/ContextPage.tsx`、`SessionPage.tsx`、`HomePage.tsx`、`ExecutionPage.tsx`、`AcpPage.tsx`
   - `visualization/src/i18n/catalog/zh-CN.ts` 与 `visualization/src/i18n/messages/{zh-CN,en-US}/{context,settings,history,trace,runtime}.ts`
   - 设置与预设测试夹具同步：`DataPages.test.tsx`、`BehaviorPages.test.tsx`、`PresetEntry.test.tsx`、`presetsModel.test.ts`
   - 前端设计文档同步：`visualization/docs/design/config-coverage.md`、`visualization/docs/design/settings.md`、`visualization/docs/design/chat.md`
4. **Session 历史地图与 Trace 展示（`features/history/`、`features/trace/`）**：
   - `visualization/src/features/history/disclosure.ts` & `disclosure.test.ts`
   - `visualization/src/features/history/panelShared.tsx`、`SessionRefPanel.tsx` & `SessionMap.test.tsx`
   - `visualization/src/features/trace/views/resultSession.tsx`

---

## 2. 验证记录与证据

在 `visualization/` 目录下逐项执行并通过：

- `pnpm exec tsc --noEmit`：0 错误通过
- `pnpm exec vitest run`：106 个测试文件、915 项单元测试全部通过
- `pnpm run build`：TypeScript 编译与 Vite 生产打包通过
- `pnpm exec playwright test -c test/e2e/backend.config.ts`：真实后端 3 项端到端测试全部通过
- `pnpm exec playwright test -c test/e2e/visual-review.config.ts`：全量明暗主题视觉审查截图（含 `04-context-overview-light.png`、`04b-context-overview-dark.png`、`05-context-segment-light.png`、`09-history-session-map-light.png`、`10b-settings-context-light.png`、`10c-settings-session-light.png`、`10d-settings-home-light.png`）全部通过并逐张人工复核
