"""Context signal protocol: names and payload codecs.

Producers (Phase1 normalization inside this module, and the loop module for
trace/input signals) build signals with the helpers below; ContextEngine parses
and consumes the feasible state changes in batches. Payloads stay JSON-safe.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from math import isfinite
from uuid import uuid4

from tinysoul.infra.json import JsonObject, JsonValue, to_json_object
from tinysoul.kernel.interaction import QuestionAnswer, QuestionError
from tinysoul.llm.errors import LLMContractError
from tinysoul.llm.protocol.adapter_types import AdapterKind, ApiMode
from tinysoul.llm.protocol.messages import (
    AssistantMessage,
    JsonPart,
    TextPart,
    ToolResultMessage,
)
from tinysoul.llm.protocol.reasoning import NativeReplay, NativeReplayMode, Reasoning
from tinysoul.llm.protocol.tools import ToolCallRecord, ToolKind, ToolResultStatus
from tinysoul.runtime import CyclePhase, RunScope, Signal

from .background import (
    BackgroundPatch,
)
from .builtin.working import Milestone, TodoItem, TodoStatus, WorkingPatch
from .builtin.trace import phase_note_text
from .errors import ContextContractError

SIGNAL_NAMESPACE = "context"
SIGNAL_WORKING_PATCH = "context.working.patch"
SIGNAL_BACKGROUND_PATCH = "context.background.patch"
SIGNAL_TRACE_APPEND = "context.trace.append"
SIGNAL_INPUT_APPEND = "context.input.append"


# ---------------------------------------------------------------------------
# Working patch


def build_working_patch_signal(
    patch: WorkingPatch,
    *,
    call_id: str,
    scope: RunScope,
    source: str,
) -> Signal:
    return Signal(
        name=SIGNAL_WORKING_PATCH,
        source=source,
        scope=scope,
        payload={"call_id": call_id, "patch": working_patch_to_json(patch)},
    )


def parse_working_patch_signal(signal: Signal) -> tuple[str, WorkingPatch]:
    call_id = _required_str(signal.payload, "call_id")
    patch_value = signal.payload.get("patch")
    if not isinstance(patch_value, dict):
        raise ContextContractError(
            "Working patch signal payload must contain a patch object"
        )
    return call_id, working_patch_from_json(patch_value)


def working_patch_to_json(patch: WorkingPatch) -> JsonObject:
    return {
        "set_milestones": [
            {"key": item.key, "content": item.content} for item in patch.set_milestones
        ],
        "remove_milestones": list(patch.remove_milestones),
        "set_todos": [
            {"key": item.key, "content": item.content, "status": item.status.value}
            for item in patch.set_todos
        ],
        "remove_todos": list(patch.remove_todos),
    }


def working_patch_from_json(value: JsonObject) -> WorkingPatch:
    return WorkingPatch(
        set_milestones=tuple(
            Milestone(
                key=_required_str(item, "key"),
                content=_required_str(item, "content"),
            )
            for item in _object_list(value, "set_milestones")
        ),
        remove_milestones=_str_tuple(value, "remove_milestones"),
        set_todos=tuple(
            TodoItem(
                key=_required_str(item, "key"),
                content=_required_str(item, "content"),
                status=_todo_status(item),
            )
            for item in _object_list(value, "set_todos")
        ),
        remove_todos=_str_tuple(value, "remove_todos"),
    )


# ---------------------------------------------------------------------------
# Background patch


def build_background_patch_signal(
    patch: BackgroundPatch,
    *,
    call_id: str,
    scope: RunScope,
    source: str,
) -> Signal:
    return Signal(
        name=SIGNAL_BACKGROUND_PATCH,
        source=source,
        scope=scope,
        payload={
            "call_id": call_id,
            "load_refs": list(patch.load_refs),
            "evict_refs": list(patch.evict_refs),
        },
    )


def parse_background_patch_signal(signal: Signal) -> tuple[str, BackgroundPatch]:
    call_id = _required_str(signal.payload, "call_id")
    patch = BackgroundPatch(
        load_refs=_str_tuple(signal.payload, "load_refs"),
        evict_refs=_str_tuple(signal.payload, "evict_refs"),
    )
    if patch.is_empty():
        raise ContextContractError("Background patch signal contains no refs")
    return call_id, patch


# ---------------------------------------------------------------------------
# Trace append


@dataclass(frozen=True)
class TraceAppend:
    """A parsed trace append request."""

    kind: TraceAppendKind
    cycle_id: str = ""
    phase: CyclePhase | None = None
    decision: AssistantMessage | None = None
    action_result: ToolResultMessage | None = None
    canonical_action_result: ToolResultMessage | None = None
    origin_refs: tuple[str, ...] = ()
    visual_refs: tuple[str, ...] = ()
    note: str | None = None
    admission_sequence: int | None = None


class TraceAppendKind(StrEnum):
    """Stable trace append signal kinds."""

    DECISION = "decision"
    ACTION_RESULT = "action_result"
    VISUAL = "visual"
    PHASE_NOTE = "phase_note"


TRACE_APPEND_DECISION = TraceAppendKind.DECISION.value
TRACE_APPEND_ACTION_RESULT = TraceAppendKind.ACTION_RESULT.value
TRACE_APPEND_PHASE_NOTE = TraceAppendKind.PHASE_NOTE.value


def build_trace_decision_signal(
    message: AssistantMessage,
    *,
    scope: RunScope,
    source: str,
    cycle_id: str = "",
    phase: CyclePhase | None = None,
) -> Signal:
    payload: JsonObject = {
        "kind": TRACE_APPEND_DECISION,
        "cycle_id": cycle_id,
        "phase": phase.value if phase is not None else "",
        "content": _parts_to_json(message.parts),
        "tool_calls": [
            {
                "id": record.id,
                "name": record.name,
                "arguments": to_json_object(record.arguments),
                "tool_kind": record.kind.value if record.kind is not None else "",
            }
            for record in message.tool_calls
        ],
    }
    reasoning = _reasoning_to_json(message.reasoning)
    if reasoning is not None:
        payload["reasoning"] = reasoning
    return Signal(name=SIGNAL_TRACE_APPEND, source=source, scope=scope, payload=payload)


def build_trace_action_result_signal(
    message: ToolResultMessage,
    *,
    scope: RunScope,
    source: str,
    cycle_id: str = "",
    origin_refs: tuple[str, ...] = (),
    canonical_message: ToolResultMessage | None = None,
) -> Signal:
    payload: JsonObject = {
        "kind": TRACE_APPEND_ACTION_RESULT,
        "cycle_id": cycle_id,
        "call_id": message.call_id,
        "tool_name": message.tool_name,
        "status": message.status.value,
        "content": _parts_to_json(message.parts),
    }
    if canonical_message is not None:
        if (
            canonical_message.call_id != message.call_id
            or canonical_message.tool_name != message.tool_name
            or canonical_message.status is not message.status
        ):
            raise ContextContractError(
                "Canonical action result identity must match its visible message"
            )
        if any(not isinstance(ref, str) or not ref for ref in origin_refs):
            raise ContextContractError(
                "Foldable trace action result origin refs must be non-empty strings"
            )
        if len(set(origin_refs)) != len(origin_refs):
            raise ContextContractError(
                "Foldable trace action result origin refs must be unique"
            )
        payload["origin_refs"] = list(origin_refs)
        payload["canonical_content"] = _parts_to_json(canonical_message.parts)
    return Signal(name=SIGNAL_TRACE_APPEND, source=source, scope=scope, payload=payload)


def build_trace_visual_signal(
    refs: tuple[str, ...], *, scope: RunScope, cycle_id: str
) -> Signal:
    return Signal(
        name=SIGNAL_TRACE_APPEND,
        scope=scope,
        source="loop.phase3",
        payload={
            "kind": TraceAppendKind.VISUAL.value,
            "cycle_id": cycle_id,
            "visual_refs": list(refs),
        },
    )


def build_trace_phase_note_signal(
    note: str,
    *,
    scope: RunScope,
    source: str,
    cycle_id: str = "",
    phase: CyclePhase | None = None,
    admission_sequence: int | None = None,
) -> Signal:
    payload: JsonObject = {
        "kind": TRACE_APPEND_PHASE_NOTE,
        "cycle_id": cycle_id,
        "phase": phase.value if phase is not None else "",
        "note": phase_note_text(note),
        "admission_sequence": admission_sequence,
    }
    return Signal(name=SIGNAL_TRACE_APPEND, source=source, scope=scope, payload=payload)


def parse_trace_append_signal(signal: Signal) -> TraceAppend:
    kind_value = _required_str(signal.payload, "kind")
    try:
        kind = TraceAppendKind(kind_value)
    except ValueError as exc:
        raise ContextContractError(f"Unknown trace append kind: {kind_value}") from exc
    cycle_id = _optional_str(signal.payload, "cycle_id")
    phase = _optional_phase(signal.payload)
    if kind is TraceAppendKind.VISUAL:
        refs = _str_tuple(signal.payload, "visual_refs")
        if not refs:
            raise ContextContractError("Visuals require resource references")
        return TraceAppend(kind=kind, cycle_id=cycle_id, visual_refs=refs)
    if kind is TraceAppendKind.DECISION:
        parts = _parts_from_json(signal.payload)
        if not parts:
            text = _optional_str(signal.payload, "text")
            if text:
                parts = (TextPart(text),)
        tool_calls = tuple(
            ToolCallRecord(
                id=_required_str(item, "id"),
                name=_required_str(item, "name"),
                arguments=_object_field(item, "arguments"),
                kind=_optional_tool_kind(item),
            )
            for item in _object_list(signal.payload, "tool_calls")
        )
        reasoning = _optional_reasoning(signal.payload)
        if not parts and not tool_calls and reasoning is None:
            raise ContextContractError(
                "Trace decision signal has neither text nor tool calls"
            )
        message = AssistantMessage.from_parts(
            *parts,
            reasoning=reasoning,
            tool_calls=tool_calls,
            label="decision",
        )
        return TraceAppend(
            kind=kind,
            cycle_id=cycle_id,
            phase=phase,
            decision=message,
        )
    if kind is TraceAppendKind.ACTION_RESULT:
        status_value = _required_str(signal.payload, "status")
        try:
            status = ToolResultStatus(status_value)
        except ValueError as exc:
            raise ContextContractError(
                f"Unknown tool result status: {status_value}"
            ) from exc
        parts = _parts_from_json(signal.payload)
        if parts:
            message = ToolResultMessage.from_parts(
                call_id=_required_str(signal.payload, "call_id"),
                tool_name=_required_str(signal.payload, "tool_name"),
                parts=parts,
                status=status,
                label="action_result",
            )
        else:
            value = signal.payload.get("value")
            text = _optional_str(signal.payload, "text")
            if isinstance(value, dict):
                message = ToolResultMessage.from_json(
                    call_id=_required_str(signal.payload, "call_id"),
                    tool_name=_required_str(signal.payload, "tool_name"),
                    value=value,
                    status=status,
                    label="action_result",
                )
            else:
                message = ToolResultMessage.from_text(
                    call_id=_required_str(signal.payload, "call_id"),
                    tool_name=_required_str(signal.payload, "tool_name"),
                    text=text or "(empty result)",
                    status=status,
                    label="action_result",
                )
        origin_refs_value = signal.payload.get("origin_refs", [])
        if not isinstance(origin_refs_value, list) or any(
            not isinstance(ref, str) or not ref for ref in origin_refs_value
        ):
            raise ContextContractError(
                "Trace action result origin_refs must be a list of non-empty strings"
            )
        origin_refs = tuple(ref for ref in origin_refs_value if isinstance(ref, str))
        if len(set(origin_refs)) != len(origin_refs):
            raise ContextContractError("Trace action result origin_refs must be unique")
        canonical_action_result = None
        canonical_content = signal.payload.get("canonical_content")
        if canonical_content is not None:
            if not isinstance(canonical_content, list):
                raise ContextContractError(
                    "Foldable trace result requires canonical_content parts"
                )
            canonical_parts = _parts_from_json({"content": canonical_content})
            if not canonical_parts:
                raise ContextContractError(
                    "Foldable trace canonical result requires non-empty content"
                )
            canonical_action_result = ToolResultMessage.from_parts(
                call_id=_required_str(signal.payload, "call_id"),
                tool_name=_required_str(signal.payload, "tool_name"),
                parts=canonical_parts,
                status=status,
                label="action_result_folded",
            )
        return TraceAppend(
            kind=kind,
            cycle_id=cycle_id,
            phase=CyclePhase.PHASE3,
            action_result=message,
            canonical_action_result=canonical_action_result,
            origin_refs=origin_refs,
        )
    if kind is TraceAppendKind.PHASE_NOTE:
        note = phase_note_text(signal.payload.get("note"))
        sequence = signal.payload.get("admission_sequence")
        if sequence is not None and (type(sequence) is not int or sequence <= 0):
            raise ContextContractError("Trace admission sequence must be positive")
        return TraceAppend(
            kind=kind,
            cycle_id=cycle_id,
            phase=phase,
            note=note,
            admission_sequence=sequence,
        )
    raise ContextContractError(f"Unknown trace append kind: {kind.value}")


# ---------------------------------------------------------------------------
# Input append


@dataclass(frozen=True)
class InputAppend:
    text: str
    input_id: str
    reply_to: str = ""
    admission_sequence: int | None = None
    received_at: float | None = None
    answer: QuestionAnswer | None = None
    attachments: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if (
            not (self.text or self.attachments)
            or not self.input_id
            or not isinstance(self.reply_to, str)
        ):
            raise ContextContractError("Input update requires text and stable identity")


def build_input_append_signal(
    text: str,
    *,
    scope: RunScope,
    source: str,
    input_id: str = "",
    reply_to: str = "",
    admission_sequence: int | None = None,
    received_at: float | None = None,
    answer: QuestionAnswer | None = None,
    attachments: tuple[str, ...] = (),
) -> Signal:
    if not text and not attachments:
        raise ContextContractError("Input append signal requires non-empty text")
    return Signal(
        name=SIGNAL_INPUT_APPEND,
        source=source,
        scope=scope,
        payload={
            "text": text,
            "input_id": input_id or f"input_{uuid4().hex}",
            "reply_to": reply_to,
            "admission_sequence": admission_sequence,
            "received_at": received_at,
            "answer": answer.to_json() if answer is not None else None,
            "attachments": list(attachments),
        },
    )


def parse_input_append_signal(signal: Signal) -> InputAppend:
    sequence = signal.payload.get("admission_sequence")
    if sequence is not None and (type(sequence) is not int or sequence <= 0):
        raise ContextContractError("Input admission sequence must be positive")
    received_at = signal.payload.get("received_at")
    if received_at is not None and (
        isinstance(received_at, bool)
        or not isinstance(received_at, (int, float))
        or not isfinite(received_at)
        or received_at < 0
    ):
        raise ContextContractError("Input receipt time must be finite and non-negative")
    try:
        answer = (
            QuestionAnswer.from_json(signal.payload["answer"])
            if signal.payload.get("answer") is not None
            else None
        )
    except QuestionError as exc:
        raise ContextContractError("Input answer is invalid") from exc
    return InputAppend(
        _optional_str(signal.payload, "text"),
        _required_str(signal.payload, "input_id"),
        _optional_str(signal.payload, "reply_to"),
        sequence,
        received_at,
        answer,
        _str_tuple(signal.payload, "attachments")
        if "attachments" in signal.payload
        else (),
    )


# ---------------------------------------------------------------------------
# Payload parsing helpers


def _parts_to_json(parts: tuple[object, ...]) -> list[JsonValue]:
    result: list[JsonValue] = []
    for part in parts:
        if isinstance(part, TextPart):
            result.append({"type": "text", "text": part.text})
        elif isinstance(part, JsonPart):
            result.append({"type": "json", "value": to_json_object(part.value)})
        else:
            raise ContextContractError(
                "Trace append only supports text and JSON message parts"
            )
    return result


def _parts_from_json(value: JsonObject) -> tuple[TextPart | JsonPart, ...]:
    result: list[TextPart | JsonPart] = []
    for item in _object_list(value, "content"):
        part_type = _required_str(item, "type")
        if part_type == "text":
            result.append(TextPart(_required_str(item, "text")))
        elif part_type == "json":
            result.append(JsonPart(_object_field(item, "value")))
        else:
            raise ContextContractError(f"Unknown trace content part type: {part_type}")
    return tuple(result)


def _reasoning_to_json(reasoning: Reasoning | None) -> JsonObject | None:
    if reasoning is None:
        return None
    result: JsonObject = {}
    if reasoning.summary is not None:
        result["summary"] = reasoning.summary
    if reasoning.native_replay is not None:
        replay = reasoning.native_replay
        result["native_replay"] = {
            "mode": replay.mode.value,
            "api_mode": replay.api_mode.value,
            "adapter": replay.adapter.value,
            "provider_id": replay.provider_id,
            "provider_model": replay.provider_model,
            "variant": replay.variant,
            "message_fingerprint": replay.message_fingerprint,
            "prefix_fingerprint": replay.prefix_fingerprint,
            "ordered_items": [to_json_object(item) for item in replay.ordered_items],
        }
    if not result:
        return None
    return result


def _optional_reasoning(value: JsonObject) -> Reasoning | None:
    raw = value.get("reasoning")
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ContextContractError("Trace reasoning must be an object")
    summary = _optional_nullable_str(raw, "summary")
    replay_raw = raw.get("native_replay")
    replay = None
    if replay_raw is not None:
        if not isinstance(replay_raw, dict):
            raise ContextContractError("Trace native replay must be an object")
        try:
            replay = NativeReplay(
                mode=NativeReplayMode(_required_str(replay_raw, "mode")),
                api_mode=ApiMode(_required_str(replay_raw, "api_mode")),
                adapter=AdapterKind(_required_str(replay_raw, "adapter")),
                provider_id=_required_str(replay_raw, "provider_id"),
                provider_model=_required_str(replay_raw, "provider_model"),
                message_fingerprint=_required_str(replay_raw, "message_fingerprint"),
                prefix_fingerprint=_optional_nullable_str(
                    replay_raw, "prefix_fingerprint"
                ),
                variant=_optional_nullable_str(replay_raw, "variant"),
                ordered_items=_object_list(replay_raw, "ordered_items"),
            )
        except (ValueError, LLMContractError) as exc:
            raise ContextContractError("Invalid native reasoning replay") from exc

    if summary is None and replay is None:
        return None
    return Reasoning(summary=summary, native_replay=replay)


def _required_str(value: JsonObject, name: str) -> str:
    item = value.get(name)
    if not isinstance(item, str) or not item:
        raise ContextContractError(
            f"Signal payload field must be a non-empty string: {name}"
        )
    return item


def _optional_str(value: JsonObject, name: str) -> str:
    item = value.get(name, "")
    if not isinstance(item, str):
        raise ContextContractError(f"Signal payload field must be a string: {name}")
    return item


def _optional_nullable_str(value: JsonObject, name: str) -> str | None:
    item = value.get(name)
    if item is None:
        return None
    if not isinstance(item, str):
        raise ContextContractError(f"Signal payload field must be a string: {name}")
    return item


def _str_tuple(value: JsonObject, name: str) -> tuple[str, ...]:
    item = value.get(name)
    if item is None:
        return ()
    if not isinstance(item, list):
        raise ContextContractError(
            f"Signal payload field must be a string list: {name}"
        )
    result: list[str] = []
    for element in item:
        if not isinstance(element, str) or not element:
            raise ContextContractError(
                f"Signal payload field must contain non-empty strings: {name}"
            )
        result.append(element)
    return tuple(result)


def _object_list(value: JsonObject, name: str) -> tuple[JsonObject, ...]:
    item = value.get(name)
    if item is None:
        return ()
    if not isinstance(item, list):
        raise ContextContractError(
            f"Signal payload field must be an object list: {name}"
        )
    result: list[JsonObject] = []
    for element in item:
        if not isinstance(element, dict):
            raise ContextContractError(
                f"Signal payload field must contain objects: {name}"
            )
        result.append(element)
    return tuple(result)


def _object_field(value: JsonObject, name: str) -> JsonObject:
    item = value.get(name)
    if not isinstance(item, dict):
        raise ContextContractError(f"Signal payload field must be an object: {name}")
    return item


def _todo_status(item: JsonObject) -> TodoStatus:
    raw = item.get("status", TodoStatus.PENDING.value)
    if not isinstance(raw, str):
        raise ContextContractError("Todo status must be a string")
    try:
        return TodoStatus(raw)
    except ValueError as exc:
        raise ContextContractError(f"Unknown todo status: {raw}") from exc


def _optional_phase(value: JsonObject) -> CyclePhase | None:
    raw = value.get("phase", "")
    if not isinstance(raw, str):
        raise ContextContractError("Signal payload phase must be a string")
    if not raw:
        return None
    try:
        return CyclePhase(raw)
    except ValueError as exc:
        raise ContextContractError(f"Unknown cycle phase: {raw}") from exc


def _optional_tool_kind(item: JsonObject) -> ToolKind | None:
    raw = item.get("tool_kind", "")
    if not isinstance(raw, str):
        raise ContextContractError("Tool call kind must be a string")
    if not raw:
        return None
    try:
        return ToolKind(raw)
    except ValueError as exc:
        raise ContextContractError(f"Unknown tool kind: {raw}") from exc
