"""Provider-neutral request estimates, including protocol framing."""

from tinysoul.infra.tokens import (
    estimate_image_tokens,
    estimate_json_tokens,
    estimate_text_tokens,
)

from .messages import (
    AssistantMessage,
    ImagePart,
    ImageUrlPart,
    JsonPart,
    Message,
    TextPart,
    ToolResultMessage,
)
from .tools import ToolScope


def estimate_message_tokens(message: Message) -> int:
    size = 16 + 4 * len(message.parts)
    for part in message.parts:
        if isinstance(part, TextPart):
            size += estimate_text_tokens(part.text)
        elif isinstance(part, JsonPart):
            size += estimate_json_tokens(part.value)
        elif isinstance(part, ImagePart):
            size += estimate_image_tokens(len(part.data))
        elif isinstance(part, ImageUrlPart):
            size += estimate_text_tokens(part.url)
    if isinstance(message, AssistantMessage):
        for call in message.tool_calls:
            size += estimate_text_tokens(call.id) + estimate_text_tokens(call.name)
            size += estimate_json_tokens(call.arguments)
            if call.kind:
                size += estimate_text_tokens(call.kind.value)
        if message.reasoning:
            size += estimate_text_tokens(message.reasoning.summary or "")
            size += sum(
                estimate_json_tokens(item) for item in message.reasoning.native_items
            )
    if isinstance(message, ToolResultMessage):
        size += sum(
            map(
                estimate_text_tokens,
                (message.tool_name, message.call_id, message.status.value),
            )
        )
    return size


def estimate_messages_tokens(messages: tuple[Message, ...]) -> int:
    return sum(map(estimate_message_tokens, messages))


def estimate_tool_scope_tokens(scope: ToolScope) -> int:
    total = 16
    for tool in scope.visible_tools():
        total += 32 + estimate_json_tokens(tool.parameters)
        total += sum(
            map(estimate_text_tokens, (tool.name, tool.description, tool.kind.value))
        )
        if tool.strict is not None:
            total += estimate_json_tokens(tool.strict)
    return (
        total
        + sum(map(estimate_text_tokens, scope.selection.allowed_names))
        + estimate_text_tokens(scope.selection.forced_name or "")
    )
