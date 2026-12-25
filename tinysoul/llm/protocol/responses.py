"""Unified LLM response models and interpretation."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from enum import StrEnum

from tinysoul.infra.json import JsonObject, JsonTypeError, to_json_object
from tinysoul.prompts import llm as prompt_text

from ..errors import LLMContractError
from .reasoning import Reasoning
from .tools import ToolCallRecord, ToolScope, ToolUse
from .usage import TokenUsage


class AnswerFormat(StrEnum):
    """Expected model answer format."""

    NONE = "none"
    TEXT = "text"
    JSON_OBJECT = "json_object"


class ResponseStopReason(StrEnum):
    """Provider-neutral reason why response generation stopped."""

    COMPLETE = "complete"
    TOOL_CALLS = "tool_calls"
    OUTPUT_LIMIT = "output_limit"
    CONTENT_FILTER = "content_filter"
    INCOMPLETE = "incomplete"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class RawResponse:
    """Provider-normalized raw model response."""

    answer_text: str
    model_id: str
    provider_id: str
    tool_calls: tuple[ToolCallRecord, ...] = field(default_factory=tuple)
    reasoning: Reasoning | None = None
    stop_reason: ResponseStopReason = ResponseStopReason.UNKNOWN
    usage: TokenUsage = field(default_factory=TokenUsage)
    metadata: dict[str, object] = field(default_factory=dict)
    provider_payload: JsonObject | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.answer_text, str):
            raise LLMContractError("RawResponse.answer_text must be a string")
        if not isinstance(self.model_id, str) or not self.model_id:
            raise LLMContractError("RawResponse.model_id must be non-empty")
        if not isinstance(self.provider_id, str) or not self.provider_id:
            raise LLMContractError("RawResponse.provider_id must be non-empty")
        object.__setattr__(
            self,
            "tool_calls",
            _tool_calls(self.tool_calls, field="RawResponse.tool_calls"),
        )
        if self.reasoning is not None and not isinstance(self.reasoning, Reasoning):
            raise LLMContractError("RawResponse.reasoning must be Reasoning or None")
        if not isinstance(self.stop_reason, ResponseStopReason):
            raise LLMContractError(
                "RawResponse.stop_reason must be a ResponseStopReason"
            )
        if not isinstance(self.usage, TokenUsage):
            raise LLMContractError("RawResponse.usage must be TokenUsage")
        object.__setattr__(
            self,
            "metadata",
            _string_key_mapping(self.metadata, field="RawResponse.metadata"),
        )
        if self.provider_payload is not None:
            object.__setattr__(
                self,
                "provider_payload",
                _json_object(
                    self.provider_payload,
                    field="RawResponse.provider_payload",
                ),
            )


@dataclass(frozen=True)
class TextAnswer:
    """Interpreted text answer."""

    text: str


@dataclass(frozen=True)
class JsonAnswer:
    """Interpreted JSON object answer."""

    value: JsonObject


Answer = TextAnswer | JsonAnswer


class TaskResultStatus(StrEnum):
    """Completion status of a task result."""

    SUCCESS = "success"
    FAILURE = "failure"


class TaskFailureReason(StrEnum):
    """Stable reason for a locally recoverable LLM task failure."""

    TASK_FAILURE = "task_failure"
    INVALID_OUTPUT_PROTOCOL = "invalid_output_protocol"
    OUTPUT_LIMIT_REACHED = "output_limit_reached"
    CONTENT_FILTERED = "content_filtered"
    INCOMPLETE_RESPONSE = "incomplete_response"
    INPUT_CAPACITY = "input_capacity"
    INPUT_CAPABILITY = "input_capability"


class TaskFailureScope(StrEnum):
    """Stable limiting condition that a caller must change or recover."""

    TASK = "llm.task"
    OUTPUT = "llm.output"
    OUTPUT_PROTOCOL = "llm.output_protocol"


@dataclass(frozen=True)
class TaskFailure:
    """Stable recovery facts and diagnostics for a failed task result."""

    model_feedback: str | None = None
    reason: TaskFailureReason = TaskFailureReason.TASK_FAILURE
    scope: TaskFailureScope = TaskFailureScope.TASK
    constraint: JsonObject = field(default_factory=dict)
    frame_data: JsonObject = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not isinstance(self.reason, TaskFailureReason):
            raise LLMContractError("TaskFailure.reason must be a TaskFailureReason")
        if not isinstance(self.scope, TaskFailureScope):
            raise LLMContractError("TaskFailure.scope must be a TaskFailureScope")
        object.__setattr__(
            self,
            "constraint",
            _json_object(self.constraint, field="TaskFailure.constraint"),
        )
        object.__setattr__(
            self,
            "frame_data",
            _json_object(self.frame_data, field="TaskFailure.frame_data"),
        )


@dataclass(frozen=True)
class TaskResult:
    """Interpreted task result."""

    status: TaskResultStatus
    raw_response: RawResponse | None
    answer: Answer | None
    tool_calls: tuple[ToolCallRecord, ...] = field(default_factory=tuple)
    failure: TaskFailure | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.status, TaskResultStatus):
            raise LLMContractError("TaskResult.status must be a TaskResultStatus")
        if self.status is TaskResultStatus.SUCCESS and self.failure is not None:
            raise LLMContractError("Successful task results cannot carry failure data")
        if self.status is TaskResultStatus.FAILURE and self.failure is None:
            raise LLMContractError("Failed task results must carry failure data")
        if self.raw_response is not None and not isinstance(
            self.raw_response, RawResponse
        ):
            raise LLMContractError(
                "TaskResult.raw_response must be a RawResponse or absent"
            )
        if self.raw_response is None and (
            self.status is not TaskResultStatus.FAILURE
            or self.answer is not None
            or self.tool_calls
        ):
            raise LLMContractError(
                "A task without a provider response must be an empty local failure"
            )
        if self.answer is not None and not isinstance(
            self.answer,
            (TextAnswer, JsonAnswer),
        ):
            raise LLMContractError(
                "TaskResult.answer must be an interpreted answer or None"
            )
        object.__setattr__(
            self,
            "tool_calls",
            _tool_calls(self.tool_calls, field="TaskResult.tool_calls"),
        )
        if self.failure is not None and not isinstance(self.failure, TaskFailure):
            raise LLMContractError("TaskResult.failure must be a TaskFailure or None")

    @classmethod
    def success(
        cls,
        *,
        raw_response: RawResponse,
        answer: Answer | None,
        tool_calls: tuple[ToolCallRecord, ...],
    ) -> TaskResult:
        return cls(
            status=TaskResultStatus.SUCCESS,
            raw_response=raw_response,
            answer=answer,
            tool_calls=tool_calls,
        )

    @classmethod
    def failure_result(
        cls,
        *,
        raw_response: RawResponse,
        failure: TaskFailure,
        answer: Answer | None = None,
        tool_calls: tuple[ToolCallRecord, ...] = (),
    ) -> TaskResult:
        return cls(
            status=TaskResultStatus.FAILURE,
            raw_response=raw_response,
            answer=answer,
            tool_calls=tool_calls,
            failure=failure,
        )


class ResponseInterpretError(Exception):
    """Raised when a model response cannot satisfy task settings."""


class ResponseInterpreter:
    """Interpret raw model responses according to task settings."""

    def interpret(
        self,
        response: RawResponse,
        answer_format: AnswerFormat,
        tool_use: ToolUse,
        *,
        tool_scope: ToolScope | None = None,
    ) -> TaskResult:
        answer: Answer | None
        if answer_format is AnswerFormat.NONE:
            answer = None
        elif answer_format is AnswerFormat.TEXT:
            answer = TextAnswer(response.answer_text)
        elif answer_format is AnswerFormat.JSON_OBJECT:
            answer = JsonAnswer(self._parse_json_object(response.answer_text))
        else:
            raise ResponseInterpretError(
                prompt_text.unsupported_answer_format(answer_format=answer_format)
            )

        tool_calls = self._interpret_tool_calls(
            response,
            tool_use,
            tool_scope=tool_scope,
        )
        return TaskResult.success(
            raw_response=response,
            answer=answer,
            tool_calls=tool_calls,
        )

    def _interpret_tool_calls(
        self,
        response: RawResponse,
        tool_use: ToolUse,
        *,
        tool_scope: ToolScope | None,
    ) -> tuple[ToolCallRecord, ...]:
        if tool_use is ToolUse.DISABLED:
            if response.tool_calls:
                raise ResponseInterpretError(
                    prompt_text.TOOL_CALLS_ARE_DISABLED_FOR_THIS_TASK
                )
            return ()
        if tool_use is ToolUse.OPTIONAL:
            return self._validate_tool_scope(response.tool_calls, tool_scope)
        if tool_use is ToolUse.REQUIRED:
            if not response.tool_calls:
                raise ResponseInterpretError(
                    prompt_text.EXPECTED_AT_LEAST_ONE_TOOL_CALL
                )
            return self._validate_tool_scope(response.tool_calls, tool_scope)
        raise ResponseInterpretError(
            prompt_text.unsupported_tool_use(tool_use=tool_use)
        )

    def _validate_tool_scope(
        self,
        tool_calls: tuple[ToolCallRecord, ...],
        tool_scope: ToolScope | None,
    ) -> tuple[ToolCallRecord, ...]:
        if not tool_calls or tool_scope is None:
            return tool_calls
        visible = {tool.name: tool for tool in tool_scope.visible_tools()}
        normalized: list[ToolCallRecord] = []
        for tool_call in tool_calls:
            tool = visible.get(tool_call.name)
            if tool is None:
                raise ResponseInterpretError(
                    prompt_text.unexpected_tool_call(name=tool_call.name[:200])
                )
            if tool_call.kind is not None and tool_call.kind is not tool.kind:
                raise ResponseInterpretError(
                    prompt_text.tool_kind_mismatch(name=tool_call.name)
                )
            normalized.append(replace(tool_call, kind=tool.kind))
        forced_name = tool_scope.selection.forced_name
        if forced_name is not None and not any(
            tool_call.name == forced_name for tool_call in tool_calls
        ):
            raise ResponseInterpretError(
                prompt_text.missing_forced_tool(forced_name=forced_name)
            )
        return tuple(normalized)

    def _parse_json_object(self, text: str) -> JsonObject:
        cleaned = _normalize_json_text(text)
        try:
            value = json.loads(cleaned)
        except json.JSONDecodeError as exc:
            raise ResponseInterpretError(
                prompt_text.invalid_json_response(
                    detail=exc.msg, line=exc.lineno, column=exc.colno
                )
            ) from exc
        if not isinstance(value, dict):
            raise ResponseInterpretError(
                prompt_text.expected_json_object(type_name=type(value).__name__)
            )
        return to_json_object(value)


def _normalize_json_text(text: str) -> str:
    stripped = text.strip()
    lines = stripped.splitlines()
    if (
        len(lines) >= 3
        and lines[0].strip().lower() == "```json"
        and lines[-1].strip() == "```"
    ):
        return "\n".join(lines[1:-1]).strip()
    return stripped


def _json_object(value: object, *, field: str) -> JsonObject:
    try:
        return to_json_object(value)
    except JsonTypeError as exc:
        raise LLMContractError(f"{field} must be a JSON object") from exc


def _tool_calls(
    value: tuple[ToolCallRecord, ...],
    *,
    field: str,
) -> tuple[ToolCallRecord, ...]:
    try:
        tool_calls = tuple(value)
    except TypeError as exc:
        raise LLMContractError(
            f"{field} must be an iterable of ToolCallRecord values"
        ) from exc
    for tool_call in tool_calls:
        if not isinstance(tool_call, ToolCallRecord):
            raise LLMContractError(f"{field} must contain ToolCallRecord values")
    return tool_calls


def _string_key_mapping(value: object, *, field: str) -> dict[str, object]:
    if not isinstance(value, Mapping):
        raise LLMContractError(f"{field} must be a mapping")
    result: dict[str, object] = {}
    for key, item in value.items():
        if not isinstance(key, str):
            raise LLMContractError(f"{field} keys must be strings")
        result[key] = item
    return result
