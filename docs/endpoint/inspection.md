# 浏览、定位与运行读取

历史 Session 不设置自动过期。日期页只说明归档日期已登记，不保证每类资料都能打开。Workspace 与 Trash 按[各自保留期](configuration.md#应用日历结转及图片)独立清理，不会移除交互、话题或日期入口。个别历史来源缺失或损坏不影响其他日期。

请求交互和历史交互的 `user.input / user.append / user.reply` 可含 `attachments: string[]` 和 `attachment_locators: {ref,day}[]`。排队带图首条在 `queued_request` 只给 `attachment_count` 和来源 `day`，不提供下载地址。已受理未安装的追加/回复见 `pending_items[].payload.attachments`，属于活动 Turn 日。正式交互按 locator 请求认证 `/v2/workspace/blob?ref=...&day=...`；不回退今日。历史输入叶保留副本引用。

带图的历史交互另有 `attachment_status`：`available` 表示该日工作区仍在，不保证逐文件可读；`expired` 表示已到期；`unavailable` 表示该日工作区缺失或不可用。后两者保留原始引用和图号，显示占位而不请求缩略图。活动输入无需该字段。过期原件直接读取返回 `410 workspace.archive_expired`，手动误删不应提示“已过期”。Session 目录缺失按未知来源处理；已登记的记录损坏可返回 503。

当前 `workspace.inspect` 图片结果沿用披露页 `view=image`，附 `media_type, width, height, size`；折叠回忆仍有 `inspected, coverage, item_count, partial_count, has_more`。`web.download` 结果给出 `target_ref, kind, media_type, width, height, size`，本身不表示模型查看过。`workspace.pin` 返回请求状态与 `records[{ref,pinned,pin_sources}]`。模型请求中的 `type=image` 只有类型、大小和摘要，文本降级请求不带图片。

## Current v2 contract notes

`segments[].root_refs` contains owner navigation identities that can be sent
directly to `/v2/requests/{request_id}/context/inspect`. Descriptor `ref_prefixes`
remain internal routing scopes. Normal roots include `session:map`,
`turn:trace/YYYY-MM-DD/<sequence>`, and `workspace_archive:<day>` when an archive view is
installed.

User Turns can inspect `session:history/YYYY-MM-DD`, dated Turn leaves and
`workspace_archive:<day>[/path]` on demand. This does not preload archived
content or add every date to `root_refs`. Memory Reflection stays bound to
its target day; Home Reflection has no archive view. Text supports
`#L10-L20`, Markdown headings and continuation; directories disclose direct
children. Model inspection of a stored image requests a trailing visual
message; browsing metadata via HTTP does not send pixels to a model.
A missing binding/entry yields
`unknown_ref`; an invalid selection yields `invalid_ref`, not a runtime failure.

For a retained v7 file the archive returns a successful `view: "metadata"`
page with `body_status: "not_archived"` and the target `source_day`. It never
opens today's file. The suggested `workspace:` path is a separate current
lookup, not a historical version. Use the dated [Workspace manifest](workspace.md#manifest-与项目)
before previewing or downloading; an interaction attachment has its own locator.

Trace inspection may return compact branch/leaf refs such as
`turn:trace/YYYY-MM-DD/<sequence>#node/<number>`. Resource resolution preserves that exact
`ref` and the owning Turn binding. Dynamic Memory refs also preserve a
fragment, for example `memory:current#notes`; the returned locator keeps its
day and Turn fields.

The fixed response envelopes and sanitized examples are maintained in
[`contracts/`](contracts/README.md). The page envelope is intentionally
polymorphic: owner content remains in `items` and owner extension fields
rather than being copied into another business model.

所有路径前缀为 `/v2`，须 Bearer 鉴权。页面 GET 不调用模型、修改 Context 或隐式发现远端工具。所有内容来自已有 owner；不提供任意文件、Action 执行或历史 Context 数据库。

## 分页

普通列表参数为 continuation、limit（默认 30，1–100）、max_chars（默认 16384，1024–65536），具体支持项见 OpenAPI。结果为 `items` 与可选 `next_continuation`。单项超预算使用公共 JSON fragment 协议，沿 continuation 顺序拼接同一项的 `content_fragment.text`，按 `encoding=canonical_json` 解码。先消费本页内容，再由 `next_continuation` 判断是否续读；空 `items` 可能仍带正文 fragment，最后一个 fragment 也可能没有续页 token。continuation 绑定实际读取内容，变化返回 409 invalid_continuation/continuation_mismatch/continuation_content_changed/continuation_out_of_range；无效容量为 422 invalid_limit/page_budget_too_small。SearchPage/DisclosurePage 保留各自协议，不再套一层分页。

Context/Session Inspect、Session map、Home content/diff、Memory document/active 使用语义披露页：`ref/title/view/items/next_continuation`，保留 owner metadata。纯文档完整项直接读 `text`，不再同时返回一份同值 `narrative`；结构化事实保留机器字段和可读解释 `narrative`。超长正文返回 `kind=content_slice`、`text`、`ref/title/coverage`，可有 source_kind/role。`coverage.start/end` 是所选正文中从零开始、右端不含的字符范围，`total` 为该项正文长度，`complete` 表示本页完整覆盖该项。文档 `start_line/end_line` 为原文中的一基闭区间，可选 `total_lines` 为**整份文档**的行数，不是片段行数；空文档为零，不给行区间。只由 `next_continuation` 判断是否还有页，读完整段正文后仍可能有引用项。

导航项使用 `kind=child` 和 ref/title/clue，来源为真实名称、Markdown label 或摘录；长导航说明也可返回 source_kind=child 的正文片段。Home/Memory 直接引用在 items 中随正文后分页，或由模型 Inspect 的 direct_refs 视图单独读取；metadata 不再包含重复的 direct_refs 列表。前端将这些项展示为引用入口，不能把它们拼入文档正文。折叠只影响模型 Context；宿主只读查看不标记模型已消费页面，也不改变 Background。

Reply 的 title 在各读取入口中保留核心问题及回答线索；部分正文页还标明当前段落（关联提问、选择、选项说明、comment 或自由回答），完整项不附加分页段落标签。narrative/text 和 coverage 的原有字段语义不变。

历史 Inspect Action 的 result 是精简读取事实，不是旧返回页：`inspected/ref/title/view/query?/item_count/partial_count/coverage/has_more`。item_count/partial_count 统计本次实际返回项及其中的部分项；coverage 仅列预算内保留的条目 ref/title、实际字符或行范围和可选 clue，不能用它的长度代替返回总数。其余条目由原读取入口再次发现；不提供旧正文和旧续页链恢复。活动 Turn 的 Action fact 仍可读取其当前保留的实际结果；读取该事实的 Inspect 自身独立折叠。

Workspace 文档转换 Action 的成功结果另给 `markdown_lines` 和 `markdown_chars`，分别为产出 Markdown 的行数和归一化换行后的字符数，口径与 Inspect 一致。它们不是原始 PDF 页数或文件字节数。

## Turn、Context 与 Session

活动 Overview 的 `scenario` 来自该正式 Turn 此刻已打开的 profile，而不是从请求类型推断。与 `/v2/config/context` 按 `(generation_id, scenario)` 配对后，才可对照声明和实占。`segments[].budget.config` 在两侧相同：豁免段为 `null`，其余只含 owner 真正可编辑的属性及目录路径。Daily 定时触发产出的 Home 和 Memory 有各自的请求和 Turn，分别查询其 Overview。

| GET 路径 | 参数 | 响应来源与内容 |
| --- | --- | --- |
| /days | before?, limit? | items[{day,active}]、next_before；活动日及登记的归档日，包含 Workspace 已过期的日期 |
| /context/session | 无 | 用户会话语境（固定 `scenario=user`）：`available`、`state`（`active \| final \| empty`）、`generation_id`、`day`；`available=true` 时附完整 ContextOverview 字段（含 `turn_id`、`captured_at`、`window`、`segments`、`resolved_references`） |
| /context/session/segments/{segment_id} | continuation?, max_chars? | 用户会话语境当前活动或最新完成轮终态快照下的段渲染消息页（附 `state`）；`empty` 时返回 409 `context.unavailable` |
| /context/session/background | continuation?, max_chars? | 用户会话语境当前活动或最新完成轮终态快照下的已安装 Heap 正文页（附 `state`）；`empty` 时返回 409 `context.unavailable` |
| /requests/{request_id}/interactions | continuation?, limit?, max_chars? | turn_id/generation_id/day/state、items、pending_items；完成后 result |
| /requests/{request_id}/context | 无 | turn_id/generation_id/scenario/day/captured_at、measurement、window、segments、resolved_references |
| /requests/{request_id}/context/segments/{segment_id} | continuation?, max_chars? | turn_id/segment_id、messages[{message_index,message}]；可选 next_continuation/content_fragment |
| /requests/{request_id}/context/background | continuation?, max_chars? | 当前 Turn 已安装 Home/Memory 等 Heap 的正文快照；只读、不读取 owner 当前文件 |
| /requests/{request_id}/context/inspect | ref、query?、continuation? | 既有 DisclosurePage |
| /session/turns | day?、普通分页 | User Turn 摘要：turn_id/ref/day/status/input/output 线索、问题数和 recorded_at（现有 Session 记录的提交时间，UTC ISO） |
| /session/turns/{day}/{sequence} | continuation?、max_chars? | 正式 Session 交互页 |
| /session/turns/{day}/{sequence}/background | continuation?、max_chars? | 该已完成 Turn 提交时保存的 Heap 正文；旧记录无快照时 snapshot_available=false |
| /session/map | day?、continuation? | session:map 的 DisclosurePage |
| /session/inspect | day、ref?、query?、continuation? | 已提交记录/解释的确定性披露 |

Interaction role 为 user.input/append/reply、agent.question/reason/action/output。id/ref 保留事实身份；输入 delivery 区分 installed/visible。pending_items 保留 Inbox sequence/record_id/kind/payload/state=accepted，与 Trace 顺序分开，和 items 共用有界页。queued_request 只是排队文本线索，不冒充 Context 输入。完成后用 Session 正式交互替换活动内容，不重复拼接；必要提交失败时 history_unavailable=true，不从事件伪造历史。

回答的 references 记录正文明确引用的内部链接。Session 的资源出现项保留 target_ref；Workspace locator 带来源日，动态 Memory locator 使用记录时绑定并保留链接片段。unresolved_origin 表示历史绑定缺失，客户端不能自行换成当前资源绑定。

`measurement=estimated_tokens`。`window` 给出参考窗口、触发/目标比例、触发线、独立任务预留、固定基线实占、弹性池和已安装消息估算；预留不是已用，不含所谓最近一次真实调用。各段 `tokens` 是总渲染估算，`budget` 给出模式、有效额度、目标、比例、全局回收资格及 owner 配置入口，豁免段无额度；`compaction` 给出实际折叠说明，Home 的动态分子单列，不与受保护基线混算。见 [真实 Overview 示例](contracts/examples/context-overview.json)。Session 解释地图中的 thread 使用 `turn_refs`，直接来源与成员分开；关系没有独立来源时返回 `source_refs: []`。

Context segment descriptor 包含 id/owner/slot/shape/order/capabilities/root_refs 与 available/loaded/protected_refs；chars/image_bytes 不是精确 token。正文来自已安装段，不读取最新文件替换它；TaskPrompt 只在具体 LLM 调用中显示。GET inspect 不追加 Action 结果、不解除展示保护。按请求读取的 `/requests/{request_id}/context*` 在关段后返回 409 context.unavailable；`/context/session*` 只投射 `user` profile 的活动语境或本代当日最新完成轮的内存终态快照（见 [`session-context-overview.json`](contracts/schemas/session-context-overview.json)），不受后台 Reflection Turn 干扰，跨日切换或新世代激活后清空为 `state=empty`。未找到 Turn/归档日返回 404 turn.resource_not_found；未知 Session/Context ref 为 404 unknown_ref。

段正文的集合字段为 `messages`，不同于资源和 Disclosure 页的 `items`；分页与 JSON fragment 仍复用同一基础协议，不应把段正文交给要求 `items` 的资源页类型。

Workspace 的 `compaction.compressed` / `summary` 描述已安装目录树是否折叠。摘要不为空，不意味着段可被全局回收；读取 Overview 不重新扫描目录。

background 页共用普通 Page envelope，附带 `turn_id/day/source/snapshot_available`，其中 source 为 `installed` 或 `session`。资源项为 `{ref,title,content,owner,source,evictable}`；项的 source 表示加载来源（`default/automatic/phase1`）。content 是实际安装时的正文，包括 owner 自带的内容头；例如动态 Memory 的首行元数据与后续 Markdown。两种读取均不重新打开 Home/Memory 文件，也不执行 Agent 的加载操作。

已完成 User Turn 的 Heap 正文沿既有 completion 段快照保存，读取需给出该 Turn 的 day。`snapshot_available=false` 表示记录没有保存正文，不能用今天的文件补全；已保存但没有资源则为 true 和空 items。长资源仍按 canonical_json fragment 续读。背景快照不表示整份 Context 在 Turn 结束后仍活动，ModelCall 的 TaskPrompt 和调用消息仍从模型详情读取。

## Home、Memory 与定位

| GET 路径 | 参数 | 内容 |
| --- | --- | --- |
| /home/catalog | view=effective或actual、space?、query?、普通分页 | `actual` 枚举全部 actual Home；`effective` 只枚举已物化 runtime/home 内容；目录读取无副作用 |
| /home/content | ref、view?、continuation?、max_chars? | 对应 view 的实际正文与 direct refs 的 DisclosurePage；effective 未物化资源不可读且不会触发 runtime copy |
| /home/changes | 普通分页 | overlay 的创建/修改/删除；只读，不清理 review 状态 |
| /home/diff | ref、continuation?、max_chars? | actual/effective 差异及 baseline_diverged |
| /memory/active | day?、continuation?、max_chars? | 当日或归档活动 Memory.md |
| /memory/catalog | kind?、query?、普通分页 | 五类持久文档、状态、真实 redirect、更新日 updated_on 与持久引用出边 outgoing_refs |
| /memory/document | ref、continuation?、max_chars? | 持久文档正文、direct refs 与解析链 |
| /resources/resolve | ref、origin_ref?、day?、turn_id?、view? | kind、locator、capabilities |

目录 query 只做名称/已有摘要筛选；全文检索用显式 Search。Home 不提供虚构的日期快照，不给 HTTP review token 或接受写权限。Memory active 与 persistent daily 分开，浏览历史日不会把持久知识改成历史版本。

ResourceLocator 只含 单一 ref，附有意义的 day/turn_id/view。相对引用由 origin_ref owner 解释。历史动态 memory:latest/current/target 使用原 Context/Session/Task 记录的绑定，缺失返回 422 resource.unresolved_origin；绝不替换成今天 latest。Workspace 来源 Turn 保留原 day。Search result_handle 和模型短 ID 不是永久资源。网页由客户端直接打开，不经后端代理。

资源解析示例：11 月 28 日的 Turn 打开 `workspace_archive:2026-11-27/notes/report.md#L10`，`GET /v2/resources/resolve` 返回 `kind: "workspace"`、`locator: {ref: "workspace:notes/report.md#L10", day: "2026-11-27"}`、`capabilities: ["read"]`。请求若同时提供 `turn_id` 和 `day`，两者仍须描述同一来源日；返回的 locator 使用归档目标日。无需新路由或新字段。

## 页面 Search

`POST /home/search`、`/memory/search`、`/workspace/search` 直接接受现有 Search schema。范围分别为 effective Home、持久 Memory、活动 Workspace；无 actual Home/归档 Search。示例：

```json
{"source":{"kind":"query","scope":"all","query":"部署约定"},"steps":[{"op":"rerank","criterion":"优先可执行约定","context":"none"}],"page":{"limit":20,"max_chars":8000}}
```

续页请求仅为 `{"continuation":"上一页的 next_continuation"}`；末页为 null。`page` 仅报告窗口计数；`result_handle` 用于 source=result 派生。SDK context 只能 none，不从活动 Turn 偷取 Context。冻结续页不重新调用模型；结果绑定 SDK generation/day 服务，不能混入 Turn 句柄。

错误：422 search.invalid_request/scope_required/operation_failed；409 search.view_expired；503 search.source_unavailable。空 items 是有效结果，模型步骤失败不冒充空集。

## Job、ACP、MCP

`GET /requests/{request_id}/jobs/{job_id}` 返回 Job owner describe。`GET …/output` 首读省略 cursor；后续将响应的 `next_cursor` 对象 JSON 编码为 **`cursor` 查询参数**（例如 URL 编码前 `{"stdout":6,"stderr":7}`，ACP 为 `{"text":96}`），可选 `max_chars`。返回 `items[{channel,text}]`、`next_cursor`、`truncated`、`result_locators`。位置按规范化字符而非字节；空读不消费通知、不代表结束。即使 Job 已终态也可排空其可读输出。通道不符或越界返回 422 `job.invalid_cursor`，无效查询返回 422 `request.invalid`，Job 已回收返回 404 `job.unavailable`。没有旧 `continuation` 别名。

`GET /subagent` 返回 generation_id/day、configured targets 和真实 connections（含空闲跨 Turn 连接）；UI 不创建连接或脱离 Turn 委派。

`GET /expand/servers` 返回已配置服务 enabled/connected/discovered/stale/tool_count/error，支持 continuation/limit。`GET /expand/tools?server_id=…&tool_name=…` 读取同一已发现目录；省略 tool_name 是摘要，指定名称是完整 schema，支持普通分页。GET 不 connect/discover；`POST /expand/servers/{server_id}/refresh` 明确触发 owner 的连接/刷新，返回该服务状态。无通用远端工具执行入口。
