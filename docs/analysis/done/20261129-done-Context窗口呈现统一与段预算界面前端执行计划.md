# Context 窗口呈现统一与段预算界面前端执行计划

- 日期：2026-11-29
- 状态：`done`
- 核对基线：`e7a151ff`（后端契约）、`03b0b63e`（执行计划初版）
- 上游依赖：
  - [情景语境布局投影与段预算配置映射后端执行计划](20261129-done-情景语境布局投影与段预算配置映射后端执行计划.md)
  - 前端需求归档：[情景语境布局投影与段预算配置字段](../../../visualization/docs/demand/archived/20261129-done-context-layout-projection.md)
  - [Endpoint 配置协议](../../endpoint/configuration.md)（`GET /v2/config/context`）、[浏览与运行读取](../../endpoint/inspection.md)（Overview `scenario`、`budget.config`）
  - 契约：`docs/endpoint/contracts/schemas/context-layout.json`、`context-overview.json`；样例 `config-context.json`、`context-overview.json`
  - 已完成的前端计划：[Context 统一预算与 Session 多级压缩前端执行计划](20261127-done-Context统一预算与Session多级压缩前端执行计划.md)
- 依据：[AGENTS.md](../../../AGENTS.md)（前端只修改 `visualization/`，通过 Endpoint 协议对接）

---

## 0. 背景、目标与进度

### 0.1 后端交付核对

| 需求 | 交付 | 前端结论 |
| --- | --- | --- |
| A 情景布局 | `GET /v2/config/context?scenario=` 返回 `generation_id`、`scenario`、`window`（含 `config_limit_tokens`、`model_limit_tokens`、`reference_window_tokens`、`trigger_*`、`reserved_overhead_tokens`）和按装配顺序排列的 `segments[].budget`（声明值）；空闲可读；未知情景返回 422，不可用返回 409 | 满足并已接入 |
| B 配置字段映射 | 两侧都用 `budget.config` 替换了 `config_path`；豁免段为 `null`；Workspace 只有 `max_tokens`；Trace/Session/Home 切换模式后仍保留五个路径 | 满足并已完成 `budgetAnchor` 迁移 |
| C Overview 情景 | `ContextOverview.scenario` 为必填 | 满足并已接入 |

### 0.2 目标

1. **一个视图模型，两种来源**：实时视图（Overview 实际占用）与配置视图（布局 + 草稿）都由 `ContextWindowBreakdown` 渲染，视觉语言一致。
2. **比例可读**：窗口条保持真实比例；新增“已用构成”细条，非零段有最小宽度；行内百分比改为占已用内容的比例；有上限的段显示双水位迷你条。
3. **去掉前端复制的后端知识**：删除硬编码的段列表、owner 矩阵、约 12 个默认值和 Home 专属语义；结构、窗口和字段路径一律读布局与 `budget.config`。颜色与本地化名称收敛为前端的段呈现表。
4. **Settings 信息架构收敛**：Context 页合并为一张“语境窗口”卡（实际/配置切换 + 情景切换 + 全局窗口字段）；各 owner 页统一使用 `ContextBudgetSection`。
5. **收尾上轮复核遗留**：SessionOrganize、Recollection、HintRow、会话图与节点详情导航提示本地化、i18n、测试夹具，并补齐视觉验收覆盖。

### 0.3 进度检查项

- [x] C1：契约类型、配置客户端、夹具同步，修复 `config_path` 回归
- [x] C2：段呈现表与 `WindowModel`（live / planned 纯函数）及单测
- [x] C3：`ContextWindowBreakdown` 重构（真实窗口条、构成细条、行内水位条、通用基线拆分、空段折叠）与抽屉/段面板接入
- [x] C4：Settings → Context 语境窗口卡（配置视图、草稿预览、情景切换），删除旧蓝图、rail 与空卡
- [x] C5：Owner 页 `ContextBudgetSection`、派生额度说明、去除默认值副本、字段标签与术语
- [x] C6：复核遗留打磨（Trace/History/i18n/夹具）
- [x] C7：前端设计文档同步，Vitest、`tsc`、build、Playwright（chat-flow + presentation + visual-review 扩展场景）门禁

---

## 1. 落地文件清单

| 子域 | 文件 |
| --- | --- |
| API 与夹具 | `src/api/v2/context.ts`、`src/api/v2/clients/config.ts`、`src/api/v2/clients/config.test.ts`、`test/fixtures/contracts/context-overview.json`、`test/fixtures/contracts/config-context.json`、`src/api/v2/fixtures.test.ts`、`src/app/testing.ts` |
| Context 视图模型 | `src/features/context/model/segmentPresentation.ts`、`src/features/context/model/windowModel.ts`、`src/features/context/model/windowModel.test.ts`、`src/features/context/useContextLayout.ts` |
| Context 组件与样式 | `src/features/context/ContextWindowBreakdown.tsx`、`src/features/context/ContextWindowBreakdown.test.tsx`、`src/features/context/segments.ts`、`src/features/context/segments.test.ts`、`src/features/context/OverviewPanel.tsx`、`src/features/context/SegmentPanel.tsx`、`src/features/context/entries.tsx`、`src/features/context/contextDrawer.test.tsx`、`src/styles/index.css`、`src/components/ui/SegmentedControl.tsx` |
| Settings | `src/features/settings/editors/ContextWindowCard.tsx`、`src/features/settings/editors/ContextBudgetSection.tsx`、`src/features/settings/editors/contextPlan.ts`、`src/features/settings/editors/ContextPage.tsx`、`src/features/settings/editors/SegmentBudgetControl.tsx`、`src/features/settings/editors/SessionPage.tsx`、`src/features/settings/editors/HomePage.tsx`、`src/features/settings/editors/WorkspacePage.tsx`、`src/features/settings/editors/ExecutionPage.tsx`、`src/features/settings/editors/AcpPage.tsx`、`src/features/settings/editors/draftCompositeControls.tsx`、`src/features/settings/SettingsPage.test.tsx`、`src/features/settings/editors/DataPages.test.tsx`、`src/features/settings/behavior/BehaviorPages.test.tsx` |
| Trace / History 打磨 | `src/features/trace/views/resultSession.tsx`、`src/features/trace/views/resultSearchInspect.tsx`、`src/features/trace/panels/panels.test.tsx`、`src/features/history/disclosure.ts`、`src/features/history/disclosure.test.ts`、`src/features/history/panelShared.tsx`、`src/features/history/SessionMapPanel.tsx`、`src/features/history/SessionRefPanel.tsx`、`src/features/history/SessionMap.test.tsx` |
| i18n | `src/i18n/messages/{zh-CN,en-US}/{context,settings,trace,history,common}.ts` |
| 测试与文档 | `test/e2e/presentation.pw.ts`、`test/e2e/visual-review.pw.ts`、`test/e2e/backend_server.py`、`visualization/docs/design/{chat,settings,config-coverage,visual-system}.md`、`visualization/docs/demand/README.md`、`visualization/docs/demand/archived/20261129-done-context-layout-projection.md` |

---

## 2. 详细设计与实施核对

### 2.1 契约类型与客户端（C1）

- `src/api/v2/context.ts` 新增 `SegmentBudgetConfig`、`SegmentBudgetSpecView`、`ContextLayoutWindow`、`ContextLayoutSegment`、`ContextLayout`；`SegmentBudgetView` 迁移到 `config: SegmentBudgetConfig | null`；`ContextOverview` 补充 `scenario: ConfigScenario`。
- `ConfigClient.context(scenario = "user")` 对接 `GET /v2/config/context?scenario=`。
- `budgetAnchor(config)` 统一按 `config?.mode ?? config?.max_tokens ?? null` 提取跳转锚点，豁免段不渲染设置按钮。
- `useContextLayout(scenario)` 按 `(epoch, generationId, scenario)` 缓存并带有 `decodeContextLayout` 动态边界校验；生成代切换或连接重置时失效；409 退化为友好提示且不阻塞字段编辑。

### 2.2 段呈现表（C2）

- `segmentPresentation.ts` 收敛 12 个已知段的本地化名称、颜色令牌与纹理（`workspace_archive` 采用 `--domain-workspace` + 斜纹），未知段按 owner 领域色与槽位色兜底。
- `styles/index.css` 定义明暗两套 `--seg-neutral-1..3`、`--seg-session`（teal）、`--seg-plan`（emerald）、`--seg-connections`（amber）及 `.ctx-track`、`.ctx-lane*`、`.ctx-reserved`、`.ctx-overflow`、`.ctx-tick`、`.ctx-row-glow` 原子样式。

### 2.3 `WindowModel`：统一视图模型（C2）

- `windowModel.ts` 实现纯函数 `liveWindowModel(overview)` 与 `plannedWindowModel(layout, readValue)`：
  - `live`：真实窗口比例、已用构成占比（`tokens / used_message_tokens`）、通用受保护基线拆分（`baseline + dynamic / allocation`）及 `target_tokens` 水位刻线。
  - `planned`：按 `min(草稿窗口上限, layout.model_limit_tokens)` 计算参考窗口，按 `budget.config` 逐字段合并草稿，计算固定段上限合计、弹性池估算、归一化权重、保底/封顶配额与 `overcommit` 超额警示，并附带估算口径、缺失固定上限、模型路由草稿与待应用说明。

### 2.4 `ContextWindowBreakdown` 与抽屉/段面板（C3）

- 顶部真实比例窗口条统一表达“内容 + 斜纹预留到达刻线即压缩”，配置视图中固定上限以描边块（`.ctx-lane-outline`）区分于弹性池实色块，超额越过刻线时叠加警示斜纹。
- 实时视图下新增“已用构成”细条（非零段 `minWidth: 3px`），与分段行悬停双向高亮联动。
- 分段行展示本地化段名、`id · shape`、预算徽章、压缩摘要徽章、双水位迷你条、配额读数及固定顺序操作槽位（`⚙` 在左、`›` 在右）；空段折叠为组尾虚线芯片；移除入场透明度和背景色过渡延迟，保证情景与深浅主题切换干脆无叠影。
- `OverviewPanel` 在 Reflection 情景显示情景徽章；`SegmentPanel` 复用 `liveSegmentRow`、`BudgetMeter` 与 `budgetAnchor`，精简详情网格中的重复预算字段。

### 2.5 Settings → Context 与 Owner 页预算（C4 / C5）

- `ContextPage` 收敛为顶部 `ContextWindowCard`（实际/配置切换 + 用户对话 / Home 整理 / Memory 整理情景切换 + 内嵌全局窗口字段）及下方的 TurnTrace 预算、Plan 预算、固定文本和相关限制链接；删除旧蓝图、rail、空卡与硬编码段常量。
- 新增 `ContextBudgetSection` 与 `FixedBudgetFields`，接入 `SessionPage`、`HomePage`、`WorkspacePage`（置顶统一布局）、`ExecutionPage`、`AcpPage` 及 `ContextPage`（Plan），顶部实时展示基于 User 情景布局与当前草稿的派生额度说明及“Context 总览 →”回链。
- `SegmentBudgetControl` 移除硬编码 `defaultMaxTokens` / `defaultPoolShare` prop，切换模式时从已激活布局的声明值补种，无声明上限时保留空值并提示。

### 2.6 Trace / History 语义与交互打磨（C6）

- `SessionOrganizeView`：节点与关系卡片补充“新建 / 修订”状态徽章及“成员轮次 / 依据”标签，仅在缺少请求参数时回退展示 ref 列表。
- `RecollectionView`：补充“另有 N 项未列出”提示；覆盖范围统一使用 `trace` 命名空间文案；`WriteView` 本地化布尔显示。
- `HintRow` / `disclosure.ts` / `SessionRefPanel.tsx`：日期内引用芯片简化为 `#n` / `node #n` / `edge #n`；完整本地化后端 `DisclosureHint` 的分组标题、关联解释/历史事实/成员轮次及轮次子项标题；修正 `DisclosurePage.render` 将页面 `ref` 写入 `related` 切片后关系边误判为主卡片的问题，统一归入“关系”区并去除与页面级“依据”重复的芯片。

---

## 3. 验证结果（C7）

在 `visualization/` 下执行并通过全部门禁：

1. `pnpm exec tsc --noEmit`：0 错误。
2. `pnpm exec vitest run`：107 个测试文件、934 项测试全部通过（含新增 `windowModel.test.ts`、`ContextWindowBreakdown.test.tsx` 及更新的 `config.test.ts`、`fixtures.test.ts`、`contextDrawer.test.tsx`、`SettingsPage.test.tsx`、`DataPages.test.tsx`、`BehaviorPages.test.tsx`、`SessionMap.test.tsx`、`disclosure.test.ts`、`panels.test.tsx`）。
3. `pnpm run build`：生产构建通过。
4. `pnpm exec playwright test -c test/e2e/backend.config.ts`：3/3 通过（`chat-flow.pw.ts` × 2、`presentation.pw.ts` × 1）。
5. `pnpm exec playwright test -c test/e2e/visual-review.config.ts`：1/1 通过，人工逐张核验生成的明暗主题截图（`04-context-overview-light`、`04b-context-overview-dark`、`05-context-segment-light`、`05b-trace-inspect-disclosure-light`、`07-trace-session-organize-light`、`09-history-session-map-light`、`09b-history-topic-detail-light`、`10b-settings-context-light`、`10b2-settings-context-memory-light`、`10b3-settings-context-dark`、`10c-settings-session-light`、`10d-settings-home-light`、`10e-settings-workspace-light`）。
