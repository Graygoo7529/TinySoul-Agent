# 跨供应商工具Schema投影、TurnTrace叙事统一与Session线索打磨后端执行计划

- 日期：2026-12-09
- 状态：`pending`
- 范围：后端 `tinysoul/`（`llm/adapter`、`kernel/retrieval`、`kernel/context`、`kernel/loop`、`kernel/action`、`plugins/session`、`prompts`）、设计文档 `docs/design/` 及对应测试 `tests/`
- 关联前序计划：
  - [工具Schema兼容、披露单调性、Home按需物化与TurnTrace净化后端执行计划](done/20261209-done-工具Schema兼容、披露单调性、Home按需物化与TurnTrace净化后端执行计划.md)
  - [Google 工具选择策略与 Phase2 Schema 兼容修复执行计划](done/20261202-done-Google%20工具选择策略与%20Phase2%20Schema%20兼容修复执行计划.md)
- 关联前端计划：[披露行数、转换指标与轨迹导出前端对齐执行计划](20261209%20披露行数、转换指标与轨迹导出前端对齐执行计划.md)
- 依据：
  - [AGENTS.md](../../AGENTS.md)
  - [LLM 设计](../design/llm.md)
  - [Action 模型与检索设计](../design/action-model-retrieval.md)
  - [Context 设计](../design/context.md)
  - [Loop 设计](../design/loop.md)

---

## 1. 问题提炼与设计目标

前序提交 `880df1db` 已完成工具公共字段树前置、纯文档单份 `text` 披露、Home 读路径按需物化以及 `plan_changed` / `environment_event` 的单行文本化。在此基础上对全仓 57 个内置工具、各供应商适配器与 `TurnTrace` / `Session` 链路做系统性核查后，提炼出 **3 项真实的系统级打磨点**：

### 1.1 P1：Claude 与原生 OpenAI 对根级/嵌套 `oneOf` 及空子模式 `{}` 的远端协议拒绝

- **现象与协议约束**：
  1. **Anthropic Messages API**（`claude.toml`、`qwen.toml`，使用 `AnthropicMessagesAdapter`）强制要求 `tools[*].input_schema` 顶层不得包含 `oneOf`、`anyOf` 或 `allOf`——即便顶层已同时声明 `"type": "object"` 与完整 `"properties"`，远端校验器仍会在请求入口直接返回 `HTTP 400 (invalid_request_error): input_schema does not support oneOf, allOf, or anyOf at the top level`。
  2. **原生 OpenAI Responses / Chat API**（`gpt.toml`、`grok.toml` 及通用 `openai-chat`）在服务端 Schema 规范化阶段既拒绝顶层组合子（`oneOf` / `anyOf` / `allOf`），又在**任意嵌套深度**全局禁止 `oneOf`（`BadRequestError: 'oneOf' is not permitted`，无论 `strict` 是否开启；嵌套联合仅接受 `anyOf`），同时对 `oneOf` 分支内无 `type` 的空占位子模式 `{}` 兼容性不佳。
  3. **检索子对象缺少公共 `required` 与分支字段自描述**：[policy.py](../../tinysoul/kernel/retrieval/policy.py) 的 `_object_forms` 已将字段类型树提升至父级 `properties`，但尚未将所有分支共有的必填判别字段（`source` 与资源 `scope` 的 `kind`、`steps.items` 的 `op`）提升至父对象 `required`；同时 `source` 与 `steps.items` 内的分支专属字段（`query`、`anchor_ref`、`refs`、`result_handle`、`where`、`criterion`）缺少简短配对说明。当适配层或远端网关剥离对象级 `oneOf` 时，模型仅凭字段名推断各 `kind` / `op` 的必填配对。
- **架构原则**：
  - `AGENTS.md` 明确约定：“供应商原生 tool calling 只存在于 LLM 适配边界”。
  - 全仓 57 个内置工具在 `880df1db` 后已 100% 满足：**凡带形态约束 `oneOf` 的对象节点，其自身均已声明 `"type": "object"`、完整 `"properties"` 与 `"additionalProperties": false`**；而全仓无 `"type"` 的纯值类型联合节点（`memory.search` 的 `query` 与各 `*.search` 的 `where.<field>`）每个分支均自带明确 `"type"`（`string` / `array` / `object`），无任何空 `{}` 占位。
  - 因此无需退化内部 Action Schema 或本地 `validate_action_params`：只需补齐 `_object_forms` 公共 `required` 与检索字段简短提示，并在 `Anthropic` 与原生 `OpenAI` 适配边界做纯函数 wire 投影，本地 Phase 2 归一化仍用完整 `oneOf` 严格把关。

### 1.2 P2：`TurnTrace` 剩余低频框架 `phase_note` 仍为原始 JSON，导致契约双形态与死抽象残留

- **现象**：
  - 日常高频的 `plan_changed` 与 `environment_event` 已收敛为单行文本，但 `Phase1Unit`、`Phase2Unit`、`Phase3Unit` 与 `TurnRunner` 中剩余 6 类低频控制/恢复记录（`LoopTraceNoteKind`：`phase1_control_feedback`、`phase1_task_failed`、`phase2_task_failed`、`action_phase_result`、`wait_resumed`、`turn_cycle_limit_reached`）仍向 `TurnTrace` 写入原始 JSON 对象，向模型暴露内部 `call_id`、`result_id`、`turn_id`、`cycle_id`、`disposition`、`sequence` 等无业务决策价值的机器字段。
  - 为兼容这几处 JSON dict，`build_trace_phase_note_signal`、`TraceAppend.note` 与 `TurnTraceHeap.append_phase_note` 保留了 `str | JsonObject` 双形态；同时仓内残留了未调用的 `Phase3Unit._emit_note` 以及仅服务旧 JSON `phase_note` 的 `ActionEngine.render_phase_model_payload(s)` / `render_phase_trace_payload`。
- **目标**：
  - 将上述剩余框架记录全部收敛为 `tinysoul/prompts/kernel/loop.py` 管理的精炼单行英文叙事（结构化机器事实本就由 `Observation` 事件与 typed `ActionFact` 承载）；
  - 将 `phase_note` 信号与 `TurnTraceHeap.append_phase_note` 收紧为单一非空 `str` 契约，并一并清理 `LoopTraceNoteKind` 与无消费者的渲染死方法。

### 1.3 P3：Session 历史 Turn 导航子项 `clue` 的 JSON 包装暴露与小细节收尾

- **现象**：
  - `phase_note` 改为纯文本后，`TraceEntry.to_semantic()` 存入 `SessionTurnRecord.notes` 的对象为 `{"kind": "phase_note", "content": "Plan updated: ..."}`。打开具体 `#note/<n>` 时 `fact_unit` 已直接展示纯文本，但在浏览父级 `session:turn/<day>/<seq>` 的子项导航提示时，[inspection.py](../../tinysoul/plugins/session/views/inspection.py) 第 538 行直接执行 `dumps_json(note)[:240]`，导致模型与前端看到的 `clue` 带有 `{"content":"...","kind":"phase_note"}` 外壳。
  - [resource.py](../../tinysoul/prompts/plugins/capabilities/resource.py) 第 35–36 行存在一行重复注释。

---

## 2. 详细设计与完整模型可见文案

### 2.1 W1：检索字段自描述补强与跨供应商工具 Schema 线级投影

#### 2.1.1 检索 Schema 公共必填提升与字段自描述（`kernel/retrieval/policy.py`、`prompts/kernel/retrieval.py`）

1. **`_object_forms` 提升跨分支公共必填项**：
   - 在 `_object_forms(forms)` 中计算所有分支 `required` 列表的保序交集：
     ```python
     common_required = [
         name
         for name in (forms[0][1] if forms else ())
         if all(name in required for _, required in forms[1:])
     ]
     ```
   - 当 `common_required` 非空时，在返回的对象 Schema 顶层写入 `"required": common_required`。
   - **直接收益**：
     - `source` 与资源 `scope` 顶层自带 `"required": ["kind"]`，`steps.items` 顶层自带 `"required": ["op"]`；
     - 本地 `validate_action_params` 遇到缺失 `source.kind` 或 `steps[0].op` 时，在父对象层直接返回单行 `Missing required action parameter: 'source.kind'.`，不再展开多分支 `Alternative:` 列表；
     - 当适配边界剥离对象级 `oneOf` 时，父对象依然保留核心判别字段的 `required` 约束。

2. **检索分支专属字段的精炼提示文案**（写入 [tinysoul/prompts/kernel/retrieval.py](../../tinysoul/prompts/kernel/retrieval.py) 并接入 [policy.py](../../tinysoul/kernel/retrieval/policy.py) `retrieval_schema`）：

```python
# Field-level hints for retrieval_schema in kernel/retrieval/policy.py.
SEARCH_QUERY_FIELD = (
    "Search text (or {document_ref} where supported); required when kind is 'query'."
)
SEARCH_PLAIN_QUERY_FIELD = "Search text; required when kind is 'query'."
SEARCH_ANCHOR_REF_FIELD = (
    "Target reference whose incoming links to find; required when kind is 'backlinks'."
)
SEARCH_REFS_FIELD = "Exact references to read in order; required when kind is 'refs'."
SEARCH_RESULT_HANDLE_FIELD = (
    "Handle from an earlier search in this Turn; required when kind is 'result'."
)
SEARCH_STEP_WHERE_FIELD = (
    "Attribute predicates to narrow candidates; required when op is 'filter'."
)
SEARCH_STEP_CRITERION_FIELD = (
    "Selection or ranking criterion; required when op is 'select' or 'rerank'."
)
```

- 在 `retrieval_schema()` 中：
  - `SourceKind.QUERY`：支持 `document_query` 时在 `query` 字典（含 `"oneOf"`）上挂载 `"description": prompt_text.SEARCH_QUERY_FIELD`；仅纯文本 `query` 时挂载 `"description": prompt_text.SEARCH_PLAIN_QUERY_FIELD`（需确认 `schema.py:_check_schema_node` 已原生允许无 `type` 的 `oneOf` 节点携带 `description`——实测 `_check_schema_node` 第 145 行对任意节点均支持 `description: str`，无需放宽 Schema 校验器）。
  - `SourceKind.BACKLINKS`：`anchor_ref` 挂载 `SEARCH_ANCHOR_REF_FIELD`。
  - `SourceKind.REFS`：`refs` 挂载 `SEARCH_REFS_FIELD`。
  - `SourceKind.RESULT`：`result_handle` 挂载 `SEARCH_RESULT_HANDLE_FIELD`。
  - `OperationKind.FILTER`：`filter_schema`（副本字典）挂载 `SEARCH_STEP_WHERE_FIELD`。
  - `OperationKind.SELECT` / `OperationKind.RERANK`：`criterion` 挂载 `SEARCH_STEP_CRITERION_FIELD`。

#### 2.1.2 LLM 适配边界线级 Schema 投影（`llm/adapter/common.py`、`anthropic/payloads.py`、`openai/{base,payloads}.py`）

1. **统一投影纯函数**（置于 [tinysoul/llm/adapter/common.py](../../tinysoul/llm/adapter/common.py)）：
   - 签名：
     ```python
     def wire_tool_parameters(
         parameters: JsonObject,
         *,
         provider_name: str,
         union_keyword: Literal["oneOf", "anyOf"] = "oneOf",
     ) -> JsonObject:
     ```
   - 行为契约：
     1. **根级契约前置校验**：若 `parameters.get("type") != "object"`，抛出 `ProviderError(f"{provider_name} tool parameters root type must be object", kind=ProviderErrorKind.CONFIG)`；若根对象包含 `oneOf` / `anyOf` / `allOf` 但未声明非空 `properties` 字典（例如外部 SDK 直接传入裸根级 `{"type": "object", "oneOf": [...]}` 而无公共属性树），同样前置抛出 `ProviderError(f"{provider_name} tool parameters cannot use root combinators without declared properties", kind=ProviderErrorKind.CONFIG)`，零网络请求快速失败，不猜测合并异构分支类型，也不发送空对象。
     2. **递归投影规则**：
        - **对象形态约束节点**（`node.get("type") == "object"` 且 `isinstance(node.get("properties"), dict)` 且 `bool(node["properties"])`）：剥离该节点上的 `"oneOf"`（以及根级可能存在的 `"anyOf"` / `"allOf"`），保留该节点完整的 `"properties"`、`"required"`、`"additionalProperties"`、`"minProperties"`、`"maxProperties"` 与 `"description"`，并递归投影各子属性 Schema。这同时消除了根级组合子与嵌套 `_object_forms` 分支内的 `{}` 空子模式占位。
        - **值类型联合节点**（节点未声明 `"type"`，仅通过 `"oneOf"` 表达联合类型，如 `query` 与 `where.<field>`）：将键名 `"oneOf"` 按 `union_keyword` 保留为 `"oneOf"` 或重命名为 `"anyOf"`，并递归投影每个候选分支。
        - 其余标量、数组与普通对象节点原样递归保留，不修改传入的 `ToolSpec.parameters` 原字典。

2. **各供应商适配器挂载矩阵**：

| 适配器 / 协议族 | 代表配置模型 | 线级 Schema 策略 | 原因与效果 |
| :--- | :--- | :--- | :--- |
| `AnthropicMessagesAdapter` | `claude-*`、`qwen-*` | `wire_tool_parameters(..., provider_name="Anthropic", union_keyword="oneOf")` | 消除 Anthropic 禁止的顶层 `oneOf` 及嵌套 `{}` 空占位；`prefix_fingerprint` 通过 `tools_payload` 自动绑定同一投影结果 |
| `OpenAIResponsesAdapter` / `GptAdapter` | `gpt-*`、`grok-*` | `wire_tool_parameters(..., provider_name="OpenAI", union_keyword="anyOf")` | 消除 Responses API 全局禁止的 `oneOf`、顶层组合子与 `{}` 空占位，值联合统一映射为 `anyOf` |
| `OpenAIChatAdapter`（仅 `AdapterKind.OPENAI_CHAT`） | 通用 OpenAI Chat 端点 | `wire_tool_parameters(..., provider_name="OpenAI", union_keyword="anyOf")` | 与官方 OpenAI Chat Schema 子集对齐 |
| `KimiAdapter` / `DeepSeekAdapter` / `GlmAdapter` / `MiniMaxAdapter` | `kimi-*`、`deepseek-*`、`glm-*`、`minimax-*` | 保持原样（`projects_wire_tool_schema = False`） | 这些网关已验证支持现行带根 `properties` 的 `oneOf` 声明，不做多余变换 |
| `GoogleGenerateContentAdapter` | `gemini-*` | 保持原样（默认 `mode="AUTO"`） | `parameters_json_schema` 在 `AUTO` 下原生消费完整 Draft 2020-12 Schema |

- **实现细节**：在 `OpenAIAdapter` 基类声明类属性 `projects_wire_tool_schema: bool = True`，在 `KimiAdapter`、`DeepSeekAdapter`、`GlmAdapter`、`MiniMaxAdapter` 中设为 `False`；`OpenAIAdapter.tool_payload` 在 `self.projects_wire_tool_schema` 为真时对 `tool` 的 `parameters` 应用 `wire_tool_parameters(..., provider_name="OpenAI", union_keyword="anyOf")` 后再交给 `to_responses_tool` / `to_chat_tool`。
- **可观测性与本地校验不变**：`task_request_observation` 仍记录 TinySoul 规范 `ToolSpec.parameters`；Phase 2 `validate_action_params` 仍对模型返回的参数执行完整 `oneOf` 本地校验。

---

### 2.2 W2：`TurnTrace` 框架 `phase_note` 全面单行叙事化与单一 `str` 契约收束

#### 2.2.1 完整模型可见文案设计（[tinysoul/prompts/kernel/loop.py](../../tinysoul/prompts/kernel/loop.py)）

将剩余 6 类框架 `phase_note` 统一收口为 5 个无业务依赖的纯文本函数，所有空白符折叠为单空格，确保每条 `phase_note` 在模型 `MessageStack` 中都是自然连贯的单行英文叙事，不暴露内部投递序号或随机句柄：

```python
def _single_line(text: str, *, limit: int = 500) -> str:
    body = " ".join(text.split())
    if len(body) > limit:
        return body[: limit - 1] + "…"
    return body


def _sentence_detail(text: str) -> str:
    return _single_line(text).rstrip(".")


# Phase1Unit rejected control tool calls (accepted controls update Context silently).
def phase1_control_rejected_note(items: tuple[tuple[str, str], ...]) -> str:
    details = "; ".join(
        f"{name} ({_sentence_detail(feedback)})" if feedback else name
        for name, feedback in items
    )
    return f"Phase 1 control rejected: {_single_line(details, limit=600)}."


# Phase1Unit / Phase2Unit task or domain-selection failure recorded in TurnTrace.
def phase_failed_note(phase: str, reason: str, feedback: tuple[str, ...]) -> str:
    joined = "; ".join(
        _sentence_detail(item) for item in feedback if item and item.strip()
    )
    label = "Phase 1" if phase == "phase1" else "Phase 2" if phase == "phase2" else phase
    suffix = f": {joined}." if joined else "."
    return f"{label} failed ({reason}){suffix}"


# Phase2Unit scope failure or Phase3Unit batch-preparation failure without a single call_id.
def action_phase_failed_note(
    phase: str, stage: str, reason: str, feedback: str
) -> str:
    detail = _sentence_detail(feedback)
    prefix = (
        f"Action {stage} failed in {phase} ({reason})"
        if reason
        else f"Action {stage} failed in {phase}"
    )
    return f"{prefix}: {detail}." if detail else f"{prefix}."


# TurnRunner wait resumption before the next Cycle starts.
def wait_resumed_note(
    *,
    reason: str,
    job_id: str = "",
    topic: str = "",
    source: str = "",
    feedback: str = "",
    unanswered_question_id: str = "",
) -> str:
    subject = reason or "wake"
    if job_id:
        subject = f"{subject}: {job_id}"
    elif topic:
        origin = f" via {source}" if source and source != topic else ""
        subject = f"{subject}: {topic}{origin}"
    elif source:
        subject = f"{subject}: {source}"
    note = f"Wait resumed ({subject})"
    if unanswered_question_id:
        note += f"; question {unanswered_question_id} remains unanswered"
    if feedback:
        return f"{note}: {_sentence_detail(feedback)}."
    return f"{note}."


# TurnRunner max_cycles boundary note.
def turn_cycle_limit_note(max_cycles: int) -> str:
    return f"Turn reached its cycle limit ({max_cycles} cycles)."
```

#### 2.2.2 上下文呈现对比（Before vs After）

以典型恢复与等待场景为例，模型在 `TurnTrace` 中看到的 `UserMessage(label="phase_note")` 变化如下：

- **Phase 1 控制工具被拒**：
  - *Before*：`{"kind":"phase1_control_feedback","results":[{"accepted":false,"call_id":"call_9f1a...","feedback":"The active plan exceeds its display budget. Shorten milestones or consolidate pending work.","tool_name":"set_milestone"}]}`
  - *After*：`Phase 1 control rejected: set_milestone (The active plan exceeds its display budget. Shorten milestones or consolidate pending work).`
- **Phase 1 / Phase 2 协议失败**：
  - *Before*：`{"feedback":["Phase 1 domain selection failed: Unknown domain 'shell'."],"kind":"phase1_task_failed","reason":"invalid_domain_selection"}`
  - *After*：`Phase 1 failed (invalid_domain_selection): Phase 1 domain selection failed: Unknown domain 'shell'.`
- **后台任务唤醒等待**：
  - *Before*：`{"job_id":"20261209-1-1","kind":"wait_resumed","reason":"job","sequence":4,"source":"job.lifecycle","topic":"job.lifecycle","unanswered_question_id":null}`
  - *After*：`Wait resumed (job: 20261209-1-1).`
- **达到轮次 Cycle 上限**：
  - *Before*：`{"kind":"turn_cycle_limit_reached","max_cycles":24}`
  - *After*：`Turn reached its cycle limit (24 cycles).`

#### 2.2.3 信号契约收紧与死抽象清理

1. **收紧 `phase_note` 为纯 `str` 契约**：
   - [tinysoul/kernel/context/signals.py](../../tinysoul/kernel/context/signals.py)：
     - `TraceAppend.note` 类型由 `str | JsonObject | None` 收紧为 `str | None`；
     - `build_trace_phase_note_signal(note: str, ...)` 仅接受非空 `str`（空白或非字符串直接抛 `ContextContractError("Trace phase note signal requires non-empty text")`）；
     - `parse_trace_append_signal` 同步校验 `isinstance(note, str) and bool(note.strip())`。
   - [tinysoul/kernel/context/builtin/trace.py](../../tinysoul/kernel/context/builtin/trace.py)：
     - `TurnTraceHeap.append_phase_note(self, note: str, ...)` 校验非空字符串并统一构造 `UserMessage.from_text(note, label="phase_note")`，移除 `UserMessage.from_json` 分支。
2. **清理死抽象**：
   - [tinysoul/kernel/loop/signals.py](../../tinysoul/kernel/loop/signals.py) 与 [tinysoul/kernel/loop/__init__.py](../../tinysoul/kernel/loop/__init__.py)：删除不再有任何消费者的 `LoopTraceNoteKind`；
   - [tinysoul/kernel/loop/phases/phase1.py](../../tinysoul/kernel/loop/phases/phase1.py)：移除不再使用的 `_control_result_payload` 导入（保留 `tasks.py` 中仍被 `phase3.py:192` invariant payload 使用的 `_control_result_payload`），`_emit_phase_note` 参数改为 `note: str`；
   - [tinysoul/kernel/loop/phases/phase2.py](../../tinysoul/kernel/loop/phases/phase2.py)：`_emit_note` 参数改为 `note: str`，`_emit_phase_results` 直接用 `prompt_text.action_phase_failed_note(...)` 构造文本信号；
   - [tinysoul/kernel/loop/phases/phase3.py](../../tinysoul/kernel/loop/phases/phase3.py)：删除从未被调用的死方法 `_emit_note`，`_emit_phase_results` 使用 `prompt_text.action_phase_failed_note(...)`；
   - [tinysoul/kernel/action/planning/rendering.py](../../tinysoul/kernel/action/planning/rendering.py) 与 [tinysoul/kernel/action/engine.py](../../tinysoul/kernel/action/engine.py)：删除无任何业务消费者的 `render_phase_model_payload`、`render_phase_trace_payload`、`render_phase_model_payloads`（同步清理 `tests/kernel/action/planning/test_rendering.py` 中仅针对这两个死方法的断言，保留 `ActionPhaseResult` 自身契约测试）。

---

### 2.3 W3：Session 历史 Turn 导航线索对齐与细节收尾

1. **Session Turn 子项 `note` 线索提取**（[tinysoul/plugins/session/views/inspection.py](../../tinysoul/plugins/session/views/inspection.py)）：
   - 新增模块级辅助函数：
     ```python
     def _note_clue(note: JsonObject) -> str:
         content = note.get("content")
         if isinstance(content, str):
             return " ".join(content.split())[:240]
         return dumps_json(note)[:240]
     ```
   - 将 `session_turn` 分支第 538 行的 `dumps_json(note)[:240]` 替换为 `_note_clue(note)`。
   - **兼容性**：新产生的文本 `phase_note`（语义记录为 `{"kind": "phase_note", "content": "Plan updated: ..."}`）直接展示干净单行 `Plan updated: ...`；包含思考文本的 `decision` note（`{"kind": "decision", "content": "...", "controls": [...]}`）若同时含 `controls` 呢？
     - **精细边界处理**：注意 `Session` `completion.py:98-103` 中，`record.notes` 既包含 `kind == "phase_note"`，也可能包含带 `controls` 的 `kind == "decision"`（例如 `{"kind": "decision", "content": "Thinking...", "controls": [...]}` 或 `{"kind": "decision", "controls": [...]}`）！
     - 因此 `_note_clue` 应与 `trace.py:_entry_clue` 严格保持同一语义：
       ```python
       def _note_clue(note: JsonObject) -> str:
           pieces = [
               value if isinstance(value, str) else dumps_json(value)
               for key, value in note.items()
               if key != "kind"
           ]
           return " ".join(" ".join(pieces).split())[:240]
       ```
     - 验证该表达式在三类 `record.notes` 上的效果：
       - 新文本 `phase_note`（`{"kind": "phase_note", "content": "Plan updated: todos: read=done."}`）→ `"Plan updated: todos: read=done."`（完全无 JSON 外壳！）；
       - 带 `controls` 的 `decision`（`{"kind": "decision", "controls": [...]}`）→ `'[{"control":"select_action_domains",...}]'`（不丢失 `controls` 线索！）；
       - 历史磁盘遗留的旧 JSON `phase_note`（`{"kind": "phase_note", "content": {"kind": "wait_resumed", ...}}`）→ `'{"kind":"wait_resumed",...}'`（去掉外层冗余 `{"content":...,"kind":"phase_note"}` 套娃，同时完整保留历史事实！）。

2. **清理重复注释**（[tinysoul/prompts/plugins/capabilities/resource.py](../../tinysoul/prompts/plugins/capabilities/resource.py)）：
   - 删除第 35–36 行重复的一行 `# Committed conversion receipt, used by plugins/capabilities/resource/actions.py.`。

3. **设计文档同步**：
   - [docs/design/llm.md](../design/llm.md)：说明 Anthropic 与原生 OpenAI 适配器在 wire 边界投影对象形态 `oneOf`（及 OpenAI 值联合映射 `anyOf`），不改变内部工具定义、Observation 请求快照与 Phase 2 本地 Schema 校验；
   - [docs/design/action-model-retrieval.md](../design/action-model-retrieval.md)：补充检索 Schema 自动提取公共必填判别项并为分支专属字段提供配对提示；
   - [docs/design/context.md](../design/context.md) 与 [docs/design/loop.md](../design/loop.md)：说明 `TurnTrace` 的 `phase_note` 统一为单行可读文本叙事，不携入内部投递或批次句柄，结构化诊断由 Observation 与 typed Action 事实承载。

---

## 3. 涉及文件清单

| 工作流 | 文件路径 | 改动性质 |
| :--- | :--- | :--- |
| W1 | `tinysoul/prompts/kernel/retrieval.py` | 新增检索 `source` / `steps` 分支字段级提示文案常量 |
| W1 | `tinysoul/kernel/retrieval/policy.py` | `_object_forms` 提升跨分支公共 `required`；`retrieval_schema` 挂载分支字段 `description` |
| W1 | `tinysoul/llm/adapter/common.py` | 新增 `wire_tool_parameters` 纯函数（校验根对象契约、剥离已声明属性树的对象级组合子、按需将值联合映射为 `anyOf`） |
| W1 | `tinysoul/llm/adapter/anthropic/payloads.py` | `tools_payload` 对 `input_schema` 应用 Anthropic wire 投影 |
| W1 | `tinysoul/llm/adapter/openai/base.py`、`tinysoul/llm/adapter/models/{kimi,deepseek,glm,minimax}.py` | `OpenAIAdapter` 默认开启 OpenAI wire 投影（`GPT` / `OPENAI_RESPONSES` / `OPENAI_CHAT`），四个第三方兼容适配器保持原样 |
| W2 | `tinysoul/prompts/kernel/loop.py` | 新增 `phase1_control_rejected_note`、`phase_failed_note`、`action_phase_failed_note`、`wait_resumed_note`、`turn_cycle_limit_note` |
| W2 | `tinysoul/kernel/context/signals.py`、`tinysoul/kernel/context/builtin/trace.py` | `phase_note` 收紧为单一非空 `str` 契约 |
| W2 | `tinysoul/kernel/loop/signals.py`、`tinysoul/kernel/loop/__init__.py`、`tinysoul/kernel/loop/phases/{phase1,phase2,phase3}.py`、`tinysoul/kernel/loop/turn.py` | 切换 6 类框架 `phase_note` 为单行文本，删除死枚举 `LoopTraceNoteKind` 与未调用的 `Phase3Unit._emit_note` |
| W2 | `tinysoul/kernel/action/planning/rendering.py`、`tinysoul/kernel/action/engine.py` | 删除无消费者的 `render_phase_model_payload`、`render_phase_trace_payload`、`render_phase_model_payloads` |
| W3 | `tinysoul/plugins/session/views/inspection.py` | 新增 `_note_clue` 提取干净导航线索，兼容文本 note、`decision` controls 与历史 JSON note |
| W3 | `tinysoul/prompts/plugins/capabilities/resource.py` | 删除第 35–36 行重复注释 |
| 文档 | `docs/design/{llm,action-model-retrieval,context,loop}.md` | 同步 wire Schema 投影边界与 `phase_note` 纯文本契约 |
| 测试 | `tests/llm/adapter/test_{messages_and_generate_content,openai_responses,openai_chat}.py`、`tests/kernel/retrieval/test_search.py`、`tests/kernel/context/test_{actions,disclosure,engine,state}.py`、`tests/kernel/loop/test_{turn,pressure,trap_handlers}.py`、`tests/kernel/loop/phases/test_failures.py`、`tests/kernel/action/planning/test_rendering.py`、`tests/plugins/session/test_{completion,inspection}.py` | 覆盖全仓真实工具在 Anthropic/OpenAI wire 投影下的无 `oneOf`/无空 `{}` 契约、裸根组合子前置拒绝、公共 `required` 报错、5 类框架文本叙事与 Session 导航线索 |

---

## 4. 合理性与可行性核查

1. **严格服从模块依赖方向**：
   - `prompts` 仅新增纯文本常量与格式化函数；`llm/adapter` 不反向导入 `kernel` 或 `action`，`wire_tool_parameters` 仅基于通用 `ToolSpec.parameters` JSON 结构做确定性 wire 映射；`kernel/context` 与 `kernel/loop` 职责边界清晰。
2. **本地严格度零退化，跨供应商零 HTTP 400 隐患**：
   - 内部 `ToolSpec.parameters` 完整保留 `oneOf`，Observation 记录的 `llm.model.request` 仍反映规范工具定义，Phase 2 `validate_action_params` 仍对所有供应商返回的参数做同等严格度的 `oneOf` 校验；同时彻底消除 Claude 与 GPT 方案在暴露 `inspect` / `search` / `execution.run|start` 时的顶层/嵌套 `oneOf` 协议拒绝。
3. **历史持久数据完全向后兼容**：
   - `SessionTurnRecord.notes` 的磁盘 JSON 结构保持 `list[JsonObject]` 不变（新记录为 `{"kind": "phase_note", "content": "<prose>"}`），既有日期与归档中的旧结构化 `notes` 仍可正常加载、检索与渐进披露；前端对纯文本 `phase_note` 已原生兼容。

---

## 5. 验证门禁与完成标准

1. **聚焦测试**：
   ```powershell
   uv run --locked --extra dev python scripts/test.py --suite full tests/llm/adapter tests/kernel/retrieval tests/kernel/context tests/kernel/loop tests/kernel/action tests/plugins/session tests/agent/composition
   ```
2. **日常 Fast 与完整本地门禁**：
   ```powershell
   uv run --locked --extra dev python scripts/test.py
   uv run --locked --extra dev python scripts/test.py --suite full
   uv run --locked --extra dev ty check
   git diff --check
   ```
3. **验收核对项**：
   - [ ] 全仓 57 个编译后工具（含 5 个 `*.search`）经 `AnthropicMessagesAdapter` 序列化后顶层不含 `oneOf`/`anyOf`/`allOf`，经 `GptAdapter` / `OpenAIResponsesAdapter` / `OpenAIChatAdapter` 序列化后全树不含 `oneOf` 且无 `{}` 空属性子模式；`KimiAdapter` 与 `GoogleGenerateContentAdapter` 线级 payload 保持原样；
   - [ ] `retrieval_schema` 的 `source`、`scope`（资源型）与 `steps.items` 顶层包含公共 `required`（`["kind"]` / `["op"]`）与分支字段 `description`；
   - [ ] `TurnTrace` 全部 `phase_note` 均为单行可读英文文本，`build_trace_phase_note_signal` 与 `TurnTraceHeap.append_phase_note` 拒绝非字符串或空白输入，`LoopTraceNoteKind` 与死渲染方法已清理；
   - [ ] `Session` `session:turn/<day>/<seq>` 导航子项 `#note/<n>` 的 `clue` 直接呈现干净文本，不再包裹 `{"content":...,"kind":"phase_note"}`；
   - [ ] `Full` 测试套件、`ty check` 与 `git diff --check` 全部通过。
