"""Model-visible text owned by llm.

Consumers listed below decide visibility, role, data and failure semantics.
"""


# Model task text or feedback. Used by llm/adapter/openai/payloads.py:tool_result_text.
def tool_result_context(*, tool_name: str, call_id: str, content: str) -> str:
    return f"Tool result for {tool_name} (call {call_id}):\n{content}"


# History projection. Used by llm/adapter/openai/payloads.py:_assistant_context_parts.
def tool_call_context(*, tool_name: str, call_id: str, arguments: str) -> str:
    return f"Requested tool call {tool_name} (call {call_id}):\nArguments: {arguments}"


# Non-strict root alternatives for llm/adapter/anthropic/payloads.py.
def tool_argument_forms(description: str, forms: tuple[str, ...]) -> str:
    hint = (
        "Use exactly one argument form (brackets mark optional fields): "
        + " or ".join(forms)
        + "."
    )
    return f"{description}\n{hint}" if description else hint


# Local model feedback. Used by llm/execution/task.py:_run_task.
INPUT_CAPACITY_EXCEEDED = (
    "The complete task exceeds model input capacity; reduce the task input scope."
)

# Local model feedback. Used by llm/execution/task.py:_completion_failure.
def model_generation_reached_output_limit(*, max_output_tokens: int | None) -> str:
    if max_output_tokens is None:
        return "Model generation reached its output token limit."
    return (
        "Model generation reached its output token limit of "
        f"{max_output_tokens} tokens."
    )

# Local model feedback. Used by llm/execution/task.py:_completion_failure.
MODEL_GENERATION_WAS_STOPPED_BY_A_CONTENT_FILTER = (
    "Model generation was stopped by a content filter."
)

# Local model feedback. Used by llm/execution/task.py:_completion_failure.
INCOMPLETE_RESPONSE = "Model generation ended before producing a complete response."


# Local model feedback. Used by llm/protocol/responses.py:interpret.
def unsupported_answer_format(*, answer_format: str) -> str:
    return f"Unsupported answer format: {answer_format}."


# Local model feedback. Used by llm/protocol/responses.py:_interpret_tool_calls.
TOOL_CALLS_ARE_DISABLED_FOR_THIS_TASK = "Tool calls are disabled for this task."

# Local model feedback. Used by llm/protocol/responses.py:_interpret_tool_calls.
EXPECTED_AT_LEAST_ONE_TOOL_CALL = (
    "No tool calls were returned; call at least one available tool."
)


# Local model feedback. Used by llm/protocol/responses.py:_interpret_tool_calls.
def unsupported_tool_use(*, tool_use: str) -> str:
    return f"Unsupported tool use: {tool_use}."


# Local model feedback. Used by llm/protocol/responses.py:_validate_tool_scope.
def unexpected_tool_call(*, name: str) -> str:
    return f"Tool '{name}' is unavailable in this task. Use the current tool definitions."


# Local model feedback. Used by llm/protocol/responses.py:_validate_tool_scope.
def tool_kind_mismatch(*, name: str) -> str:
    return f"Tool call kind does not match its scope: {name}."


def _sentence(text: str) -> str:
    stripped = text.strip()
    if not stripped:
        return ""
    return stripped if stripped[-1] in ".!?" else f"{stripped}."


# Supplement instruction and local feedback used by llm/execution/task.py.
def supplement_forced_tool(forced_name: str) -> str:
    return (
        "The tool calls above are held and have not been executed yet. "
        f"Now call '{forced_name}' to complete the selection so they can proceed together."
    )


def supplement_failure(forced_name: str, called: tuple[str, ...], feedback: str) -> str:
    names = ", ".join(called[:8])[:160]
    detail = _sentence(feedback)
    suffix = f" Follow-up step failed: {detail}" if detail else ""
    return f"Called {names} without required tool '{forced_name}'.{suffix}"[:512]


# Local model feedback. Used by llm/protocol/responses.py:_validate_tool_scope.
def missing_forced_tool(*, forced_name: str) -> str:
    return f"Required tool '{forced_name}' was not called."


# Local model feedback. Used by llm/protocol/responses.py:_parse_json_object.
def invalid_json_response(*, detail: str, line: int, column: int) -> str:
    return (
        "Return one JSON object. The response could not be parsed "
        f"at line {line}, column {column}: {detail}."
    )


# Local model feedback. Used by llm/protocol/responses.py:_parse_json_object.
def expected_json_object(*, type_name: str) -> str:
    actual = {
        "list": "an array",
        "str": "a string",
        "int": "a number",
        "float": "a number",
        "bool": "a boolean",
        "NoneType": "null",
    }.get(type_name, type_name)
    return f"Expected a JSON object, got {actual}."


# llm/execution/task.py: candidate-specific fallback for optional visuals
IMAGE_NOT_VISIBLE = "[Image unavailable to this model; do not infer its contents.]"
IMAGE_REQUIRED = (
    "This task requires vision. Use a vision-capable model or omit the image reference."
)
