"""Immutable Session business records and active-head manifest."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from enum import StrEnum
from time import time_ns
from uuid import uuid4

from tinysoul.infra.json import JsonObject, to_json_object
from tinysoul.infra.time import CalendarDay, CalendarDayError
from tinysoul.kernel.action import ActionInvariantError, ActionLocalFailure
from tinysoul.kernel.context.builtin.trace import TraceFactKind
from tinysoul.kernel.identity import TurnIdentity, TurnIdentityError
from tinysoul.kernel.interaction import QuestionAnswer, QuestionError
from tinysoul.kernel.loop.errors import LoopContractError
from tinysoul.kernel.loop.outcomes import TurnFailure, TurnOutcomeStatus

from ..errors import SessionContractError

SESSION_RECORD_SCHEMA_VERSION = 12
SESSION_MANIFEST_SCHEMA_VERSION = 3
_TURN_REF = re.compile(r"^session:turn/([0-9]{4}-[0-9]{2}-[0-9]{2}/[1-9][0-9]*)$")


class SessionRecordKind(StrEnum):
    TURN = "turn"


class SessionActionOutcome(StrEnum):
    SUCCESS = "success"
    FAILED = "failed"
    TIMEOUT = "timeout"
    CANCELLED = "cancelled"
    NOT_EXECUTED = "not_executed"
    UNKNOWN = "unknown"


@dataclass(frozen=True)
class SessionFact:
    """An ordered reference into one immutable record, without duplicate bodies."""

    kind: TraceFactKind
    ref: str
    admission_sequence: int | None = None

    def __post_init__(self) -> None:
        if not isinstance(self.kind, TraceFactKind) or not self.ref:
            raise SessionContractError("Session fact requires a typed kind and ref")
        if self.admission_sequence is not None and (
            type(self.admission_sequence) is not int or self.admission_sequence <= 0
        ):
            raise SessionContractError("Session admission sequence must be positive")

    def to_json(self) -> JsonObject:
        return {
            "kind": self.kind.value,
            "ref": self.ref,
            "admission_sequence": self.admission_sequence,
        }

    @classmethod
    def from_json(cls, value: object) -> SessionFact:
        item = _exact_object(
            value, {"kind", "ref", "admission_sequence"}, "Session fact"
        )
        try:
            kind = TraceFactKind(_required_text(item, "kind"))
        except ValueError as exc:
            raise SessionContractError("Invalid Session fact kind") from exc
        sequence = item["admission_sequence"]
        if sequence is not None and (type(sequence) is not int or sequence <= 0):
            raise SessionContractError("Session admission sequence must be positive")
        return cls(kind, _required_text(item, "ref"), sequence)


@dataclass(frozen=True)
class SessionInputRecord:
    text: str
    received_at: float
    input_id: str = field(default_factory=lambda: f"input_{uuid4().hex}")
    reply_to: str = ""
    answer: QuestionAnswer | None = None
    attachments: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if (
            not isinstance(self.input_id, str)
            or not self.input_id
            or not isinstance(self.reply_to, str)
        ):
            raise SessionContractError("Session input identity is invalid")
        if not isinstance(self.text, str) or not (self.text or self.attachments):
            raise SessionContractError("Session requires text or attachments")
        if len(self.attachments) > 8 or not isinstance(self.attachments, tuple):
            raise SessionContractError("Invalid input attachments")
        _non_empty_strings(self.attachments, "Session attachments", unique=True)
        if (
            isinstance(self.received_at, bool)
            or not isinstance(self.received_at, (int, float))
            or self.received_at < 0
        ):
            raise SessionContractError("Session input timestamp must be non-negative")
        if self.answer is not None and not isinstance(self.answer, QuestionAnswer):
            raise SessionContractError("Session input answer must be typed")

    def to_json(self) -> JsonObject:
        value: JsonObject = {
            "text": self.text,
            "received_at": float(self.received_at),
            "input_id": self.input_id,
            "reply_to": self.reply_to,
        }
        if self.answer is not None:
            value["answer"] = self.answer.to_json()
        if self.attachments:
            value["attachments"] = list(self.attachments)
        return value

    @classmethod
    def from_json(cls, value: object) -> "SessionInputRecord":
        item = _limited_object(
            value,
            {"text", "received_at", "input_id", "reply_to", "answer", "attachments"},
            "Session input",
        )
        if not {"text", "received_at", "input_id", "reply_to"} <= set(item):
            raise SessionContractError("Session input is missing required fields")
        reply_to = item["reply_to"]
        if not isinstance(reply_to, str):
            raise SessionContractError("Session input reply target must be text")
        try:
            answer = (
                QuestionAnswer.from_json(item["answer"]) if "answer" in item else None
            )
        except QuestionError as exc:
            raise SessionContractError("Session input answer is invalid") from exc
        text, images = item.get("text"), item.get("attachments", [])
        if (
            not isinstance(text, str)
            or not isinstance(images, list)
            or any(not isinstance(ref, str) for ref in images)
        ):
            raise SessionContractError("Invalid input body")
        return cls(
            text=text,
            attachments=tuple(ref for ref in images if isinstance(ref, str)),
            received_at=_non_negative_number(item, "received_at"),
            input_id=_required_text(item, "input_id"),
            reply_to=reply_to,
            answer=answer,
        )


@dataclass(frozen=True)
class SessionOutputRecord:
    text: str
    references: tuple[str, ...] = field(default_factory=tuple)

    def __post_init__(self) -> None:
        if not isinstance(self.text, str) or not self.text:
            raise SessionContractError("Session output text must be non-empty")
        object.__setattr__(
            self,
            "references",
            _non_empty_strings(self.references, "Session output references"),
        )

    def to_json(self) -> JsonObject:
        value: JsonObject = {"text": self.text}
        if self.references:
            value["references"] = list(self.references)
        return value

    @classmethod
    def from_json(cls, value: object) -> "SessionOutputRecord":
        item = _limited_object(value, {"text", "references"}, "Session output")
        return cls(
            text=_required_text(item, "text"),
            references=_string_list(item.get("references", []), "references"),
        )


@dataclass(frozen=True)
class SessionActionRecord:
    action: str
    request: JsonObject
    outcome: SessionActionOutcome
    result: JsonObject = field(default_factory=dict)
    failure: ActionLocalFailure | None = None
    references: tuple[str, ...] = field(default_factory=tuple)
    result_id: str = ""

    def __post_init__(self) -> None:
        if not isinstance(self.action, str) or not self.action:
            raise SessionContractError("Session Action name must be non-empty")
        if not isinstance(self.result_id, str):
            raise SessionContractError("Session Action result identity must be text")
        if not isinstance(self.outcome, SessionActionOutcome):
            raise SessionContractError("Session Action outcome is invalid")
        object.__setattr__(self, "request", to_json_object(self.request))
        result = to_json_object(self.result)
        if "failure" in result:
            raise SessionContractError("Session Action result cannot contain failure")
        object.__setattr__(self, "result", result)
        if self.failure is not None and not isinstance(
            self.failure,
            ActionLocalFailure,
        ):
            raise SessionContractError(
                "Session Action failure must be an ActionLocalFailure"
            )
        object.__setattr__(
            self,
            "references",
            _non_empty_strings(self.references, "Session Action references"),
        )
        if self.outcome is SessionActionOutcome.SUCCESS and self.failure is not None:
            raise SessionContractError("Successful Session Action cannot have failure")
        if (
            self.outcome in {SessionActionOutcome.FAILED, SessionActionOutcome.TIMEOUT}
            and self.failure is None
        ):
            raise SessionContractError("Failed Session Action requires failure facts")
        if self.outcome in {
            SessionActionOutcome.CANCELLED,
            SessionActionOutcome.NOT_EXECUTED,
            SessionActionOutcome.UNKNOWN,
        } and (self.failure is not None or self.result):
            raise SessionContractError(
                "Interrupted Session Action cannot fabricate a result"
            )

    def to_json(self) -> JsonObject:
        value: JsonObject = {
            "action": self.action,
            "request": self.request,
            "outcome": self.outcome.value,
            "result_id": self.result_id,
        }
        if self.result:
            value["result"] = self.result
        if self.failure is not None:
            value["failure"] = self.failure.to_json()
        if self.references:
            value["references"] = list(self.references)
        return value

    @classmethod
    def from_json(cls, value: object) -> "SessionActionRecord":
        item = _limited_object(
            value,
            {
                "action",
                "request",
                "outcome",
                "result",
                "failure",
                "references",
                "result_id",
            },
            "Session Action",
        )
        try:
            outcome = SessionActionOutcome(item.get("outcome"))
        except (TypeError, ValueError) as exc:
            raise SessionContractError("Session Action outcome is invalid") from exc
        result = _optional_object(item, "result")
        return cls(
            action=_required_text(item, "action"),
            result_id=_optional_text(item, "result_id"),
            request=_required_object(item, "request"),
            outcome=outcome,
            result=result,
            failure=_optional_action_failure(item),
            references=_string_list(item.get("references", []), "references"),
        )


@dataclass(frozen=True)
class SessionTurnRecord:
    ref: str
    day: str
    inputs: tuple[SessionInputRecord, ...]
    working: JsonObject
    background_refs: tuple[str, ...]
    output: SessionOutputRecord | None
    exhausted: bool
    actions: tuple[SessionActionRecord, ...]
    status: TurnOutcomeStatus
    timeline: tuple[SessionFact, ...] = ()
    notes: tuple[JsonObject, ...] = ()
    segments: JsonObject = field(default_factory=dict)
    failure: TurnFailure | None = None
    finish_failures: tuple[TurnFailure, ...] = ()
    recorded_at_ns: int = field(default_factory=time_ns)
    kind: SessionRecordKind = field(default=SessionRecordKind.TURN, init=False)
    schema_version: int = field(default=SESSION_RECORD_SCHEMA_VERSION, init=False)

    def __post_init__(self) -> None:
        if _TURN_REF.fullmatch(self.ref) is None:
            raise SessionContractError("Session Turn ref is invalid")
        _require_day(self.day)
        try:
            identity = TurnIdentity.parse(self.turn_id)
        except TurnIdentityError as exc:
            raise SessionContractError("Session Turn identity is invalid") from exc
        if str(identity.day) != self.day:
            raise SessionContractError("Session Turn identity must match its day")
        inputs = tuple(self.inputs)
        if not inputs or any(
            not isinstance(item, SessionInputRecord) for item in inputs
        ):
            raise SessionContractError("Session Turn requires typed inputs")
        object.__setattr__(self, "inputs", inputs)
        object.__setattr__(self, "working", to_json_object(self.working))
        object.__setattr__(self, "segments", to_json_object(self.segments))
        object.__setattr__(
            self,
            "background_refs",
            _non_empty_strings(
                self.background_refs,
                "Session Turn background refs",
                unique=True,
            ),
        )
        if self.output is not None and not isinstance(self.output, SessionOutputRecord):
            raise SessionContractError("Session Turn output is invalid")
        if not isinstance(self.exhausted, bool):
            raise SessionContractError("Session Turn exhausted must be a boolean")
        if not isinstance(self.status, TurnOutcomeStatus):
            raise SessionContractError("Session Turn status must be typed")
        if self.failure is not None and not isinstance(self.failure, TurnFailure):
            raise SessionContractError("Session Turn failure must be typed")
        if any(not isinstance(item, TurnFailure) for item in self.finish_failures):
            raise SessionContractError("Session Turn finish failures must be typed")
        if (self.status is TurnOutcomeStatus.FAILED) != bool(
            self.failure or self.finish_failures
        ):
            raise SessionContractError("Session Turn failure and status disagree")
        if (self.status is TurnOutcomeStatus.ANSWERED) != (self.output is not None):
            raise SessionContractError("Only an answered Session Turn has output")
        actions = tuple(self.actions)
        if any(not isinstance(item, SessionActionRecord) for item in actions):
            raise SessionContractError("Session Turn actions must be typed records")
        object.__setattr__(self, "actions", actions)
        notes = tuple(to_json_object(item) for item in self.notes)
        object.__setattr__(self, "notes", notes)
        object.__setattr__(self, "timeline", tuple(self.timeline))
        targets = {
            *(f"{self.ref}#input/{index}" for index in range(len(inputs))),
            *(f"{self.ref}#action/{index}" for index in range(len(actions))),
            *(f"{self.ref}#note/{index}" for index in range(len(notes))),
        }
        if any(
            not isinstance(item, SessionFact) or item.ref not in targets
            for item in self.timeline
        ):
            raise SessionContractError("Session timeline must reference its own facts")
        input_ids = tuple(item.input_id for item in inputs)
        result_ids = tuple(item.result_id for item in actions if item.result_id)
        if len(set(input_ids)) != len(input_ids) or len(set(result_ids)) != len(
            result_ids
        ):
            raise SessionContractError("Session occurrence identities must be unique")
        questions = {
            item.result_id
            for item in actions
            if item.action == "core.ask"
            and item.outcome is SessionActionOutcome.SUCCESS
        }
        if any(item.reply_to and item.reply_to not in questions for item in inputs):
            raise SessionContractError(
                "Session reply must refer to a successful question"
            )
        _require_recorded_at(self.recorded_at_ns)

    @property
    def turn_id(self) -> str:
        match = _TURN_REF.fullmatch(self.ref)
        assert match is not None
        return match.group(1)

    def to_json(self) -> JsonObject:
        return {
            "schema_version": self.schema_version,
            "kind": self.kind.value,
            "ref": self.ref,
            "day": self.day,
            "recorded_at_ns": self.recorded_at_ns,
            "inputs": [item.to_json() for item in self.inputs],
            "working": self.working,
            "segments": self.segments,
            "background_refs": list(self.background_refs),
            "output": self.output.to_json() if self.output is not None else None,
            "exhausted": self.exhausted,
            "status": self.status.value,
            "failure": self.failure.to_json() if self.failure is not None else None,
            "finish_failures": [item.to_json() for item in self.finish_failures],
            "actions": [item.to_json() for item in self.actions],
            "timeline": [item.to_json() for item in self.timeline],
            "notes": list(self.notes),
        }

    @classmethod
    def from_json(cls, value: JsonObject) -> "SessionTurnRecord":
        _require_record_header(value, SessionRecordKind.TURN)
        _require_fields(
            value,
            {
                "schema_version",
                "kind",
                "ref",
                "day",
                "recorded_at_ns",
                "inputs",
                "working",
                "segments",
                "background_refs",
                "output",
                "exhausted",
                "status",
                "failure",
                "finish_failures",
                "actions",
                "timeline",
                "notes",
            },
            "Session Turn record",
        )
        raw_inputs = _required_list(value, "inputs")
        raw_actions = _required_list(value, "actions")
        raw_output = value.get("output")
        return cls(
            ref=_required_text(value, "ref"),
            day=_required_text(value, "day"),
            recorded_at_ns=_non_negative_int(value, "recorded_at_ns"),
            inputs=tuple(SessionInputRecord.from_json(item) for item in raw_inputs),
            working=_required_object(value, "working"),
            segments=_required_object(value, "segments"),
            background_refs=_string_list(
                value.get("background_refs", []), "background_refs"
            ),
            output=(
                SessionOutputRecord.from_json(raw_output)
                if raw_output is not None
                else None
            ),
            exhausted=_required_bool(value, "exhausted"),
            status=_turn_status(value),
            failure=(
                _turn_failure(value["failure"])
                if value["failure"] is not None
                else None
            ),
            finish_failures=tuple(
                _turn_failure(item) for item in _required_list(value, "finish_failures")
            ),
            actions=tuple(SessionActionRecord.from_json(item) for item in raw_actions),
            timeline=tuple(
                SessionFact.from_json(item)
                for item in _required_list(value, "timeline")
            ),
            notes=tuple(
                _required_note(item) for item in _required_list(value, "notes")
            ),
        )


def _required_note(value: object) -> JsonObject:
    if not isinstance(value, dict):
        raise SessionContractError("Session note must be an object")
    return to_json_object(value)


def _turn_status(value: JsonObject) -> TurnOutcomeStatus:
    try:
        return TurnOutcomeStatus(_required_text(value, "status"))
    except ValueError as exc:
        raise SessionContractError("Session Turn status is invalid") from exc


def _turn_failure(value: object) -> TurnFailure:
    item = _exact_object(
        value,
        {"reason", "message", "module", "kind", "feedback"},
        "Session Turn failure",
    )
    module = item["module"]
    kind = item["kind"]
    if not isinstance(module, str) or not isinstance(kind, str):
        raise SessionContractError("Session Turn failure identity is invalid")
    try:
        return TurnFailure(
            reason=_required_text(item, "reason"),
            message=_required_text(item, "message"),
            module=module,
            kind=kind,
            feedback=_string_list(item["feedback"], "feedback"),
        )
    except LoopContractError as exc:
        raise SessionContractError("Session Turn failure is invalid") from exc


@dataclass(frozen=True)
class SessionManifest:
    day: str
    revision: int = 0
    refs: tuple[str, ...] = field(default_factory=tuple)
    schema_version: int = field(default=SESSION_MANIFEST_SCHEMA_VERSION, init=False)

    def __post_init__(self) -> None:
        _require_day(self.day)
        if (
            isinstance(self.revision, bool)
            or not isinstance(self.revision, int)
            or self.revision < 0
        ):
            raise SessionContractError("Session manifest revision cannot be negative")
        refs = _non_empty_strings(self.refs, "Session manifest refs", unique=True)
        for ref in refs:
            session_ref_kind(ref)
        object.__setattr__(self, "refs", refs)

    def to_json(self) -> JsonObject:
        return {
            "schema_version": self.schema_version,
            "day": self.day,
            "revision": self.revision,
            "refs": list(self.refs),
        }

    @classmethod
    def from_json(cls, value: JsonObject) -> "SessionManifest":
        _require_fields(
            value,
            {"schema_version", "day", "revision", "refs"},
            "Session manifest",
        )
        if value.get("schema_version") != SESSION_MANIFEST_SCHEMA_VERSION:
            raise SessionContractError(
                f"Session manifest schema_version must be {SESSION_MANIFEST_SCHEMA_VERSION}"
            )
        return cls(
            day=_required_text(value, "day"),
            revision=_non_negative_int(value, "revision"),
            refs=_string_list(value.get("refs", []), "refs"),
        )


def session_record_from_json(value: JsonObject) -> SessionTurnRecord:
    if value.get("schema_version") != SESSION_RECORD_SCHEMA_VERSION:
        raise SessionContractError(
            f"Session record schema_version must be {SESSION_RECORD_SCHEMA_VERSION}"
        )
    kind = value.get("kind")
    if kind == SessionRecordKind.TURN.value:
        return SessionTurnRecord.from_json(value)
    raise SessionContractError("Session record kind is invalid")


def session_ref_kind(ref: str) -> SessionRecordKind:
    if not isinstance(ref, str):
        raise SessionContractError("Session ref must be text")
    if _TURN_REF.fullmatch(ref) is not None:
        return SessionRecordKind.TURN
    raise SessionContractError(f"Invalid Session ref: {ref}")


def same_record_facts(left: SessionTurnRecord, right: SessionTurnRecord) -> bool:
    left_value = left.to_json()
    right_value = right.to_json()
    left_value.pop("recorded_at_ns", None)
    right_value.pop("recorded_at_ns", None)
    return left_value == right_value


def _require_record_header(value: JsonObject, kind: SessionRecordKind) -> None:
    if value.get("schema_version") != SESSION_RECORD_SCHEMA_VERSION:
        raise SessionContractError(
            f"Session record schema_version must be {SESSION_RECORD_SCHEMA_VERSION}"
        )
    if value.get("kind") != kind.value:
        raise SessionContractError("Session record kind is inconsistent")


def _require_fields(value: JsonObject, fields: set[str], owner: str) -> None:
    if set(value) != fields:
        raise SessionContractError(f"{owner} fields are invalid")


def _require_day(value: str) -> None:
    try:
        CalendarDay.parse(value)
    except CalendarDayError as exc:
        raise SessionContractError("Session day must be an ISO date") from exc


def _require_recorded_at(value: int) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise SessionContractError("Session recorded_at_ns must be non-negative")


def _limited_object(value: object, fields: set[str], owner: str) -> JsonObject:
    if not isinstance(value, dict):
        raise SessionContractError(f"{owner} must be an object")
    unknown = set(value) - fields
    if unknown:
        raise SessionContractError(f"{owner} contains unknown fields")
    return to_json_object(value)


def _exact_object(value: object, fields: set[str], owner: str) -> JsonObject:
    item = _limited_object(value, fields, owner)
    if set(item) != fields:
        raise SessionContractError(f"{owner} is missing required fields")
    return item


def _required_text(value: JsonObject, name: str) -> str:
    item = value.get(name)
    if not isinstance(item, str) or not item:
        raise SessionContractError(f"Session field must be non-empty text: {name}")
    return item


def _optional_text(value: JsonObject, name: str) -> str:
    item = value.get(name, "")
    if not isinstance(item, str):
        raise SessionContractError(f"Session field must be text: {name}")
    return item


def _required_object(value: JsonObject, name: str) -> JsonObject:
    item = value.get(name)
    if not isinstance(item, dict):
        raise SessionContractError(f"Session field must be an object: {name}")
    return to_json_object(item)


def _optional_object(value: JsonObject, name: str) -> JsonObject:
    item = value.get(name, {})
    if not isinstance(item, dict):
        raise SessionContractError(f"Session field must be an object: {name}")
    return to_json_object(item)


def _optional_action_failure(value: JsonObject) -> ActionLocalFailure | None:
    if "failure" not in value:
        return None
    try:
        return ActionLocalFailure.from_json(value["failure"])
    except ActionInvariantError as exc:
        raise SessionContractError(f"Session Action failure is invalid: {exc}") from exc


def _required_list(value: JsonObject, name: str) -> list[object]:
    item = value.get(name)
    if not isinstance(item, list):
        raise SessionContractError(f"Session field must be a list: {name}")
    return list(item)


def _required_bool(value: JsonObject, name: str) -> bool:
    item = value.get(name)
    if not isinstance(item, bool):
        raise SessionContractError(f"Session field must be a boolean: {name}")
    return item


def _non_negative_int(value: JsonObject, name: str) -> int:
    item = value.get(name)
    if isinstance(item, bool) or not isinstance(item, int) or item < 0:
        raise SessionContractError(f"Session field must be non-negative int: {name}")
    return item


def _non_negative_number(value: JsonObject, name: str) -> float:
    item = value.get(name)
    if isinstance(item, bool) or not isinstance(item, (int, float)) or item < 0:
        raise SessionContractError(f"Session field must be non-negative: {name}")
    return float(item)


def _string_list(value: object, name: str) -> tuple[str, ...]:
    if not isinstance(value, list):
        raise SessionContractError(f"Session field must be a string list: {name}")
    return _non_empty_strings(tuple(value), f"Session {name}")


def _non_empty_strings(
    values: tuple[object, ...] | tuple[str, ...],
    owner: str,
    *,
    unique: bool = False,
) -> tuple[str, ...]:
    items = tuple(values)
    if any(not isinstance(item, str) or not item for item in items):
        raise SessionContractError(f"{owner} must contain non-empty strings")
    result = tuple(item for item in items if isinstance(item, str))
    if unique and len(set(result)) != len(result):
        raise SessionContractError(f"{owner} must be unique")
    return result
