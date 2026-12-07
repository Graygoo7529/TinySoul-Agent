# Workspace 视图

Workspace 页面浏览和操作当日工作区资源。前端不直接访问磁盘，所有资源身份由 v2 Workspace owner 解析，所有写入通过 Endpoint 原子提交。

## 界面布局

页面直接紧贴 `AppShell` 全站顶缘流光分割线，采用「左侧 `272px`（`w-68`）目录侧栏 + 右侧主文档舞台」二分布局（不设跨全宽次级顶栏）：

- **左侧栏**：顶行（`40px`）左侧为 `[文件 | 大纲 | 回收站]` 三段切换，右侧为紧凑日期选择按钮 `DayPickerPopoverButton`（当前活动日仅展示日历图标，切至历史归档只读日时展示琥珀色 `MM-DD` 短签并支持一键切回活动日）；`文件` 视图次行排布紧凑图标工具栏（活动日下左侧为 `新建文件`、`新建文件夹`、`上传文件`，右侧为 `检索工作区`；归档只读日自动隐藏写操作与活动区检索入口）；目录树支持指针拖拽跨目录移动与向指定目录拖入外部文件上传。
- **右侧文档舞台**：单行 `40px` 文档抬头与侧栏顶行水平对齐，展示面包屑路径、`ref` 复制按钮、媒体类型与大小、流光 `编辑` 主操作（编辑态展开 `[编辑 | 预览 | 源码]` 与保存/放弃）及重命名、下载、移入回收站图标；内容查找统一由右侧 `SearchPanel` 抽屉承担。

## 读取

`WorkspaceClient.manifest` 提供目录与资源元数据（Schema v5，含文件与目录记录，无标签或额外人工描述）；`resource` 提供有界文本页并支持 continuation，`readBlob` 提供二进制响应和 Range 读取。根引用 `workspace:` 打开对应日期的目录树浏览态；归档日引用 `workspace_archive:YYYY-MM-DD[/<path>]` 经 `/v2/resources/resolve` 解析后绑定目标日，只读访问不会回退到今天。

## 写入

文本、二进制、目录、移动、锚点编辑（`edit` 支持 `replace` / `before` / `after`）、追加（`append`）、移入回收站（`trash`）和恢复（`restore`）均使用 v2 owner routes。页面只提交用户明确的资源引用和操作参数，不拼接物理路径，也不在客户端维护 digest/CAS 状态机。

编辑器负责展示 Markdown/文本和有限预览；保存成功后直接使用响应中的 committed manifest/record 更新界面，Observation 只触发刷新提示。Workspace 事件不能替代正式读取，也不会改变 Session 或 Turn 的事实。
