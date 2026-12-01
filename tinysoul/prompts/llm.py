"""Model-visible text owned by llm.

Consumers listed below decide visibility, role, data and failure semantics.
"""


# Model task text or feedback. Used by llm/adapter/openai/payloads.py:tool_result_text.
def tool_result_context(*, tool_name: str, call_id: str, content: str) -> str:
    return f"Tool result for {tool_name} (call {call_id}):\n{content}"


# History projection. Used by llm/adapter/openai/payloads.py:_assistant_context_parts.
def tool_call_context(*, tool_name: str, call_id: str, arguments: str) -> str:
    return f"Requested tool call {tool_name} (call {call_id}):\nArguments: {arguments}"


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
    return f"Unsupported answer format: {answer_format}"


# Local model feedback. Used by llm/protocol/responses.py:_interpret_tool_calls.
TOOL_CALLS_ARE_DISABLED_FOR_THIS_TASK = "Tool calls are disabled for this task"

# Local model feedback. Used by llm/protocol/responses.py:_interpret_tool_calls.
EXPECTED_AT_LEAST_ONE_TOOL_CALL = (
    "This response contained no tool calls. Call a tool available for this task."
)


# Local model feedback. Used by llm/protocol/responses.py:_interpret_tool_calls.
def unsupported_tool_use(*, tool_use: str) -> str:
    return f"Unsupported tool use: {tool_use}"


# Local model feedback. Used by llm/protocol/responses.py:_validate_tool_scope.
def unexpected_tool_call(*, name: str) -> str:
    return f"Tool '{name}' is unavailable in this task. Use the current tool definitions."


# Local model feedback. Used by llm/protocol/responses.py:_validate_tool_scope.
def tool_kind_mismatch(*, name: str) -> str:
    return f"Tool call kind does not match its scope: {name}"


# Supplement instruction and local feedback used by llm/execution/task.py.
def supplement_forced_tool(forced_name: str) -> str:
    return f"The calls above have not been executed. Call '{forced_name}' to complete the selection."


def supplement_failure(forced_name: str, called: tuple[str, ...], feedback: str) -> str:
    return f"Requested {', '.join(called[:8])[:160]} but still need '{forced_name}'. {feedback}"[
        :512
    ]


def missing_forced_tool(*, forced_name: str) -> str:
    return f"Expected forced tool call: {forced_name}"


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
