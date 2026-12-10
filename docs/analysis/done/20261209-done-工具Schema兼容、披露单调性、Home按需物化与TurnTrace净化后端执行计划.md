# 工具 Schema 兼容、披露单调性、Home 按需物化与 TurnTrace 净化后端执行计划

- 日期：2026-12-09
- 状态：`done`（后端；实施差异、门禁与未验证项见 §7。§1–6 为立项方案。）
- 关联样本：`reference/traces/turn-trace-2026-12-09-1.zip`（Turn `2026-12-09/1`）
- 关联前端对接计划：[20261209 披露行数、转换指标与轨迹导出前端对齐执行计划](../20261209%20披露行数、转换指标与轨迹导出前端对齐执行计划.md)
- 依据：[AGENTS.md](../../../AGENTS.md)、[Action 设计](../../design/action.md)、[检索设计](../../design/action-model-retrieval.md)、[Agent Home 设计](../../design/agent_home.md)、[Context 设计](../../design/context.md)、[Loop 设计](../../design/loop.md)、[Workspace 设计](../../design/workspace.md)、[Endpoint 浏览与读取协议](../../endpoint/inspection.md)

---

## 1. 背景与提炼的系统级问题

近期围绕“按引用打开，按书签翻页；按 Job 读新增输出”与 `foldable` 双层投影开展的重构，已在真实多轮长文阅读任务中验证了主干心智的有效性（零 Phase 协议失败、12 字符短书签连续续读稳定、同工具集阶段前缀缓存命中率 >80%）。同时，从真实运行轨迹向底层代码追查，暴露出 **5 项具有普遍性的系统级问题**（不局限于单类文档或单一任务）：

| 编号 | 模块归属 | 现象提炼 | 精确代码根因 |
| --- | --- | --- | --- |
| **P1** | `kernel/retrieval`、`kernel/action`、Action Catalog | 在部分 OpenAI 兼容网关/受限解码链路（如 `opencode` 路由）中，`*.inspect` 的整数参数 `max_chars` 被持续编码为字符串 `"12000"`（即便上一轮明确返回类型报错，下一轮仍无法输出整数），`*.search` 的对象参数 `source` 被整体序列化为 JSON 字符串；而同轮具有顶层 `properties` 的工具（数组、嵌套对象数组）均输出正常。同时失败反馈暴露内部路径名 `params.`，并在明确走首读分支时拼入无关分支 `Alternative: Missing required action parameter: params.continuation`。 | 5 个 `*.search`（[policy.py](../../../tinysoul/kernel/retrieval/policy.py) `retrieval_schema()`）与 6 个 `inspect`/`diff` TOML 根级仅声明 `{"type": "object", "oneOf": [...]}`，**缺失根级 `properties`**（嵌套 `source`/`scope`/`steps.items` 亦存在无 `type`/`properties` 的裸 `oneOf`），导致依赖 `parameters.properties` 提取字段类型的网关/解码器丢失非字符串类型约束。[schema.py](../../../tinysoul/kernel/action/catalog/schema.py) 先跑 `oneOf` 再跑对象属性校验，且根路径硬编码为 `"params"`。 |
| **P2** | `kernel/retrieval/disclosure.py`、`plugins/workspace`、`plugins/capabilities/resource` | Workspace / Home / Memory 读取长度处于 ~3.9 KB–7.6 KB 区间的完整文件或 `#L` 片段时，返回页恒定停在 `N-1 of N`（截掉末尾 1 个字符），被误判为 `partial item` 并额外签发一个只剩 1 字符的 `continuation` 书签；此外 `Coverage` 仅给总字符数未给总行数，与 `#L<start>-L<end>` 行号寻址坐标系脱节，且文档转换动作返回原始 JSON 信封、缺少产出行数/字符数线索。 | [reader.py](../../../tinysoul/plugins/workspace/inspection/reader.py) 与 `inspect_document` 构造 `DisclosureUnit(..., selected, {"text": selected})`；[disclosure.py](../../../tinysoul/kernel/retrieval/disclosure.py) `DisclosureSlice.to_json()` 在 `complete=True` 时合并 `{**self.unit.data, "narrative": self.unit.text}` 将全文**双份序列化**（`2N > 8192`），退入 `0..N-1` 二分后 `complete=False` 只写单份 `"text"`（`N-1 < 8192`），破坏了 `fits()` 的单调性。 |
| **P3** | `core.answer` / `core.reason` Catalog 与 `core` Domain Skill | 长上下文汇总轮次中，模型在 Phase 2 调用 `core.answer(guide_blocks=...)` 时将数千字完整回答草稿（含全部数据、公式、段落）预写进 JSON 参数，随后 Phase 3 内部 LLM Task 携带完整 Context 再重写一遍全文，导致终轮单轮耗时与输出 token 翻倍。 | [answer.toml](../../../tinysoul/assets/common/configs/action/catalog/core/actions/answer.toml)（及同类 `reason.toml`）仅在可选参数 `input_blocks` 中提及自动包含当前 Context，`[tool.description]` 与必填 `guide_blocks` 未阐明 Phase 2（结构/重点指令）与 Phase 3（自动读取完整 Context 与表达规约成文）的分工，`core` 域亦无 `DOMAIN.md`。 |
| **P4** | `plugins/home`、`kernel/registration` | 新项目首次运行或 Home Reflection 清理空 overlay 后的首个 Turn，启动阶段连续触发 8 次 `runtime.trap`（`home.runtime_copy_required`），每次仅物化 1 个默认 Agent Top 文件便中断并重跑整轮 `open_segments()`；挂载未物化的 domain/action skill 时同样触发跨帧 Trap 重试。 | [engine.py](../../../tinysoul/plugins/home/engine.py) `_runtime_read_path` 在常规读取未物化文件时抛 `AgentHomeRuntimeCopyRequired`，跨模块绕经 `RuntimeTrap` 回调同一个 `AgentHomeEngine.ensure_runtime_copy` 单文件复制后重放整帧。此外 `PluginTrapHandler` 在全仓仅此一处消费。 |
| **P5** | `kernel/context`、`kernel/loop`、`plugins/workspace` | ① Phase 1 同批多次 `set_todo`/`set_milestone` 在 `TurnTrace` 逐条生成原始 `{"kind": "plan_changed", "patch": ...}` JSON 消息，将长 milestone 正文与 `Working.plan` 双重携带；② 当前 Turn 自身同步文件写操作在 `ActionResult` 之后立即产生一条带内部 `event_id` 的 `{"kind": "environment_event", "topic": "workspace.changed"}` JSON 回声；③ `TurnTraceHeap.fold_overlays()` 一旦触发压缩即无视 `required_tokens` 一次性清空本轮全部已解锁 overlay，造成热读上下文断崖式丢失。 | `ContextEngine.consume_signal_batch` 按每条 `SIGNAL_WORKING_PATCH` 单独发完整 JSON patch；`TurnRunner._consume_inbox` 未区分“自身动作触发的静默 Working 同步订阅”与“外部/异步环境事件”，且直接倾倒内部 JSON；`fold_overlays()` 未接入 `required_tokens` 水位目标。 |

---

## 2. 总体改进思路与架构边界

1. **工具 Schema“顶层属性树完备 + `oneOf` 约束互斥”双保证**：
   - 对齐 [execution/actions/run.toml](../../../tinysoul/assets/common/configs/action/catalog/execution/actions/run.toml) 已验证形态：所有带互斥分支的 Object Schema（根级与嵌套 `source` / `scope` / `steps.items`）均显式声明 `type = "object"`、`additionalProperties = false` 与完整 `properties` 字段类型表，同时保留 `oneOf` 约束合法参数组合。不引入针对特定供应商的 wire 层私有 Schema 降级器。
   - 本地校验改为**先校验已声明字段本身的类型、边界与未知字段，再校验 `oneOf` 组合关系**，并消除根级内部变量名前缀 `params.`，使单字段类型错误直接定位到具体字段。
2. **恢复 `DisclosurePage` 预算判定的严格单调性并统一行号坐标系**：
   - `DisclosureSlice.to_json()` 在完整项的 `unit.data` 已承载相同 `"text"` 正文时不再重复注入第二份同值 `"narrative"`，保持现有 `items[0]["text"]` 与结构化事实 `historical["narrative"]` 双侧契约完全兼容。
   - 为文本 `DisclosureUnit` 补充展示型 `total_lines`（不纳入书签内容指纹，避免文件尾部追加使既有前段选区书签误失效），使 `Coverage` 输出 `lines <start>–<end> of <total_lines>`，与 `#L` 引用寻址直接对齐。
   - 资源转换结果从已解码内存中提取 `markdown_lines` 与 `markdown_chars`，提供清爽的 `model_text` 正向叙事。
3. **保持 `core.answer` 单一内部生成架构，以轻量契约提示收敛双重成文**：
   - 不增加 `core.answer(text=...)` 双模式分支（保留 `home:mount/action/core/answer` 局部挂载隔离、独立模型用途绑定与纯文本免转义优势），通过在 `answer.toml`、`reason.toml` 与新增轻量 `skills_domain/core/DOMAIN.md` 中明确“下游任务自动享有完整 Context，`guide_blocks` 只写提纲/重点/交接指令”，消除 Phase 2 预写全文的动机。
4. **Home 运行时副本收敛为 owner 读路径内原子物化，清理无消费者 SPI**：
   - `AgentHomeEngine._runtime_read_path` 直接在 `HomeOverlayManager` 的 `RLock` 保护下按需调用 `ensure_copy(relative)` 完成物化并返回运行时路径；UI 无副作用浏览（`_browse_paths`）与 `home.inspect`/`home.search` 源回退行为保持不变。
   - 干净移除已无生产者的 `AgentHomeRuntimeCopyRequired` / `HOME_RUNTIME_COPY_REQUIRED` / `AgentHomeRuntimeCopyTrapHandler` 及全仓再无其它消费者的 `PluginTrapHandler` SPI，符合 [AGENTS.md](../../../AGENTS.md)“只有具有仓库内真实消费者的 SPI 才加入协议”与死抽象清理原则。
5. **`TurnTrace` 轻量叙事化与按需 FIFO 渐进折叠**：
   - **同批计划变更合并**：`ContextEngine.consume_signal_batch` 将同一信号批次内通过校验的所有 `WorkingPatch` 汇总为**至多 1 条**单行纯文本 `phase_note`，仅记录变更的 milestone 键名与 todo 状态转换，不重复抄录 `Working.plan` 已持有的长正文。
   - **环境事件单行叙事与自身同步回声抑制**：`TurnEventSubscription` 增加 `record_trace_note: bool = True`；Turn profile 注入给本轮 Action 的 `WorkspaceService` 使用专属来源标识 `WORKSPACE_ACTION = "workspace.action"`（与 `subagent.connections` 同设为 `record_trace_note=False`），保持 `ObservationEvent("workspace.changed")` 与 `Working.workspace` 树刷新完全不变，同时不再向 `TurnTrace` 追加自身同步动作的冗余环境回声。外部文件监听（`workspace.fswatch`）、外部 SDK/UI 写入（`workspace.owner`）、Job 与 Timer 事件仍记录入 `TurnTrace` 及 `Session.notes`，但统一投影为不含内部 `event_id` 的精炼单行文本叙事。
   - **FIFO 按需折叠**：`TurnTraceHeap.fold_overlays(required_tokens=...)` 按时间顺序（最旧优先）折叠已解锁的 `visible_overlay`，回收量达到 `required_tokens` 即停止，保留近期热读页面。

---

## 3. 模型可见文案与上下文结构完整设计

本节完整列出计划涉及的所有模型可见文本、Schema 描述与消息结构。固定代码文案按 owner 归口至 `tinysoul/prompts/`，可编辑工具/技能语义保留在 Action Catalog 与 Home 资产中。

### 3.1 Action 参数校验反馈（`tinysoul/prompts/kernel/action.py`）

消除内部根路径前缀 `params.`（根对象统称 `action arguments`，字段直接显示如 `'max_chars'`、`'source.query'`、`'guide_blocks[0].text'`）：

```python
def parameter_type_mismatch(
    *, path: str, expected_type: str, actual_type: str
) -> str:
    if not path:
        return (
            f"Action arguments must be {expected_type}; received {actual_type}. "
            "Follow the tool definition."
        )
    return (
        f"Action parameter '{path}' must be {expected_type}; received {actual_type}. "
        "Follow this field's tool definition."
    )


def parameter_variant_mismatch(
    *, path: str, matches: int, details: tuple[str, ...]
) -> str:
    target = f"Action parameter '{path}'" if path else "Action arguments"
    verb = "matches" if path else "match"
    if matches:
        return (
            f"{target} {verb} {matches} variants; "
            "choose exactly one form from the tool definition."
        )
    suffix = f" {' Alternative: '.join(details)}" if details else ""
    return f"{target} {verb} no declared variant.{suffix}"


def missing_parameter(*, name: str) -> str:
    return f"Missing required action parameter: '{name}'."


def unexpected_parameter(*, name: str) -> str:
    return f"Unexpected action parameter: '{name}'."
```

其余边界函数（`parameter_enum_mismatch`、`parameter_below_minimum`、`parameter_above_maximum`、`parameter_size_below_minimum`、`parameter_size_above_maximum`、`parameter_must_be_object`、`parameter_must_be_array`）同步对非空 `path` 使用 `'{path}'` 并在句末补齐句号。

**改动前后模型可见效果对比**：
- 改动前：`Action parameter params matches no declared variant. Action parameter params.max_chars must be integer; received string. Follow this field's tool definition. Alternative: Missing required action parameter: params.continuation`
- 改动后：工具定义明确提供字段类型；传错类型时直接反馈 `Action parameter 'max_chars' must be integer; received string.`，不保证所有第三方解码器都遵循 Schema。

### 3.2 统一续读参数描述与 6 个 `inspect` / `diff` 工具 Schema

6 个 TOML（`workspace/actions/inspect.toml`、`home/actions/inspect.toml`、`home/actions/diff.toml`、`memory/actions/inspect.toml`、`core/actions/context_inspect.toml`、`expand/actions/inspect.toml`）统一采用“根级 `properties` + `additionalProperties = false` + `oneOf` 互斥分支”结构。以 `workspace.inspect` 为例：

```toml
[tool.schema]
type = "object"
additionalProperties = false
oneOf = [
    { type = "object", required = ["ref"], additionalProperties = false, properties = { ref = { type = "string", minLength = 1 }, max_chars = { type = "integer", minimum = 512 } } },
    { type = "object", required = ["continuation"], additionalProperties = false, properties = { continuation = { type = "string", minLength = 1, maxLength = 16 } } },
]

[tool.schema.properties.ref]
type = "string"
minLength = 1
description = "Exact Workspace reference; text may include #L10-L20 or a Markdown heading fragment."

[tool.schema.properties.max_chars]
type = "integer"
minimum = 512
description = "Optional page budget as an integer, capped by the Workspace read limit."

[tool.schema.properties.continuation]
type = "string"
minLength = 1
maxLength = 16
description = "Opaque bookmark from a previous workspace.inspect or workspace.compose page; pass alone without ref or max_chars."
```

5 个 `*.search` 的 `retrieval_schema()`（`tinysoul/kernel/retrieval/policy.py`）根级同步补充：
- `type = "object"`、`additionalProperties = False`
- `properties`：包含 `source`（显式带 `"type": "object"`、合并各启用 `SourceKind` 字段的 `properties` 与 `"oneOf": source_variants`）、`exclude_refs`、`steps`（`items` 显式带 `"type": "object"`、合并各启用 `OperationKind` 字段的 `properties` 与 `"oneOf": steps`）、`page`，以及 `continuation`（`{"type": "string", "minLength": 1, "maxLength": 16, "description": prompt_text.SEARCH_CONTINUATION_DESCRIPTION}`）
- `oneOf`：`[request, continuation_variant]`
- `scope_schema()` 在 `resource_scope=True` 时同步补充外层 `"type": "object"`、`"additionalProperties": False` 与 `"properties": {"kind": ..., "ref": ...}`。

其中 `tinysoul/prompts/kernel/retrieval.py` 新增固定参数描述常量：

```python
SEARCH_CONTINUATION_DESCRIPTION = (
    "Opaque bookmark from a previous page of this search action; "
    "pass alone without source, steps, exclude_refs, or page."
)
```

### 3.3 披露页行号范围与文档转换结果叙事

1. **披露范围文案（`tinysoul/prompts/kernel/retrieval.py`）**：

```python
def inspect_range(
    *,
    start: int,
    end: int,
    total: int,
    complete: bool,
    first_line: int | None,
    last_line: int | None,
    total_lines: int | None = None,
) -> str:
    if first_line is not None:
        denom = f" of {total_lines}" if total_lines is not None else ""
        lines = f"lines {first_line}–{last_line}{denom}; "
    else:
        lines = ""
    return f"{lines}characters {start}–{end} of {total}; " + (
        "complete item" if complete else "partial item"
    )
```

模型在整文件翻页与 `#L` 片段读取中看到的 `Coverage` 统一变为：
- 整文件首屏：`Coverage: lines 1–127 of 1360; characters 0–7650 of 82386; partial item`
- `#L700-L800` 完整选区（修复 P2 后不再少 1 字符）：`Coverage: lines 700–800 of 1360; characters 0–5776 of 5776; complete item` + 页尾 `End of this selection.`

2. **资源转换成功叙事（`tinysoul/prompts/plugins/capabilities/resource.py`）**：

```python
def conversion_completed(
    *,
    source_ref: str,
    markdown_ref: str,
    converter: str,
    content_status: str,
    markdown_lines: int,
    markdown_chars: int,
    generated_resource_count: int,
    visual_refs: tuple[str, ...],
    warning_codes: tuple[str, ...],
) -> str:
    lines = [
        f"Converted {source_ref} -> {markdown_ref} "
        f"({converter}; {markdown_lines} lines, {markdown_chars} characters; "
        f"content: {content_status}; {generated_resource_count} generated resources)."
    ]
    if visual_refs:
        lines.append("Visual assets for review: " + ", ".join(visual_refs))
    if warning_codes:
        lines.append("Warnings: " + ", ".join(warning_codes))
    return "\n".join(lines)
```

### 3.4 `core.answer` / `core.reason` 工具说明与新增 `core` Domain Skill

1. **`tinysoul/assets/common/configs/action/catalog/core/actions/answer.toml`**：

```toml
[tool]
description = "Synthesize the user-facing response that concludes the current User Turn. The answer task automatically receives the full assembled Context (inputs, trace results, milestones, and persona); pass concise structure, focus, or handoff directives in guide_blocks rather than drafting the full answer here."

[tool.schema.properties.guide_blocks]
type = "array"
description = "Concise outline, focus, tone, or handoff directives for the final answer task. Do not duplicate visible Context evidence or pre-write the full response prose."

[tool.schema.properties.guide_blocks.items.properties.text]
type = "string"
description = "Concise directive for this section or aspect of the final answer."
```

2. **`tinysoul/assets/common/configs/action/catalog/core/actions/reason.toml`**：

```toml
[tool]
description = "Run a focused internal reasoning task over the assembled Context and return a structured JSON object. Keep guide_blocks to concise analytical directives rather than restating visible Context."

[tool.schema.properties.guide_blocks]
type = "array"
description = "Concise analytical questions, criteria, or synthesis directives; the current Context is included automatically."
```

3. **新增 `tinysoul/assets/common/home/skills_domain/core/DOMAIN.md`**：

```markdown
# Core

Use `core.answer` to conclude the current User Turn once the needed evidence, mutations, and checks are in Context, or when progress requires a user decision or handoff. Use `core.ask` instead only when the same Turn should pause for a structured reply and immediately continue. Both `core.answer` and `core.reason` automatically receive the full assembled Context (inputs, visible Trace results, milestones, and persona/action skills): keep `guide_blocks` to concise outline, emphasis, criteria, or handoff directives—never pre-write the full answer body or copy large Context excerpts into `guide_blocks`, and reserve `input_blocks` for brief task-specific framing not already in Context.

Use `core.context.inspect` to read a specific `turn:trace/...`, `session:...`, or bound `workspace_archive:...` reference (`query` performs exact text matching where supported), and pass only `continuation` to turn subsequent pages. Use `core.context.search` when discovering candidates across installed Context or Session history. Use `core.session.organize` to record or refine source-backed topic nodes and relations over completed prior Turns when topic structure shifts.

Use `core.wait` to suspend until a Job, timer, or subscribed environment event arrives, and use `core.job.status` or `core.job.stop` to supervise active Turn Jobs. Resolve or stop all live Jobs before calling `core.answer`.
```

### 3.5 `TurnTrace` 单行 `phase_note` 叙事（`plan_changed` 与 `environment_event`）

1. **同批计划变更合并叙事（`tinysoul/prompts/kernel/context.py`）**：

```python
def plan_updated_note(
    *,
    set_milestones: tuple[str, ...],
    removed_milestones: tuple[str, ...],
    set_todos: tuple[tuple[str, str], ...],
    removed_todos: tuple[str, ...],
) -> str:
    parts: list[str] = []
    if set_milestones:
        parts.append("milestones set (" + ", ".join(set_milestones) + ")")
    if removed_milestones:
        parts.append("milestones removed (" + ", ".join(removed_milestones) + ")")
    if set_todos:
        parts.append(
            "todos " + ", ".join(f"{key}={status}" for key, status in set_todos)
        )
    if removed_todos:
        parts.append("todos removed (" + ", ".join(removed_todos) + ")")
    return "Plan updated: " + "; ".join(parts) + "."
```

- **上下文效果**：同一批次内多次调用 `set_todo` / `set_milestone` 按执行顺序折叠净效果（例如同批先 `set_todo("a", "pending")` 后 `set_todo("a", "in_progress")` 只输出 `a=in_progress`），在 `TurnTrace` 中仅生成 **1 条** `UserMessage(label="phase_note")` 纯文本消息（如 `Plan updated: milestones set (paper_core); todos convert=done, read=in_progress.`），完整内容仅在 `Working.plan` 单一权威位置呈现。

2. **外部/异步环境事件单行叙事（`tinysoul/prompts/kernel/loop.py`）**：

```python
def environment_event_note(
    *,
    event_kind: str,
    topic: str = "",
    source: str = "",
    detail: str = "",
) -> str:
    header = topic or event_kind or "event"
    via = f" via {source}" if source and source != header else ""
    body = f": {detail}" if detail else "."
    if body and body[-1] not in ".!?":
        body += "."
    return f"Environment event ({header}{via}){body}"
```

其中 `TurnRunner._consume_inbox` 按事件载荷提取精炼 `detail`（不暴露内部 `event_id`）：
- Job 事件（含 `job_id`）：`f"job {job_id} reached state {state}"`（若无 `state` 则 `f"job {job_id} updated"`）
- Workspace 外部/SDK 事件（`topic == "workspace.changed"`）：`f"{operation} affected {changed_count} resources ({', '.join(refs[:4])}{f', +{len(refs) - 4} more' if len(refs) > 4 else ''})"`（无 `refs` 时回退 `summary`）
- 其它事件 / Timer：优先取非空 `summary` 或紧凑键值摘要（剔除大块正文）。

---

## 4. 分模块预计改动清单

### W1：工具 Schema 顶层属性补齐与校验反馈优化
- [tinysoul/kernel/action/catalog/schema.py](../../../tinysoul/kernel/action/catalog/schema.py)：
  - `validate_action_params` 传入根路径 `path=""`（子路径由 `_child_path(path, name)` 生成 `name` 或 `f"{path}.{name}"`，数组生成 `f"{path}[{index}]"`）。
  - `_validate_value` 调整为先执行当前节点已声明的 `type`、`enum`、数值/长度边界及 `_validate_object` / `_validate_array`，通过后再执行 `oneOf` 互斥分支匹配。
- [tinysoul/prompts/kernel/action.py](../../../tinysoul/prompts/kernel/action.py)：更新校验提示函数文案（见 §3.1）。
- [tinysoul/kernel/retrieval/policy.py](../../../tinysoul/kernel/retrieval/policy.py) 与 [tinysoul/prompts/kernel/retrieval.py](../../../tinysoul/prompts/kernel/retrieval.py)：
  - `retrieval_schema()` 在根级、`source`、`steps.items` 及 `scope_schema(resource_scope=True)` 补齐 `"type": "object"`、`"additionalProperties": False` 与合并 `properties`，并为 `continuation` 补齐 `maxLength: 16` 与描述文案。
- 6 份 Action Catalog TOML：
  - `tinysoul/assets/common/configs/action/catalog/workspace/actions/inspect.toml`
  - `tinysoul/assets/common/configs/action/catalog/home/actions/inspect.toml`
  - `tinysoul/assets/common/configs/action/catalog/home/actions/diff.toml`
  - `tinysoul/assets/common/configs/action/catalog/memory/actions/inspect.toml`
  - `tinysoul/assets/common/configs/action/catalog/core/actions/context_inspect.toml`
  - `tinysoul/assets/common/configs/action/catalog/expand/actions/inspect.toml`

### W2：披露页单调性修复、总行数展示与文档转换结果叙事
- [tinysoul/kernel/retrieval/disclosure.py](../../../tinysoul/kernel/retrieval/disclosure.py)：
  - `DisclosureSlice.to_json()` 在 `complete=True` 时仅当 `value.get("text") != self.unit.text` 才写入 `"narrative"`，消除纯文本单元的双份正文序列化。
  - `DisclosureUnit` 新增 `total_lines: int | None = None`（不进入 `fingerprint`）；`DisclosureSlice.coverage` 在 `total_lines is not None` 时输出 `"total_lines"`；`coverage_text()` 透传 `total_lines`；`inspect_document()` 传入 `total_lines=len(lines)`。
- [tinysoul/plugins/workspace/inspection/reader.py](../../../tinysoul/plugins/workspace/inspection/reader.py)：`WorkspaceReader.text_selection()` 计算 `lines = text.splitlines(keepends=True)` 并向 `DisclosureUnit` 传入 `total_lines=len(lines)`（`workspace.inspect` 与 `workspace.compose` 首屏预览自动同时受益）。
- [tinysoul/prompts/kernel/retrieval.py](../../../tinysoul/prompts/kernel/retrieval.py)：`inspect_range()` 支持 `total_lines`（见 §3.3）。
- [tinysoul/plugins/capabilities/resource/models.py](../../../tinysoul/plugins/capabilities/resource/models.py)、[service.py](../../../tinysoul/plugins/capabilities/resource/service.py)、[actions.py](../../../tinysoul/plugins/capabilities/resource/actions.py) 与 [tinysoul/prompts/plugins/capabilities/resource.py](../../../tinysoul/prompts/plugins/capabilities/resource.py)：
  - `ResourceConversionResult` 增加 `markdown_lines: int` 与 `markdown_chars: int`，在 `_bundle_writes` 解码校验 UTF-8 Markdown 时一并统计，无需改动子进程 worker JSON 协议。
  - `ResourceConversionExecutor` 在机器 `payload` 中补充 `markdown_lines`、`markdown_chars`，并附带 `conversion_completed(...)` 生成的 `model_text`。
- [docs/endpoint/inspection.md](../../../docs/endpoint/inspection.md)：同步 `DisclosurePage` 完整项 `text`/`narrative` 不重复同值正文的说明及 `coverage.total_lines` 可选字段说明。

### W3：`core.answer` / `core.reason` 引导优化与 `core` Domain Skill
- [tinysoul/assets/common/configs/action/catalog/core/actions/answer.toml](../../../tinysoul/assets/common/configs/action/catalog/core/actions/answer.toml) 与 [reason.toml](../../../tinysoul/assets/common/configs/action/catalog/core/actions/reason.toml)：更新工具与 `guide_blocks` 描述（见 §3.4）。
- 新增 `tinysoul/assets/common/home/skills_domain/core/DOMAIN.md`（见 §3.4）。

### W4：Home 读路径内直接按需物化与死 Trap SPI 清理
- [tinysoul/plugins/home/engine.py](../../../tinysoul/plugins/home/engine.py)：`_runtime_read_path` 在校验非 tombstone、非 symlink 与源文件存在后，直接调用 `self._overlay.ensure_copy(relative).runtime_path`。保留 `ensure_runtime_copy(ref)` 显式方法。
- 移除不再触发的异常与 Trap 组件：
  - 删除 `tinysoul/plugins/home/content/runtime_copy.py`（`AgentHomeRuntimeCopyTrapHandler`）；
  - 从 `tinysoul/plugins/home/{errors.py,failures.py,runtime_bridge.py,plugin.py,__init__.py,background.py,skills/guidance.py}` 与 `tinysoul/plugins/execution/actions.py` 中移除 `AgentHomeRuntimeCopyRequired`、`HOME_RUNTIME_COPY_REQUIRED`、`RUNTIME_COPY_REQUIRED` 与 `runtime_copy_required`；
  - 从 `tinysoul/kernel/registration.py`、`tinysoul/agent/user/runtime.py`、`tinysoul/plugins/reflection/turn/runtime.py` 中移除已无任何仓库消费者的 `PluginTrapHandler`、`PluginProfileExtension.trap_handlers` 与 `install_traps`。
- [docs/design/agent_home.md](../../../docs/design/agent_home.md)：同步运行时副本准备规则为 Home owner 读路径与写路径内部统一通过 `HomeOverlayManager` 原子物化，不再经由跨帧 `RuntimeTrap` 重跑 Turn。

### W5：`TurnTrace` 控制/环境叙事净化与 FIFO 渐进折叠
- [tinysoul/kernel/context/signals.py](../../../tinysoul/kernel/context/signals.py)：`build_trace_phase_note_signal` 与 `parse_trace_append_signal` 支持非空 `str | JsonObject` 作为 `note`（与 `TurnTraceHeap.append_phase_note` 既有签名对齐）。
- [tinysoul/kernel/context/engine.py](../../../tinysoul/kernel/context/engine.py) 与 [tinysoul/prompts/kernel/context.py](../../../tinysoul/prompts/kernel/context.py)：`consume_signal_batch` 汇总同批全部已接受 `WorkingPatch`，生成至多 1 条 `plan_updated_note(...)` 纯文本 `phase_note`。
- [tinysoul/kernel/loop/interaction/events.py](../../../tinysoul/kernel/loop/interaction/events.py)、[tinysoul/kernel/loop/turn.py](../../../tinysoul/kernel/loop/turn.py) 与 [tinysoul/prompts/kernel/loop.py](../../../tinysoul/prompts/kernel/loop.py)：
  - `TurnEventSubscription` 新增 `record_trace_note: bool = True`；
  - `_consume_inbox` 在所有命中该事件的订阅均声明 `record_trace_note=False` 时仅投递段刷新信号，不追加 `TurnTrace` 环境回声；否则调用 `environment_event_note(...)` 记录精炼单行文本 `phase_note`。
- [tinysoul/plugins/workspace/{events.py,engine.py,services.py,plugin.py}](../../../tinysoul/plugins/workspace/plugin.py) 与 [tinysoul/plugins/capabilities/subagent/plugin.py](../../../tinysoul/plugins/capabilities/subagent/plugin.py)：
  - 新增 `WORKSPACE_ACTION = "workspace.action"`；`WorkspaceEngine` 写入口与 `WorkspaceService` 支持可选 `event_source: str = WORKSPACE_OWNER`（默认保持 `WORKSPACE_OWNER`，不影响 SDK/Engine 直接调用及既有测试）；
  - `declare_workspace` 为本轮 Action 注入的 `WorkspaceService` 绑定 `event_source=WORKSPACE_ACTION`，并为其订阅设置 `record_trace_note=False`（`WORKSPACE_OWNER` 与 `WORKSPACE_WATCH` 订阅保持 `record_trace_note=True`）；`subagent.connections` 订阅同步设置 `record_trace_note=False`。
- [tinysoul/kernel/context/builtin/trace.py](../../../tinysoul/kernel/context/builtin/trace.py)：
  - `fold_overlays(self, *, required_tokens: int | None = None) -> int` 按 `_entries` 时间顺序（FIFO）折叠未受保护的 `visible_overlay`，当 `required_tokens == 0` 时折叠 0 条，当 `required_tokens > 0` 时累计回收估算 token 达到 `required_tokens` 即停止；`compact(required_tokens=...)` 传入 `required_tokens=required_tokens`。
- [docs/design/context.md](../../../docs/design/context.md) 与 [docs/design/loop.md](../../../docs/design/loop.md)：同步 `TurnTrace` 轻量叙事投影与 FIFO 按需折叠语义。

---

## 5. 测试更新与验证门禁设计

1. **W1 Schema 与校验测试**：
   - `tests/kernel/action/catalog/test_catalog_loader.py`：断言正式 Catalog 中所有含 `oneOf` 的工具（含编译了 `retrieval_schema` 的 5 个 `*.search` 与 6 个 `inspect`/`diff`）根级均包含非空 `properties` 且 `additionalProperties is False`，同时保留互斥拒绝（如混传 `ref` 与 `continuation` 必失败）；更新字段报错断言（去掉 `params.` 前缀，验证单字段类型错误不再附带无关 `Alternative: Missing ... continuation`）。
2. **W2 披露单调性与转换叙事测试**：
   - `tests/kernel/retrieval/test_bookmarks.py` / `tests/plugins/workspace/test_workspace_engine.py`：新增 5000–7000 字符完整文档与 `#L` 片段回归测试，断言单页 `8192` 预算下一次完整返回（`complete is True`、`next_continuation is None`、不丢失末字符），且 `Coverage` 包含 `lines <start>–<end> of <total_lines>`；验证尾部追加内容不破坏前段 `#L` 选区书签。
   - `tests/plugins/capabilities/resource/`：验证 `convert_with_pypdf` / `convert_with_markitdown` 成功结果的 `payload` 含精确 `markdown_lines` / `markdown_chars` 且 `model_text` 呈现正向可读叙事。
3. **W3 默认 Home 资产验收**：
   - `tests/gateway/project/test_default_home.py`（`--suite full` packaging 验收）：验证新初始化项目包含 `skills_domain/core/DOMAIN.md`，`reconcile_prompt_mounts` 与引用完整性检查全部通过。
4. **W4 Home 直接物化测试**：
   - 更新 `tests/plugins/home/test_home_engine.py`、`tests/kernel/test_registration.py`、`tests/kernel/action/execution/test_hooks_runner.py`（改用通用测试 reason 替代已移除的 `HOME_RUNTIME_COPY_REQUIRED`）：验证冷 `runtime/home` 下 `open_segments()`、`HomeDomainSkillProvider`、`HomeActionSkillProvider` 零 Trap 一次成功物化，且 `browse_catalog(view="effective")` 仍只枚举已物化内容、`home.inspect` 仍不产生写副作用。
5. **W5 `TurnTrace` 净化与 FIFO 折叠测试**：
   - `tests/kernel/context/test_engine.py` & `test_state.py` & `tests/kernel/loop/phases/test_owner_feedback.py`：
     - 验证同批多条 `set_todo` / `set_milestone` 仅生成 1 条纯文本 `Plan updated: ...` `phase_note` 且不含 milestone 长正文副本；
     - 验证 Turn 内 Action 写 Workspace 刷新 `Working.workspace` 但不向 `TurnTrace` 写入冗余 `workspace.changed` `phase_note`，而外部 `workspace.fswatch` / SDK `WorkspaceService` 写入及 Job 事件则生成单行可读 `Environment event (...)` `phase_note`；
     - 验证 3 条已解锁 `foldable` 条目在 `compact(required_tokens=...)` 下按 FIFO 仅折叠最旧条目至满足 `required_tokens`，保留较新条目的 `visible_overlay`。

### 完整本地门禁命令

```powershell
uv run --locked --extra dev python scripts/test.py tests/test_architecture.py tests/kernel tests/plugins/workspace tests/plugins/home tests/plugins/capabilities/resource tests/plugins/session
uv run --locked --extra dev python scripts/test.py
uv run --locked --extra dev python scripts/test.py --suite full
uv run --locked --extra dev ty check
git diff --check
```

---

## 6. 预期整体效果

- **降低跨网关错参和空转的机会**：模型工具定义提供字段类型与合法分支，本地错误能指到实际字段；第三方网关的生成行为不属于本地契约。
- **中等篇幅阅读一次到位、定位精准**：3.9 KB–7.6 KB 文档与片段不再出现“差 1 字符未读完 + 假续页书签”，`lines X–Y of Total` 与转换后的行数/字符数回执让模型可直接按 `#L` 坐标精准定位，无需心算字符/行比值。
- **终轮回答时延与输出成本显著下降**：`core.answer` Phase 2 收敛为百余 tokens 级的结构/重点提纲，避免在 JSON 工具参数与 Phase 3 正文之间把数千字长文写两遍。
- **零冷启动 Trap 风暴与清爽的 `TurnTrace`**：冷 `runtime/home` 首次轮次消除 8+ 次整帧 Trap 重试；`TurnTrace` 告别大块重复 `plan_changed` / 自触发 `workspace.changed` 原始 JSON，并在长轮次水位回收时平滑保留最近阅读的热上下文。

## 7. 实施核对（基线 `c6bd175e`）

| 项 | 实际落点、证据与边界 |
| --- | --- |
| W1 完成 | 六份 Inspect/Diff Catalog 定义和 Search 的公共字段树先声明类型，分支限定字段集合及取值，不在每个分支重复整棵树。已装配的 Phase2 工具、短书签与首读互斥、Memory 文本/文档查询、操作专属 context 均有测试。未对错参做隐式转换；SDK 的宿主续页令牌不受模型书签长度限制。 |
| W2 完成 | `DocumentTextUnit` 按**文档用途**输出单份 `text`，而非比较任意两份字符串；结构化历史仍保留机器事实与 `narrative`。8192 字符预算内，7000 字符全文和 6000 字符选区一次读完；空文档零行；选区外增加行数时模型书签可用并显示新的总行数。Compose 复用同一构造器，外层回执仍计预算。真实 PDF 与 DOCX 转换验证指标与写出正文一致。不是对所有 JSON 信封大小作数学单调性保证。 |
| W3 完成 | `core` 默认域 Skill 随新项目发布，和两个 Catalog 工具一起说明“传指令，不代写”；内部模型仍分别使用自己的输出格式和当前可见 Context。没有新增硬性字数限制或直写模式。已有自定义项目须自行合并 Catalog/Home。 |
| W4 完成 | Home 本次读取经 overlay manager 准备副本；顶层、资源、域和动作 Skill 的冷读不需先捕获异常重放。有效副本复用，浏览、检索和 Inspect 保持只读。清除了 Home 专有异常/reason/handler、插件 Trap SPI 及两条装配路径；显式 `ensure_runtime_copy` 保留，通用 Trap、失败 bridge 和真正的容量恢复不变。 |
| W5 完成 | 已接受的 Working 变更在最后一条成功 patch 的位置生成至多一条净变化文本，不改变逐调用 Observation。事件按**发起写入的调用**分类，覆盖 PDF/MarkItDown、Web、MCP 和 Workspace 同步动作，不静默整个服务。真实 Agent PDF 转换验证产物进入 Working 而 Session 不记 bundle 回声；SDK 写入与原生 watcher 测试验证更新后带来源、资源引用的可读 note。Job 待答保留请求身份及状态入口；无匹配静默订阅的事件不丢。Trace 只按 FIFO 折叠已解锁且能节省 token 的正文，零目标不折；三个热页的小额回收仅折第一项。 |

**验证**（本轮实际运行）：§5 的后端聚焦命令 **713 passed，14 deselected**；默认 Fast **1492 passed，165 deselected**；完整 Full **1654 passed，3 deselected**；`ty check`、`git diff --check` 通过。另运行前端现有 v2 fixtures、Home、Memory、Trace 面板四组消费测试，**71 passed**，未修改 `visualization/`。使用本机受控进程与本地模型替身；未调用线上 opencode 或付费模型。原始轨迹是问题基线，不是改后轨迹；未实测网关成功率、模型实际节省的 token 或终轮耗时。

**交接**：Endpoint 的正文用途及覆盖范围已更新，契约样例使用实际 owner/HTTP 输出。前端展示行数徽章、转换指标、导出 Usage 的实施仍归独立前端计划。

### 变更文件索引

下表各路径相对仓库根；花括号表示同目录的多个文件。

| 范围 | 文件 |
| --- | --- |
| 工具与 Home 资产 | `tinysoul/assets/common/configs/action/catalog/{core/actions/{answer,reason,context_inspect},workspace/actions/inspect,home/actions/{inspect,diff},memory/actions/inspect,expand/actions/inspect}.toml`；新增 `tinysoul/assets/common/home/skills_domain/core/DOMAIN.md` |
| Kernel / 文案 | `tinysoul/kernel/{action/catalog/schema,retrieval/{policy,disclosure},context/{engine,signals,builtin/{trace,working}},loop/{turn,interaction/events},registration}.py`；`tinysoul/prompts/{kernel/{action,context,loop,retrieval},plugins/{workspace,capabilities/resource}}.py` |
| Home / 装配 | `tinysoul/plugins/home/{__init__,background,engine,errors,failures,plugin,runtime_bridge,skills/guidance}.py`；删除 `tinysoul/plugins/home/content/runtime_copy.py`；`tinysoul/agent/user/{builder,runtime}.py`、`tinysoul/plugins/{execution/actions,reflection/{builder,turn/runtime}}.py` |
| Workspace / 能力 | `tinysoul/plugins/workspace/{actions/operations,engine,events,inspection/reader,plugin,services}.py`；`tinysoul/plugins/capabilities/{expand/engine,resource/{actions,models,service},subagent/plugin,web/service}.py` |
| Kernel 测试 | `tests/kernel/{action/{backends/test_backends_engine,catalog/test_catalog_loader,execution/test_hooks_runner},context/{test_disclosure,test_state},loop/{phases/{test_owner_feedback,test_task_context},test_pressure},retrieval/{test_bookmarks,test_search},test_registration}.py` |
| owner / 集成测试 | `tests/plugins/{capabilities/resource/test_resource,home/{overlay/test_home_overlay,test_home_engine},workspace/test_workspace_engine}.py`；`tests/agent/{composition/{test_plugins,test_turn_execution},lifecycle/test_workspace_sources}.py`；`tests/gateway/{endpoint/test_contracts,project/test_default_home}.py` |
| 设计 / 契约 | `docs/design/{action,action-model-retrieval,agent_home,context,loop,runtime,workspace}.md`；`docs/endpoint/{configuration,inspection}.md`；`docs/endpoint/contracts/examples/{context-trace-page,home-diff-memory-redirect,home-effective,home-fragment,home-fragment-end,memory-document}.json` |
| 计划 | 本文（从 `docs/analysis/` 归档）；关联前端计划只同步读取契约与文档链接，不标记前端已完成。 |
