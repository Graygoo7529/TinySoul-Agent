# 纯黑通透视觉体系升级、工作区与Markdown斜杠编辑重构及全局快捷键配置执行计划

- **日期**：2026-12-06
- **状态**：`done`
- **范围**：`tinysoul/gateway/presentation.py`、`tinysoul/gateway/endpoint/`、`tinysoul/assets/common/presentation/`、`docs/endpoint/`、`docs/design/`、`visualization/`（含 `visualization/src-tauri/`）

## 1. 目标与已对齐设计决策

结合维护者确认的三项核心决策与架构规约，本轮围绕六个方面执行系统性升级：

1. **全面升级深浅双主题空间层次与纯黑通透（True Black Studio）视觉体系（方案 5A）**：
   - 彻底去除暗色模式原有的藏青灰蓝偏色（`#0d1017` / `#151a23` / `#19202e`）与不透明灰蓝粗线（`#262b34`），提纯为微冷无彩黑曜中性色；
   - 引入显式的「框架侧栏层（`--bg-sidebar`）」建立**侧栏略亮、主区深邃**的清晰极性：
     - **暗色（默认）**：侧栏/顶栏/底栏框架 `--bg-sidebar: #0e1014`、主画布近纯黑 `--bg: #060709`、内凹槽 `--bg-sunken: #030406`、悬浮卡片 `--bg-elev: #13151b`、通透微晶分割线 `rgba(255, 255, 255, 0.076)`；
     - **浅色（温润宣纸）**：微暖亚麻侧栏框架 `--bg-sidebar: #f2f0e7`、温润宣纸主画布 `--bg: #faf9f5`、纯净悬浮白卡 `--bg-elev: #ffffff`、半透暖墨细线 `rgba(28, 27, 24, 0.095)`；
   - 深入统一 **Chat、Workspace、Home、Memory、Runtime、Settings、登录连接页与抽屉弹层** 的背景层次、顶栏高度（`min-h-11`）、左侧目录栏宽度（`272px` / `w-68`）与书页留白。
2. **修复 ACP / MCP 开关错位并统一全站 `<Switch />` 原语**：
   - 新建像素级几何稳定的 `components/ui/Switch.tsx`（`40×22px` 轨道 + `left-[2px] top-[2px] 18×18px` 滑块，不受 `--ui-density` 缩放变形），统一替换 `ObjBoolean`、`DraftBoolean`、`KeyValueMapEditor`、`PreferenceSwitch` 与 `Toggle`；
   - 修正 `collection.tsx` 中 `ObjRow` 右侧容器缺失 `.settings-field-control flex items-center` 的问题，优化 `@container settings-form` 断点与 `AcpPage` / `McpPage` 字段顺序及 `auto_approve` 说明槽位，使桌面卡片内的集合表单保持双栏水平右缘对齐。
3. **记忆页术语统一**：
   - 将 `知识库 → 记忆库`、`检索知识 → 检索记忆`，并同步统一同页关联词条（`全部记忆`、`筛选记忆…`、`还没有持久记忆`、`整理后的持久记忆`、`搜索记忆库` 等，中英双语同步）。
4. **Workspace 交互与布局重构（拖拽上传修复、拖动移动、顶栏对齐、单层文档头合并）**：
   - 在 `visualization/src-tauri/tauri.conf.json` 设置 `"dragDropEnabled": false`，解除 Windows WebView2 对外部文件拖放的原生拦截；升级前端拖放区支持整页空白区拖入与目标文件夹精准高亮（`relatedTarget` 过滤防闪烁）；
   - 基于 `5px` 防误触阈值的 Pointer 拖拽支持工作区内部文件/文件夹跨目录移动（悬停目标目录高亮、拖至根区移回根目录、拦截拖入自身/子目录、支持 `Escape` 取消）；
   - 建立与 Home / Memory 一致的页面顶栏 `<header>`（左侧 `[文件 | 回收站]` + 日期切换，右侧 `[新建文件]` `[新建文件夹]` `[上传文件]` `[检索工作区]`，新建操作自动带入当前选中目录前缀）；
   - 移除无人工使用场景的「追加文本」与「锚点查找替换」按钮及弹窗；将 `FilePanel` 元信息层与 `TextFileView` 工具层**合并为单行 `min-h-10` 紧凑文档头**（左侧可点击路径面包屑 + 一键复制 `workspace:` 引用 + 大小/修改态微标，右侧视图/编辑模式切换与保存/移动/下载/回收站操作）。
5. **代码行号语法高亮与结构化渲染、宽适文档留白与简约 `/` Slash 快捷菜单**：
   - 升级 `highlightCode.ts` 支持跨行标签平衡的逐行语法高亮（`highlightLinesToHtml`），使工作区带行号代码视图完整支持 21 种语言语法着色与 `#L` 行定位高亮；为 `.json`、`.mmd`/`.mermaid`、`.svg` 提供 `[渲染视图 | 源码]` 一键切换；
   - 将 Workspace Markdown 阅读/预览、即时编辑器 `.md-editor` 及 Home / Memory 阅读容器升级为宽适书页留白（`.doc-reading-scroll`：`padding: 28px clamp(36px, 5vw, 60px)`，`max-width: 78ch`）；
   - 接入 `@tiptap/extension-table@3.33.1` 与 `@tiptap/extension-code-block@3.33.1`，升级 `MarkdownEditor` 支持 GFM 表格、带语言选择器的实时语法着色代码块 NodeView 与实时 KaTeX 渲染的 `$$` 数学公式块 NodeView；在空段输入 `/` 唤出简约精炼的四项毛玻璃菜单（**代码块、数学公式块、引用块、表格**，支持 `/关键字` 过滤、`↑/↓`、`Enter/Tab`、`Esc`）。
6. **全链路全局与编辑器快捷键配置（`presentation/configs/shortcuts.toml` + `ShortcutsPage`）**：
   - 在 `gateway/presentation` 扩展受支持的 typed 配置文档 `shortcuts`（`configs/shortcuts.toml`），覆盖全局导航（全屏、语境、历史、设置）、工作区（保存 `Mod+S`、切换编辑 `Mod+E`、重命名 `F2`、工作区检索 `Mod+Shift+F`）与 Markdown 编辑器（一级/二级/三级标题 `Mod+1/2/3`、代码块、数学公式块、引用块）共 14 项真实消费快捷键；
   - 在「界面与外观」分组下新增「快捷键（`ShortcutsPage`）」设置页，支持按键录制、冲突校验、清空、单项重置与全部恢复默认，不触发 Agent 重载。

---

## 2. 里程碑与完成核对

### M1：后端 `gateway/presentation` 扩展 `shortcuts` 配置文档与契约测试（`done`）
- [x] 在 `tinysoul/gateway/presentation.py` 新增 `ShortcutSettings`、`ShortcutSettingsPatch`、`ShortcutsDocument`，校验快捷键格式与非空冲突，支持 `GET/PATCH /v2/presentation/configs/shortcuts`。
- [x] 新增项目初始化模板 `tinysoul/assets/common/presentation/configs/shortcuts.toml`。
- [x] 更新 `tinysoul/gateway/endpoint/engine/presentation.py`、`http/schemas/presentation.py`、`http/schemas/responses.py`、`http/routes/presentation.py` 与 `http/schemas/__init__.py`。
- [x] 新增契约与示例 `docs/endpoint/contracts/schemas/presentation-shortcuts.json`、`docs/endpoint/contracts/examples/presentation-shortcuts.json`、`visualization/test/fixtures/contracts/presentation-shortcuts.json`，同步更新 `docs/endpoint/presentation.md`、`docs/design/presentation.md` 与 `tests/gateway/endpoint/test_contracts.py`。
- [x] 扩充并通过 `tests/gateway/test_presentation.py`、`tests/gateway/endpoint/test_presentation_api.py` 与 `tests/gateway/project/test_initializer.py`。

### M2：方案 5A 纯黑通透（True Black + 略亮侧栏）视觉体系升级、`<Switch />` 修复与记忆页术语统一（`done`）
- [x] 在 `visualization/src/styles/index.css` 重构 `:root` 与 `.dark` 表面 token（新增 `--bg-sidebar` 并在 `@theme inline` 暴露 `--color-bg-sidebar`，提纯 `.dark` 为 `#060709` 主画布 + `#0e1014` 侧栏框架 + `#13151b` 抬升卡 + 半透微晶细线，清理 `luminous`/`etched`/`minimal` 中残留的深蓝渐变硬编码；统一升级 `.doc-reading-scroll` 与 `.md-editor` 宽适横向内边距）。
- [x] 全面对齐各页面背景层次与工作台几何尺度：`NavRail.tsx`、`TopBar.tsx`、`StatusBar.tsx`、`HomePage.tsx`、`HomeDirectory.tsx`、`HomeChanges.tsx`、`HomeContentView.tsx`、`HomeDiffView.tsx`、`MemoryPage.tsx`、`MemoryNav.tsx`、`MemoryDocumentView.tsx`、`ActiveMemoryView.tsx`、`RuntimePage.tsx`、`SettingsPage.tsx`、`SettingsNav.tsx`、`SettingsBottomBar.tsx`、`models/objectEditor.tsx`、`ConnectScreen.tsx`、`InspectorHost.tsx`、`SearchPanel.tsx`、`ReferencesPanel.tsx`。
- [x] 新建 `visualization/src/components/ui/Switch.tsx`，统一替换 `collection.tsx`（含补齐 `ObjRow` 的 `settings-field-control flex items-center` 及桌面双栏宽度适配）、`draftControls.tsx`、`draftCompositeControls.tsx`、`InterfacePage.tsx`、`modelControls.tsx`、`McpPage.tsx` 与 `AcpPage.tsx` 中的开关实现。
- [x] 更新 `visualization/src/i18n/messages/{zh-CN,en-US}/memory.ts`，统一「记忆 / 记忆库 / 检索记忆」术语。

### M3：全局快捷键状态流、`ShortcutsPage` 设置页与全局监听接入（`done`）
- [x] 更新 `visualization/src/api/v2/presentation.ts`、`api/v2/clients/presentation.ts`，新建 `visualization/src/store/shortcutsStore.ts`（含跨平台按键格式化、组合键匹配器 `matchesShortcut`、录制归一化与冲突检测），并在 `presentationController.ts` / `connection.ts` 生命周期中同步加载与保存 `shortcuts`。
- [x] 在 `features/settings/pages.ts`、`navIcons.ts`、`SettingsPage.tsx` 与双语 `i18n` 中注册 `shortcuts` 页面，实现 `features/settings/editors/ShortcutsPage.tsx`。
- [x] 在 `TopBar.tsx` 接入全局快捷键（全屏、语境抽屉、历史抽屉、打开设置）。

### M4：Workspace 交互重构与代码/结构化渲染升级（`done`）
- [x] 更新 `visualization/src-tauri/tauri.conf.json` 设置 `"dragDropEnabled": false`。
- [x] 升级 `highlightCode.ts` 新增跨行标签平衡函数 `splitHighlightedHtmlLines` / `highlightLinesToHtml` 与文件后缀语言映射 `languageForFilename`。
- [x] 重构 `WorkspacePage.tsx`、`Sidebar.tsx`、`FilePanel.tsx`、`TextFileView.tsx`、`modals.tsx` 与 `mutations.ts`：
  - 统一 `min-h-11` 顶栏（`[文件 | 回收站]`、日期胶囊、新建文件/目录自动预填当前目录前缀、上传、检索工作区）；
  - 修复全区域与文件夹级外部拖放上传，新增目录树内部 Pointer 拖拽移动文件/目录；
  - 移除「追加文本」与「锚点查找替换」，合并文件元信息与编辑工具栏为单行 `min-h-10` 抬头（可点击目录面包屑、一键复制 `workspace:` 引用、紧凑操作组），接入 `Mod+S` / `Mod+E` / `F2` / `Mod+Shift+F` 快捷键；
  - `TextFileView` 支持多语言带行号语法高亮，并为 `.json` / `.mmd`（`.mermaid`）/ `.svg` 提供渲染视图与源码视图切换。

### M5：`MarkdownEditor` 简约 `/` Slash 快捷菜单、富块 NodeView 与 `Mod+1/2/3` 标题快捷键（`done`）
- [x] 安装并锁定 `@tiptap/extension-table@3.33.1` 与 `@tiptap/extension-code-block@3.33.1`。
- [x] 新增 `visualization/src/components/markdown/editor/editorBlocks.tsx` 并升级 `MarkdownEditor.tsx`：
  - 支持 GFM 表格、`$$ ... $$` 块级公式解析与序列化（`DollarMath`）、实时 KaTeX 公式预览/编辑卡片与带语言选择器的实时语法着色代码块 NodeView；
  - 实现 `/` Slash 悬浮毛玻璃菜单（代码块、数学公式块、引用块、表格，支持 `/关键字` 筛选与键盘导航）；
  - 接入可配置的 `Mod+1/2/3` 一/二/三级标题切换及代码块/公式块/引用块快捷键。

### M6：文档同步、全量门禁与真实浏览器全页面视觉审查归档（`done`）
- [x] 同步更新 `visualization/docs/design/{visual-system,settings,index}.md`、`docs/design/presentation.md` 与 `docs/endpoint/presentation.md`。
- [x] 新增并通过前端单测（`ShortcutsPage.test.tsx`、`MarkdownEditor.test.tsx`、`workspacePage.test.tsx` 扩充，共 114 个测试文件、982 项用例全部通过）与全量后端门禁（`ty check` 零告警；`scripts/test.py --suite full` 共 1630 passed）。
- [x] 通过 `pnpm build`、Playwright `backend.config.ts`（3/3 passed）与 `visual-review.config.ts`（覆盖 Chat、Home、Memory、Workspace 单行头与 Python 行号语法着色、`/` Slash 菜单、ACP/MCP 双栏右缘对齐开关、快捷键页深浅双主题截图），人工逐张审阅确认后归档本计划至 `docs/analysis/done/`。
