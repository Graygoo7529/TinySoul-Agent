# Workspace 生成结果披露与全仓有界续接统一后端执行计划

- 日期：2026-12-08；状态：`pending`（已复核并修订，尚未实施）。
- 核查基线：`48a733f8`；与初稿基线 `ed4b87f7` 之间仅增加本计划。
- 范围：后端模型工具、相关 owner、正式资产、测试、设计及 Endpoint 对接文档。不修改 `visualization/`。下文目标是拟实施契约，不是当前能力。
- 依据：[AGENTS.md](../../AGENTS.md)、[引用](../design/references.md)、[Action](../design/action.md)、[检索](../design/action-model-retrieval.md)、[Workspace](../design/workspace.md)、[Context](../design/context.md)、[Session](../design/session.md)、[MCP](../design/capabilities/expand.md)、[ACP](../design/capabilities/subagent.md)、[Execution](../design/execution.md)。

## 1. 模型应该学会什么

**按引用打开，按书签翻页；按 Job 读新增输出。** `inspect` 是各 owner 的确定性读取方式，不是一个万能 Action。`search` 找候选，`inspect` 读已知对象，`collect` 追踪正在增长的输出；翻页不重做写入、执行或联网调用。

| 模型的意图 | 首次调用（示意） | 继续时 | 停止条件 |
| --- | --- | --- | --- |
| 读一个有限选择：文件/片段、引用目录、历史、MCP 定义 | `workspace.inspect(ref="workspace:notes.md#L20-L80")`；`home.inspect(ref=…, view="direct_refs")`；`core.context.inspect(ref=…, query=…)`；`expand.inspect(ref="mcp:docs/read")` | **同一读取 Action，仅传 `continuation`**。首读的 ref、视图、查询、预算与作用域由 owner 保留，不能混传新选择器。 | `next_continuation` 为空即读完**本次选择**，并不表示读完整个资源库。 |
| 翻已计算的检索结果 | 各域 `search(source=…, steps=…)` | 同上，仅传 `continuation`；不重跑搜索、模型筛选或排序。`result_handle` 只用于 `source.kind=result` 再加工候选，不是页码。 | 无后继即结束；来源仍可能不完整。 |
| 追增长流 | `execution.collect(job_id=…)` 或 `subagent.collect(job_id=…)` | 同一 Job 传 `cursor=上一回的 next_cursor`。空读仍可从原位置再读，读取不消费、不启动 Job。 | Job 已终结**且**可读输出已读尽；空页、`truncated=false` 或 cursor 存在都不是终态。 |
| 读另一次操作的产物 | `workspace.compose(...)` 自带首屏；Web/MCP 溢出、Job 日志给出真实 Workspace ref | Compose 有后页时用 **`workspace.inspect(continuation=…)`**，不是再次 Compose。只给出文件引用则用 `workspace.inspect(ref=…)` 开始一次新读取。 | 无更多页面、仅有元数据、未保存原文须分别说明。`see_more_at`/`result_ref` 是资源入口，不是书签。 |

静态指**同一选区、同一阅读顺序、不拼接不同版本**，不等于保存所有旧文件。Search 冻结已有候选；文件可校验所选内容是否仍相同；随读取本身增长的 Trace 导航见 §4。`max_chars` 是整页上限，不是页码或承诺交付的正文字数。Home review token 是审核凭据，不是 continuation 或 cursor。

**模型读到的样子**（语义示意，不固化文案或书签值）：

```text
已写入 workspace:report.md#L42-L68（在“结论”之后插入）。以下是本次写入的首段。
范围：第 42–49 行，第 49 行尚未读完。
……实际正文……
继续读：workspace.inspect(continuation="p_K7d2mQA9")
```

页尾只出现一次书签；末页不打印 `null`、空 JSON 或无用指南。折叠后只说“写入何处、当时返回了哪部分；可按 ref 读当前文件”。不把书签当作持久链接，不把“返回过”说成“模型已经理解/确认”。示例使用业务动作名；验收要检查适配后的实际工具能被模型选中，不新建工具名称表。

## 2. 已核实的问题与证据边界

| 问题 | 当前事实 |
| --- | --- |
| G1 写后黑盒 | [`WorkspaceExecutor._generate`](../../tinysoul/plugins/workspace/actions/operations.py)提交文本后只返回资源元数据及可选片段事实；summary 来自[文件分类、字节数](../../tinysoul/plugins/workspace/storage/reconcile.py)，不是生成摘要。参考输入由 [Workspace resolver](../../tinysoul/plugins/workspace/prompts.py) 解析，仅支持 `workspace:`。 |
| G2 读页噪声及误用 | [InspectPage / DisclosurePage](../../tinysoul/kernel/retrieval/disclosure.py)按同一选择产生机器页和文字；单项同源时标题和 ref 重复。续读需重传选择器；`direct_refs` 漏传 view 会回到 content。底层 [codec](../../tinysoul/infra/continuation.py) 是编码加 SHA-256 校验，不是 HMAC。以 `workspace:notes.md#L2`、长单行、2048 字符预算实测：**令牌 502 字符，正文 1174 字符**。这是一个样本，不是固定开销。 |
| G3 搜索结果不宜直接阅读 | [SearchPage](../../tinysoul/kernel/retrieval/contracts.py)保存候选、片段、覆盖与分数，不提供模型叙事。四条正常折叠路径的 `source/selected` 已落盘，但经 [Session L0](../../tinysoul/plugins/session/views/background.py) 会剩 `{}`；不是原始记录丢失。`expand.search` 另受 G4 阻断。 |
| G4 配置与成功结果冲突 | 正式 Catalog 的 4 个 `expand.*`、6 个 `subagent.*` 继承 `foldable`，当前 executor 成功时不提供 projection。真实 Catalog + `SubagentAction` + [ActionBatchRunner](../../tinysoul/kernel/action/execution/runner.py) 可由 `subagent.agents` 复现 invariant → `runtime.turn_end`。不能靠放宽 runner 修复。 |
| G5 MCP 分页与读目录重复 | [ExpandEngine](../../tinysoul/plugins/capabilities/expand/engine.py)已有唯一工具目录，两个 describe 又用 `_pages` 保存整组条目，16 槽、300 秒过期，使用 `page/next_page`。Search 中已有 `mcp:<server>/<tool>` 身份，可用于精确 Inspect。 |
| G6 大输出与内部字段 | Execution 正式模板每流上限 **4096** 字符，可配置；`run/collect` 的成功正文及内联 Kimi chunks 目前走 standard。Kimi **只在溢出时**写文件。ACP collect 实际为 `job_id/text/next_cursor/truncated/result_ref`，不自带 `state/connection_id`。[Home diff](../../tinysoul/plugins/home/actions/review.py) 带 `paths` 时把含 token/digest 和两侧文字的 review JSON 当模型反馈，审核动作本身却不需要模型回传 token。 |

**Workspace 报错专项。** 当前 [Action 边界](../../tinysoul/plugins/workspace/actions/operations.py)除预算过小外，将多种 continuation 错误投影成同一句 “This continuation no longer matches …”。本地复现：截断令牌 → `invalid_continuation`；换 ref → `continuation_mismatch`；同一行选区外等长替换仍可续，选区外改长度却会 mismatch（[reader](../../tinysoul/plugins/workspace/inspection/reader.py)的整文件 size/summary 也参与当前页指纹）；选区内等长替换同样 mismatch。`reference/traces/done/` 的两份 11-30 导出有 2+1 次缺 `ref` 的 `invalid_action_params`，属于 schema 拒绝，不是已证实的内容变化；12-04-16 导出没有 `workspace.inspect` Action。**不能据此估算现场频率或认定唯一根因。**

## 3. 所有权与投影契约

| 消费者 | 使用的事实与验收点 |
| --- | --- |
| 机器结果、实时观测 | `ActionResult.payload` 保留有界结构化数据；verbose 事件是 **`action.result`**（[Phase3](../../tinysoul/kernel/loop/phases/phase3.py)）。字段变更在 §7 明示，不以“前端能显示 JSON”代替协议说明。 |
| 下一次主循环请求 | `model_text` 由本页实际数据正向生成。先给对象、结果、覆盖，再给正文/条目，只在有用时给下一步；不重复打印 envelope、内部绑定、散列、原始 provider/MCP 协议 JSON。工具约束、代码、用户文件本身是 JSON 时，准确的结构就是内容，不为口语化丢失语义。文案归 `tinysoul/prompts/<owner>`，选择、预算与权限归业务 owner。 |
| Trace 显示与再读 | 成功 foldable 的 `visible_overlay` 进入一次取得真实响应的主循环请求后才解除保护；按压力折叠，不是消费即删除。容量拒绝、Phase3 内部模型或 SDK 读取不解锁。[Trace `#entry`](../../tinysoul/kernel/context/builtin/core.py) 用 canonical 叙事；[活动 `#action` fact](../../tinysoul/kernel/context/engine.py) 可读已结算的实际结果。不为减模型噪声销毁活动事实。 |
| 跨 Turn 与前端交互 | [Session completion](../../tinysoul/plugins/session/completion.py) 用 `canonical_payload` 和真实 `origin_refs`；[活动 interactions](../../tinysoul/plugins/session/views/interaction.py) 也已优先用 canonical。结果回忆与 L0 不放可操作的旧书签、临时句柄或长正文，**续页也要能说明原目标/视图/范围**。实际请求参数仍是事实，不篡改原始调用；模型历史投影省略无用 token，不从显示文本反解析。目录键/外部 URL 不混进 Session 资源反链。 |

`FAILED/TIMEOUT` 不带成功 projection；取消、未执行、结果未知仍为各自执行事实。成功读取一个失败 Job ≠ 该 Job 执行成功。附属预览、观测或呈现不得重放已提交的写入/远端调用。

## 4. W2：在模型边界统一静态续页

**取舍。** 长自描述令牌加原选择器无需宿主状态，却要求模型重构已知参数；隐式“接上一页”遇到交错阅读无法判定是哪一页；保存所有正文又违背 Workspace 事实归属。采用**显式短书签 + 原 owner 的读取与校验**。代价是书签只在本轮、预算内有效；不承诺跨 Turn、重启、无限并发或永久可重放。

1. **作用域和成本。** 在 `kernel/retrieval` 复用分页选择/位置机制，给模型 Action 提供一种短书签契约。按 Turn/profile/读取 Action 隔离，由现有 preparation/`PluginTurnResource.close_turn` 创建或重置、回收；并发调用不共用一个“当前页”。Compose 与 `workspace.inspect` 共享**目标读取动作**的作用域。不得注册在全局、写入 manifest 或让书签授予新的 owner 服务。SDK/HTTP 使用独立 lease 或请求，不能兑用 Turn 书签。
2. **记录什么。** 普通 Inspect 保存原类型化选择器、页预算、绑定和后继位置（底层可复用 codec），**不存文件正文**。Search 复用 [SearchViews](../../tinysoul/kernel/retrieval/engine.py) 现有候选快照和位置，直接采用短键，不再建 token→token→快照的第二张表。只给最终交付的非末页分配后继；分页试算用等长占位，不在二分试算或纯 `render` 中建状态。有效位置重读幂等、后继稳定。用短随机键，在作用域内检测冲突，不用每轮从 1 开始且可能误命中旧请求的裸序号；目标 `continuation` **不超过 16 个 ASCII 字符**，不含路径、query 和摘要。有效读取/位置数及总大小均设硬上限，按读取组回收并释放关联位置；长读到达本组上限须明确报限，不能无限保留或悄悄返回别页。不用墙钟短 TTL。
3. **什么变化才失效。** Workspace 文本绑定活动日、完整逻辑 ref、选区、规范化正文及实际定位；目录绑定有序可见项与有意义的导航线索。将整文件大小、mtime、派生 summary 等**纯展示字段**与片段位置校验分开；同文件其它段变长但选区内容/行位置未变应可续。选区移动、改变或消失不能从旧偏移继续。Home/Memory 固定原有效来源、fragment 和 view；Context 固定原 query 与目标日/来源。Trace 根目录/查询等随 Inspect 自身推进的导航，在有界范围冻结首页选择的条目与线索，再分页，不让一次读取使自己的后页失效；冻结不授权额外读取，容不下则要求缩小范围。普通文件不引入历史版本、CAS 或写前复验。
4. **工具契约。** Workspace、Home、Memory、`core.context`、MCP Inspect 首读用 `ref`（可带 owner 真支持的 `view/query/max_chars`）；续读仅 `{continuation}`。五域 Search 同样互斥；机器 Action 页统一以 `next_continuation` 表示后继，无后继为 `null`。去掉 Search 重复的顶层 `continuation` / `page.continuation`，保留 page 计数、coverage；不双写别名。采用[现有 Search 首读/续读分支](../../tinysoul/kernel/retrieval/policy.py) 的 schema/参数校验方式，测实际 Phase2 tool spec、provider 投影及 normalize，不能只改 TOML 或 Python 参数解析。
5. **页面与恢复。** [DisclosurePage](../../tinysoul/kernel/retrieval/disclosure.py) 同一次选择生成机器页、模型文字和回忆。标题/ref 相同的单项合并一次；子项/章节名不同则保留；长行允许行内续接。按**最终**文字及 JSON 计预算，含工具名、书签、引用说明与 Compose 写入头，不在分页后追加长尾。Search 用 `CandidatePreview.candidate/fragments`、实际位置/依据、真实分数与覆盖；区分本页数、结果数、未扫描或省略候选。仅在支持 `source.kind=result` 时为再加工提供独立结果句柄。回忆保留有解释的前若干命中、不完整性和省略数，按总预算裁剪；Session L0 读取侧也识别原 `source/selected`，不重写旧记录。
6. **失败不猜因。** 首读与书签混传由 schema 拒绝；未知/错域/已淘汰的键若不可区分，统一反馈“此书签在这里不可用，按原引用重新打开”；有绑定且选区已变，才说明“该选择已变化”，给出原目标的新首页调用。预算过小、资源不可读另报原因及可行下一步。保留有限 reason 和安全诊断用于计数，不记录长 token、原文、绝对路径；不隐式返回第一页，不重试写操作。

**纵切准入样例。** 重跑 §2 的 2048 字符样例，用真实选页器测最终两种表示：下一 ModelCall 里的书签和机器 Action 页中的书签相同，只在模型页出现一次，正文覆盖不低于旧样例的 1174 字符；不能先按 502 字符的长令牌切掉正文，再在 Action 外把它替换成短键。对同一书签，预算及会影响切页的展示头沿用首次选择（例如标为读取时的文件大小或直接不显示），不要让无关大小变化造成重放时后继漂移。Trace 的冻结导航与短书签表均计入内存限额；关轮后应可全部释放。不要求为这些内部限额增加用户配置。

## 5. W1：Compose 返回一次写入的首屏

- `_generate` 仍在 Phase3 用已有独立 LLM Task。Workspace owner 用**最终提交的文本及写入记录**形成写入事实与首屏；提取 [WorkspaceReader](../../tinysoul/plugins/workspace/inspection/reader.py) 中从给定文本选择/分页的逻辑，与 Inspect 共用，而非独立 `write_text` 后再 `await inspect` 证明成功。写操作按现有 join/提交语义结算；已提交而附属预览不可用时仍报写入事实和原因，绝不返回可重试的“写失败”。真正的文件/索引提交失败仍走原 owner bridge，不吞掉必要提交错误。
- 区分请求的 `target_ref/fragment/mode/target_range` 与产出的 `written_ref/written_range/generated_chars`。从最终拼接文本中的生成区间换算为规范化行范围；接缝补的分隔符不算模型生成字符，不把相邻旧行计入写入段。例：无尾换行的 `old` 后插入 `"\nnew"`，结果是 `old\nnew`，新正文位于 `#L2`，不是 `#L2-L3`。整文件保留原 ref；片段给精确行 ref，不用原标题冒充 “after” 的新位置。测试 replace/before/after、首尾空行、CRLF、超长单行。
- `trace_mode=foldable`；机器结果保留原写入字段、附有界预览；模型读到写入目标、真实覆盖、正文及具名续读。写入回忆记录首次返回范围和预览状态，不标 `inspected:true`，不保存正文或旧书签。`origin_refs` 取产出与本次**实际解析**的 Workspace 输入。后来变化按 §4 校验，不延长写锁或承诺旧版本。
- **未知扩展名仍可写，不扩大普通 Inspect 的内容分类。** 整文件 Compose 已握有自身生成的文本，可在提交成功后给一个有界的“本次生成摘录”，无需从磁盘解码；明确摘录是否完整、按该 ref 重新 Inspect 只返回元数据，**不发无法兑用的书签**。不能把元数据页的“无后继”当作正文完整。不解禁既有非文本目标的片段编辑，不做全局 UTF-8 嗅探，不因写入者不同赋予同一文件两种持久身份。

## 6. W3：MCP 合并与其余结果家族

### 6.1 MCP：两个 Describe 合成 `expand.inspect`

这是**同一目录的不同层级**，不需要两把工具，也不并入 `core.context.inspect`。首次只传一个 owner 引用，续页照 §4；`expand.search` 用于发现，`expand.call` 才执行。

| 入口 | 实际含义 |
| --- | --- |
| `expand.inspect(ref="mcp:")` | 列已配置、当前情景允许的服务、说明、已知状态与入口；未探测标为未知，不为了显示根目录逐个连接所有服务。 |
| `expand.inspect(ref="mcp:docs")` | 由 Expand 按需发现这个服务，返回工具名、简述、可调用性与精确引用。目录页按完整条目分页。 |
| `expand.inspect(ref="mcp:docs/read")` | 给出该工具的**一个完整、可核对**的定义（含必要输入约束、输出说明）；不是 Search 摘录。准确的 schema 可结构化展示一次；单个定义超过可完整交付的上限时说明原因，不把半个 schema 说成完整。 |
| `expand.search(…)` → `expand.call(ref="mcp:docs/read", arguments=…)` | Search 命中就是同一个精确工具引用；已知工具可直接调用，不强制先 Inspect。`call` 由 owner 解回原始 server/tool 名，仍以当前允许目录及真实 schema 校验。 |

根、服务、工具由同一引用解析器构造/解析，按路径分量可逆转义，测试含斜线、百分号及跨服务同名；不按显示标题推断身份。目录 ref 是运行期入口，不宣告成持久 Session 资源；实际落盘 `workspace:mcp/...` 才建立资源边。放弃“单次任意批量列多个完整 schema”的旧入口，换取可预测的层级与按需阅读；找一组候选用 Search，不保留 `tools/server_ids/page` 别名。

删除旧 Describe Action、Catalog、executor 注册、`_Page/_pages` 和提示；Search、Inspect、Call 共用 `ExpandEngine` 的目录、权限与失效通知，不新建服务目录。续读不逐页启动连接或重跑发现；目录已失效且无法确认同一选择时要求重开，不拿过期定义当作调用许可。Endpoint 目录 GET 仍只读已发现状态，显式 refresh 才触发 I/O。`expand.call` 不重试远端副作用；成功保留 TinySoul 侧的 `structured/content/is_error` 或整体溢出的**顶层 `result_ref`**，内联块与真实落盘引用分别投影。外部 URI 不当 Workspace ref，二进制不承诺可读正文；远端 `isError` 仍是失败。

### 6.2 首次可见内容、折叠事实与增量输出

| Action/场景 | 目标行为 |
| --- | --- |
| 五域 `inspect/search`、Compose、MCP Call | 成功 `foldable`；首屏与折叠文字均从实际选择产生。Search 零命中仍保留来源覆盖；MCP 目录回忆保留目标/层级、数量与短名称，而不是整份 schema。 |
| `execution.run/collect`、`subagent.collect` | 成功 `foldable`。按通道呈现实际新增文本、返回范围、确有的退出/Job 状态及文件 ref；ACP 不臆造连接或状态，状态另查 `core.job.status`。终态但有未读输出仍可 collect；没有新数据不建议忙轮询。非零退出的 `run` 不套成功 projection，局部失败提供可诊断摘录、退出码及日志入口。`execution.start` 只需启动/Job/日志入口，不把顺手采到的整段输出当启动回执；`execution.stdin` 是控制，不分页。 |
| 增长流的模型接口 | 两个 collect 均用 `job_id` + 可选 `cursor`，返回 `next_cursor`。用简短的**通道位置对象**（`{"stdout":128,"stderr":0}` 或 `{"text":96}`）；原样复制，不算字节、不拼长令牌、不建流快照。位置为规范化文本的字符计数，由现有 Job backend 判定合法范围，Job 身份及所属 Turn 由 `job_id` 校验；数值位置不是凭据。移除模型 Action 的分散顶层 `stdout_cursor/stderr_cursor` 和 ACP 的第二种位置形状；丢了一个通道/传负数不能悄悄从零读。相同位置非消费、已有前缀不跳字；流增长后同位置可多读到新数据。 |
| ACP 枚举与控制 | 修正 domain 默认 `standard`。connect/delegate/respond/disconnect 返回短事实；`subagent.agents` 是配置目录而非 Job 流，按条目有界展示目标，显式 `foldable`，超一页用静态书签，不把所有目标说明当控制回执。 |
| Home Reflection 的 `home.diff` | 保留专属只读 Action（首页列变更或按 paths 比对，与 `home.inspect` 读 effective 文档不是同一问题）；多项/两侧文字复用静态分页与 `foldable`。模型看对象、基线与候选的实际摘录、是否截断、下一步；owner 本来就只提供摘录时不能靠翻页编出剩余原文。审核 token、digest 不进入模型叙事/回忆；`home.review` 的能力、校验与写入流程独立且不改变。 |
| Kimi、抓取/转换、其它有界结果 | `web.search_by_kimi` 成功 `foldable`：不可信外部证据、来源数、实际片段。snippet 为空且 chunk 是唯一证据时，回忆保留一个真实短摘录并标明是 passage。仅有 `see_more_at` 才说已存全文；来源 URL 不是本地副本。不另建 Web 检索翻页。Fetch、发现/转换等已经返回文件或局部预览的操作给出实际入口；要看文件就读文件，不重跑原 Action。短状态/控制结果不为形式统一强加 continuation。 |

历史按**总预算**收敛（含长标题、URL、ref、引用列表，而不只限制单块至 600 字符）；保留完整可路由的必要身份，容不下的可选项整项省略并计数，不切断链接。源数据实际截断、返回页还有后继、历史仅留摘录是三个事实；不要为展示把原 `truncated=false` 改成 true。以样例比较实际模型页/折叠消息与 Session 序列化字节数，不承诺固定压缩率。

## 7. SDK、Endpoint 与落地顺序

- **统一模型操作，不把所有传输改成模型工具。** SDK/Endpoint 的无状态资源读取仍可带 `ref/view/query` 和机器 continuation；归档、UI 分页、JSON 传输分片、列表 limit、HTTP Range 及事件 replay 不进入模型书签协议。共用事实、选择逻辑与分页预算，不建第二套资源存储。Job 输出 GET 虽然目前叫 `continuation/next_continuation`，语义是 Job cursor；本计划**保留现行 v2 路由/字段**，在边界映射同一通道位置，并在 [inspection.md](../endpoint/inspection.md) 注明不是静态页末标志。这样不打断在用的 JobPanel；若要修改 public v2，另与前端联动，不静默改名。
- 模型工具/Action 结果是**明确的破坏性调整**：`expand.inspect` 取代两项 Describe、MCP Call 换 ref、Search 只输出 `next_continuation`、collect 换 `next_cursor`。同步有消费者的 Search SDK 对象/序列化示例；更新 [events.md](../endpoint/events.md)、[对接说明](../endpoint/frontend-integration.md) 和真实 payload 样例。通知处理旧 ID 的 [registry](../../visualization/src/features/trace/model/registry.ts)、[活动提示](../../visualization/src/features/chat/live/ActivityGlimpse.tsx) 及读取 `page.continuation` 的 [SearchResultView](../../visualization/src/features/trace/views/SearchResultView.tsx)。不加旧 Action/参数转发，不重写历史或自动覆盖用户 Home；给已有项目替换 Catalog/domain skill、清理旧配置引用和 reload 的清单。前端尚未适配的专用展示不计入后端验收。
- **顺序：W0 契约复现 → W2 统一有限读页与诊断 → W1 写入首屏 → W3 外围治理 → W4 集成。** W0 把 G4 的真实装配复现列作回归；W3 对受影响家族原子更新策略和 executor，不先提交把所有动作降为 standard 的补丁。每个家族的 schema、owner、提示、资产与测试同时变更，不能只替换 TOML。
- **实施修改面**：`kernel/retrieval`（页、视图与书签）、`kernel/context`、`kernel/jobs`、所涉插件 services/actions、Workspace reader/提交事实、Expand 引用与目录、各 profile 装配/释放、Session L0、`prompts/<owner>`、Action Catalog 和相关 domain skill。语义落地时同步 `AGENTS.md`、`docs/design/{workspace,action,action-model-retrieval,references,context,session,execution,agent_home}.md`、`docs/design/capabilities/{expand,subagent,web}.md` 及 Endpoint 文档。读服务授权、Action 总时限、Trace 展示保护和 Session 单次提交不另起机制。

## 8. 验收（均待实施）

- [ ] **W0/装配**：正式 Catalog、有效情景及真实 `ActionBatchRunner` 执行代表性的成功/失败；覆盖每个变更 executor 的成功 projection 契约、控制动作无 projection、失败/超时不带成功投影。用脚本化 provider、本机 MCP/ACP fixture，不依赖远端付费调用。旧 MCP Action/旧参数确实不可选；不可见工具不能通过书签使用。
- [ ] **W2/读法**：同一脚本“读首屏 → 从最终模型消息复制唯一书签 → 仅传 continuation → 到末页”覆盖活跃 Workspace/归档代理、Context query、Home/Memory `direct_refs`、MCP 目录、五域 Search。每类读页覆盖空/单/多项、最小可用预算、超长单行；验证拼接不缺不重、完整项优先、单头及覆盖说明；记录最终 JSON 字符、模型文字字符及同口径估算 token，与旧样例对照。检查真正送给 Phase1/2 的消息（含工具 schema 和页尾），不是只看 DTO；没有长 transport token、重复 envelope 或第二份正文。可照样例调用不等于承诺线上一定不会误用。
- [ ] **W2/状态**：两个交错读取、重复续页、相邻页与作用域收尾；不同 Action/profile/Turn、撤销访问、未知/损坏短键和额度回收不得串页。校验 Workspace 选区外等长/异长变化、同内容改时间、选区内变化、改行位、删除/移动、目录变化、预算不足；Trace 自身追加和无关注释不打断原有有限导航。验证反馈原因及恢复入口；需要时与新的脱敏现场样例核对，不把线上频次作为门禁。
- [ ] **W1**：脚本化生成 + 真实 Workspace 提交/Inspect：整文件、片段三模式、接缝及 CRLF、过长正文可以顺次读；未知扩展名可新写但不暗示任意二进制可读；已写入而预览失败、晚取消和外部共写不造成重写或虚假的未提交反馈。用真实 `written_ref` 重开当前文件；回忆是写入事实而非 Inspect。
- [ ] **W3**：根→服务→工具、Search 命中→Inspect/Call，覆盖断开、局部不可用、目录刷新、过大 schema、同名工具及 `result.json`；Home 审核仍受保护但模型页没有 review token/digest。Job 双流/ACP 单流在空读、多字节、追加、终态有积压及失败时正确。Kimi 内联/溢出、无摘要仅 chunk、失败未落盘；每个“已保存全文”都能沿给出的 ref 回读。按真实 owner 引用建立资源边，不解析模型文字建边。
- [ ] **W4/消费链**：同一结果走 `action.result`、下一主循环、取得响应后压力折叠、`#entry` 和活动 `#action`、活动及已完成 `/interactions`、Session 落盘与 L0，分别断言各自应保留/省略的内容。覆盖未取得响应时不折叠、关闭后回忆不依赖旧书签、搜索不完整不被回忆说成“不存在”。核对正式资源、迁移样例和 SDK/Endpoint 分层契约；不要把前端代码未改说成专用卡片已验收。

```powershell
uv run --locked --extra dev python scripts/test.py tests/kernel/retrieval tests/kernel/context tests/kernel/action tests/kernel/jobs
uv run --locked --extra dev python scripts/test.py tests/plugins/workspace tests/plugins/home tests/plugins/memory tests/plugins/session
uv run --locked --extra dev python scripts/test.py --suite full tests/plugins/execution tests/plugins/capabilities tests/agent/composition tests/gateway/endpoint tests/release
uv run --locked --extra dev python scripts/test.py
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

**可行性判断：建议按上述边界推进。** 有限选择/机器数据/模型叙事、Job 通道位置与真实 Catalog runner 都有实现基础。主要新增成本是短书签的生命周期、实际选区绑定和跨消费端契约切换，不是新建索引或调度器。先用 Workspace、一个带 view 的 Inspect 和一条 Search 纵向验证书签与预算，再推广；若无法通过既有生命周期隔离、实际供应商工具 schema 或最终页预算门禁，停在该门禁，不把恢复责任推回给模型。所有条目、同步文档及完整门禁核对后才标 `done` 归档。
