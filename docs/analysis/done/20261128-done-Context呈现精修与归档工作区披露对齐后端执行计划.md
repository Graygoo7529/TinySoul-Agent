# Context 呈现精修与归档工作区披露对齐后端执行计划

- 日期：2026-11-28
- 状态：`done`（实施基线 `73dfe722`；B1–B4 已按当前工作树复核）
- 代码基线：`176a50e5`；准入复核：`57c6b3ca`（两者之间只改动计划文档）。下文区分现状复现、目标示意与实施后验收。
- 前置已完成计划：
  - [Workspace 渐进披露与动作收敛后端执行计划](20261127-done-Workspace渐进披露与动作收敛后端执行计划.md)
  - [Context 统一预算与 Session 多级压缩后端执行计划](20261127-done-Context统一预算与Session多级压缩后端执行计划.md)
- 下游衔接计划：
  - [Workspace 契约同步与界面精简前端执行计划](../20261127%20Workspace契约同步与界面精简前端执行计划.md)
  - [Context 统一预算与 Session 多级压缩前端执行计划](../20261127%20Context统一预算与Session多级压缩前端执行计划.md)
- 依据：
  - [AGENTS.md](../../../AGENTS.md)
  - [Context 设计](../../design/context.md)
  - [Session 设计](../../design/session.md)
  - [Workspace 设计](../../design/workspace.md)
  - [引用设计](../../design/references.md)
  - [Endpoint Workspace 协议](../../endpoint/workspace.md) 与 [Inspection / 资源解析协议](../../endpoint/inspection.md)

## 实施复核与交接

| 阶段 | 实际实现与核对结果 |
| --- | --- |
| B1 | `infra/tokens.py` 按估算预算选择头尾，分隔符计费；Session 只改 Background 副本。中英文真实 Turn 经 `fit()` 降至 L1/L2 后仍包含诉求和结论，问答与 `#actions` 保持可读，Inspect 取回原文。未改存储、整段水位或模型预检算法。 |
| B2 | `WorkspaceArchiveView.inspect` 先校验绑定日期和 manifest，再交给 Workspace 的共享文件/目录披露逻辑。**与接口草图的差别**：实际以 `WorkspaceReader.inspect_file(公开 ref, 已验证 record, …)` 区分公开身份和寻址记录，内部 `_inspect_text` 复用选段逻辑；无需给调用方额外传 `page_ref`、`codec_owner` 两个可选开关。移除了无消费者的归档前缀读取方法。日期与路径解析收在 `workspace/refs.py`，反链端口与 `AgentRuntimeServices.resolve_resource` 共用目标身份。 |
| B2 验收 | 真实 Agent 跨日建立同名不同内容的报告。普通 User Turn 的归档 Inspect 返回 `unknown_ref`；Memory Reflection 用每个已结算 ActionResult 的 continuation 发起下一次 `core.context.inspect`，拼接结果等于昨日完整正文。按昨日 anchor 命中昨日 Session 输入，按活动日 anchor 不误中。owner 测试覆盖片段、目录计数、PDF 等元数据、错日/错片段/活动令牌、内容变化与 I/O 失败；ASGI HTTP 验证归档根和文件 locator、片段保留、来源冲突与非法路径。 |
| B3 | 活动与归档段共享 `DirectoryProjection`，只报告最终可见的非空折叠目录和被省略的根项。`TurnSegments.summaries()` 接受只读 `CompactedSegment`；预算和回收仍按原协议执行。真实 [Context Overview 样例](../../endpoint/contracts/examples/context-overview.json) 中，工作区为 `compressed: true`、`summary: "1 dir collapsed"`，仍不参与全局回收。 |
| B4 | 已同步 §3 所列四份设计文档、两份 Endpoint 文档和真实 HTTP 样例。无新增路由、响应字段或存储版本；未修改 `visualization/`。下游可按已交接协议实施，不代表前端已实现。 |

**本地验证**（命令见 §4）：

| 检查 | 结果 | `.local-test/reports/` 报告编号 |
| --- | --- | --- |
| Token / Session / Workspace / 引用聚焦 | 33 passed | `2a971c9046db4d12845e04bb73559b55` |
| Memory Reflection / Endpoint 契约聚焦 Full | 27 passed | `25327a5b614b4ffdbd02eadb5eccc2b2` |
| 默认 Fast | 1389 passed，156 deselected | `f4b65e14c1504a42bb4a32d3df90adc8` |
| 完整本地 Full | 1542 passed，3 deselected | `e570634d18594d209e0eace595e1830b` |
| `ty check` / `git diff --check` | 通过 | — |

未运行 External、公网供应商或前端构建。分页消除的是归档前缀截断，不是流式 I/O 改造。以下保留实施前的复现、设计示意和验收口径，结论以上表为准。

---

## 0. 设计目标与核心改进总览

在 `247ec9f0` 完成全仓 Token 预算统一、Session 多级压缩与 Workspace 渐进披露主干重构后，经代码走查与边界审阅识别出三处值得在前端联调前一次性收口的呈现与披露细节：

1. **Session L1/L2 摘录标尺与首尾语义闭环**：消除 L1“按 `600 tokens` 触发、却按 `600 chars` 硬切前缀”的标尺错位与尾部结论丢失问题，在纯 `infra/tokens.py` 提供确定性 Token“头 + 尾”摘录原语，统一收敛 Session L1/L2 的长输入、长回答、动作计数与里程碑摘要。
2. **Memory Reflection 中 `workspace_archive` 渐进披露与引用解析闭环**：保持“归档 `workspace_archive` 居 `Background` 只读证据槽位、当日 `workspace` 居 `Working` 可操作工作台”的清晰双段结构；消除 `ArchivedWorkspaceSegment.inspect` 在 `8192` 字符处死截断、不支持 `#L10-L50`/`#heading` 片段、非文本资源报错、缺少子目录计数，以及 `core.context.inspect` 工具说明未覆盖 `workspace_archive:` 导致模型调错工具的断层，并打通 `ReferenceResolver` 与 `/v2/resources/resolve` 对 `workspace_archive:` 的身份解析。
3. **目录树折叠摘要（`CompactedSegment`）**：让已安装的活动/归档目录投影也能向 `ContextOverview` 说明哪些项被折叠。能报告摘要不等于允许调度器压缩该段。

| 改进切面 | 现状痛点 | 改进后目标语义与预期效果 |
| --- | --- | --- |
| **B1：Session L1/L2 Token 头尾摘录** | L1 用 `estimate_text_tokens(text) > 600` 判定却执行 `text[:600]`（英文刚超限即被砍剩 ~170 tokens，且丢失末尾结论/提问）；且向无 `narrative` 项冗余写入 `narrative` 副本；L2 仍硬切 `[:160]`/`[:240]` 字符 | `infra/tokens.py` 新增纯确定性 `excerpt_text_tokens`（软对齐换行边界，保留前 `65%` + `\n...\n` + 后 `35%`）；L1 严格保留 `<= 600 tokens` 的首尾上下文（首部背景定性 + 尾部结论/核心诉求），L2 与动作摘要同步统一到 Token 标尺 |
| **B2：归档披露与引用解析** | 先截前缀再分页，文件尾部不可达；已有文本片段、PDF 与未知资源被混报为 `unknown_ref`。工具说明与宿主解析缺少归档入口 | `core.context.inspect` 通过绑定的 `WorkspaceArchiveView` 读取目标日，复用现有正文分页、行号/标题选段、目录与元数据披露语义；反链与宿主 `resolve_resource` 只规范化逻辑身份，不授予读取权限 |
| **B3：工作区目录树冰山折叠摘要** | `TurnSegments.summaries()` 仅读取有状态 `CompressibleSegment`，`WorkspaceSegment` 无状态折树后 `compaction` 恒为 `{compressed: false, summary: ""}` | 拆出单方法协议 `CompactedSegment`；`directory_projection` 统计实际渲染树中折叠的非空子目录与折叠根项数（如 `"1 dir collapsed"`、`"3 dirs collapsed, 8 root items folded"`），不引入任何有状态 `RECLAIM` 逻辑 |

进度检查项：

- [x] B1：`infra/tokens.py` Token 头尾摘录原语与 `Session` L1/L2 背景渲染升级
- [x] B2：`WorkspaceArchiveView.inspect` 同构披露、`context_inspect` 文案指引与 `workspace_archive:` 引用解析闭环
- [x] B3：`CompactedSegment` 协议拆分与 `WorkspaceSegment` / `ArchivedWorkspaceSegment` 折叠摘要透出
- [x] B4：设计/契约样例同步、针对性单测补齐与完整本地门禁（Full + `ty check`）验收

边界声明：

- 本计划仅修改后端代码、配置资产、契约样例、测试与设计文档（`tinysoul/`、`tests/`、`docs/`），**不修改 `visualization/` 目录下的任何文件**。
- **不向普通 User Turn 授予跨日工作区读取能力**：`workspace.inspect` 的读取目标和 `workspace.search` 的候选来源仍是活动工作区。反链可以比较跨 owner 的目标身份，这不等于读取目标正文。只有 Memory Reflection 已绑定相应归档时，`core.context.inspect` 才能读取其内容。
- **不改变 `WorkspaceSegment` 的无状态属性**：`WorkspaceSegment` 与 `ArchivedWorkspaceSegment` 继续采用 `target_ratio = 1.0, global_reclaim = False`，不实现 `compress_to()`、不声明 `SegmentCapability.RECLAIM`。

---

## 1. 已核实的现状问题与代码依据

### 1.1 Session L1/L2 字符硬切与首尾信息不对称核实

1. **Token 触发但按字符前缀截断**：
   `tinysoul/plugins/session/views/background.py:185-189` 当前实现为：
   ```python
   if item.get("role") in ("user.input", "user.append", "agent.output"):
       text = str(value.get("narrative", value.get("text", "")))
       if estimate_text_tokens(text) > 600:
           value.update(text=text[:600], narrative=text[:600], excerpted=True)
   ```
   - 基线复现：`"a" * 2100 + "END"` 按 `estimate_text_tokens` 计为 601 tokens；L1 结果为 172 tokens，末尾 `END` 丢失，并出现内容相同的 `text` 和 `narrative`。这是本地估算，不是供应商计费数据。
   - 长 `agent.output` 的结构通常是“开头响应定性 → 中间展开分析/步骤明细 → 末尾总结结论与交付物引用”，长 `user.input` 也常见“开头贴入大段报错/上下文 → 末尾提出真实问题”。纯前缀截断恰好切掉了最有价值的尾部结论与核心问题。
2. **冗余 `narrative` 字段与 L2 残留字符切片**：
   - 核查 `tinysoul/plugins/session/views/interaction.py:91-175`，`project_interactions` 仅对带结构化回答的 `user.reply` 生成 `content["narrative"]`（而 `user.reply` 与 `agent.question` 在 L1 中本就完整保留不截断）；`user.input`、`user.append`、`agent.output` 均只含 `content["text"]`。第 188 行同时写入 `narrative=text[:600]` 属于多余字段副本。
   - 同文件第 201 行 `outcomes[:400]`、第 227–228 行 L2 `inputs[:160]` / `output[:240]` 及第 232 行 `milestones` 值 `str(v)[:120]` 仍使用固定字符数截断，英文场景下 `160` 字符仅约 `45 tokens`，容易把一句话切碎。

### 1.2 Memory Reflection 中 `workspace_archive` 的四处断层核实

1. **双工作区装配事实核实**：
   - `tinysoul/plugins/reflection/memory/task.py:157-188` 与 `tinysoul/plugins/workspace/plugin.py`：Memory Reflection 可同时看到 `Background` 的 `workspace_archive`（`order=60`，绑定的目标日只读证据）和 `Working` 的 `workspace`（`order=20`，执行日工作台）。无归档绑定时不呈现归档目录；活动工作台能使用哪些动作仍取决于该 profile 的实际配置，本计划不启用 execution。
2. **断层 A：归档长文本在 `8192` 字符处永久截断**：
   - `tinysoul/plugins/workspace/projection.py:279-317` 中，`ArchivedWorkspaceSegment.inspect` 先调用 `view.read_text(record.ref)`（`engine.py:163-167` -> `reader.py:88-106` `read_text_prefix(..., max_chars=view.max_inspect_chars)`，默认仅读取前 `8192` 字符），随后将这段已被截断的字符串装入 `DisclosurePage` 并以硬编码 `max_chars=8000` 渲染；
   - 基线复现：对带尾标 `END` 的 20,013 字符归档文本，用默认配置连续读取，实际两页正文分别为 7,109 和 1,083 字符；总计 8,192 后不再返回 continuation，尾标不可达。8,000 是旧的**页面预算**，不是固定的每页正文长度；覆盖说明、引用、元数据和续页令牌也占预算。
3. **断层 B：不支持 `#fragment`、目录缺少子项计数、非文本直接报错**：
   - `projection.py:244, 268` 对 `ref` 做无片段精确匹配，传入 `workspace_archive:2026-11-26/notes.md#L10-L50` 或 `#summary` 直接抛 `UNKNOWN_REF`；
   - `projection.py:254-261` 目录子项直接透传静态 `item.summary`（目录恒为 `"Directory"`），未像 `WorkspaceEngine._directory_page` 那样给出 `Directory: X dirs, Y files`；
   - `projection.py:281-285` 遇到图片/PDF 等非文本资源时将 `WorkspaceContractError` 转为 `UNKNOWN_REF`（`"Archived resource cannot be read as text"`），而非返回清晰的资源类型与大小元数据页。
4. **断层 C：目录头与 `core.context.inspect` 工具契约反向误导**：
   - `projection.py:201-206` 渲染归档树顶使用 `Workspace directory (workspace_archive:2026-11-26)`，折叠行提示 `collapsed; inspect to expand`；
   - 而 `tinysoul/assets/common/configs/action/catalog/core/actions/context_inspect.toml:5, 14, 32` 完全未提及 `workspace_archive:`，甚至在 `avoid_when` 写明 `"Should use home/memory/workspace inspect for those owners"`，极易诱导模型拿 `workspace_archive:...` 调用只接受 `workspace:` 的 `workspace.inspect` 触发局部失败。
5. **断层 D：`ReferenceResolver` 与宿主 `/v2/resources/resolve` 缺少 `workspace_archive:` 映射**：
   - `tinysoul/agent/composition/builder.py:563-569` 仅注册了 `home`、`memory`、`workspace` 三个 scheme；在 Memory Reflection 中若对 `workspace_archive:2026-11-26/report.md` 执行 `core.context.search` 反链查询，`tinysoul/kernel/context/search.py:68` 会因未知 scheme 报 `Reference has no supported resource owner`；
   - 在复核基线中，`tinysoul/agent/services.py` 的 `AgentRuntimeServices.resolve_resource()` 是 `GET /v2/resources/resolve` 的 SDK 入口，尚不处理 `workspace_archive:`。宿主若提交这一引用，不能取得归档日 locator。

### 1.3 `WorkspaceSegment` 折叠状态未接入 `ContextOverview` 核实

- `tinysoul/kernel/context/segments/collection.py:287-292` 的 `summaries()` 仅收集 `isinstance(item.segment, CompressibleSegment)` 的 `compaction_summary()`；
- `WorkspaceSegment` 与 `ArchivedWorkspaceSegment` 因保持无状态（无 `compress_to`）未实现该协议，导致即使 `directory_text` 已折叠大量低优目录（如 `jobs/`、`connections/`、`*.assets`）或超出预算的根目录项，`ContextOverview.segments[].compaction` 对 `workspace` 恒输出 `{"compressed": false, "summary": ""}`。

---

## 2. 详细改进设计与上下文呈现规范

### 2.1 Token 定量“头 + 尾”摘录与 Session L1/L2 渲染升级（B1）

#### 1. `tinysoul/infra/tokens.py` 新增纯函数 `excerpt_text_tokens`

```python
def excerpt_text_tokens(
    text: str,
    max_tokens: int,
    *,
    head_ratio: float = 0.65,
    ellipsis: str = "\n...\n",
) -> tuple[str, bool]:
    """Return (text_or_excerpt, excerpted) within max_tokens, keeping head and tail."""
```

- **精确行为与边界不变量**：
  1. 有效预算 `limit = max(0, max_tokens)`；零和负预算均返回 `("", bool(text))`。正预算下，若原文估算不超限，原样返回 `(text, False)`，不加省略符；
  2. 以前后缀估算随长度单调不减为依据选择切点；可二分或有界扫描，复用现有标尺，不引入第二套 tokenizer。验收量是输出与预算，不承诺未经测量的耗时；
  3. 设 `sep_tokens = estimate_text_tokens(ellipsis)`：
     - 本计划调用方传入 `0 < head_ratio <= 1`。若 `head_ratio == 1` 或 `limit <= sep_tokens + 4`，仅保留前缀；附短 `...` 时必须先为其留出空间，无法同时保留正文和标记则只保留预算内正文；
     - 否则从 `limit` 先扣除省略符，再在剩余额度内按比例为前后各留至少一个 token，取互不重叠的两段原文。比例用于分配余额，并非要求各段恰好用满；
  4. **换行软对齐（避免腰斩代码行与标题）**：当 `"\n" in ellipsis` 时，若 `head` 末尾 `15%` 区间内存在 `"\n"`，回退到最后一个换行符并去掉尾随空行；同理若 `tail` 开头 `15%` 区间内存在 `"\n"`，前进到第一个换行符后并去掉前导空行；
  5. **字段不变量**：包括分隔符在内，`estimate_text_tokens(result) <= limit`；`excerpted` 表示确实省略了原文。Session 引用、标签和消息包装不算入字段限额，仍计入 `SessionBackgroundSnapshot.fit()` 对**整条渲染消息**的估算。字段放得下不等于整轮放得下。

#### 2. `tinysoul/plugins/session/views/background.py` 摘录参数与逻辑收敛

| 层级与字段 | 原实现（字符硬切） | 新实现（Token 标尺统一） | 说明 |
| --- | --- | --- | --- |
| **L1** `user.input` / `user.append` / `agent.output` | `estimate_text_tokens > 600` 后 `text[:600]` + 写 `narrative` | `excerpt_text_tokens(text, 600, head_ratio=0.65, ellipsis="\n...\n")`；仅更新 `text` 与 `excerpted=True` | 约保留前 `390 tokens` + 后 `210 tokens`（英文约 `1360 + 730` 字符，中文约 `390 + 210` 字）；不污染 `narrative` |
| **L1** `agent.question` / `user.reply` | 完整保留 | **继续 100% 完整保留** | 严守“问题、完整选项与关联回复不拆成孤立选择”规约 |
| **L1** `action_summary` | `outcomes[:400] + " · " + ref + "#actions"` | `excerpt_text_tokens(outcomes, 120, head_ratio=1.0, ellipsis="...")[0] + " · " + ref + "#actions"` | 统一为 Token 上限，尾部 `#actions` 精确引用永不被截断 |
| **L2** `clue` 中 `inputs` | `inputs[:160]` | `excerpt_text_tokens(inputs, 80, head_ratio=0.65, ellipsis=" ... ")[0]` | 英文扩展至 ~280 字符，兼顾输入起止语义 |
| **L2** `clue` 中 `output` | `output[:240]` | `excerpt_text_tokens(output, 120, head_ratio=0.55, ellipsis=" ... ")[0]` | 英文扩展至 ~420 字符，兼顾回答定性与最终结论 |
| **L2** `milestones` 字段值 | `str(v)[:120]` | `excerpt_text_tokens(str(v), 50, head_ratio=1.0, ellipsis="...")[0]` | 最多保留前 3 条 milestone，单字段上限统一 |

L2 的 80/120 tokens 对长英文通常可保留更多字符，对纯中文则比旧 160/240 字符上限更短；目标是统一容量和保留两端语义，而非承诺所有语言都展示更多。只改 Background 副本，不改 Turn record、精确 Inspect/Search 或本轮只降不升的档位规则。

#### 3. 模型可见上下文呈现效果示例（Session L1 & L2）

- **L1 压缩轮次（目标呈现示意，非契约快照）**：
  ```text
  Turn · 2026-11-28 · answered
  Reference: session:turn/2026-11-28/2

  User input · session:turn/2026-11-28/2#input/0
  请排查归档工作区长报告在 Memory Reflection 中读取不全的原因并给出修复方案。

  Agent reasoning action · session:turn/2026-11-28/2#action/1
  core.reason · success
  Request: {}
  Result: summary:
  ArchivedWorkspaceSegment.inspect truncates at 8192 chars via read_text_prefix before DisclosurePage pagination.

  Agent answer · session:turn/2026-11-28/2#output
  已定位根因：ArchivedWorkspaceSegment.inspect 先调用 view.read_text 读取了 8192 字符前缀，再交给 DisclosurePage 按 8000 字符分页，导致超出 8192 字符的后半部分永远无法通过 continuation 翻页获取。
  <...前 ~390 tokens 的关键分析上下文完整保留...>
  ...
  <...后 ~210 tokens 的最终结论与验证结果完整保留...>
  建议直接让 WorkspaceArchiveView.inspect 复用 WorkspaceReader.inspect_text，统一支持全文分页、行号/标题片段与非文本元数据页。
  References: workspace:notes/reflection-audit.md
  Excerpt; inspect the reference for the retained facts.

  action_summary: workspace.search ×1 (success), workspace.inspect ×2 (success), core.reason ×1 (success) · session:turn/2026-11-28/2#actions
  ```

- **L2 压缩轮次（目标呈现示意，非契约快照）**：
  ```text
  Turn · 2026-11-28 · answered
  Reference: session:turn/2026-11-28/1

  Input: 请先梳理当前 Context 各段的预算模式与压缩水位配置 ... 并检查小窗口模型下的保底行为。
  Conclusion: 已完成全量 10 个注册段的预算核查 ... 在 32k 窗口下弹性三段由 min_tokens 保底并由全局 reclaim_pressure 兜底。

  History folded; inspect this Turn to recall its interactions.

  milestones: [{"state": "done", "text": "Verified 32k and 262k window pool arithmetic"}]

  resource_refs: ["workspace:notes/context-budget.md"]
  ```

---

### 2.2 `ArchivedWorkspaceSegment` 渐进披露对齐与访问闭环（B2）

#### 1. `WorkspaceReader.inspect_text` 参数泛化与 `WorkspaceArchiveView.inspect` 同构实现

- **复用已有 `WorkspaceReader`，拒绝复制第二套文本切片/分页逻辑**：
  1. 在 `tinysoul/plugins/workspace/inspection/reader.py:51-86` 的 `WorkspaceReader.inspect_text` 中补充两个带默认值的可选参数：
     - `page_ref: str | None = None`（默认使用传入的 `ref`；归档读取时传入内部 `workspace:<rel>[#<fragment>]` 寻址物理文件，同时用 `page_ref="workspace_archive:YYYY-MM-DD/<rel>[#<fragment>]"` 作为返回 `DisclosurePage`、`DisclosureUnit` 及 `continuation` 绑定的公开身份）；
     - `codec_owner: str = "workspace"`（归档读取时传 `"workspace_archive"`，确保与活动工作区的续页令牌严格隔离，互不混用）。
  2. 在 `tinysoul/plugins/workspace/engine.py` 的 `WorkspaceArchiveView` 上实现 `inspect(self, ref: str, *, continuation: str | None = None) -> InspectPage`：
     - 先区分公开身份与物理寻址：拆分 `resource, marker, fragment = ref.partition("#")`，只接受当前视图的 `workspace_archive:{self.day}` 根或其 `/` 分隔的合法子路径。除根外，必须先命中本视图 manifest 的精确记录，再用该记录的 `workspace:` 路径经现有受限 reader 寻址；不据请求日期另开归档，不回退活动 owner。公开页面及其子项、文本单元、覆盖、回忆、续页绑定均使用 `workspace_archive:`，不泄漏作为内部寻址的当日形式。
     - **根目录 `resource == root` 或子目录记录**：
       - 若带 `marker`（`#fragment`），抛出带明确 `feedback` 的 `WorkspaceContractError`；
       - 从不可变的 `self.manifest.resources` 直接筛选直接子项（`item.relative_path.rpartition("/")[0] == parent`），对子目录同样统计其直接子项生成 `Directory: X dirs, Y files`（空目录为 `Directory, empty`），构造 `DisclosureUnit(child_archive_ref, name, summary, {...})` 并通过 `DisclosurePage(resource, "children", title=resource, content=units).render(codec=OpaqueContinuationCodec(owner="workspace_archive", operation="inspect_directory"), max_chars=self.max_inspect_chars, continuation=continuation, binding={"day": self.day})` 分页返回；
     - **文本文件（`WorkspaceResourceKind.TEXT`）**：
       - 元数据含公开 `ref`、`title`、资源种类与 `source_day`。将 `record.ref` 和原始片段传给 `inspect_text`，在 reader 内沿现有规则只解码一次片段，复用 `fragment_range`；页和单元使用 `page_ref=ref`，codec owner 为 `workspace_archive`。保留既有 ref、day、操作、内容绑定，不另设令牌协议。
       - 对同一选区按 `self.max_inspect_chars` 逐页返回实际行号与覆盖；拼接正文切片应得到完整选区，包括原先不可达的尾部。reader 仍会全文读取、选段及计算绑定：**返回页有界，不承诺内部流式读取、恒定内存或任意文件耗时**。
     - **非文本资源（`IMAGE` / `DOCUMENT`，含 PDF / `BINARY`）**：
       - 非文本带片段返回 `invalid_ref`；仅元数据的单页没有续页，强传 continuation 返回 `invalid_continuation`；
       - 否则返回 `"metadata"` 页，向模型清晰展示资源类型、MIME 与字节大小，并附只读归档说明（不诱导模型调用仅面向今日 `workspace:` 的转换动作）。
  3. `ArchivedWorkspaceSegment.inspect`（`projection.py:224-320`）精简为薄适配层：
     - 校验 `query is None`（非空仍报 `QUERY_UNSUPPORTED`）与 `self._view is not None`；
     - 在 `JoinedOperations` 中执行 `view.inspect(ref, continuation=continuation)`；
     - 按下表在归档适配边界完成映射，局部错误由 `core.context.inspect` 返回失败 ActionResult；不根据原始异常字符串猜类型，不在通用 Kernel 增加 Workspace 特判。
     - 清理 `prompts/plugins/workspace.py` 中不再有消费者的 `ARCHIVED_RESOURCE_CANNOT_BE_READ_AS_TEXT`、`INVALID_ARCHIVE_CONTINUATION` 与 `archived_text_title`。

| 请求或故障 | 预期出口 |
| --- | --- |
| 未绑定视图、合法 ref 属于别日、manifest 无此记录（`WorkspaceNotFoundError`） | `ContextInspectRequestError(UNKNOWN_REF)`；不从磁盘兜底查找 |
| 非法路径、根/目录带 `#`、文本片段越界或标题不存在 | `INVALID_REF`。尤其要在**选段边界**处理 `fragment_range()` 抛出的 `SearchFailure(INVALID_REQUEST)`；它不是 `WorkspaceContractError`，若漏接，`TurnSegments.inspect()` 会将其升级为 `ContextInvariantError` |
| 续页与 ref、片段、日期、内容或 owner 不匹配；单页预算不足 | `ContinuationError` 复用 `inspect_continuation_error()`：分别是 `INVALID_CONTINUATION`、`PAGE_BUDGET_TOO_SMALL`；不静默重读首页 |
| 对归档段指定 `query` | 继续 `QUERY_UNSUPPORTED`，不为归档新增 Search/Query 能力 |
| 已命中记录但读取发生真实 I/O 故障、归档存储不变量失败 | `WorkspaceIOError` / `WorkspaceInvariantError` 经 `RuntimeWorkspaceBridge`；不伪装为引用不存在或参数错误 |

#### 2. 模型可见上下文与工具文案精确定义

1. **`tinysoul/prompts/plugins/workspace.py` 目录头与归档元数据提示**：
   ```python
   def directory_header(root: str) -> str:
       """Consumer: Workspace Working/archived projection."""
       if root.startswith("workspace_archive:"):
           return (
               f"Archived Workspace directory ({root} · read-only target-day "
               "evidence; inspect via core.context.inspect)"
           )
       return f"Workspace directory ({root})"

   ARCHIVED_INSPECT_METADATA_ONLY = (
       "Metadata only; archived non-text bodies are not read inline by "
       "core.context.inspect."
   )
   ```
   - **Memory Reflection 中模型同时看到的两个工作区段对比**：
     - **`Background` 槽位（`order=60`，`label="workspace_archive"`）**：
       ```text
       Archived Workspace directory (workspace_archive:2026-11-27 · read-only target-day evidence; inspect via core.context.inspect)
       - workspace_archive:2026-11-27/notes (Directory: 0 dirs, 2 files, 2 files in subtree)
         - workspace_archive:2026-11-27/notes/architecture.md (Text markdown, 18.4 KB)
         - workspace_archive:2026-11-27/notes/diagram.png (Image image/png, 42.1 KB)
       - workspace_archive:2026-11-27/jobs (Directory: 1 dirs, 0 files, 3 files in subtree, collapsed; inspect to expand)
       ```
     - **`Working` 槽位（`order=20`，`label="workspace"`）**：
       ```text
       Workspace directory (workspace:)
       No resources.
       ```
     历史证据用 `core.context.inspect` 在绑定日期内翻页或选段；当日工作台仍使用该 profile 实际可用的 `workspace.*` / `execution.*`。以上为呈现示意，不依赖模型总能选对工具。

2. **`tinysoul/assets/common/configs/action/catalog/core/actions/context_inspect.toml` 工具说明对齐**：
   - `[tool].description` 更新为：
     ```toml
     description = "Follow Context clues to bounded detail and child references, or locate evidence within a reference using query. Supports current Turn trace, prior-Turn Session Map, and bound workspace_archive references."
     ```
   - `[tool.schema.properties.ref].description` 更新为：
     ```toml
     description = "A visible turn:trace ref, session:map entry point, Session topic/annotation/history directory, Turn or factual occurrence ref, or a bound workspace_archive ref (with optional #L10-L20 or Markdown heading fragment for archived text)."
     ```
   - `[semantic].avoid_when` 第 2 条更新为：
     ```toml
     "Should use home/memory/workspace inspect for home:, memory:, and active workspace: references",
     ```
   - 效果：共用的工具说明会变化，读取权限不会。普通 User Turn 无归档段；Memory Reflection 的目录头和工具说明给出一致的归档读取入口。

#### 3. `workspace_archive:` 引用身份与宿主解析闭环

1. **`WorkspaceEngine.canonical_archive_reference`（`tinysoul/plugins/workspace/engine.py`）**：
   - 使用既有身份端口签名 `(resource, fragment, source_day) -> ResourceTarget`。目标日期由 ref 中的规范 `YYYY-MM-DD` 决定（`CalendarDay.parse(...).value`），**不是**引用出现的 `source_day`。根对应 `ResourceTarget("workspace:", "", parsed_day)`，不能带片段；子路径用 `WorkspaceRef.parse` 校验，返回 `ResourceTarget("workspace:<rel>", fragment, parsed_day)`。格式错误转为 `ReferenceError`。此步骤不访问 manifest/文件，也不据语法判断子路径是文件还是目录；允许比较身份不等于确认目标存在。
   - 在 `tinysoul/agent/composition/builder.py:563-569` 的 `references.bind(...)` 增加 `"workspace_archive": workspace.canonical_archive_reference`。
   - **收益**：在 Memory Reflection 中，目标日 Session 记录里的 `workspace:notes/architecture.md`（`source_day=2026-11-27`）与 `workspace_archive:2026-11-27/notes/architecture.md` 解析到完全相同的 `ResourceTarget("workspace:notes/architecture.md", "", date(2026, 11, 27))`，`core.context.search` 的 `backlinks` 可直接查出目标日哪些对话轮次引用过该归档文件。
2. **`AgentRuntimeServices.resolve_resource()`（宿主 `GET /v2/resources/resolve`）**：
   - 保留现有 `turn_id` 与可选 `day` 的**来源**一致性校验；两者冲突仍拒绝。绝对归档 ref 单独走上述身份解析；嵌入日期是 locator 的**目标**日期，不被执行日覆盖。宿主沿现有响应返回 `kind="workspace"`、`capabilities=["read"]` 和带目标日的 `ResourceLocator`，保留原始片段供导航；不返回文件内容。不会更改非归档 ref 或扩展相对路径解析规则。
   - **双日示例**：11 月 28 日的 Turn 打开 `workspace_archive:2026-11-27/notes/report.md#L10`；模型页、回忆和下一次 Inspect 的 ref 始终是该归档 ref。宿主返回 `{kind: "workspace", locator: {ref: "workspace:notes/report.md#L10", day: "2026-11-27"}, capabilities: ["read"]}`。即使 28 日也有同名文件，不能命中其反链或读取其正文。归档根映射为 `{ref: "workspace:", day: "2026-11-27"}`，供客户端查看该日 manifest，不作为 `resource` / `blob` 文件目标。
   - 身份解析、授权与读取分别验收：能生成 locator 不授予模型跨日能力；模型仍须有绑定的只读视图，鉴权宿主读取仍走既有日级服务。同步 `docs/design/references.md` 与 `docs/endpoint/{inspection,workspace}.md`，纠正引用设计中将活动 `workspace:` 根仅解释为 cwd 的旧说明。

---

### 2.3 无状态目录树折叠摘要透出（B3）

1. **`tinysoul/kernel/context/segments/protocol.py` & `collection.py` 协议解耦**：
   - 在 `protocol.py` 定义单方法运行时可检查协议 `CompactedSegment`（仅含 `def compaction_summary(self) -> str: ...`），令 `CompressibleSegment(CompactedSegment, Protocol)` 继承它（并在 `segments/__init__.py` 导出）；
   - `collection.py:287-292` 的 `TurnSegments.summaries()` 改为判断 `isinstance(item.segment, CompactedSegment)`；`budgets()` 与 `compact()` 仍只针对 `CompressibleSegment`，确保无状态段绝不卷入动态水位修改或全局压力回收。
2. **`tinysoul/plugins/workspace/projection.py` 折叠统计与摘要格式**：
   - 将 `directory_text(...)` 改为 `directory_projection(manifest, max_tokens, depth, *, root="workspace:") -> DirectoryProjection`，返回不可变的 `text`、`compaction_summary`。活动段和归档段是现有两个生产调用点，均改为消费该结果；不保留无消费者的文本包装。
   - 统计口径严格对应本次实际渲染树中被折叠的内容：
     - `collapsed_dirs`：遍历**最终选中、实际输出**的条目时，按“是目录、有直接子项、不在 `expanded`”计一次。不解析模型文字；预算试算期间的行、空目录、被省略根项及隐藏子树内部的目录均不计；
     - `omitted`：顶层因超出 `max_tokens` 被折叠为 `... (+N root items folded; ...)` 的根项数；
     - 摘要文案生成规则（全未折叠时返回 `""`，使 `ContextOverview` 中 `compressed` 为 `False`）：
       - 仅子目录折叠：`f"{collapsed_dirs} dir collapsed"`（单数）或 `f"{collapsed_dirs} dirs collapsed"`（复数）；
       - 仅根项折叠：`f"{omitted} root item folded"` 或 `f"{omitted} root items folded"`；
       - 两者同时存在：`f"{collapsed_dirs} dirs collapsed, {omitted} root items folded"`（单复数自适应）。
   - `WorkspaceSnapshot` 同时持有资源事实和准备好的 `DirectoryProjection`；归档段在 open 时从绑定的 manifest 得到同类投影。`render()` 与 `compaction_summary()` 分别读**同一份**已安装文本和摘要；无绑定/尚无快照时摘要为空。Overview 不触盘、不重算树，不触发回收。
   - 从真实 HTTP 契约流程重新采集 `docs/endpoint/contracts/examples/context-overview.json`；保留既有字段。用可控目录树在 owner 测试断言计数，HTTP 验证实际投影与 `compressed == bool(summary)` 一致；不把某个目录名、折叠数或英文措辞写成固定 HTTP 契约。

---

## 3. 受影响文件清单

1. **基础设施与内核段协议**：
   - `tinysoul/infra/tokens.py`（新增 `excerpt_text_tokens`）
   - `tinysoul/kernel/context/segments/protocol.py`、`tinysoul/kernel/context/segments/__init__.py`、`tinysoul/kernel/context/segments/collection.py`（拆出 `CompactedSegment` 并在 `summaries()` 消费）
2. **Session 背景摘录**：
   - `tinysoul/plugins/session/views/background.py`（L1/L2 接入 `excerpt_text_tokens`）
3. **Workspace 归档披露、提示词与引用解析**：
   - `tinysoul/plugins/workspace/inspection/reader.py`（`inspect_text` 支持可选 `page_ref` 与 `codec_owner`）
   - `tinysoul/plugins/workspace/engine.py`（`WorkspaceArchiveView.inspect`、`WorkspaceEngine.canonical_archive_reference`）
   - `tinysoul/plugins/workspace/projection.py`（`ArchivedWorkspaceSegment.inspect` 委托、`DirectoryProjection` 与 `compaction_summary()`）
   - `tinysoul/prompts/plugins/workspace.py`（`directory_header` 归档提示、`ARCHIVED_INSPECT_METADATA_ONLY`，清理无消费者旧常量）
   - `tinysoul/assets/common/configs/action/catalog/core/actions/context_inspect.toml`（补齐 `workspace_archive:` 描述与 `avoid_when` 精确范围）
   - `tinysoul/agent/composition/builder.py`（`ReferenceResolver` 绑定 `"workspace_archive"`）
   - `tinysoul/agent/services.py`（`resolve_resource` 复用 Workspace 身份端口，保留来源校验，返回目标日 locator）
4. **文档、契约样例与测试**：
   - `docs/design/{references,workspace,session,context}.md`（按实际变更微调同步）
   - `docs/endpoint/{inspection,workspace}.md`、`docs/endpoint/contracts/examples/context-overview.json`（说明归档定位、读取边界与摘要含义，样例取自真实响应）
   - `tests/infra/test_tokens.py`（测试中英混合、代码换行对齐、超小预算边界的 `excerpt_text_tokens`）
   - `tests/plugins/session/test_session_engine.py`（测试 L1 英文/中文 >600 tokens 头尾保留、不生成多余 `narrative`、问答不截断与 L2 token 摘录）
   - `tests/plugins/workspace/test_projection.py`（用固定归档视图验证公开 ref、选区覆盖、局部失败、元数据与令牌；用可控树验证活动/归档摘要）
   - `tests/agent/test_reflection.py`（真实情景装配、两个日期下的同名文件、归档 Inspect 与 Session 反链）；`tests/gateway/endpoint/test_contracts.py`（通过 ASGI HTTP 验证 resolve 与 Overview，采集交接样例）

---

## 4. 分阶段实施与验证方案

| 阶段 | 实施内容 | 验证重点 |
| --- | --- | --- |
| **B1：摘录** | 先测纯函数，再经 `fit()` / `render_background()` 验证模型实际看到的 L1/L2 | 空串、零/负、极小、恰等于及刚超过预算；中英文混合和多行代码，连省略符不超 `max(0, max_tokens)`。L1 保留首尾、不重复写 `narrative`；问答完整或整轮降档，`#actions` 仍可 Inspect；原记录及同轮单调降档不变 |
| **B2：读取与身份** | 先跑绑定视图的 owner 用例，再用 Memory Reflection、普通 User Turn 和宿主 HTTP 验证入口 | 归档文本超过 20,000 字符，逐页拼接等于完整选区且尾标可达；`#L10-L20`、重复标题 slug 返回正确行号。目录只列直接子项并计数；图片/PDF/二进制只回元数据。逐项覆盖 §2.2 的失败出口，错日/错片段/活动令牌不能串用；User Turn 和无归档绑定的 Reflection 不得读归档正文 |
| **B2：双日交接** | 用“昨日/今日同路径、内容和来源引用不同”的 fixture 测试读取、反链与 HTTP locator，不以纯解析单测替代 | 昨日归档页与回忆不泄漏活动 ref；按昨日 anchor 检索只命中指向昨日的真实引用。携带执行日 `turn_id` 的 resolve 仍定位到昨日文件和片段；来源 `day` 与 `turn_id` 冲突仍拒绝；根定位到昨日目录 |
| **B3：折叠摘要** | 在活动与归档目录覆盖无折叠、空目录、低优/深度折叠、仅省略根项及混合情况 | 可见非空折叠目录只计一次、未渲染子树不重复计；根省略数独立。无折叠摘要为空。Overview 可报告折叠，但两段仍是固定预算、不参与 `RECLAIM` |
| **B4：交付** | 同步设计与 Endpoint 文档，采集真实 Overview 样例；核对两个下游计划使用的 ref/locator 与字段 | 不新增 HTTP 路由、响应字段或存储版本；基线复现与未来验收分别记录。完成全部门禁再标 `done`、归档 |

**审阅证据，不是实施验收**：在 `57c6b3ca` 复现了 §1 的 601 → 172 tokens、归档 20,013 → 8,192 字符，以及对已有文件片段和 PDF 返回 `unknown_ref`。当时四个现有测试文件（`test_tokens.py`、`test_projection.py`、`test_session_engine.py`、`test_references.py`）共 23 项通过；它们不能证明上述缺陷已修复。

**实施后的验证顺序**（新增用例放入 §3 对应文件，集成路径用 Full 筛选）：

```powershell
uv run --locked --extra dev python scripts/test.py tests/infra/test_tokens.py tests/plugins/session/test_session_engine.py tests/plugins/workspace/test_projection.py tests/infra/test_references.py
uv run --locked --extra dev python scripts/test.py --suite full tests/agent/test_reflection.py tests/gateway/endpoint/test_contracts.py
uv run --locked --extra dev python scripts/test.py
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

---

## 5. 实施准入与下游交接

三项变更分别改字段摘录、归档披露、只读展示摘要，不改变 Session 持久事实、活动 Workspace 写权限或 Context 压缩策略。实施证据与完整门禁见文首复核表。

前端可提前按既有结构开发；实际联调以 B4 的 HTTP 响应和文档为准。Workspace 前端计划仍须识别 `workspace_archive:`、保留目标日和片段、将根打开为目录；Context 前端计划仍须消费 `compaction.summary`。后端不替客户端实现这些跳转，也不因前端显示需求扩展模型的读取权限。
