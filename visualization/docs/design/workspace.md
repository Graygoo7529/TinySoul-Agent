# Workspace 视图

Workspace 页面浏览和操作当日工作区资源。前端不直接访问磁盘，所有资源身份由 v2 Workspace owner 解析，所有写入通过 Endpoint 原子提交。

## 界面布局

页面直接紧贴 `AppShell` 全站顶缘流光分割线，采用「左侧 `272px`（`w-68`）可收展侧栏（`CollapsibleStudioSidebar`）+ 右侧主文档舞台」二分布局（不设跨全宽次级顶栏；跨页切入默认展开，在当前页再次点击最左侧 `NavRail` 工作区图标可连贯收起或展开侧栏）：

- **左侧栏**：顶行（`40px`）左侧为 `[大纲 | 文件 | 回收站]` 三段切换（初始默认激活 `文件`），右侧为纯图标通用微光月历按钮 `CalendarPopover`（始终保持 `28×28px` 图标方钮，切至历史归档只读日仅切换为琥珀色高亮并由悬停提示显示归档日期，弹出黑晶磨砂月历网格支持一键切回活动日）；
  - **`文件` 视图**：次行排布紧凑图标工具栏（活动日下左侧为 `新建文件`、`新建项目`、`新建文件夹`、`上传文件`，右侧为 `检索工作区`；归档只读日自动隐藏写操作与活动区检索入口）；同级目录内将 `*.project.md` 项目文档与 `pinned` 持续固定资源排在临时系统目录（`inputs`、`jobs`、`mcp`、`connections`）之前，并以双态图钉微标区分显式固定（`"explicit"`，活动日且 `can_pin` 时可一键切换）与项目关联/父目录继承派生固定（悬停提示有效 `pin_sources`）；目录树支持指针拖拽跨目录移动与向指定目录拖入外部文件上传，但对 `read_only` 资源与受管 `inputs/` 目录树全链路禁用投放热区、拖拽与默认路径预填；悬停 Markdown 文件行时，若 `body_status !== "not_archived"` 且文档包含一级标题（ATX `#` 或 Setext `===`），在侧栏右缘外经 Portal 浮现首个 `# H1` 微光标题浮签（无正文的归档 `.project.md` 直接复用清单内 `project.title`，不发起正文请求）。
  - **`大纲` 视图（`WorkspaceOutlinePanel`）**：直接消费当前已打开文本资源或编辑草稿的内存投影（无重复请求），经共享 `splitFrontmatter` 校验真实 YAML 键值结构以跳过起始 frontmatter（不误切以 `---` 分割线开头的普通段落）并保留原始 1-based 源文件行号，消除 YAML 分隔线被误解析为 Setext 二级标题的问题，为 Markdown 提取跳过代码块的 `H1–H6` 章节树（`#slug` 归一化与后端 `disclosure.py` 一致，覆盖阅读、TipTap 即时编辑、预览、源码行号跳转及 `#标题` 引用定位），为常见代码与配置文件（`.py / .ts / .rs / .go / .toml / .json`）提取行号符号树，支持滚动章节跟随高亮与一键复制 `workspace:<path>#<fragment>` 引用。
- **右侧文档舞台、项目视图与右下角伴读速记组件**：单行 `40px` 文档抬头与侧栏顶行水平对齐，展示面包屑路径、`ref` 复制按钮、媒体类型与大小、活动日图钉切换钮、活动图片「附入对话」快捷入口、`read_only` 或归档可读文件的「另存至今日工作区」按钮、流光 `编辑` 主操作（编辑态展开 `[编辑 | 预览 | 源码]` 与保存/放弃；`*.project.md` 或含 YAML frontmatter 文档默认进入源码态以直接维护头部，切至富文本编辑时自动剥离并无损拼回 frontmatter）及非只读文件的重命名、下载、移入回收站图标；当 `record.project !== null` 时，阅读态顶部展示 `ProjectLensCard`（项目标题、外部主机工作路径连通状态与 `#root/<key>` 引用复制、直接关联固定资源及 frontmatter 诊断提示），并在标题定位前优先拦截 `#root/<key>` 片段直接高亮对应路径槽而不触发循环分页读取。内容查找统一由右侧 `SearchPanel` 抽屉承担。舞台右下角承载多步伴读组件 `WorkspaceCompanionDock`（`SearchPanel` 打开时自动隐藏）：静置态支持在 `right-2.5 bottom-2` 的 **星环功能球**（SVG 极光阅读进度环，默认）与 `right-0 bottom-0` 零间隙贴合右下交界角的 **静默微晶角签**（纯文字字数/进度，无流光）之间切换，通过共享 `layoutId` 连续形变展开为功能图标胶囊栏 `[实时字数/行数 | 随手对话 | 文档大纲 | 回到顶部 | 形态切换]`；展开流光悬浮输入舱后，浏览活动日项目或图片时提供「引用当前项目」「附上当前图片」微胶囊，在速记框粘贴截图时自动携带已输入草稿与图片流转至主对话 `Composer` 并聚焦，空闲态亦可通过 `.btn-aurora-send` 流光发送键直接向主对话发起新 Turn。

## 读取与历史归档矩阵

`WorkspaceClient.manifest` 提供目录、固定状态与项目元数据（消费 `schema_version` 判定视图契约：v7 活动日由 `can_pin` 与 `read_only` 决定手动固定与编辑权限，`pinned` 表达有效固定结果；兼容 v5/v6 历史只读）；`resource` 提供有界文本页并支持 continuation，`readBlob` 提供二进制响应和 Range 读取。根引用 `workspace:` 打开对应日期的目录树浏览态；归档日引用 `workspace_archive:YYYY-MM-DD[/<path>]` 经 `/v2/resources/resolve` 解析后绑定目标日，只读访问不会回退到今天。

对于 v7 归档日中 `body_status === "not_archived"` 的持续固定项（以及深链直接读取返回的 `409 workspace.content_not_archived`），前端不挂载正文或二进制阅读器，不请求正文、缩略图、Range 或下载，而是呈现原日元数据、有效 `pin_sources` 与项目只读摘要，并提供「查看当前同路径文件」显式切换至活动日（同时在活动日抬头保留瞬态单跳返回原日记录入口）。当历史日工作区超过保留期返回 `410 workspace.archive_expired` 时，渲染到期空态页引导查阅长期保留的当日会话历史或返回今日工作区，`回收站` 仍按自身保留期独立可查。

## 写入与流转

文本、二进制、目录、移动、锚点编辑（`edit` 支持 `replace` / `before` / `after`）、追加（`append`）、固定切换（`pin`）、另存复制（`copy`）、移入回收站（`trash`）和恢复（`restore`）均使用 v2 owner routes。受管对话输入（`inputs/`）与历史已封存文件保持只读，转入当前可编辑工作流统一经 `POST /v2/workspace/copy` 显式另存为活动日普通文件（不覆盖已有文件）。页面只提交用户明确的资源引用和操作参数，不拼接物理路径，也不在客户端维护 digest/CAS 状态机。

编辑器负责展示 Markdown/文本和有限预览；保存成功后直接使用响应中的 committed manifest/record 更新界面，Observation 只触发刷新提示。Workspace 事件不能替代正式读取，也不会改变 Session 或 Turn 的事实。
