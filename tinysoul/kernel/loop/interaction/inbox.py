"""Kernel-owned bounded admission, fixed batches and non-consuming waits."""

from __future__ import annotations

import asyncio
import json
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field, replace
from enum import StrEnum
from hashlib import sha256
from math import isfinite
from time import time
from uuid import uuid4

from tinysoul.infra.json import JsonObject, to_json_object
from tinysoul.kernel.interaction import QuestionAnswer, QuestionContent, QuestionError
from tinysoul.runtime.events import EnvironmentEvent
from tinysoul.runtime.sources import SourceState, SourceStatus

from .events import TurnEventSubscription


class InboxKind(StrEnum):
    INPUT = "input"
    REPLY = "reply"
    EVENT = "event"
    TIMER = "timer"
    JOB = "job"


class WaitReason(StrEnum):
    INPUT = "input"
    EVENT = "event"
    TIMER = "timer"
    BUDGET = "budget"


class TurnState(StrEnum):
    QUEUED = "queued"
    PREPARING = "preparing"
    RUNNING = "running"
    WAITING = "waiting"
    FINALIZING = "finalizing"
    FINISHED = "finished"


class WakeReason(StrEnum):
    INPUT = "input"
    REPLY = "reply"
    EVENT = "event"
    JOB = "job"
    TIMER = "timer"
    SOURCE_UNAVAILABLE = "source_unavailable"


@dataclass(frozen=True)
class WaitCondition:
    reason: WaitReason
    after_sequence: int
    deadline: float | None = None
    event_kind: InboxKind | None = None
    event_id: str | None = None
    question: QuestionRequest | None = None
    topic: str | None = None
    source: str | None = None

    def __post_init__(self) -> None:
        if self.reason not in {WaitReason.INPUT, WaitReason.EVENT, WaitReason.TIMER}:
            raise InboxError("Ordinary wait requires input, event or timer")
        if type(self.after_sequence) is not int or self.after_sequence < 0:
            raise InboxError("Wait cursor must be non-negative")
        if self.deadline is not None and (
            type(self.deadline) not in (int, float) or not isfinite(self.deadline)
        ):
            raise InboxError("Wait deadline must be finite")
        if self.reason is WaitReason.INPUT and self.question is None:
            raise InboxError("Input wait requires a question")
        if self.reason is WaitReason.TIMER and self.deadline is None:
            raise InboxError("Timer wait requires a deadline")
        if (
            self.reason is WaitReason.EVENT
            and self.event_kind is None
        ):
            raise InboxError("Event wait requires an explicit event kind")
        if self.event_kind is not None and self.event_kind not in {
            InboxKind.EVENT,
            InboxKind.TIMER,
            InboxKind.JOB,
        }:
            raise InboxError("Wait event kind is invalid")
        if any(
            value is not None and (not isinstance(value, str) or not value)
            for value in (self.event_id, self.topic, self.source)
        ):
            raise InboxError("Wait identities must be non-empty")


@dataclass(frozen=True)
class CycleReadiness:
    granted_cycles: int = 0
    reason: WakeReason | None = None
    sequence: int | None = None
    wake_job_id: str | None = None
    wake_topic: str | None = None
    wake_source: str | None = None

    def __post_init__(self) -> None:
        if type(self.granted_cycles) is not int or self.granted_cycles < 0:
            raise InboxError("Cycle readiness requires a non-negative grant")
        if self.reason is not None and not isinstance(self.reason, WakeReason):
            raise InboxError("Cycle readiness requires a typed wake reason")
        if self.sequence is not None and (
            type(self.sequence) is not int or self.sequence <= 0
        ):
            raise InboxError("Wake sequence must be positive")
        if self.wake_job_id is not None and (
            not isinstance(self.wake_job_id, str) or not self.wake_job_id
        ):
            raise InboxError("Wake Job identity must be non-empty")
        if (self.reason is WakeReason.JOB) != (self.wake_job_id is not None):
            raise InboxError("Job wake reason and identity must agree")
        if self.wake_topic is not None and (
            not isinstance(self.wake_topic, str) or not self.wake_topic
        ):
            raise InboxError("Wake event topic must be non-empty")
        if self.wake_source is not None and (
            not isinstance(self.wake_source, str) or not self.wake_source
        ):
            raise InboxError("Wake event source must be non-empty")
        if self.reason is WakeReason.SOURCE_UNAVAILABLE:
            if self.wake_source is None:
                raise InboxError("Unavailable wake requires the matched source")
        elif self.reason is WakeReason.EVENT:
            if (self.wake_topic is None) != (self.wake_source is None):
                raise InboxError("Event wake topic and source must agree")
        elif self.wake_topic is not None or self.wake_source is not None:
            raise InboxError("Only event wakes may carry an event source")


@dataclass(frozen=True)
class BudgetRequest:
    request_id: str
    next_cycle_index: int

    def __post_init__(self) -> None:
        if (
            not self.request_id
            or type(self.next_cycle_index) is not int
            or self.next_cycle_index <= 0
        ):
            raise InboxError("Budget request identity or Cycle index is invalid")


@dataclass(frozen=True)
class QuestionRequest:
    question_id: str
    content: QuestionContent
    timeout_seconds: float | None = None

    def __post_init__(self) -> None:
        if not self.question_id or not isinstance(self.content, QuestionContent):
            raise InboxError("Question identity and text are required")
        if self.timeout_seconds is not None and (
            type(self.timeout_seconds) not in (int, float)
            or not isfinite(self.timeout_seconds)
            or self.timeout_seconds <= 0
        ):
            raise InboxError("Question timeout must be finite and positive")


class InboxError(Exception):
    """The caller violated the Turn admission or batch contract."""


class InboxClosedError(InboxError):
    """The Turn no longer accepts ordinary records."""


class InboxCapacityError(InboxError):
    """Admission would exceed the bounded pending work."""


@dataclass(frozen=True)
class InputCommit:
    """Publish bounded attachments after admission checks, before waking consumers."""

    refs: tuple[str, ...]
    save: Callable[[], Awaitable[None]]


@dataclass(frozen=True)
class InboxRecord:
    kind: InboxKind
    payload: JsonObject
    record_id: str = ""
    received_at: float = field(default_factory=time)
    topic: str = ""
    source: str = ""
    coalesce_key: str = ""
    requires_decision: bool = True

    def __post_init__(self) -> None:
        if not isinstance(self.kind, InboxKind):
            raise InboxError("Inbox record kind is invalid")
        if any(
            not isinstance(value, str)
            for value in (self.topic, self.source, self.coalesce_key)
        ):
            raise InboxError("Event metadata must be text")
        if type(self.requires_decision) is not bool:
            raise InboxError("Record decision policy must be boolean")
        if (
            type(self.received_at) not in (int, float)
            or not isfinite(self.received_at)
            or self.received_at < 0
        ):
            raise InboxError("Inbox receipt time must be finite and non-negative")
        try:
            payload = to_json_object(self.payload)
        except (TypeError, ValueError) as exc:
            raise InboxError("Inbox record requires a JSON object") from exc
        if self.kind in {InboxKind.INPUT, InboxKind.REPLY}:
            text = payload.get("text")
            images = payload.get("attachments", [])
            if (
                not isinstance(images, list)
                or len(images) > 8
                or any(not isinstance(r, str) or not r for r in images)
            ):
                raise InboxError("Invalid image attachments")
            if not isinstance(text, str) or not (text.strip() or images):
                raise InboxError("Input requires non-empty text")
        if not isinstance(self.record_id, str):
            raise InboxError("Record identity must be text")
        object.__setattr__(self, "record_id", self.record_id or f"record_{uuid4().hex}")
        object.__setattr__(self, "payload", payload)


@dataclass(frozen=True)
class InboxReceipt:
    sequence: int
    record_id: str
    accepted: bool


@dataclass(frozen=True)
class InboxPendingItem:
    """A non-consuming projection for UI/SDK interaction views."""

    sequence: int
    record_id: str
    kind: InboxKind
    payload: JsonObject
    state: str = "accepted"

    def to_json(self) -> JsonObject:
        return {
            "sequence": self.sequence,
            "record_id": self.record_id,
            "kind": self.kind.value,
            "payload": self.payload,
            "state": self.state,
        }


@dataclass(frozen=True)
class InboxBatch:
    records: tuple[tuple[int, InboxRecord], ...]

    @property
    def next_sequence(self) -> int:
        return self.records[-1][0] if self.records else 0


@dataclass(frozen=True)
class InboxLimits:
    """Ordinary backlog plus separately reserved reply and Job terminal slots."""

    capacity: int = 64
    max_bytes: int = 256_000
    max_record_bytes: int = 64_000
    retained_receipts: int = 128
    terminal_capacity: int = 16
    max_terminal_bytes: int = 8192

    def __post_init__(self) -> None:
        if any(
            type(value) is not int or value <= 0
            for value in (
                self.capacity,
                self.max_bytes,
                self.max_record_bytes,
                self.retained_receipts,
                self.terminal_capacity,
                self.max_terminal_bytes,
            )
        ):
            raise InboxError("Inbox limits must be positive integers")


class TurnInbox:
    """One consumer installs a captured batch before acknowledging it."""

    def __init__(self, limits: InboxLimits = InboxLimits()) -> None:
        if not isinstance(limits, InboxLimits):
            raise InboxError("Inbox requires typed limits")
        self._capacity = limits.capacity
        self._max_bytes = limits.max_bytes
        self._max_record_bytes = limits.max_record_bytes
        self._retained_receipts = limits.retained_receipts
        self._terminal_capacity = limits.terminal_capacity
        self._max_terminal_bytes = limits.max_terminal_bytes
        self._records: list[tuple[int, InboxRecord, int]] = []
        self._receipts: OrderedDict[str, tuple[int, str]] = OrderedDict()
        self._sequence = 0
        self._closed = False
        self._captured: InboxBatch | None = None
        self._condition = asyncio.Condition()
        self._budget_request: BudgetRequest | None = None
        self._grant: int | None = None
        self._decisions: OrderedDict[str, int] = OrderedDict()
        self._wait_reason: WaitReason | None = None
        self._question: QuestionRequest | None = None
        self._reply: tuple[int, InboxRecord, int] | None = None
        self._terminals: dict[str, tuple[int, InboxRecord, int] | None] = {}
        self._job_inputs: dict[
            tuple[str, str], tuple[int, InboxRecord, int] | None
        ] = {}
        self._activity = TurnState.QUEUED
        self._acknowledged_sequence = 0
        self._subscriptions: tuple[TurnEventSubscription, ...] = ()
        self._waiting: WaitCondition | None = None
        self._source_statuses: Callable[[], tuple[SourceStatus, ...]] = lambda: ()

    def bind_source_status(
        self, statuses: Callable[[], tuple[SourceStatus, ...]]
    ) -> None:
        self._source_statuses = statuses

    def subscribe_events(
        self, subscriptions: tuple[TurnEventSubscription, ...]
    ) -> None:
        """Install the active profile's declared subscriptions."""
        self._subscriptions = subscriptions

    async def accept_event(self, event: EnvironmentEvent) -> InboxReceipt:
        matches = tuple(
            item for item in self._subscriptions if item.filter.matches(event)
        )
        coalesce = bool(matches) and all(item.coalesce for item in matches)
        return await self.accept(
            InboxRecord(
                InboxKind(event.kind.value),
                event.payload,
                event.event_id,
                topic=event.topic,
                source=event.source,
                coalesce_key=f"{event.source}:{event.topic}" if coalesce else "",
                requires_decision=not matches
                or any(item.requires_decision for item in matches),
            )
        )

    def accepts_event(self, event: EnvironmentEvent) -> bool:
        if self._closed:
            return False
        if any(item.filter.matches(event) for item in self._subscriptions):
            return True
        condition = self._waiting
        if event.topic == "runtime.source_status":
            return (
                condition is not None
                and self._unavailable_source(condition) is not None
            )
        return condition is not None and self._matches_event(
            condition,
            InboxKind(event.kind.value),
            event.event_id,
            event.topic,
            event.source,
        )

    @property
    def acknowledged_sequence(self) -> int:
        return self._acknowledged_sequence

    def pending_items(self) -> tuple[InboxPendingItem, ...]:
        """Return accepted facts without capturing or acknowledging them."""
        items: list[InboxPendingItem] = [
            InboxPendingItem(
                seq, record.record_id, record.kind, to_json_object(record.payload)
            )
            for seq, record, _ in self._records
            if record.kind in {InboxKind.INPUT, InboxKind.REPLY}
        ]
        if self._reply is not None:
            seq, record, _ = self._reply
            items.append(
                InboxPendingItem(
                    seq, record.record_id, record.kind, to_json_object(record.payload)
                )
            )
        return tuple(sorted(items, key=lambda value: value.sequence))

    @property
    def activity(self) -> TurnState:
        if self._activity is TurnState.RUNNING and self.wait_reason is not None:
            return TurnState.WAITING
        return self._activity

    def set_activity(self, activity: TurnState) -> None:
        if not isinstance(activity, TurnState):
            raise InboxError("Turn activity must be typed")
        self._activity = activity

    async def reserve_terminal(self, job_id: str, *, required_bytes: int = 1) -> None:
        async with self._condition:
            if type(required_bytes) is not int or required_bytes <= 0:
                raise InboxError("Terminal reservation requires a positive byte bound")
            if self._closed:
                raise InboxClosedError("Cannot start a Job in a closed Turn")
            if (
                required_bytes > self._max_terminal_bytes
                or job_id in self._terminals
                or len(self._terminals) >= self._terminal_capacity
            ):
                raise InboxCapacityError("Job terminal reservations are full")
            self._terminals[job_id] = None

    async def deliver_terminal(self, job_id: str, payload: JsonObject) -> None:
        record = InboxRecord(InboxKind.JOB, payload, f"job_terminal:{job_id}")
        size = len(_encode(record))
        async with self._condition:
            if job_id not in self._terminals:
                raise InboxError("Job terminal delivery requires its reserved identity")
            if size > self._max_terminal_bytes:
                raise InboxCapacityError("Job terminal summary exceeds its reservation")
            if self._terminals[job_id] is not None:
                return
            self._sequence += 1
            self._terminals[job_id] = (self._sequence, record, size)
            self._condition.notify_all()

    async def deliver_job_inputs(
        self, job_id: str, requests: tuple[JsonObject, ...]
    ) -> None:
        """Keep each accepted request until consumed, independently of ordinary ingress."""
        async with self._condition:
            if job_id not in self._terminals:
                raise InboxError("Job input delivery requires a reserved Job")
            current = {item.get("request_id") for item in requests}
            if len(requests) > 4 or any(
                not isinstance(identity, str) or not identity for identity in current
            ):
                raise InboxError("Job input identities must be bounded and typed")
            self._job_inputs = {
                key: item
                for key, item in self._job_inputs.items()
                if key[0] != job_id or key[1] in current or item is not None
            }
            for payload in requests:
                identity = payload["request_id"]
                assert isinstance(identity, str)
                key = (job_id, identity)
                if key in self._job_inputs:
                    continue
                if sum(owner == job_id for owner, _ in self._job_inputs) >= 4:
                    raise InboxCapacityError("Job input reservations are full")
                record = InboxRecord(
                    InboxKind.JOB,
                    {"job_id": job_id, "state": "waiting_input", "request": payload},
                    f"job_input:{job_id}:{identity}",
                )
                size = len(_encode(record))
                if size > self._max_terminal_bytes:
                    raise InboxCapacityError("Job input exceeds its reserved size")
                self._sequence += 1
                self._job_inputs[key] = (self._sequence, record, size)
            self._condition.notify_all()

    async def release_terminal(self, job_id: str) -> None:
        async with self._condition:
            # Accepted terminal facts remain until their captured batch is acked.
            if job_id in self._terminals and self._terminals[job_id] is None:
                del self._terminals[job_id]
            self._job_inputs = {
                key: item
                for key, item in self._job_inputs.items()
                if key[0] != job_id or item is not None
            }

    @property
    def question(self) -> QuestionRequest | None:
        return self._question

    async def open_question(self, question: QuestionRequest) -> None:
        async with self._condition:
            if self._closed or self._question is not None or self._reply is not None:
                raise InboxError("A Turn can wait for one question at a time")
            self._question = question
            self._condition.notify_all()

    async def reply(
        self, question_id: str, answer: QuestionAnswer, *, images: InputCommit | None = None
    ) -> InboxReceipt:
        if not isinstance(answer, QuestionAnswer):
            raise InboxError("Reply requires a typed answer")
        record_id = f"reply_{question_id}"
        digest = sha256(
            json.dumps(answer.to_json(), sort_keys=True, ensure_ascii=False).encode(
                "utf-8"
            )
        ).hexdigest()
        async with self._condition:
            previous = self._receipts.get(record_id)
            if previous is not None:
                if previous[1] != digest:
                    raise InboxError("Question already received a different reply")
                return InboxReceipt(previous[0], record_id, False)
            if (
                self._closed
                or self._question is None
                or self._question.question_id != question_id
            ):
                raise InboxClosedError("Question is not awaiting a reply")
            try:
                text = self._question.content.answer_text(answer)
            except QuestionError as exc:
                raise InboxError(str(exc)) from exc
            if images:
                answer = replace(answer, attachments=images.refs)
            record = InboxRecord(
                InboxKind.REPLY,
                {
                    "text": text,
                    "reply_to": question_id,
                    "answer": answer.to_json(),
                    **(
                        {"attachments": list(answer.attachments)}
                        if answer.attachments
                        else {}
                    ),
                },
                record_id,
            )
            encoded = _encode(record)
            if len(encoded) > self._max_record_bytes:
                raise InboxCapacityError("Reply exceeds the reserved record size")
            if images:
                await images.save()
            self._sequence += 1
            self._reply = (self._sequence, record, len(encoded))
            self._receipts[record.record_id] = (self._sequence, digest)
            self._condition.notify_all()
            return InboxReceipt(self._sequence, record.record_id, True)

    @property
    def budget_request(self) -> BudgetRequest | None:
        return self._budget_request

    @property
    def wait_reason(self) -> WaitReason | None:
        return self._wait_reason

    async def request_budget(self, next_cycle_index: int) -> BudgetRequest:
        async with self._condition:
            if self._closed or self._budget_request is not None:
                raise InboxError("Cannot issue a budget request in this state")
            request = BudgetRequest(f"budget_{uuid4().hex}", next_cycle_index)
            self._budget_request = request
            self._condition.notify_all()
            return request

    async def grant_cycles(self, request_id: str, count: int) -> bool:
        if type(count) is not int or count <= 0:
            raise InboxError("Budget grants require a positive integer")
        async with self._condition:
            existing = self._decisions.get(request_id)
            if existing is not None:
                if existing != count:
                    raise InboxError(
                        "Budget decision conflicts with its previous grant"
                    )
                return False
            if (
                self._closed
                or self._budget_request is None
                or self._budget_request.request_id != request_id
            ):
                raise InboxClosedError("Budget request is not active")
            self._decisions[request_id] = count
            while len(self._decisions) > self._retained_receipts:
                self._decisions.popitem(last=False)
            self._grant = count
            self._condition.notify_all()
            return True

    async def accept(
        self, record: InboxRecord, *, images: InputCommit | None = None
    ) -> InboxReceipt:
        if not isinstance(record, InboxRecord):
            raise InboxError("Inbox accepts typed records only")
        if record.kind in {InboxKind.REPLY, InboxKind.JOB}:
            raise InboxError("Replies and Job terminals require a registered identity")
        if record.coalesce_key and (
            record.coalesce_key != f"{record.source}:{record.topic}"
            or not any(
                item.coalesce
                and item.filter.topic == record.topic
                and item.filter.source == record.source
                for item in self._subscriptions
            )
        ):
            raise InboxError("Coalescing requires a declared state subscription")
        record = replace(record)
        # Retry identity describes the submitted selection, not the next free
        # destination. Capacity and installed facts use the final references.
        encoded = _encode(record)
        digest = sha256(encoded).hexdigest()
        if images:
            if record.kind is not InboxKind.INPUT:
                raise InboxError("Only an input may commit attachments")
            record = replace(
                record, payload={**record.payload, "attachments": list(images.refs)}
            )
            encoded = _encode(record)
        size = len(encoded)
        async with self._condition:
            existing = self._receipts.get(record.record_id)
            if existing is not None:
                if existing[1] != digest:
                    raise InboxError(
                        "Record identity was reused with different content"
                    )
                return InboxReceipt(existing[0], record.record_id, False)
            if self._closed:
                raise InboxClosedError("Turn inbox is closed")
            # State invalidations describe the latest projection, not each disk
            # operation. Move the replacement to its new admission position.
            previous = next(
                (
                    item
                    for item in reversed(self._records)
                    if record.coalesce_key
                    and item[1].coalesce_key == record.coalesce_key
                    and item[1].source == record.source
                    and item[1].topic == record.topic
                    and (
                        self._captured is None or item[0] > self._captured.next_sequence
                    )
                ),
                None,
            )
            ordinary = tuple(item for item in self._records if not item[1].coalesce_key)
            if (
                not record.coalesce_key
                and (
                    len(ordinary) >= self._capacity
                    or sum(size for _, _, size in ordinary) + size > self._max_bytes
                )
            ) or size > self._max_record_bytes:
                raise InboxCapacityError("Turn inbox capacity is full")
            if images:
                await images.save()
            self._sequence += 1
            if previous is not None:
                self._records.remove(previous)
            self._records.append((self._sequence, record, size))
            self._receipts[record.record_id] = (self._sequence, digest)
            pending_ids = {item.record_id for _, item, _ in self._records}
            for identity in tuple(self._receipts):
                if len(self._receipts) <= self._retained_receipts + len(pending_ids):
                    break
                if identity not in pending_ids:
                    del self._receipts[identity]
            self._condition.notify_all()
            return InboxReceipt(self._sequence, record.record_id, True)

    async def capture(self) -> InboxBatch:
        async with self._condition:
            if self._captured is None:
                pending = [
                    *self._records,
                    *([self._reply] if self._reply is not None else []),
                    *(item for item in self._terminals.values() if item is not None),
                    *(item for item in self._job_inputs.values() if item is not None),
                ]
                self._captured = InboxBatch(
                    tuple(
                        (
                            seq,
                            replace(record),
                        )
                        for seq, record, _ in sorted(pending, key=lambda item: item[0])
                    )
                )
            return self._captured

    async def ack(self, batch: InboxBatch) -> None:
        async with self._condition:
            if batch is not self._captured:
                raise InboxError("Only the captured batch can be acknowledged")
            self._records = [
                item for item in self._records if item[0] > batch.next_sequence
            ]
            if self._reply is not None and self._reply[0] <= batch.next_sequence:
                self._reply = None
            self._terminals = {
                key: item
                for key, item in self._terminals.items()
                if item is None or item[0] > batch.next_sequence
            }
            self._job_inputs = {
                key: (
                    None
                    if item is not None and item[0] <= batch.next_sequence
                    else item
                )
                for key, item in self._job_inputs.items()
                if key[0] in self._terminals
                or (item is not None and item[0] > batch.next_sequence)
            }
            self._acknowledged_sequence = max(
                self._acknowledged_sequence, batch.next_sequence
            )
            self._captured = None
            pending = {record.record_id for _, record, _ in self._records}
            if self._reply is not None:
                pending.add(self._reply[1].record_id)
            for record_id in tuple(self._receipts):
                if len(self._receipts) <= self._retained_receipts + len(pending):
                    break
                if record_id not in pending:
                    del self._receipts[record_id]

    async def wait_for_cycle(
        self,
        condition: WaitCondition | None = None,
        *,
        budget: BudgetRequest | None = None,
    ) -> CycleReadiness:
        """Observe ordinary readiness and budget together, without consuming facts."""
        loop = asyncio.get_running_loop()
        async with self._condition:
            if budget is not None and budget is not self._budget_request:
                raise InboxError("Wait requires the active budget request")
            if (
                condition is not None
                and condition.question is not None
                and condition.question is not self._question
            ):
                raise InboxError("Wait requires the active question")
            wake: tuple[
                WakeReason,
                int | None,
                str | None,
                str | None,
                str | None,
            ] | None = None
            self._waiting = condition
            try:
                while True:
                    if self._closed:
                        raise InboxClosedError("Turn ended while waiting")
                    if condition is not None and wake is None:
                        wake = self._ready(condition, now=loop.time())
                        if wake is not None and condition.question is not None:
                            self._question = None
                    budget_ready = budget is None or self._grant is not None
                    question_expired = (
                        condition is not None
                        and condition.question is not None
                        and wake is not None
                        and wake[0] is WakeReason.TIMER
                    )
                    # An expired question ends the Turn; it needs no next Cycle.
                    if (
                        question_expired
                        or budget_ready
                        and (condition is None or wake is not None)
                    ):
                        count = self._grant or 0
                        if budget is not None:
                            self._budget_request = None
                            self._grant = None
                        return CycleReadiness(
                            granted_cycles=count,
                            reason=wake[0] if wake else None,
                            sequence=wake[1] if wake else None,
                            wake_job_id=wake[2] if wake else None,
                            wake_topic=wake[3] if wake else None,
                            wake_source=wake[4] if wake else None,
                        )
                    self._wait_reason = (
                        WaitReason.BUDGET
                        if not budget_ready
                        else condition.reason
                        if condition
                        else None
                    )
                    timeout = (
                        max(0.0, condition.deadline - loop.time())
                        if condition is not None
                        and condition.deadline is not None
                        and wake is None
                        else None
                    )
                    try:
                        await asyncio.wait_for(self._condition.wait(), timeout)
                    except TimeoutError:
                        pass  # Re-evaluate the deadline and budget under the same lock.
            finally:
                self._waiting = None
                self._wait_reason = None
                if condition is not None and condition.question is not None:
                    self._question = None

    def _ready(
        self, condition: WaitCondition, *, now: float
    ) -> tuple[
        WakeReason,
        int | None,
        str | None,
        str | None,
        str | None,
    ] | None:
        pending = [
            *self._records,
            *([self._reply] if self._reply is not None else []),
            *(item for item in self._terminals.values() if item is not None),
            *(item for item in self._job_inputs.values() if item is not None),
        ]
        for seq, record, _ in sorted(pending, key=lambda item: item[0]):
            if seq <= condition.after_sequence:
                continue
            if record.kind is InboxKind.INPUT:
                return WakeReason.INPUT, seq, None, None, None
            if condition.question is not None and record.kind is InboxKind.REPLY:
                return WakeReason.REPLY, seq, None, None, None
            if self._matches_event(
                condition,
                record.kind,
                record.record_id,
                record.topic,
                record.source,
                requires_decision=record.requires_decision,
            ):
                if record.kind is InboxKind.JOB:
                    job_id = record.payload.get("job_id")
                    if not isinstance(job_id, str) or not job_id:
                        raise InboxError("Job event requires a Job identity")
                    return WakeReason.JOB, seq, job_id, None, None
                return (
                    WakeReason.EVENT,
                    seq,
                    None,
                    record.topic or None,
                    record.source or None,
                )
        if (unavailable := self._unavailable_source(condition)) is not None:
            return WakeReason.SOURCE_UNAVAILABLE, None, None, condition.topic, unavailable.source
        if condition.deadline is not None and now >= condition.deadline:
            return WakeReason.TIMER, None, None, None, None
        return None

    @staticmethod
    def _matches_event(
        condition: WaitCondition,
        kind: InboxKind,
        identity: str,
        topic: str,
        source: str,
        *,
        requires_decision: bool = True,
    ) -> bool:
        if (
            condition.reason is WaitReason.EVENT
            and condition.event_kind is InboxKind.JOB
            and kind is InboxKind.JOB
        ):
            return True
        kind_matches = condition.event_kind is kind or (
            condition.event_kind is InboxKind.JOB
            and kind in {InboxKind.EVENT, InboxKind.TIMER}
        )
        if not kind_matches:
            return False
        explicitly_filtered = any(
            value is not None
            for value in (condition.event_id, condition.topic, condition.source)
        )
        if (
            condition.event_kind is InboxKind.JOB
            and kind is not InboxKind.JOB
            and not explicitly_filtered
            and not requires_decision
        ):
            return False
        return (
            condition.reason is WaitReason.EVENT
            and kind_matches
            and (condition.event_id is None or condition.event_id == identity)
            and (condition.topic is None or condition.topic == topic)
            and (condition.source is None or condition.source == source)
        )

    def _unavailable_source(self, condition: WaitCondition) -> SourceStatus | None:
        if (
            condition.reason is not WaitReason.EVENT
            or condition.event_kind is not InboxKind.EVENT
        ):
            return None
        return next(
            (
                item
                for item in self._source_statuses()
                if item.state in {SourceState.FAILED, SourceState.DISABLED}
                and (
                    condition.source == item.source
                    or condition.source is None
                    and item.state is SourceState.FAILED
                )
                and (
                    condition.topic in item.topics
                    or condition.topic is None
                    and condition.source == item.source
                )
            ),
            None,
        )

    async def close_if_empty(self) -> bool:
        async with self._condition:
            if (
                any(record.requires_decision for _, record, _ in self._records)
                or self._reply is not None
                or self._terminals
                or self._job_inputs
            ):
                return False
            self._closed = True
            self._condition.notify_all()
            return True

    async def close(self) -> None:
        async with self._condition:
            self._closed = True
            self._condition.notify_all()


def _encode(record: InboxRecord) -> bytes:
    try:
        return json.dumps(
            {
                "id": record.record_id,
                "kind": record.kind.value,
                "payload": record.payload,
                **(
                    {"topic": record.topic, "source": record.source}
                    if record.topic
                    else {}
                ),
                **({"coalesce": record.coalesce_key} if record.coalesce_key else {}),
            },
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            allow_nan=False,
        ).encode("utf-8")
    except (ValueError, UnicodeError) as exc:
        raise InboxError(
            "Inbox record must have a finite UTF-8 JSON representation"
        ) from exc
