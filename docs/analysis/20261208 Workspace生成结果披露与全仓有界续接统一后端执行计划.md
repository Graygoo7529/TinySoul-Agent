# Workspace 生成结果披露与全仓有界续接统一后端执行计划

- 日期：2026-12-08
- 状态：`pending`（设计就绪，待维护者确认后实施）
- 代码基线：`ed4b87f7`
- 适用范围：后端（`tinysoul/`、`tests/`、`docs/`）；不修改 `visualization/`

依据：[AGENTS.md](../../AGENTS.md)、[Workspace 设计](../design/workspace.md)、[Action 设计](../design/action.md)、[Action 模型与检索设计](../design/action-model-retrieval.md)、[Context 设计](../design/context.md)、[Session 设计](../design/session.md)、[Execution 设计](../design/execution.md)、[Capabilities 设计](../design/capabilities.md)、[Prompts 设计](../design/prompts.md) 与 [Endpoint 事件/检视协议](../endpoint/events.md)。

---

## 1. 背景诊断与已核实的问题边界

围绕“Phase3 内部调用 LLM 的 Workspace 动作如何向主循环披露结果”以及“全仓有界呈现、续接令牌与 `foldable` 折叠协议是否统一、对模型易读且不污染持久历史”，已对基线 `ed4b87f7` 完成全链路代码核查，确认以下六项真实问题：

| 编号 | 问题切面 | 代码现状与证据位置 | 架构与运行影响 |
| --- | --- | --- | --- |
| **G1** | `workspace.compose` 存在“写后黑盒” | [operations.py](../../tinysoul/plugins/workspace/actions/operations.py) `_compose` 在 Phase3 内部运行独立 `LLMTask` 并落盘后，仅返回 `{ref, summary, kind, media_type, size, mtime_ns}`（片段模式附 `fragment`、`mode`、`target_range`、`generated_chars`），无 `model_text`、亦非 `foldable`（[compose.toml](../../tinysoul/assets/common/configs/action/catalog/workspace/actions/compose.toml) 默认 `standard`）。 | `summary` 仅取文件首行非空前 120 字符；主循环 Agent 看不到子任务实际写出的正文或改写后的片段，下一 Cycle 往往被迫多花一轮调用 `workspace.inspect` 核验。 |
| **G2** | `InspectPage.model_text` 单条目重复头部且续接未具名动作 | [disclosure.py](../../tinysoul/kernel/retrieval/disclosure.py) 先渲染页头 `title (ref)`，对单文件/单文档 `items`（`len == 1` 且 `item.ref == page.ref`）又在 `---` 下重复打印一遍完全相同的 `item.title (item.ref)`；页尾 [prompts/kernel/retrieval.py](../../tinysoul/prompts/kernel/retrieval.py) 仅提示 `pass this same ref with continuation: ...`，未指明具体续接 Action 名。 | 浪费有效窗口并在单页首屏制造视觉噪声；当同一轮混用 `workspace.inspect`、`home.inspect`、`memory.inspect`、`core.context.inspect`（以及接入预览后的 `workspace.compose`）时，模型缺少明确的续接工具名锚点。 |
| **G3** | 五类 `*.search` 缺少可读 `model_text` / `recollection_text`，且在 `Session` L0 历史中退化为空对象 `{}` | `core.context.search`、`workspace.search`、`home.search`、`memory.search`、`expand.search` 均未提供 `ActionResult.model_text` 与 `ActionTraceProjection.model_text`；[rendering.py](../../tinysoul/kernel/action/planning/rendering.py) 直接 `dumps_json(page.to_json())` 喂给模型。此外 [contracts.py](../../tinysoul/kernel/retrieval/contracts.py) `SearchPage.recollection()` 仅返回 `{"source": ..., "selected": [...]}`，而 [session/views/background.py](../../tinysoul/plugins/session/views/background.py) `background_action()` 排除了 `"source"` 且只保留标量字段与 `"items"` 计数。 | 模型在下一轮直接阅读含转义换行与冗余键名的嵌套 JSON；更隐蔽的是，已完成 Turn 进入 `Session` Background L0 时，所有 `*.search` 的 `result` 都被过滤成空字典 `{}`，丢失检索命中摘要。 |
| **G4** | `expand` 与 `subagent` 存在真实运行期 `trace_mode` 契约违规（`ActionInvariantError`） | [expand/domain.toml](../../tinysoul/assets/common/configs/action/catalog/expand/domain.toml) 与 [subagent/domain.toml](../../tinysoul/assets/common/configs/action/catalog/subagent/domain.toml) 均在域级声明 `trace_mode = "foldable"` 且子动作无覆盖；但 [expand/actions.py](../../tinysoul/plugins/capabilities/expand/actions.py) 与 [subagent/actions.py](../../tinysoul/plugins/capabilities/subagent/actions.py) 全部返回 `trace_projection = None`。 | 只要通过真实 TOML Catalog 调用 `expand.*` 或 `subagent.*` 任一成功路径，[runner.py](../../tinysoul/kernel/action/execution/runner.py) `_trace_projection_mismatch` 立即抛出 `ActionInvariantError("Action executor violated the result trace policy")`。现有单测因手写默认 `standard` 的 stub definition 而漏检。 |
| **G5** | `expand.describe_*` 私建有状态 `page` / `next_page` 分页缓存，偏离全仓 `continuation` 协议 | [expand/engine.py](../../tinysoul/plugins/capabilities/expand/engine.py) 维护最多 16 槽位、300 秒过期的内存字典 `self._pages`，Catalog 使用参数 `page` 与返回键 `next_page`，与全仓无状态 HMAC 签名的 [OpaqueContinuationCodec](../../tinysoul/infra/continuation.py)（`continuation` / `next_continuation`）割裂。 | 长思考或多批并发浏览工具目录时易因 16 槽位淘汰或 300 秒 TTL 意外失效，且模型需要记忆两套不同的续页参数命名。 |
| **G6** | `execution.run`、`execution.collect` 与 `web.search_by_kimi` 携带大块正文却保持 `standard`，常驻 Trace 并膨胀 `Session` 持久化 | `execution.run/collect` 单次可含 `12,288 + 12,288` 字符 `stdout`/`stderr`（约 24KB JSON）；`web.search_by_kimi` 在 `pro` 模式下可内联数千至上万字符 `chunks` 网页片段。三者均为 `standard`，无法在 `TurnTraceHeap.fold_overlays()` 阶段优先折叠，且在 Turn 结束时整包写入 `Session` `turns.jsonl`。 | 完整日志与溢出证据其实已落盘于 `workspace:jobs/<id>/...` 或 `workspace:web/search/<id>.md`；保留 `standard` 既挤压当前 Turn 窗口，又永久放大当日 `Session` 记录体积。 |

---

## 2. 总体设计原则与四阶段消费契约

本次重构**不新建第二套披露或分页框架**，而是彻底贯通内核已有的双通道 `ActionResult`（结构化 `payload` + 正向投影 `model_text`）、`TurnTraceHeap` 展示保护折叠（`visible_overlay` → `canonical_message`）与无状态 `OpaqueContinuationCodec`。

### 2.1 核心边界与不变量

1. **正向叙事投影，结构化事实与模型文字各司其职**（遵循 `AGENTS.md` §模型可见固定文案）：
   - `result.payload`：供实时 `ObservationEvent("action.completed")`、SDK 和调用方使用的完整有界机器事实；**不因增加 `model_text` 而删减前端实时卡片依赖的字段**。
   - `result.model_text`：面向**下一 Cycle 主循环模型**（`visible_overlay` 或 `standard` 消息正文）的紧凑可读文本，从类型化事实单向生成，绝不反向解析文本恢复事实。
   - `result.trace_projection`（仅 `foldable` 动作携带）：
     - `origin_refs`：**仅收录真实可路由的 TinySoul 资源引用**（`workspace:`、`home:`、`memory:`、`session:`、`turn:`），供 `TurnTrace` 与 `Session` 建立 `REFERENCES` 事实边与反链索引；`mcp:<server>/<tool>` 等内部目录键留在 `canonical_payload`，**严禁混入 `origin_refs` 污染 Session 资源图**。
     - `canonical_payload`：持久化写入 `SessionActionRecord.result` 并由 `GET /v2/requests/{id}/interactions` 返回给前端历史卡片的精简机器事实。保留目标标识、状态、计数、资源引用与短摘录，剔除多千字节正文与一次性续页令牌，**保证前端现有 Trace 视图组件无需改代码即可完整渲染实时态与历史折叠态**。
     - `projection.model_text`：当 `visible_overlay` 已被至少一次取得真实响应的主循环 Phase1/Phase2 请求消费（`TurnTraceHeap.mark_consumed`），并在后续容量整理（`TurnTraceHeap.fold_overlays`）时折叠后，留在 `TurnTrace`（以及 `core.context.inspect` 读取 Trace action entry 时 `result` 字段）中的精简回忆文字。如实记录已完成的操作、覆盖范围与可重读引用，不伪造未发生的操作类型，也不暗示系统暗中保存了未落盘正文。
2. **展示保护统一复用 `TurnTraceHeap._protected_overlays`**：
   - 所有 `foldable` 动作的 `visible_overlay` 天然享有与 `Inspect` 完全一致的保护语义：必须先进入一次取得真实响应的主循环 Phase1/Phase2 请求后才解除保护；容量拒绝（未取得响应）或 Phase3 Action 内部的 `LLMTask` / decision model / Embedding 调用均不解除保护；解除保护后在未触发水位/预算回收前继续保留可见。
3. **续接协议全仓收敛为两类清晰契约，零有状态页缓存**：
   - **定位型只读/目录披露**（`*.inspect`、`workspace.compose` 写入预览续读、`expand.describe_servers`、`expand.describe_tools`）：使用 `OpaqueContinuationCodec`，续页时**同传原目标选择器（如 `ref`、含 `query` 时同传 `query`，或 `server_ids`/`tools`）+ `continuation`**，返回 `next_continuation`。内容或目录指纹变化时确定性拒绝过期令牌。
   - **结果集型检索分页**（`*.search` 含 `expand.search`）：延续 `SearchSession` 生命周期内句柄，续页时**仅传 `continuation`**，返回 `next_continuation`。
   - 页尾提示一律**点明具体续接 Action 全名与必传参数**，不再让模型猜测应调用哪个工具或是否需要重传 `ref`。
4. **固定文案归口 `tinysoul/prompts/<owner>`**：
   - 所有新增或修订的模型可见固定引导、页头/页尾与回忆句式均以静态常量或参数明确的纯文本函数放在对应 owner 的 `tinysoul/prompts/` 模块中，不跨 owner 建总表，不把动态配置默认值硬编码进 `prompts`。

### 2.2 全动作家族四阶段可见性总表

| 动作家族 | `trace_mode` | ① 下一 Cycle 主循环（`result.model_text`） | ② 消费并折叠后 Trace（`projection.model_text`） | ③ `core.context.inspect` 读该 Trace 项 | ④ `Session` L0 历史 & 前端 `interactions`（`canonical_payload`） |
| --- | --- | --- | --- | --- | --- |
| `workspace.compose` | `foldable`（原 `standard`） | 写入事实头 + 本次写入范围有界带行号正文 + 超长时指明用 `workspace.inspect` 传 `written_ref` 与 `continuation` 续读 | 单行写作提交回忆（已写入 `written_ref`、`mode`、字符数、文件字节、预览是否完整） | `result` 为可读写作提交回忆字符串 + `references` | 保留 `ref/size/summary/mode/fragment/target_range/generated_chars/written_ref/written_range/preview_complete`（无大段正文、非 `inspected: true`）；前端 `AnalysisView` 原生兼容 |
| `*.inspect`（4 个域） | `foldable` | 单条目合并紧凑单头 + 正文 + 具名 `<domain>.inspect` 续接提示；多条目保持页头+分项 | 既有 `InspectPage.recollection_text` | `result` 为可读 `recollection_text` | 既有 `InspectPage.recollection()`（`inspected: true`）；`Session` L0 `render_recollection` 与前端 `RecollectionView` 原生兼容 |
| `*.search`（含 `expand.search`，共 5 个域） | `foldable` | **新增** `SearchPage` 可读文本：来源/覆盖摘要（含截断警告）+ 编号命中项/理由/摘录 + `result_handle` + 具名 `<domain>.search` 仅传 `continuation` 提示 | **新增** `SearchPage.recollection_text`（来源、命中数、前若干 `ref/title`、是否有续页） | `result` 为可读 `SearchPage.recollection_text`（不再是嵌套 JSON） | `SearchPage.recollection()` 增补 `selected_count`、`has_more`；`Session` L0 新增紧凑检索摘要渲染（修复空 `{}`）；前端实时 `SearchResultView` / 历史 `GenericView` 兼容 |
| `expand.describe_servers` / `describe_tools` | `foldable` | **新增**可读服务/工具定义目录页 + 具名 `expand.describe_*` 同传选择器与 `continuation` 提示 | **新增**目录浏览回忆（已查看的服务/工具名与计数、是否有续页） | `result` 为可读目录回忆字符串 | 精简 `{servers/server_ids, tool_names, server_count, tool_count, has_more}`（`origin_refs=()`）；前端实时与历史 `McpView`/`GenericView` 兼容 |
| `expand.call` | `foldable` | **新增**可读远程工具结果（含结构化摘要、文本块与溢出落盘 `workspace:mcp/...` 引用） | **新增**调用结果回忆（`server_id/tool_name`、短摘要、落盘 `workspace:mcp/...` 引用） | `result` 为可读调用回忆字符串 + 落盘 `references` | 保留 `is_error`、有界 `structuredContent` 摘要与截断 `content`（单块文本 `<= 600` chars + 全部 `ref` 项）；前端 `McpView` 兼容 |
| `subagent.agents/connect/delegate/respond/disconnect` | `standard`（修正域默认） | 保持简洁结构化短事实 | 不折叠（原本仅百字节状态事实） | 结构化短事实 | 原完整短事实；前端 `AcpView` 原生兼容 |
| `subagent.collect` | `foldable` | **新增**可读委派输出（连接/Job 状态 + 增量 `text` + 溢出 `result_ref` 提示） | **新增**委派收集回忆（`job_id`、`state`、字节/截断事实、`result_ref`） | `result` 为可读委派回忆字符串 + `result_ref` | 保留 `job_id/connection_id/state/truncated/result_ref` + `<= 600` chars `text` 摘录；前端 `AcpView` 兼容 |
| `execution.run` / `execution.collect` | `foldable`（原 `standard`） | **新增**可读进程输出报告（`job_id/kind/state/exit_code` + `stdout`/`stderr` + 游标/落盘日志续读提示） | **新增**执行结果回忆（`job_id/kind/state/exit_code`、输出字节数、`result_refs`） | `result` 为可读执行回忆字符串 + `workspace:jobs/...` 引用 | 保留全部元数据与 `result_refs/workspace_refs`，`stdout/stderr` 裁剪至 `<= 600` chars 摘录并置 `*_truncated`；前端 `ExecutionView` 兼容，Session 体积下降 90%+ |
| `web.search_by_kimi` | `foldable`（原 `standard`） | **新增**带不可信外部内容标记的可读来源与高分片段清单 + 溢出 `see_more_at` 检视提示 | **新增**网页检索回忆（模式、来源数、前若干标题+URL、落盘 `see_more_at` 引用） | `result` 为可读网页检索回忆字符串 + 落盘引用 | 保留 `mode/result_count/truncated/see_more_at/untrusted_external_content` 及前 8 条去 `chunks` 精简 `results`（`snippet <= 200` chars）；前端 `WebView` 原生兼容 |

---

## 3. 分阶段详细设计与实现方案

实施顺序为 **W2（共用披露/检索叙事层） → W1（`workspace.compose` 有界披露与无缝续读） → W3（`expand`/`subagent`/`execution`/`web` 统一治理） → W4（架构守卫、文档同步与全量门禁）**。先落地 `kernel/retrieval` 的共用投影与具名续接能力，可让 W1 与 W3 直接复用，避免中途返工。

### 3.1 阶段 W2：`InspectPage` 与 `SearchPage` 模型可见叙事精炼化

#### 3.1.1 `InspectPage` 单项去重与具名续接（`kernel/retrieval/disclosure.py` + `prompts/kernel/retrieval.py`）

1. **单条目头部去重**：
   - 在 [disclosure.py](../../tinysoul/kernel/retrieval/disclosure.py) `InspectPage` 的文本投影中判定单条目同源页：
     ```python
     single_self_item = (
         len(self.items) == 1
         and self.items[0].ref == self.ref
         and (not self.items[0].title or self.items[0].title == self.title)
     )
     ```
   - 当 `single_self_item` 为真时（覆盖单文件 `workspace.inspect`、单片段 `workspace.compose` 预览、单文档 `home.inspect` / `memory.inspect` 及单节点 `core.context.inspect`）：
     - 只输出一次合并头：标题与 `ref`、可选 `view`（非 `"content"` 时）与 `query`、该项 `coverage`（如 `lines 1-120` 或 `chars 1-8000 of 20400 (partial)`）、可选 `clue` 与非空 `metadata` 摘要，随后在单条分隔线后直接输出带行号或纯文本 `content`。
   - 当 `len(self.items) != 1` 或条目 `ref` 不同于页 `ref`（例如目录浏览 `workspace:`、`home.inspect` 多子节点、`core.context.inspect` 展开多个 Trace/Session 条目）时，保持现有“页头概览 + 逐项 `---` 分隔头”结构不变。
2. **页尾具名续接**：
   - 为 `InspectPage.format_model_text(*, action_name: str = "") -> str`（保留无参属性 `page.model_text` 作为 `action_name=""` 的默认入口）及 [prompts/kernel/retrieval.py](../../tinysoul/prompts/kernel/retrieval.py) 中的 `inspect_continuation_footer(...)` 增加可选 `action_name` 参数：
     - 有 `action_name` 且无 `query`：`More content; continue with {action_name} passing this same ref and continuation: {token}`
     - 有 `action_name` 且有 `query`：`More content; continue with {action_name} passing this same ref, query, and continuation: {token}`
     - 无 `action_name` 时回退通用句式。
   - 更新四个 Inspect Action 调用方传入明确工具名：
     - `core.context.inspect`（[kernel/context/actions.py](../../tinysoul/kernel/context/actions.py)）→ `"core.context.inspect"`
     - `workspace.inspect`（[plugins/workspace/actions/operations.py](../../tinysoul/plugins/workspace/actions/operations.py)）→ `"workspace.inspect"`
     - `home.inspect`（[plugins/home/actions/content.py](../../tinysoul/plugins/home/actions/content.py)）→ `"home.inspect"`
     - `memory.inspect`（[plugins/memory/actions/active.py](../../tinysoul/plugins/memory/actions/active.py)）→ `"memory.inspect"`

#### 3.1.2 `SearchPage` 双通道正向文本投影与 `Session` L0 修复（`kernel/retrieval/contracts.py` + `prompts/kernel/retrieval.py` + `session/views/background.py`）

1. **`SearchPage` 新增正向投影方法**（不改动 `SearchPage.to_json()` 的任何键值，确保实时前端 `SearchResultView` 与现有 SDK 零破坏）：
   - `format_model_text(*, action_name: str = "") -> str`（及属性 `model_text`）：
     - **页头**：`Search ({source}) · {len(items)} shown` + 关键覆盖计数（`scanned {scanned} · candidates {candidates} · remaining {remaining}` 中已知字段）；当 `not coverage.source_complete`、`coverage.omitted_candidates > 0` 或 `coverage.missing_stages` 非空时，显式输出一行未完全覆盖提示（例如 `Coverage note: source truncated / {omitted} candidates omitted; refine scope or filters before concluding absence.`），防止模型把有界截断误判为“全库不存在”。
     - **句柄行**（若 `result_handle` 非空）：`result_handle: {result_handle}`。
     - **命中列表**：为空时输出明确零命中说明；非空时按序渲染 `[i] {title} ({ref})`（`title == ref` 或为空时仅输出 `[{i}] {ref}`），附紧凑属性/分数/命中行号线索（最多前 3 处 `matches` 的 `locator` 或短 `text`）、`selection_reason`（若有）及有界 `excerpt`。
     - **页尾续接**（若 `next_continuation` 非空）：`More results; continue with {action_name or 'search'} passing only continuation: {next_continuation}`（明确强调仅传 `continuation`，与 `inspect` 区分）。
   - `recollection_text: str`（供折叠后 `ActionTraceProjection.model_text` 使用）：
     - 单段紧凑陈述：`Searched ({source}): {len(items)} shown` + 前最多 5 项 `ref`（带短 `title`）+ 其余项省略计数 + `more pages available`（若 `next_continuation` 非空）。
   - `recollection() -> JsonObject` 增强：
     - 在原有 `{"source": self.source, "selected": [...]}` 基础上补充标量与判别字段：
       ```python
       {
           "searched": True,
           "source": self.source,
           "selected_count": len(self.items),
           "has_more": self.next_continuation is not None,
           "selected": [
               {"ref": item.ref, "title": item.title, "excerpt": item.excerpt[:200]}
               for item in self.items[:8]
           ],
       }
       ```
2. **五个 Search Action 统一接入**：
   - `core.context.search`、`workspace.search`、`home.search`、`memory.search`：在构造 `ActionResult.success` 时设置 `model_text=page.format_model_text(action_name=...)` 与 `ActionTraceProjection(..., canonical_payload=page.recollection(), model_text=page.recollection_text)`。
   - `expand.search`：在 W3.1 中同样接入 `page.format_model_text(action_name="expand.search")` 与 `page.recollection_text`，且 `origin_refs=()`。
3. **`Session` Background L0 检索回忆投影修复**：
   - 在 [kernel/retrieval/contracts.py](../../tinysoul/kernel/retrieval/contracts.py)（或 `disclosure.py`）提供与 `compact_recollection` / `render_recollection` 对称的 `compact_search_recollection` / `render_search_recollection`，并在 [plugins/session/views/background.py](../../tinysoul/plugins/session/views/background.py) 的 `background_action()` 与 `_action_fields()` 中识别 `result.get("searched") is True`（同时兼容历史已落盘记录中仅含 `{"source": ..., "selected": [...]}` 的结构！），将其渲染为有界紧凑摘要（`<= 400` chars），彻底消除 Session L0 中 `*.search` 结果为空 `{}` 的盲区。

---

### 3.2 阶段 W1：`workspace.compose` 有界正文披露、无缝续读与 `foldable` 事实折叠

1. **Catalog 声明切换为 `foldable`**：
   - 在 [workspace/actions/compose.toml](../../tinysoul/assets/common/configs/action/catalog/workspace/actions/compose.toml) 补充：
     ```toml
     [runtime.result]
     trace_mode = "foldable"
     ```
   - 同步微调 `compose.toml` 的 `description` 与 [DOMAIN.md](../../tinysoul/assets/common/home/skills_domain/workspace/DOMAIN.md) 中关于 `workspace.compose` 的说明：告知模型 `compose` 成功后会直接返回本次写入范围的有界正文预览，无需为了确认刚写出的首屏内容盲目再调一次 `workspace.inspect`；仅当返回了 `continuation` 需要继续阅读后续超出单页的生成部分时，再按提示调用 `workspace.inspect`。
2. **精确计算实际落盘写入范围 `written_ref` 与 `written_range`**：
   - 在 [plugins/workspace/actions/operations.py](../../tinysoul/plugins/workspace/actions/operations.py) `_compose` 中（第 362–379 行）：
     - 区分片段写入时的边界补换行（`leading_newline_added = bool(marker and prefix and not prefix.endswith("\n") and not value.startswith("\n"))`），精确计算新写入正文 `value` 在最终落盘文本 `prefix + text + suffix` 中的 1-based 起止行号：
       ```python
       effective_prefix = prefix + ("\n" if leading_newline_added else "")
       written_start = len(effective_prefix.splitlines()) + 1 if marker else 1
       written_lines = max(1, len(value.splitlines()))
       written_end = written_start + written_lines - 1
       ```
     - 整文件模式（`not marker`）：`written_ref = record.ref`（`workspace:<path>`）。
     - 片段模式（`bool(marker)`）：
       `span_suffix = f"L{written_start}" if written_start == written_end else f"L{written_start}-L{written_end}"`
       `written_ref = f"{record.ref}#{span_suffix}"`
       （注：即便请求传入的是标题片段如 `workspace:doc.md#Summary` 且 `mode="after"`，落盘后用精确行区间 `written_ref` 读取也能 100% 命中刚插入的新段落，不会错读原 `#Summary` 段落！原请求的 `fragment` 与 `target_range` 仍完整保留在 `details` 中。）
3. **直接复用 `workspace.inspect(written_ref)` 获取首屏有界披露与真实续读令牌**：
   - 写入 `record = await workspace.write_text(...)` 成功后，在同一 `workspace` 视图上调用：
     `disclosure = await workspace.inspect(written_ref)`
   - 因为 `WorkspaceTextInspector` 使用 `OpaqueContinuationCodec("workspace.inspect")` 并绑定落盘后的文件 `sha256`、`ref`（即 `written_ref`）与字符偏移：
     - 若本次生成内容不超过 `inspection.default_chars`（默认 `8,000` 字符），主循环 Agent 在下一 Cycle **一页看完全部生成正文**，`next_continuation` 为 `None`；
     - 若本次生成内容超过 `default_chars`（例如生成了 20,000 字符长报告），主循环 Agent 看到前 8,000 字符完整行与精确覆盖行号，页尾直接给出 `workspace.inspect` 的 `written_ref` + `continuation`，下一轮调用 `workspace.inspect(ref=written_ref, continuation=...)` 即可从第 8,001 字符后的下一行无缝续读！
4. **四通道结果构造**（在 [plugins/workspace/actions/results.py](../../tinysoul/plugins/workspace/actions/results.py) 或 `operations.py` + [prompts/plugins/workspace.py](../../tinysoul/prompts/plugins/workspace.py)）：
   - `base_facts: JsonObject`：
     ```python
     {
         **_record_payload(record),
         **details,  # 片段模式含 fragment, mode, target_range, generated_chars；整文件补充 generated_chars=len(value)
         "generated_chars": len(value),
         "written_ref": written_ref,
         "written_range": {"start_line": written_start, "end_line": written_end},
         "preview_complete": disclosure.page.next_continuation is None,
     }
     ```
   - `result.payload`（实时观测与前端 `AnalysisView`）：`{**base_facts, "preview": disclosure.page.to_json()}`。保留原有全部顶层键，前端 [resultAnalysis.tsx](../../visualization/src/features/trace/views/resultAnalysis.tsx) 无需修改即可继续渲染 `ref`、`size`、`summary`、`mode`、`fragment`、`target_range` 与 `generated_chars`。
   - `result.model_text`（下一 Cycle 主循环可见 `visible_overlay`）：由 `prompts/plugins/workspace.py` 的纯函数 `compose_result_narrative(...)` 组合写入摘要头与 `disclosure.page.format_model_text(action_name="workspace.inspect")`：
     - 头部明确标示：`Composed {written_ref} ({mode_label}, {generated_chars} chars written, file {record.size} bytes).`
     - 下方紧接 `written_ref` 的带行号有界正文与（若有续页）`Continue reading with workspace.inspect passing ref="{written_ref}" and continuation: ...`。
   - `result.trace_projection`（消费后折叠态与 `Session` 持久化事实）：
     - `origin_refs = tuple(dict.fromkeys((written_ref, *references)))`（串联本次产出位置与所引用的 `workspace:` / `home:` / `memory:` 参考资料，完整保留来源可追溯边）。
     - `canonical_payload = base_facts`（**不含 `"preview"` 大正文，不含 `"inspected": True`**）。
     - `model_text = prompt_text.compose_recollection_narrative(...)`（例如：`Composed workspace:report.md#L42-L88 (after #Summary, 1840 chars written, file 6120 bytes; preview shown in full). Use workspace.inspect to re-read current file content.`）。

---

### 3.3 阶段 W3：外围能力与执行动作的 `foldable` 闭环、Bug 修复与续接统一

#### 3.3.1 `subagent` 域契约修复与 `subagent.collect` 折叠化

1. **TOML 契约校准**：
   - [subagent/domain.toml](../../tinysoul/assets/common/configs/action/catalog/subagent/domain.toml)：将域级 `[runtime.result] trace_mode` 从 `"foldable"` 修正为 `"standard"`（`agents`、`connect`、`delegate`、`respond`、`disconnect` 五个动作仅返回百字节连接与 Job 控制事实，不应伪造折叠层）。
   - [subagent/actions/collect.toml](../../tinysoul/assets/common/configs/action/catalog/subagent/actions/collect.toml)：显式添加 `[runtime.result] trace_mode = "foldable"`。
2. **`SubagentAction`（[plugins/capabilities/subagent/actions.py](../../tinysoul/plugins/capabilities/subagent/actions.py) + [prompts/plugins/capabilities/subagent.py](../../tinysoul/prompts/plugins/capabilities/subagent.py)）**：
   - 非 `collect` 动作保持 `standard` 返回。
   - `subagent.collect` 成功返回时：
     - `result.payload` 保持现有 `{job_id, connection_id, state, text, truncated, ...}`（含可选 `result_ref`）不变。
     - `result.model_text`：清晰呈现 `Subagent job {job_id} ({state})`、本次收集到的 `text` 正文，以及当 `truncated=True` 或存在 `result_ref`（`workspace:jobs/<job_id>/output.txt`）时的后续动作提示（运行中继续 `subagent.collect` 或 `core.wait`，完整落盘输出用 `workspace.inspect` 查看 `result_ref`）。
     - `result.trace_projection`：
       - `origin_refs = (result_ref,)`（仅当 `result_ref` 为非空 `workspace:` 字符串时，否则 `()`）。
       - `canonical_payload`：保留全部控制字段，若 `len(text) > 600` 则裁剪 `text` 为前 `600` 字符并置 `truncated = True`（确保前端历史 `AcpView` 仍能展示可读输出摘录与 `LinksBlock` 资源跳转，同时不把 16KB 文本写入 `Session`）。
       - `projection.model_text`：单行回忆（`Collected subagent job {job_id} ({state}, {len(text)} chars{', full output at ' + result_ref if result_ref else ''}).`）。

#### 3.3.2 `expand` 域无状态 `continuation` 统一与四动作 `foldable` 闭环

1. **移除有状态 `_pages` 缓存，升级为 `OpaqueContinuationCodec`（[plugins/capabilities/expand/engine.py](../../tinysoul/plugins/capabilities/expand/engine.py)）**：
   - 删除 `_Page` 数据类、`self._pages` 字典、16 槽位淘汰与 `monotonic() + 300` 秒过期逻辑。
   - 使用 `OpaqueContinuationCodec("expand.describe_servers")` 与 `OpaqueContinuationCodec("expand.describe_tools")` 编解码无状态令牌：
     - 令牌 JSON 载荷包含：`{"kind": kind, "scope": scope_digest, "offset": next_offset, "directories": [[server_id, directory_fingerprint], ...]}`（其中 `directory_fingerprint` 由连接当前已发现目录快照的稳定摘要生成，替代原先依赖进程内对象身份 `is` 比较的脆弱方式，且在同一连接未刷新目录期间完全稳定）。
     - 续页校验：解码失败、`kind` 不符、`scope` 与本次传入的 `server_ids` / `tools` 选择器不一致、任一 `server_id` 已断开或 `directory_fingerprint` 已变化、`offset` 越界时，统一抛出 `ExpandRequestError(ExpandFailure.INVALID_REQUEST, ...)`，返回可修正局部失败引导模型重新按当前范围发起首页浏览。
   - 返回字典字段由 `"next_page"` 统一替换为 `"next_continuation"`（无后续页时省略或为 `None`；与全仓一致：有下一页时返回非空字符串令牌，末页为 `None`）。
2. **Catalog Schema 同步更新（不保留 `page` 兼容别名）**：
   - [describe_servers.toml](../../tinysoul/assets/common/configs/action/catalog/expand/actions/describe_servers.toml) 与 [describe_tools.toml](../../tinysoul/assets/common/configs/action/catalog/expand/actions/describe_tools.toml)：将 `[tool.schema.properties.page]` 替换为 `[tool.schema.properties.continuation]`，并在描述与示例中明确“续页时同传原 `server_ids` / `tools` 选择器与返回的 `continuation`”。
   - 同步检查 [tinysoul/assets/common/home/skills_domain/expand/DOMAIN.md](../../tinysoul/assets/common/home/skills_domain/expand/DOMAIN.md)（若提及 `page` / `next_page` 则一并更新为 `continuation` / `next_continuation`）。
3. **四个 `expand.*` 动作补齐 `model_text` 与 `ActionTraceProjection`（修复 G4 的 `ActionInvariantError`）**：
   - `expand.search`：直接返回 `SearchPage.to_json()` 作为 `payload`，`page.format_model_text(action_name="expand.search")` 作为 `model_text`，`ActionTraceProjection(origin_refs=(), canonical_payload=page.recollection(), model_text=page.recollection_text)`。
   - `expand.describe_servers` / `expand.describe_tools`：
     - `payload`：`{"servers": server_page, "tools": selected, "next_continuation": next_continuation}`。
     - `model_text`：由 [prompts/plugins/capabilities/expand.py](../../tinysoul/prompts/plugins/capabilities/expand.py) 纯文本函数格式化服务可用性摘要、工具签名/Schema 定义及具名续接页尾（`More directory entries; continue with expand.describe_tools passing the same selector and continuation: ...`）。
     - `trace_projection`：`origin_refs = ()`；`canonical_payload` 仅保留轻量摘要 `{"server_ids": [...], "tool_names": [...], "server_count": len(server_page), "tool_count": len(selected), "has_more": next_continuation is not None}`；`projection.model_text` 为单行目录浏览回忆。
   - `expand.call`：
     - `payload`：保持 `ExpandEngine._project_result` 产出的完整结构（`content`、`structuredContent`、`is_error`）。
     - `model_text`：可读展示远程工具输出文本块、有界结构化结果及已自动落盘的 `workspace:mcp/<uuid>/<idx>.*` 引用（提示可通过 `workspace.inspect` 查看超长落盘块）。
     - `trace_projection`：
       - `origin_refs`：提取 `content` 中所有已落盘的 `workspace:mcp/...` 引用（去重保序）。
       - `canonical_payload`：保留 `is_error`、有界结构化摘要，以及裁剪后的 `content`（引用块完整保留，内联纯文本块单块裁剪至 `<= 600` chars，最多保留前 6 块），确保前端 `McpView` 历史卡片正常展示 `toolResultContent` 与资源引用。
       - `projection.model_text`：单行远程调用回忆（含 `server_id`、`tool_name`、块计数与落盘 `workspace:mcp/...` 引用）。

#### 3.3.3 `execution.run` 与 `execution.collect` 升级为 `foldable`

1. **Catalog 声明**：
   - [execution/actions/run.toml](../../tinysoul/assets/common/configs/action/catalog/execution/actions/run.toml) 与 [execution/actions/collect.toml](../../tinysoul/assets/common/configs/action/catalog/execution/actions/collect.toml) 新增 `[runtime.result] trace_mode = "foldable"`（`execution.start` 与 `execution.respond` 保持默认 `standard`）。
2. **执行结果投影（[plugins/execution/actions.py](../../tinysoul/plugins/execution/actions.py) + [prompts/plugins/execution.py](../../tinysoul/prompts/plugins/execution.py)）**：
   - 注意：仅成功返回的 `ActionResult.success` 走 `foldable` 的 `trace_projection`（`ActionBatchRunner` 对 `FAILED` / `TIMEOUT` 结果原本就要求 `trace_projection is None`；但需核对 `execution.run` 非零 `exit_code` 在当前实现中是 `ActionResult.success` 还是 `failed` —— 若为 `ActionResult.success` 带 `exit_code != 0`，则同样提供完整 `trace_projection`！）。
   - `result.payload`：100% 保持现有结构与 `12,288` chars 窗口不变。
   - `result.model_text`：紧凑终端报告：
     - 首行：`Execution {kind} ({job_id}) · state={state}` +（若有 `exit_code`）`exit_code={exit_code}` + 字节与游标计数。
     - 分段展示非空 `stdout` 与 `stderr`。
     - 页尾按状态精准指引：若 Job 仍在运行，提示使用 `execution.collect(job_id=..., stdout_cursor=..., stderr_cursor=...)` 或 `core.wait`；若已结束且 `stdout_truncated` / `stderr_truncated` 为真，提示对 `result_refs` 中的 `workspace:jobs/<job_id>/stdout.log`（或 `stderr.log`）使用 `workspace.inspect` 按行查阅完整日志。
   - `result.trace_projection`：
     - `origin_refs`：合并去重 `result_refs` 与 `workspace_refs` 中的 `workspace:` 引用。
     - `canonical_payload`：复制 `payload`，将超过 `600` 字符的 `stdout` / `stderr` 裁剪为前 `600` 字符并将对应 `stdout_truncated` / `stderr_truncated` 置为 `True`。前端 [resultExecution.tsx](../../visualization/src/features/trace/views/resultExecution.tsx) `ExecutionView` 在历史会话中依然展示退出码徽章、600 字输出摘录与可点击的日志文件链接，而单条 `Session` 记录上限从 ~25KB 降至 <2KB。
     - `projection.model_text`：单行执行回忆（含 `job_id`、`state`、`exit_code`、`stdout_bytes`/`stderr_bytes` 及落盘日志 `result_refs`）。

#### 3.3.4 `web.search_by_kimi` 升级为 `foldable`

1. **Catalog 声明**：
   - [web/actions/search_by_kimi.toml](../../tinysoul/assets/common/configs/action/catalog/web/actions/search_by_kimi.toml) 新增 `[runtime.result] trace_mode = "foldable"`（`web.fetch_*` 与 `web.discover_pages` 载荷本身已精简有界，保持 `standard`）。
2. **检索结果投影（[plugins/capabilities/web/actions.py](../../tinysoul/plugins/capabilities/web/actions.py) / `operations/search.py` + [prompts/plugins/capabilities/web.py](../../tinysoul/prompts/plugins/capabilities/web.py)）**：
   - `result.payload`：保持现有 `WebSearchResult.payload` 完全不变。
   - `result.model_text`：
     - 首行显式标注不可信外部内容边界与统计：`Web search ({mode}, {result_count} sources, untrusted external content)`。
     - 逐条列出 `[i] {title} — {url}`（含 `site_name` / `date` / `authority`）、`snippet` 及 `pro` 模式下的高分 `chunks` 片段正文。
     - 若 `see_more_at` 存在（溢出已落盘至 `workspace:web/search/<id>.md`），页尾明确提示：`Full search evidence saved at {see_more_at}; use workspace.inspect to read omitted sources or passages.`
   - `result.trace_projection`：
     - `origin_refs`：`(see_more_at,)`（若存在非空 `see_more_at`，否则 `()`）。
     - `canonical_payload`：保留 `mode`、`result_count`、`truncated`、`untrusted_external_content`、可选 `see_more_at`，并将 `results` 精简为最多前 8 条不含 `chunks` 的来源摘要项（每项保留 `title`、`url`、`site_name`、`date`、`authority` 与 `snippet[:200]`）。前端 [webModel.ts](../../visualization/src/features/trace/model/webModel.ts) 对缺省 `chunks` 原生解析为空数组 `[]`，历史卡片来源列表完全保留。
     - `projection.model_text`：单段网页检索回忆（列出模式、总来源数、前若干条来源标题与 URL，以及存在时的 `see_more_at` 引用）。

---

### 3.4 阶段 W4：Catalog × Executor 契约守卫、设计文档同步与验证门禁

1. **正式 Catalog `trace_mode` 全覆盖守卫**：
   - 在 `tests/packaging/`（资源装配验收）与各插件聚焦测试中增加真实 TOML Catalog 装配检查：
     - 校验正式 `tinysoul/assets/common/configs/action/catalog/` 下所有 Action 的有效 `trace_mode`（域默认 + 单动作覆盖）与预期矩阵一致；
     - 对所有声明为 `foldable` 的动作（`*.inspect`、`*.search`、`workspace.compose`、`expand.describe_servers`、`expand.describe_tools`、`expand.call`、`subagent.collect`、`execution.run`、`execution.collect`、`web.search_by_kimi`）通过 `ActionBatchRunner` 真实执行成功路径与失败路径，验证成功必带合法 `ActionTraceProjection`、失败必不带 `trace_projection`，彻底根除 G4 类“配置声明与执行器脱节”问题。
   - 保持源码 AST 所有权守卫通过（确认新增 `tinysoul/prompts/` 纯文本函数只接收基础类型、无业务导入，且各消费模块仅导入本 owner 的 `prompts` 模块）。
2. **文档同步清单**：
   - [docs/design/workspace.md](../design/workspace.md)：更新 `workspace.compose` 返回有界写入范围预览、与 `workspace.inspect` 共用续读令牌及消费后折叠为纯写作提交事实的语义。
   - [docs/design/action.md](../design/action.md) 与 [docs/design/action-model-retrieval.md](../design/action-model-retrieval.md)：同步 `InspectPage` 单项头部去重与具名续接、`SearchPage` 双通道可读投影（`model_text` / `recollection_text`）及全仓 `foldable` 动作家族边界。
   - [docs/design/capabilities.md](../design/capabilities.md)、[docs/design/execution.md](../design/execution.md)、[docs/design/session.md](../design/session.md)：同步 `expand.describe_*` 无状态 `continuation` / `next_continuation` 协议、`subagent` / `expand` / `execution` / `web.search_by_kimi` 的折叠投影语义，以及 `Session` L0 对检索回忆的紧凑投影。
   - [docs/endpoint/](../endpoint/) 核查：核对 `events.md` / `inspection.md` 中是否有示例涉及 `expand.describe_*` 的 `next_page` 或 `interactions` 的 `result` 说明，若有则同步为 `next_continuation` 与精简 `canonical_payload` 说明；HTTP 路由与前端卡片主协议无需新增或破坏性变更。
3. **涉及文件预计清单**：
   - 文案包（`tinysoul/prompts/`）：
     - `tinysoul/prompts/kernel/retrieval.py`
     - `tinysoul/prompts/plugins/workspace.py`
     - `tinysoul/prompts/plugins/execution.py`
     - `tinysoul/prompts/plugins/capabilities/expand.py`
     - `tinysoul/prompts/plugins/capabilities/subagent.py`
     - `tinysoul/prompts/plugins/capabilities/web.py`
   - 内核披露与检索（`tinysoul/kernel/`）：
     - `tinysoul/kernel/retrieval/disclosure.py`
     - `tinysoul/kernel/retrieval/contracts.py`
     - `tinysoul/kernel/context/actions.py`
   - 插件与外围能力（`tinysoul/plugins/`）：
     - `tinysoul/plugins/workspace/actions/operations.py`（及必要的 `results.py` 辅助构造）
     - `tinysoul/plugins/home/actions/content.py`
     - `tinysoul/plugins/memory/actions/active.py`
     - `tinysoul/plugins/session/views/background.py`
     - `tinysoul/plugins/execution/actions.py`
     - `tinysoul/plugins/capabilities/expand/engine.py`、`actions.py`
     - `tinysoul/plugins/capabilities/subagent/actions.py`
     - `tinysoul/plugins/capabilities/web/actions.py`、`operations/search.py`
   - 正式资产配置与域技能（`tinysoul/assets/`）：
     - `tinysoul/assets/common/configs/action/catalog/workspace/actions/compose.toml`
     - `tinysoul/assets/common/configs/action/catalog/expand/actions/describe_servers.toml`、`describe_tools.toml`
     - `tinysoul/assets/common/configs/action/catalog/subagent/domain.toml`、`actions/collect.toml`
     - `tinysoul/assets/common/configs/action/catalog/execution/actions/run.toml`、`collect.toml`
     - `tinysoul/assets/common/configs/action/catalog/web/actions/search_by_kimi.toml`
     - `tinysoul/assets/common/home/skills_domain/workspace/DOMAIN.md`、`expand/DOMAIN.md`
   - 测试与设计文档：`tests/kernel/retrieval/`、`tests/kernel/context/`、`tests/plugins/{workspace,home,memory,session,execution,capabilities}/`、`tests/packaging/`、`docs/design/*.md`。

---

## 4. 验证与交付门禁

实施阶段按“聚焦模块 → 默认 Fast → 完整 Full + 静态类型检查 + 格式检查”逐级推进：

```powershell
# 1. 模块聚焦验证
uv run --locked --extra dev python scripts/test.py tests/kernel/retrieval tests/kernel/context tests/kernel/action
uv run --locked --extra dev python scripts/test.py tests/plugins/workspace tests/plugins/home tests/plugins/memory tests/plugins/session
uv run --locked --extra dev python scripts/test.py tests/plugins/execution tests/plugins/capabilities
uv run --locked --extra dev python scripts/test.py --suite full tests/packaging tests/agent

# 2. 默认 Fast 回归
uv run --locked --extra dev python scripts/test.py

# 3. 完整本地交付门禁
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

### 逐项验收清单

- [ ] **W2**：单文件/单文档 `InspectPage.model_text` 不再重复打印两遍相同标题与 `ref`，多条目页仍保留清晰分项；四个 `*.inspect` 页尾均指明具体 `<domain>.inspect` 动作名与必传条件。五个 `*.search` 均产出可读 `model_text`（含未完全覆盖警告、命中线索与具名仅传 `continuation` 页尾）及折叠后 `recollection_text`；`Session` Background L0 不再把 `*.search` 结果过滤为空 `{}`。
- [ ] **W1**：`workspace.compose` 整文件与片段 `replace`/`before`/`after`（含原文件末尾无换行边界）均精确计算 `written_ref`，返回首屏带行号正文；超长生成结果返回的 `continuation` 可直接传给 `workspace.inspect(ref=written_ref, continuation=...)` 无缝续读下一页，文件被后续修改后旧令牌按 `stale_continuation` 确定性拒绝；主循环消费并触发 `TurnTraceHeap.fold_overlays()` 后折叠为纯写作提交事实（`origin_refs` 含产出与参考引用，不标 `inspected: true`）。
- [ ] **W3**：通过真实 TOML Catalog + `ActionBatchRunner` 调用 `expand.*` 与 `subagent.*` 全套动作不再触发 `ActionInvariantError`；`expand.describe_servers` 与 `expand.describe_tools` 移除 `_pages` 内存缓存并完成无状态 `continuation` / `next_continuation` 续页与目录变更失效验证；`execution.run`、`execution.collect`、`subagent.collect`、`web.search_by_kimi` 在下一轮提供清晰 `model_text`，消费后可被 `fold_overlays` 折叠，且 `Session` 落盘 `canonical_payload` 有界精简、不污染 `origin_refs` 资源图、不破坏前端既有卡片字段契约。
- [ ] **W4**：正式 Catalog `trace_mode` 全覆盖守卫、AST 所有权与 `prompts` 守卫、设计文档同步、Full 测试门禁与 `ty check` 全部通过后，将本计划标记为 `done` 并移入 `docs/analysis/done/`。
