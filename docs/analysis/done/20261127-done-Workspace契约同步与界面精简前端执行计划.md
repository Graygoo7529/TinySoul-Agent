# Workspace 契约同步与界面精简前端执行计划

- 日期：2026-11-27（2026-11-29 完成实施、视觉打磨与门禁验证）
- 状态：`done`
- 核对基线：`bbd0bab5`
- 上游依赖：
  - [Workspace 渐进披露与动作收敛后端执行计划](20261127-done-Workspace渐进披露与动作收敛后端执行计划.md)
  - [Context 呈现精修与归档工作区披露对齐后端执行计划](20261128-done-Context呈现精修与归档工作区披露对齐后端执行计划.md)
  - [Endpoint Workspace 协议](../../endpoint/workspace.md) 与 [Inspection / 资源解析协议](../../endpoint/inspection.md)
- 依据：
  - [AGENTS.md](../../../AGENTS.md)（前后端协作规约：前端仅在 `visualization/` 目录下修改，通过 Endpoint 与契约文档对接）

---

## 0. 协作边界与上游契约变更总览

以下契约已由后端交付，包括归档引用的宿主解析。前端仅修改 `visualization/`，按 Endpoint 协议与配置 catalog 收敛界面并打磨阅读与操作体验。根 `workspace:` 是带来源日的目录入口，不是可预览或下载的文件；Memory Reflection 中的 `workspace_archive:YYYY-MM-DD[/<path>]` 先交由 `GET /v2/resources/resolve` 解析，再按返回的 Workspace locator 与目标日打开只读 Workspace 视图。

| 契约维度 | 后端变更内容 | 前端对接与打磨动作 |
| --- | --- | --- |
| Manifest & Record（`GET /v2/workspace/manifest` 等） | `schema_version` 升至 `5`；`WorkspaceResourceRecord` 移除 `tags` 与 `description` 字段；目录 `size=0, summary="Directory"` | 更新 `WorkspaceResourceRecord` TS 接口；移除文件树、详情页头、回收站卡片中的标签徽章、描述行及标签编辑弹窗；隐藏目录 `0 B` 噪音，侧栏文件夹支持左箭头折叠与点击名称选中查看目录操作面 |
| Endpoint 写入与恢复路由 | 移除 `PUT /v2/workspace/tags`、`POST /v2/workspace/insert`；`POST /v2/workspace/edit` 的单项新增可选 `position?: "replace" \| "before" \| "after"`（`before`/`after` 要求 `new_text` 非空）；`POST /v2/workspace/restore` 支持 `{ trash_ref }` 或 `{ ref }` | `WorkspaceClient` 移除 `setTags`；`WorkspaceTextEdit` 补充 `WorkspaceEditPosition`；`ReplaceModal` 开放 `replace / before / after` 锚点模式以形成真实消费闭环；`restore` 客户端类型支持 `{ trash_ref } \| { ref }` |
| 根引用 `workspace:` 与归档引用 `workspace_archive:` 跳转 | `workspace.inspect` 支持根 `"workspace:"`；`GET /v2/resources/resolve` 支持 `"workspace:"` 与 `"workspace_archive:YYYY-MM-DD[/<path>][#<fragment>]"` 返回带目标 `day` 的 `workspace` locator | `reference.ts` 识别无片段 `"workspace:"` 及 `"workspace-archive"`；`router.ts`（含 `needsBackendResolve`、`describeSource`、`classifyQuoteKind`）、`links.tsx`（归档图片解析）与 `refTypeIcon.ts` 完整闭合 `"workspace-archive"`；`workspace/store.ts` 在 `openFile` 与 `select` 中均将 `"workspace:"` 归一为目录树浏览态（`ref: null`） |
| 配置目录（`/v2/config` & `WorkspacePage`） | 移除 `workspace.max_read_chars` 与 `workspace.analysis.*`；新增 `workspace.max_context_tokens`（`>= 128`）、`workspace.default_expand_depth`（`>= 1`）、`workspace.max_inspect_chars`（`>= 1024`）、`workspace.max_create_chars`（`<= max_write_chars`）及 `workspace.compose.*`；`watch.debounce_ms >= 1` | 更新 `Settings -> WorkspacePage.tsx` 分组路径与精确校验下界（`debounce_ms` `min: 1`、`max_inspect_chars` `min: 1024`、`max_context_tokens` `min: 128`），移除旧标签提示条，同步 `i18n/catalog/zh-CN.ts`、`config-coverage.md` 与 `workspace.md` |
| Trace / Live Action 展示与 E2E 桩 | 移除 `workspace.list`、`read`、`insert`、`tag`、`describe`、`analyze`、`trash_list`；`workspace.write` 更名为 `workspace.create`；`inspect` 统一返回 `DisclosurePage`（完整单页正文位于 `narrative`/`text`，已完成轮次持久化 `inspected: true` 精简回忆）；`edit` 含 `position`；`compose` 可含 `mode`/`fragment`/`target_range` | 更新 `ACTION_FAMILY` 注册表；清理 `analysisModel.ts` 等死代码；升级 `InspectView` 与 `ActivityGlimpse` 统一读取 `text ?? narrative ?? clue` 并呈现带行号覆盖徽章的披露页与紧凑历史回忆卡；`DiffGlimpse` 对 `before/after` 展示锚点上下文条与绿色新增块（避免假删除）；补齐 `compose` 与 `convert_with_*` 实时微预览；`resultShared.tsx` 门控非路由句柄（如 `trash:workspace/...`）；迁移 `test/e2e/` 中的 `workspace.read` 至 `workspace.inspect` |

进度检查项：

- [x] F1：`api/v2` Workspace 类型、`WorkspaceClient` 及 `workspace:` / `workspace_archive:` 全链路引用路由同步
- [x] F2：Workspace 工作台页面清理 `tags` / `description`、目录交互优化、`TextFileView` 源码切换文案修正与 `ReplaceModal` 锚点模式
- [x] F3：Settings 工作区配置页、精确数值边界与配置字段 i18n 目录同步
- [x] F4：Trace 抽屉、实时 `ActivityGlimpse`（含 `DisclosurePage` / 历史 `inspected` / 锚点 `edit` / `compose` & `convert` 预览）、E2E 脚本与前端设计文档同步
- [x] F5：前端单测（Vitest 106 文件 / 915 用例）、类型检查（`tsc --noEmit`）、生产构建门禁（`pnpm run build`）与 Playwright 端到端及全量视觉审查通过

---

## 1. 落地实现与改动文件核对清单

1. **API 客户端、类型层与全局引用路由**：
   - `visualization/src/api/v2/workspace.ts`（删除 `WorkspaceTag`、`description`、`tags`；新增 `WorkspaceEditPosition`；更新 schema v5 说明）
   - `visualization/src/api/v2/clients/workspace.ts` & `workspace.test.ts`（删除 `setTags`；`edit` 支持 `position`；`restore` 支持 `{ trash_ref } | { ref }`）
   - `visualization/src/features/resources/reference.ts` & `reference.test.ts`（无 `#fragment` 的 `"workspace:"` 归类为 `"workspace"`；新增 `"workspace-archive"` 校验合法日历日期与路径）
   - `visualization/src/features/resources/router.ts` & `router.test.tsx`（`needsBackendResolve`、`describeSource`、`classifyQuoteKind` 闭合 `"workspace-archive"`，从归档引用提取源日避免误标活动日）
   - `visualization/src/features/resources/links.tsx` & `refTypeIcon.ts`（`resolveImageSource` 支持 `"workspace-archive"` 经 API-18 解析历史日图片 blob；`refTypeIcon` 为 `"workspace-archive"` 映射工作区文件夹色彩）
   - `visualization/src/features/workspace/store.ts`（`openFile` 与 `select` 在 `ref === "workspace:"` 时均置 `ref: null, fragment: null` 进入目录浏览态）
2. **Workspace 功能页（`features/workspace/`）**：
   - `visualization/src/features/workspace/FilePanel.tsx`（移除标签徽章、`record.description`、标签按钮与 `TagsModal`；目录隐藏 `0 B`）
   - `visualization/src/features/workspace/Sidebar.tsx`（移除 `TAG_TONES` 与树节点标签；显式目录支持箭头折叠 + 点击名称选中目录详情；回收站目录隐藏 `0 B`）
   - `visualization/src/features/workspace/TextFileView.tsx`（修正 Markdown 源码预览切换文案键为 `workspace.editorSource`）
   - `visualization/src/features/workspace/tree.ts`（删除 `TAG_TONES`）
   - `visualization/src/features/workspace/modals.tsx` & `mutations.ts`（删除 `KNOWN_TAGS`、`TagsModal`、`setTags`；`ReplaceModal` 与 `edit` mutation 支持 `position: "replace" | "before" | "after"`）
   - `visualization/src/features/workspace/workspacePage.test.tsx`（同步 schema v5 夹具，移除标签测试并补充显式目录选中与锚点编辑断言）
   - `visualization/src/i18n/messages/{zh-CN,en-US}/workspace.ts`
3. **Settings 配置页与配置目录词条**：
   - `visualization/src/features/settings/editors/WorkspacePage.tsx`
   - `visualization/src/i18n/catalog/zh-CN.ts`
   - `visualization/src/i18n/messages/{zh-CN,en-US}/settings.ts`
4. **Trace 与聊天实时动作视图（`features/trace/`、`features/chat/live/`）**：
   - `visualization/src/features/trace/model/registry.ts` & `registry.test.ts`（收敛至 56 个标准动作）
   - `visualization/src/features/trace/model/analysisModel.ts`（已删除）
   - `visualization/src/features/trace/views/resultAnalysis.tsx`（清理 `describe`/`analyze` 死分支，强化 `workspace.compose` 片段范围与 `convert_with_*` 指标展示）
   - `visualization/src/features/trace/views/resultSearchInspect.tsx`（升级 `InspectView` 读取 `text ?? narrative ?? clue` 并呈现行号覆盖披露页与 `inspected: true` 回忆卡；升级 `WriteView` 锚点 `edit` 预览）
   - `visualization/src/features/trace/views/resultShared.tsx`（清理死辅助函数；去重 `referenceFields`，补充 `workspace_archive:` 并以 `isRoutableReference` 门控 `trash_ref` 等非路由句柄）
   - `visualization/src/features/chat/live/ActivityGlimpse.tsx`、`ChatView.tsx` 及关联单测（`ActivityGlimpse.test.tsx`、`LiveStatus.test.tsx`、`activityBuffer.test.ts`、`facts.test.ts`、`panels.test.tsx`、`AppShell.test.tsx`）
5. **E2E 真实后端桩与前端内部设计文档（`test/e2e/`、`visualization/docs/design/`）**：
   - `visualization/test/e2e/backend_server.py`、`visualization/test/e2e/chat-flow.pw.ts` & `visualization/test/e2e/visual-review.pw.ts`
   - `visualization/docs/design/workspace.md`
   - `visualization/docs/design/action-renderers.md`
   - `visualization/docs/design/config-coverage.md`

---

## 2. 验证记录与证据

在 `visualization/` 目录下逐项执行并通过：

- `pnpm exec tsc --noEmit`：0 错误通过
- `pnpm exec vitest run`：106 个测试文件、915 项单元测试全部通过
- `pnpm run build`：TypeScript 编译与 Vite 生产打包通过
- `pnpm exec playwright test -c test/e2e/backend.config.ts`：真实后端 `chat-flow.pw.ts`（含 `workspace.inspect` 中英双语详情抽屉验证）与 `presentation.pw.ts` 共 3 项用例全部通过
- `pnpm exec playwright test -c test/e2e/visual-review.config.ts`：全量代表页面与弹窗视觉审查截图（含 `10e-settings-workspace-light.png`、`17-workspace-light.png`、`17b-workspace-replace-modal-light.png`）全部通过并逐张人工复核
