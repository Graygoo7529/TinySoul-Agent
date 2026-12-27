# Workspace

Workspace endpoint 使用 `workspace:` ref 和受约束 async WorkspaceService，不提供任意物理文件路径。服务调用自行持有世代/day lease；每次 HTTP 操作重新获取服务。跨日准备导致已取得服务失效时返回 409，客户端重新取得状态后再决定是否重试；不自动重放写入。

- `GET /v2/workspace/manifest`
- `GET /v2/workspace/resource?ref=...`
- `GET /v2/workspace/blob?ref=...`
- `PUT /v2/workspace/resource`：通过 owner 校验 ref、大小和覆盖语义后原子写入 JSON/text 资源
- `PUT /v2/workspace/blob`：通过 owner 写入有界二进制资源，文件内容是唯一事实
- `POST /v2/workspace/directory`：`{ref}`，创建目录
- `POST /v2/workspace/move`：`{source_ref, target_ref}`，移动文件或目录，目标存在时拒绝
- `POST /v2/workspace/copy`：`{source_ref, target_ref}`，按原始字节复制一个完整文件到不存在的活动普通路径，返回 `{record, manifest}`。可从当前 `workspace:` 文件（含受管输入）或已存正文的 `workspace_archive:YYYY-MM-DD/path` 复制。不能递归复制目录，不能使用片段，不传独立 `day`，不继承来源显式 PIN。移动与重命名使用 move，不改变历史记录。
- `POST /v2/workspace/edit`：`{ref, edits: [{old_text, new_text, position?}]}`，`position` 为 `replace`（默认）、`before` 或 `after`，顺序验证 1–64 项唯一匹配后一次提交
- `POST /v2/workspace/append`：`{ref, text}`，追加明确文本
- `GET/POST /v2/workspace/trash`
- `POST /v2/workspace/restore`
- `POST /v2/workspace/pin`：`{"refs":["workspace:notes"],"pinned":true}`，1–32 个已有文件或目录，默认 true。响应 `{records, manifest}`，顺序同去重后的请求。false 仅解除手动固定。根、片段、inputs、jobs、connections 及内部位置不可固定。读取最终状态，不据请求推算。最后来源解除后，下次日切才归档，不补写过去的正文。
- `POST /v2/workspace/inputs`：对话图片准备，原始 `application/octet-stream`，响应 `{ticket: string, day: "YYYY-MM-DD"}`，不接收文件名作为定位信息。PNG/JPEG/GIF/WebP 非空，单图字节上限同时受 Endpoint 和 Workspace 约束，首帧不超过 3200 万像素。格式错误 400，过大 413。暂存成功不返回资源记录或清单，不发文件事件。

将 `ticket` 原样作为 `attachments` 的一项，并用返回的 `day` 设置命令顶层 `attachment_day` [提交对话](runtime.md#结构化-turn)。同一批可混用同日临时凭据和活动文件，按位置提交，不去重。凭据只在来源日可用于新提交，不可传给 blob、resolve、copy 或 pin。草稿用本地预览；过期时保留草稿，确认后重新准备。已受理排队跨日不需重新上传。

`workspace:inputs/` 只保存正式对话输入，可读、下载、复制出去和再次附图，普通写入、移动、删除、恢复、固定都不允许。名称如 `1432-T07-01.png`；客户端不要拼接或解析它，使用正式交互的 `attachment_locators`。同一来源每次提交、每个位置都可产生不同原件。工作资料附图不用重传；只提及文件不产生副本。

例：`POST /v2/workspace/copy`，将昨天的输入取回并重命名：

```json
{"source_ref":"workspace_archive:2026-12-25/inputs/1432-T07-01.png","target_ref":"workspace:design/登录页.png"}
```

目标冲突、只读目标、目录或片段返回 `409 workspace.conflict`；无此归档或记录返回 `404 workspace.not_found`；仅有记录返回 `409 workspace.content_not_archived`。不得改成当前同名来源重试。

按日访问 Workspace 的 manifest、resource、blob（包括 Range）和 Copy 共享过期判定。到期返回 `410 workspace.archive_expired`，即使物理清理尚待重试也不可读。归档工作区缺失返回 404，清单损坏返回 `503 workspace.archive_unavailable`。历史 Trash 独立查询，到期后列表为空，不能根据 Workspace 到期与否推断 Trash 的可用性。Session 与日期入口仍可查阅。

从 Reflection 跳转时，先将 `workspace_archive:<day>[/path]` 交给 `/v2/resources/resolve`，使用返回的 Workspace locator 和目标日。归档根打开 `GET /v2/workspace/manifest?day=...`；文件使用去掉片段的 `workspace:<path>` 请求对应日期的资源或 blob，片段用于导航。不要将归档 scheme 当作活动文件路径，也不要用当前日期补写 locator。

`body_status="not_archived"` 时展示原日信息，跳过正文、内嵌图片、下载及缩略图。若用户主动选择“查看当前同路径文件”，显式打开活动视图并丢弃旧片段和书签；不保证仍存在或仍是原文件。深链直接请求此类文件的 resource（包括 full）或 blob（包括 Range）统一返回 **409 `workspace.content_not_archived`**。没有记录或原件已缺失是 404 `workspace.not_found`；实际存储故障另行报告，不能用今天的文件兜底。

四个 GET 接受可选 `day=YYYY-MM-DD`；省略时读取活动日，归档只读且不回退今天。manifest GET 只读已提交索引，不触发 reconcile。resource 接受 `continuation, max_chars=16384`（1024–65536），返回 ref、locator/day、text、size、media_type、editable、truncated、complete 和 next_continuation。正文变化使续接失效。`full=true` 明确请求完整可编辑文本，超 owner 写入上限则拒绝，不能把分页首屏保存为全文。

blob 流式读取，支持标准单 `Range: bytes=start-end`、`bytes=start-` 或 `bytes=-suffix`。部分响应 206 带 Content-Range，非法/不可满足范围 416；完整响应 200。Content-Length、Content-Type 来自实际打开文件；连接期间持有 day/generation lease。trash 为有界 items 页，接受 continuation/limit。所有写入路由仅操作活动日，不接受 day。

成功 mutation 返回 record 和完整 manifest，并发布 `workspace.changed`。公开请求不携带 digest/revision CAS，也不存在 mirror/apply/discard。取消不会回滚已提交文件；若索引提交失败，错误包含有界的已提交 ref，不能伪称副作用未发生。

edit 优先精确匹配；没有匹配才按完整行忽略末尾空格/tab，仍须唯一。失败返回 409，提示项号、未找到或歧义行号。before 在行首、after 在行尾会补足缺失的分隔换行；行内插入不改分隔。`A\nB\n` 在锚点 `A` 后插入 `X` 得到 `A\nX\nB\n`。根 `workspace:` 只定位到来源日的目录（浏览 manifest），不是文件下载、编辑或删除目标。

正式写入和外部文件监听均由 Workspace owner 更新当前状态，后端自动通知活动 Turn 刷新工作台；前端无需再提交同步命令。`workspace.watch.enabled/debounce_ms` 沿配置接口保存并显式 reload。这里只监听当前 Workspace，观察事件仍是 UI 旁路，不能用 replay 代替 manifest 查询。

文本写入 `{ref, text, overwrite?}` 默认不覆盖，受完整文件 `max_write_chars` 限制；较小的 `max_create_chars` 仅约束模型的 create 字面量。恢复请求为 `{trash_ref}`（精确项）或 `{ref}`（该活动日该原路径最近仍可恢复的一项），恰选一个。目标已存在不覆盖。

## Manifest 与项目

活动索引 v7：`schema_version, day, resources, explicit_pins`。记录含 `ref, relative_path, kind, media_type, suffix, summary, size, mtime_ns, pinned, pin_sources, project`；目录 size 为 0。来源是 `explicit`、`inherited`、`project` 或固定该项的项目引用。Trash 附原显式固定子集。

| 清单视图 | 补充字段与行为 |
| --- | --- |
| v7 活动（含变更响应） | `can_pin` 表示手动操作是否适用，`read_only` 表示普通写操作是否受限；与有效 `pinned` 分开判断 |
| v7 历史文件 | `body_status: "stored" \| "not_archived"` 表示保存日末正文或仅留当时记录。不是实时健康检查 |
| 历史目录 | 使用日末清单导航，目录无 `body_status`；混合目录可同时有上述两种文件 |
| v5/v6 历史 | 均按原有完整归档读，不根据 `pinned` 猜测正文。v5 没有固定字段；仅 v6 保留 `carried_from/skipped_pins`。既有归档不重写 |

v7 项目记录还有 `unresolved_refs: string[]`（未命中的 `linked_refs` 子集）、`omitted_count: number`（去重后超出 64 项上限的数量）。两者不是头部格式错误，不影响其他有效工程根。历史不重新检查关联或主机目录。

例如，同一 `workspace:notes/plan.md` 在下列视图的关键字段可能是（省略其他记录字段）：

| 视图 | 示例 | 客户端 |
| --- | --- | --- |
| v5 历史 | `{"kind":"text"}` | 按原日读正文 |
| v6 历史 | `{"kind":"text","pinned":true}` | 即使固定，仍按原日读正文 |
| v7 历史 | `{"kind":"text","pinned":true,"body_status":"not_archived"}` | 仅显示当日记录，可主动另查现状 |
| v7 活动 | `{"kind":"text","pinned":true,"pin_sources":["explicit"],"can_pin":true,"read_only":false}` | 可查看、修改和取消手动固定 |

同一历史日，工作图可能仅有记录，而曾经发送的图片以独立 `workspace:inputs/…` 引用、`body_status:"stored"` 提供下载。聊天气泡优先用交互的 `attachment_locators`，不根据工作图是否归档隐藏输入。

`*.project.md` 仍是 `.md` 文本。project 非空时含 `title, status, diagnostic, roots[{key,path,exists}], linked_refs`；status 为 `valid` 或 `invalid_frontmatter`。根状态是上次扫描线索，不能据此推断归档工程仍可用。`/v2/resources/resolve` 保留 `#root/<key>`，打开对应日期的项目文档后定位根，不提供主机文件 API。可选 YAML 头只允许以下键，最多 16 个命名绝对根（key 为 1–32 位英数、下划线或连字符），`pins` 列表项支持标准 `workspace:` 引用或相对当前项目文档的普通工作区路径（不含 `#` 片段与 `inputs/ / jobs/ / connections/` 等不可固定位置），`pins` 与正文链接、图片合并最多 64 个直接目标：

```markdown
---
title: Workbench
roots:
  repo: D:/projects/workbench
pins:
  - workspace:captures
---
# Notes
[Plan](workspace:notes/plan.md)
```

参数、目标冲突返回稳定的 Workspace 请求错误；存储损坏或 IO 失败与参数错误分开。客户端看到已提交引用时应重新查询资源状态，不能假定整次操作已回滚。前端字段与路由使用同一契约。

blob 响应通过 `X-TinySoul-Size` 给出实际大小；引用只含 ASCII 字符时同时提供 `X-TinySoul-Ref`。包含其它字符的资源仍以请求中的 `ref` 精确定位。
