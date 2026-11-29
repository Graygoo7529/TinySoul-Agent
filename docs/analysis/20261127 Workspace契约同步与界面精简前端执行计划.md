# Workspace 契约同步与界面精简前端执行计划

- 日期：2026-11-27（2026-11-28 结合后端落地与精修计划修订）
- 状态：`ready`（归档引用解析与 Workspace 协议已交接；前端尚未实施）
- 核对基线：`62e695fb`
- 上游依赖：
  - [Workspace 渐进披露与动作收敛后端执行计划](done/20261127-done-Workspace渐进披露与动作收敛后端执行计划.md)
  - [Context 呈现精修与归档工作区披露对齐后端执行计划](done/20261128-done-Context呈现精修与归档工作区披露对齐后端执行计划.md)
  - [Endpoint Workspace 协议](../endpoint/workspace.md) 与 [Inspection / 资源解析协议](../endpoint/inspection.md)
- 依据：
  - [AGENTS.md](../../AGENTS.md)（前后端协作规约：前端仅在 `visualization/` 目录下修改，通过 Endpoint 与契约文档对接）

---

## 0. 协作边界与上游契约变更总览

以下契约已由后端交付，包括归档引用的宿主解析。前端仅修改 `visualization/`，按 Endpoint 协议与配置 catalog 收敛界面。根 `workspace:` 是带来源日的目录入口，不是可以预览或下载的文件；Memory Reflection 中的 `workspace_archive:YYYY-MM-DD[/<path>]` 先交由 `GET /v2/resources/resolve` 解析，再按返回的 Workspace locator 与目标日打开只读 Workspace 视图。

| 契约维度 | 后端变更内容 | 前端对接动作 |
| --- | --- | --- |
| Manifest & Record（`GET /v2/workspace/manifest` 等） | `schema_version` 升至 `5`；`WorkspaceResourceRecord` 移除 `tags` 与 `description` 字段；目录 `size=0, summary="Directory"` | 更新 `WorkspaceResourceRecord` TS 接口；移除文件树、详情页头、回收站卡片中的标签徽章、描述行及标签编辑弹窗 |
| Endpoint 写入与恢复路由 | 移除 `PUT /v2/workspace/tags`、`POST /v2/workspace/insert`；`POST /v2/workspace/edit` 的单项新增可选 `position?: "replace" \| "before" \| "after"`；`POST /v2/workspace/restore` 支持 `{ trash_ref }` 或 `{ ref }` | `WorkspaceClient` 移除 `setTags`（原本即未使用 `/insert`）；`WorkspaceTextEdit` 类型补充可选 `position`；`restore` 客户端支持 `{ trash_ref } \| { ref }` |
| 根引用 `workspace:` 与归档引用 `workspace_archive:` 跳转 | `workspace.inspect` 支持根 `"workspace:"`；`GET /v2/resources/resolve` 支持 `"workspace:"` 与 `"workspace_archive:YYYY-MM-DD[/<path>][#<fragment>]"` 返回带目标 `day` 的 `workspace` locator | `resources/reference.ts` 识别无片段 `"workspace:"` 及 `"workspace-archive"`；`router.ts` 将 `"workspace-archive"` 固定经 `GET /v2/resources/resolve` 解析并复用 `fromLocator`；`workspace/store.ts` 在 `ref === "workspace:"` 时仅切换对应 `day` 的目录树视图并清空文件选中态，不请求文件正文预览 |
| 配置目录（`/v2/config` & `WorkspacePage`） | 移除 `workspace.max_read_chars` 与 `workspace.analysis.*`；新增 `workspace.max_context_tokens`、`workspace.default_expand_depth`、`workspace.max_inspect_chars`、`workspace.max_create_chars` 及 `workspace.compose.*` | 更新 `Settings -> WorkspacePage.tsx` 分组路径、移除 `pinned/tmp/important` 提示条，同步 `i18n/catalog/zh-CN.ts` 字段译文与 `visualization/docs/design/config-coverage.md` |
| Trace / Live Action 展示与 E2E 桩 | 移除 `workspace.list`、`read`、`insert`、`tag`、`describe`、`analyze`、`trash_list`；`workspace.write` 更名为 `workspace.create`；`inspect` 统一返回 `DisclosurePage`（已完成轮次持久化 `inspected: true` 精简回忆）；`edit` 含 `position`；`compose` 可含 `mode`/`fragment`/`target_range` | 更新 `ACTION_FAMILY` 注册表；清理死分支；升级 `ActivityGlimpse` 与 `InspectView` 直读渲染 `DisclosurePage.items` 及历史 `inspected: true` 覆盖摘要；支持 `workspace.create`、锚点 `edit`、片段 `compose` 及 `workspace_archive:` 引用按钮；迁移 `test/e2e/` 中的 `workspace.read` 至 `workspace.inspect` |

进度检查项：

- [ ] F1：`api/v2` Workspace 类型、`WorkspaceClient` 及 `workspace:` / `workspace_archive:` 引用路由同步
- [ ] F2：Workspace 工作台页面清理 `tags` / `description` UI 与状态
- [ ] F3：Settings 工作区配置页与配置字段 i18n 目录同步
- [ ] F4：Trace 抽屉、实时 `ActivityGlimpse`（含 `DisclosurePage` / 历史 `inspected` 渲染）、E2E 脚本与前端设计文档同步
- [ ] F5：前端单测（Vitest）、类型检查（`tsc`）、构建门禁与 E2E 契约验收

---

## 1. 已核实的前端受影响文件清单

经在 `visualization/` 全量检索核实，受影响文件边界明确集中于以下 5 个子域：

1. **API 客户端、类型层与全局引用路由**：
   - `visualization/src/api/v2/workspace.ts`（第 10–25、66–70 行：`WorkspaceTag`、`WorkspaceResourceRecord.description/tags`、`WorkspaceTextEdit`）
   - `visualization/src/api/v2/types.ts`（重导出检查）
   - `visualization/src/api/v2/clients/workspace.ts`（第 13、38、127–147、182–191 行：`setTags`、`edit`、`restore`）
   - `visualization/src/api/v2/clients/workspace.test.ts`（第 117、129 行 `setTags` 用例）
   - `visualization/src/features/resources/reference.ts`（第 26–35、56–65、98–105 行：允许无 `#fragment` 的根 `"workspace:"` 归类为 `"workspace"`；新增 `"workspace-archive"` 类别匹配 `workspace_archive:<YYYY-MM-DD>` 无片段根或合法子路径）与对应单测
   - `visualization/src/features/resources/router.ts`（第 119–139、244–250、314–320 行：`needsBackendResolve` 对 `"workspace-archive"` 返回 `true`，统一交由 `GET /v2/resources/resolve` 解析后经已有 `fromLocator` 落到 `{ kind: "workspace", ref, day, fragment }`）
   - `visualization/src/features/workspace/store.ts`（第 62–64 行：`openFile` 当 `ref === "workspace:"` 时将选中 `ref` 与 `fragment` 置为 `null`，仅切换 `day` 与 `"files"` 面板）
2. **Workspace 功能页（`features/workspace/`）**：
   - `visualization/src/features/workspace/FilePanel.tsx`（第 29、35、46、49、51、126–129、168–172、189–196、220–222 行：标签徽章、`record.description`、标签按钮与 `TagsModal`）
   - `visualization/src/features/workspace/Sidebar.tsx`（第 55 行 `TAG_TONES` 导入及树节点标签展示；第 513 行 `item.descendants.length` 保持不变）
   - `visualization/src/features/workspace/tree.ts`（第 22–27 行 `TAG_TONES` 及过滤逻辑中是否引用 `tags`/`description`）
   - `visualization/src/features/workspace/modals.tsx`（第 10、73–135 行 `KNOWN_TAGS` 与 `TagsModal`）
   - `visualization/src/features/workspace/mutations.ts`（第 19、32、177–186、300 行 `setTags`）
   - `visualization/src/i18n/messages/{zh-CN,en-US}/workspace.ts`（清理无引用的 `workspace.tags`、`workspace.tagsFailed` 等词条）
3. **Settings 配置页与配置目录词条**：
   - `visualization/src/features/settings/editors/WorkspacePage.tsx`（第 18–68 行：`max_read_chars`、`pinned/tmp/important` 说明框、`workspace.analysis.*` 分组）
   - `visualization/src/i18n/catalog/zh-CN.ts`（第 66–80 行：`workspace.*` 配置项中文标题与说明）
   - `visualization/src/i18n/messages/{zh-CN,en-US}/settings.ts`（移除 `workspaceTagsHint`、`boundsOfTheWorkspaceAnalyzeAction` 等旧词条，补充 `compose` 与上下文披露分组标题）
4. **Trace 与聊天实时动作视图（`features/trace/`、`features/chat/live/`）**：
   - `visualization/src/features/trace/model/registry.ts`（第 90–109 行 `ACTION_FAMILY`）与 `registry.test.ts`
   - `visualization/src/features/trace/model/analysisModel.ts`（仅服务于已删除的 `workspace.describe` 与 `workspace.analyze`，整文件删除）
   - `visualization/src/features/trace/views/resultAnalysis.tsx`（第 25–160 行：保留服务于 `workspace.compose` 与 `workspace.convert_with_*` 的结构，清理 `describe`/`analyze` 专属死分支并展示 `compose` 片段范围）
   - `visualization/src/features/trace/views/resultSearchInspect.tsx`（第 42–220、227–313 行：清理 `workspace.read`、`workspace.list`、`workspace.trash_list`、`params.tags` 死分支；升级 `InspectView` 直读渲染 `DisclosurePage.items` 与历史精简回忆 `result.inspected === true`；为 `WriteView` 补充 `edit` 的 `position: before/after` 锚点插入可读展示）
   - `visualization/src/features/trace/views/resultShared.tsx`（第 66–130 行：清理仅供 `workspace.read` / `workspace.analyze` 使用的 `readRangeLine` / `analysisCoverageLine`；`referenceFields` 识别前缀扩展支持 `workspace_archive:`）
   - `visualization/src/features/chat/live/ActivityGlimpse.tsx`（第 53–58、109–117、142–152 行：适配 `edit.position` 预览，清理 `analysisGist` 死分支，并在 `payload.items` 摘要提取中补充 `?? asString(item?.text) ?? asString(item?.clue)` 支持所有 `*.inspect` 正文/线索预览）及对应单测（`ActivityGlimpse.test.tsx`、`LiveStatus.test.tsx`、`activityBuffer.test.ts`、`facts.test.ts`、`panels.test.tsx`、`AppShell.test.tsx`）
5. **E2E 真实后端桩与前端内部设计文档（`test/e2e/`、`visualization/docs/design/`）**：
   - `visualization/test/e2e/backend_server.py`（第 238 行：脚本化 Phase2 从已删除的 `"workspace.read"` 迁移为 `"workspace.inspect"`）
   - `visualization/test/e2e/chat-flow.pw.ts`（第 82 行：动作详情弹窗标题断言从 `"workspace.read"` 更新为 `"workspace.inspect"`）
   - `visualization/docs/design/action-renderers.md`（第 77–91 行：更新 Workspace 动作渲染矩阵）
   - `visualization/docs/design/config-coverage.md`（第 268–272 行：更新 `workspace.*` 配置字段表）

---

## 2. 详细改进设计

### 2.1 API v2 类型、客户端与引用路由同步（F1）

1. **`visualization/src/api/v2/workspace.ts`**：
   - 删除 `WorkspaceTag` 类型导出（同步清理 `api/v2/types.ts` 重导出）；
   - `WorkspaceResourceRecord` 移除 `description: string` 与 `tags: WorkspaceTag[]`，保留 8 个核心派生字段（`ref`、`relative_path`、`kind`、`media_type`、`suffix`、`summary`、`size`、`mtime_ns`）；
   - 新增 `export type WorkspaceEditPosition = "replace" | "before" | "after";`，`WorkspaceTextEdit` 更新为 `{ old_text: string; new_text: string; position?: WorkspaceEditPosition }`；
   - 更新注释中的 schema 版本说明为 `schema v5`。
2. **`visualization/src/api/v2/clients/workspace.ts`**：
   - 删除 `setTags` 方法；
   - `restore` 参数类型更新为 `body: { trash_ref: string } | { ref: string }`（前端回收站列表已有 `item.ref` 即 `trash_ref`，保持直接传 `{ trash_ref: item.ref }`，类型完整覆盖后端契约）。
3. **根引用 `workspace:` 与归档引用 `workspace_archive:` 跳转闭环（严格对齐 `docs/endpoint/workspace.md`）**：
   - `reference.ts`：
     - `reference === "workspace:"`（严格无 `#fragment`）归类为 `"workspace"`；带 `#fragment` 的 `"workspace:#..."` 仍返回 `"other"`；
     - 新增 `ReferenceKind` 成员 `"workspace-archive"`：匹配无 `#fragment` 的 `workspace_archive:<YYYY-MM-DD>` 或 `workspace_archive:<YYYY-MM-DD>/<valid-workspace-path>[#<fragment>]`；
   - `router.ts`：
     - `needsBackendResolve` 对 `"workspace-archive"` 固定返回 `true`（前端不重复拆解归档日期，统一交由 `GET /v2/resources/resolve` 解析目标日与 `workspace:` 引用，直接复用现有 `fromLocator` 中 `resource.startsWith("workspace:")` 分支得到 `{ kind: "workspace", ref, day, fragment }`）；
   - `workspace/store.ts`：
     - `openFile` 中当 `ref === "workspace:"` 时，执行 `set({ day, ref: null, fragment: null, panel: "files", searchOpen: false })`——切换到对应日期的目录树浏览态，绝不触发 `GET /v2/workspace/resource?ref=workspace:` 或 `/blob` 请求。

### 2.2 Workspace 工作台界面精简（F2）

1. **目录树与过滤（`tree.ts`、`Sidebar.tsx`）**：
   - 删除 `TAG_TONES` 常量及树行上的标签渲染；文件搜索过滤仅匹配路径/名称，清晰直观；
   - 保留回收站列表的 `+{item.descendants.length}` 子项徽章与一键恢复交互。
2. **文件详情面板与弹窗（`FilePanel.tsx`、`modals.tsx`、`mutations.ts`）**：
   - `FilePanel` 头部移除 `record.tags` 徽章组、`record.description` 展示行、工具栏中的“标签”图标按钮及 `"tags"` 弹窗状态；
   - `modals.tsx` 删除 `TagsModal` 与 `KNOWN_TAGS`；
   - `mutations.ts` 删除 `setTags` 回调与返回项；
   - 清理 `i18n/messages/{zh-CN,en-US}/workspace.ts` 中对应的标签文案键。

### 2.3 Settings 工作区配置页同步（F3）

1. **`visualization/src/features/settings/editors/WorkspacePage.tsx`**：
   - 移除原本夹在中间的 `pinned` / `tmp` / `important` 静态说明横幅；
   - 重组为三个语义清晰的 `FieldSection`（数值下限与后端 `WorkspaceSettings` 校验严格一致）：
     - **位置、容量与上下文披露**：
       - `workspace.root`
       - `workspace.max_files`（`min: 1`）
       - `workspace.max_context_tokens`（`min: 128`）
       - `workspace.default_expand_depth`（`min: 1`）
       - `workspace.max_inspect_chars`（`min: 1024`，对齐后端 `WorkspaceSettings` 最小分页预算）
       - `workspace.max_create_chars`（`min: 1`）
       - `workspace.max_write_chars`（`min: 1`）
       - `workspace.max_image_bytes`（`min: 1`）
       - `workspace.ignore_dirs`
     - **文件监听与搜索**：
       - `workspace.watch.enabled`
       - `workspace.watch.debounce_ms`（`min: 0`）
       - `workspace.search.max_query_chars`（`min: 1`）
       - `workspace.search.max_scan_chars`（`min: 1`）
     - **长文生成（Compose）**：
       - `workspace.compose.max_instruction_chars`（`min: 1`）
       - `workspace.compose.max_reference_refs`（`min: 1`）
       - `workspace.compose.max_reference_chars`（`min: 1`）
2. **`visualization/src/i18n/catalog/zh-CN.ts`**：
   - 删除 `workspace.max_read_chars` 与 `workspace.analysis.*` 6 个旧键；
   - 新增 `workspace.max_context_tokens`、`workspace.default_expand_depth`、`workspace.max_inspect_chars`、`workspace.max_create_chars` 及 `workspace.compose.*` 的中文名称与说明（英文标题与说明直接来自后端 `infra/config/catalog/context.toml`）。

### 2.4 Trace 抽屉、实时活动卡片与 E2E 同步（F4）

1. **动作注册表（`features/trace/model/registry.ts`）**：
   - `workspace` 域目标集合为 12 个（Workspace owner 10 个、Resource owner 2 个；可见性与启用状态以有效 catalog 为准）：
     - `"workspace.search": "search"`
     - `"workspace.inspect": "inspect"`
     - `"workspace.compose": "analysis"`
     - `"workspace.convert_with_pypdf": "analysis"`
     - `"workspace.convert_with_markitdown": "analysis"`
     - `"workspace.create": "write"`
     - `"workspace.edit": "write"`
     - `"workspace.append": "write"`
     - `"workspace.mkdir": "write"`
     - `"workspace.move": "write"`
     - `"workspace.delete": "write"`
     - `"workspace.restore": "write"`
   - 移除 `workspace.read`、`workspace.list`、`workspace.trash_list`、`workspace.analyze`、`workspace.describe`、`workspace.write`、`workspace.tag`（未登记 ID 在 `actionFamily()` 中天然回退 `"generic"` `GenericView`，浏览旧历史记录不会异常）。
2. **Trace 视图精简与新语义展示**：
   - **清理死代码**：删除 `analysisModel.ts`，清理 `resultAnalysis.tsx`、`ActivityGlimpse.tsx`、`resultShared.tsx` 中对其的引用；清理 `resultSearchInspect.tsx` 中专门针对 `workspace.read`（顶层 `requested/actual`）、`workspace.list`（顶层 `resources`）、`workspace.trash_list`（`trashItems` 列表）与 `params.tags` 的死分支；
   - **升级 `InspectView` 与 `ActivityGlimpse` 对 `DisclosurePage` 及精简读取回忆的直读展示**：
     - `ActivityGlimpse.tsx` 第 147 行提取 `payload.items` 的 `preview` 时补充 `?? asString(item?.text) ?? asString(item?.clue)`，使 `workspace.inspect`（及 `home/memory/context.inspect`）在实时对话步骤条中直接呈现所读文本首行或目录线索；
     - `InspectView`（`resultSearchInspect.tsx`）不再将 `DisclosurePage.items` 直接丢给折叠的 `<JsonTree />`：当条目含 `text`（如正文页 / 元数据页）时按可读代码块或带 `coverage.start_line` 行号块展示并标明 `coverageDescription` 及是否有 `next_continuation`；当 `view === "children"` 或条目为 `kind === "child"` 子项时渲染可点击 `<ReferenceButton>` 与摘要；当查看已完成轮次的精简读取事实（`result.inspected === true`）时，以 `FactGrid` + `coverage` 条目列表清晰展示所读目标、`item_count`、`has_more` 及各条目的行/字符覆盖范围；
   - **增强 `workspace.edit` 锚点插入预览**：在 `WriteView` 与 `ActivityGlimpse` 渲染 `params.edits` 时，若 `patch.position` 为 `"before"` 或 `"after"`，在 `DiffGlimpse` 上方显示清晰位置标签（如 `insert before anchor` / `insert after anchor`），避免把锚点插入误展示为“把 `old_text` 删除替换成 `new_text`”；
   - **增强 `workspace.compose` 片段生成展示**：在 `AnalysisView`（处理 `compose` 与 `convert`）中，若 `result` 含有 `mode` / `fragment` / `target_range` / `generated_chars`，在执行结果 `FactGrid` 中清晰展示定位片段、插入/替换模式、目标行区间及生成字数；
   - **适配 `workspace.restore` 与归档引用按钮**：`WriteView` 已读取 `targetRef = asString(params.target_ref) ?? asString(params.ref)` 与 `trashRef = asString(params.trash_ref)`，天然兼容按原路径 `ref` 或 `trash_ref` 恢复；`resultShared.tsx` 的 `referenceFields` 正则补充 `workspace_archive:`，使 Memory Reflection 中 `core.context.inspect` 的归档工作区引用可直接点击打开对应日期的 Workspace 视图；
   - **同步 Playwright E2E 与前端设计文档**：将 `test/e2e/backend_server.py` 与 `test/e2e/chat-flow.pw.ts` 中的 `"workspace.read"` 迁移至 `"workspace.inspect"`，并同步更新 `visualization/docs/design/action-renderers.md` 与 `config-coverage.md`。

---

## 3. 分阶段实施步骤与验证方案

| 阶段 | 工作内容 | 验证重点 |
| --- | --- | --- |
| **F1：API、类型与引用路由收敛** | 修改 `api/v2/workspace.ts`、`clients/workspace.ts`、`resources/reference.ts`、`resources/router.ts`、`workspace/store.ts` 及单测 | 客户端 payload 断言通过；点击 `"workspace:"` 进入目录浏览态不发资源正文请求；`"workspace_archive:YYYY-MM-DD/..."` 经 `/v2/resources/resolve` 打开对应归档日工作区 |
| **F2：Workspace 与 Settings 页面更新** | 修改 `FilePanel.tsx`、`Sidebar.tsx`、`tree.ts`、`modals.tsx`、`mutations.ts`、`WorkspacePage.tsx` 及 i18n 词条文件 | 文件浏览、编辑、追加、查找替换、上传下载、移入回收站与恢复流程完整；配置页字段路径与后端 catalog 一一对应，双语词条无孤立缺漏 |
| **F3：Trace 与聊天卡片更新** | 更新 `registry.ts`、`resultAnalysis.tsx`、`resultSearchInspect.tsx`、`resultShared.tsx`、`ActivityGlimpse.tsx` 及 `visualization/docs/design/` | `workspace.create`、带 `position` 的 `edit`、带 `#fragment` 的 `compose`、实时 `DisclosurePage` 与已完成轮次 `inspected: true` 均可读展示；未登记旧动作平滑落入 `GenericView` |
| **F4：测试迁移与前端门禁** | 迁移单测夹具与 `test/e2e/` 中的旧动作名至 `workspace.inspect`/`create`/`compose`，补充新契约与根/归档引用路由单测 | 通过全部前端单测、类型检查与构建门禁 |

前端本地验证命令（在 `visualization/` 目录下执行）：

```powershell
pnpm test
pnpm exec tsc --noEmit
pnpm run build
```

---

## 4. 合理性与前后端协同可行性分析

1. **职责边界清晰（合理）**：前端修改全部围绕后端 Endpoint、配置 catalog 与观测事件契约收敛展开，减法大于加法（移除 `TagsModal`、`analysisModel.ts` 及多处专属旧渲染分支），同时把统一的 `DisclosurePage` / `inspected` 精简回忆渲染提升为一等可读视图。
2. **根引用与归档引用体验闭环（完备）**：`"workspace:"` 打开目录浏览态，`"workspace_archive:"` 严格遵循 `docs/endpoint/workspace.md` 经 `/v2/resources/resolve` 路由至目标归档日，无前端重复日期解析或 400/422 悬空请求。
3. **单测与真实后端 E2E 同步（可靠）**：一并迁移 `test/e2e/backend_server.py` 与 `chat-flow.pw.ts` 中的 `workspace.read`，保证后续运行 Playwright 全链路验收同样畅通无阻。
