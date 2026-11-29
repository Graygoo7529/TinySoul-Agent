# Workspace 视图

Workspace 页面浏览和操作当日工作区资源。前端不直接访问磁盘，所有资源身份由 v2 Workspace owner 解析，所有写入通过 Endpoint 原子提交。

## 读取

`WorkspaceClient.manifest` 提供目录与资源元数据（Schema v5，含文件与目录记录，无标签或额外人工描述）；`resource` 提供有界文本页并支持 continuation，`readBlob` 提供二进制响应和 Range 读取。根引用 `workspace:` 打开对应日期的目录树浏览态；归档日引用 `workspace_archive:YYYY-MM-DD[/<path>]` 经 `/v2/resources/resolve` 解析后绑定目标日，只读访问不会回退到今天。

## 写入

文本、二进制、目录、移动、锚点编辑（`edit` 支持 `replace` / `before` / `after`）、追加（`append`）、移入回收站（`trash`）和恢复（`restore`）均使用 v2 owner routes。页面只提交用户明确的资源引用和操作参数，不拼接物理路径，也不在客户端维护 digest/CAS 状态机。

编辑器负责展示 Markdown/文本和有限预览；保存成功后直接使用响应中的 committed manifest/record 更新界面，Observation 只触发刷新提示。Workspace 事件不能替代正式读取，也不会改变 Session 或 Turn 的事实。
