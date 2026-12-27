"""Session integration with Turn preparation and completion pipelines."""

from __future__ import annotations

from tinysoul.kernel.retrieval.bookmarks import ModelRead

from .config import DEFAULT_CONTEXT_BUDGET
from tinysoul.kernel.context.budget import SegmentBudgetSpec
from tinysoul.llm.protocol.tokens import estimate_messages_tokens

from collections.abc import Callable
from dataclasses import dataclass, replace

from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.infra.json import JsonObject
from tinysoul.infra.time import CalendarDay, CalendarDayError
from tinysoul.kernel.context import ContextTurnFacts
from tinysoul.kernel.context.disclosure import DisclosureSearchEntry
from tinysoul.kernel.context.errors import (
    ContextContractError,
    ContextInspectFailureReason,
    ContextInspectRequestError,
)
from tinysoul.kernel.context.segments import (
    ReadOnlySegmentRegistration,
    SegmentCapability,
    SegmentDescriptor,
    SegmentReclaim,
    SegmentRegistration,
    SegmentShape,
    SegmentSlot,
    TurnInfo,
)
from tinysoul.kernel.loop.lifecycle.completion import TurnCompletion
from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus
from tinysoul.kernel.retrieval.disclosure import InspectPage
from tinysoul.llm.protocol.messages import Message, UserMessage
from tinysoul.prompts.plugins import session as prompt_text
from tinysoul.plugins.session.runtime_bridge import RuntimeSessionBridge
from tinysoul.runtime import Signal

from .engine import SessionEngine
from .errors import SessionError, SessionInspectRequestError
from .records.models import SessionOutputRecord
from .services import SessionOrganizeService, SessionService
from .views import SessionView
from .views.background import (
    SessionBackgroundSnapshot,
)
from .views.navigation import SessionEvidence

SESSION_CONTEXT_UPDATE = "context.session.update"


def _source_day(ref: str) -> CalendarDay | None:
    group, _, path = ref.partition("/")
    if group not in {"session:history", "session:turn", "session:node", "session:edge"}:
        return None
    day = path.partition("/")[0]
    if not day or (group == "session:history" and day.isdecimal()):
        return None
    try:
        return CalendarDay.parse(day)
    except CalendarDayError as exc:
        raise ContextInspectRequestError(
            ContextInspectFailureReason.INVALID_REF, prompt_text.INVALID_HISTORY_DAY
        ) from exc


@dataclass(frozen=True)
class SessionRefresh:
    pass


@dataclass(frozen=True)
class PreparedSession:
    view: SessionView
    background: SessionBackgroundSnapshot


def decode_session_refresh(signal: Signal) -> SessionRefresh:
    if signal.payload != {"refresh": True}:
        raise ContextContractError("Invalid Session refresh")
    return SessionRefresh()


class SessionSegment:
    """A fixed prior-Turn view with owner-routed progressive inspection."""

    def __init__(
        self,
        source: SessionService,
        snapshot: SessionBackgroundSnapshot,
        day: CalendarDay,
        *,
        view: SessionView,
        history: Callable[[CalendarDay], SessionView | None] | None = None,
    ) -> None:
        self._source = source
        self._snapshot = snapshot
        self._day = day
        self._view = view
        self._history = history

    def render(self) -> tuple[Message, ...]:
        return tuple(
            UserMessage.from_text(item.render(), label=f"session:{item.item_id}")
            for item in self._snapshot.items
        )

    def seal(self) -> JsonObject:
        # References identify the original facts; never copy prior-Turn content.
        return {
            "day": str(self._day),
            "revision": self._snapshot.revision,
            "refs": list(self._snapshot.refs),
        }

    def navigation_refs(self) -> tuple[str, ...]:
        return ("session:map",)

    def countable_tokens(self) -> int:
        return estimate_messages_tokens(self.render())

    def compaction_summary(self) -> str:
        levels = self._snapshot.levels()
        return ", ".join(f"L{i}: {levels.count(i)}" for i in range(1, 4) if i in levels)

    def compress_to(self, target_tokens: int) -> SegmentReclaim:
        before = self.countable_tokens()
        if target_tokens < before:
            self._snapshot = self._snapshot.fit(target_tokens, previous=self._snapshot)
        return SegmentReclaim(max(0, before - self.countable_tokens()))

    async def search_entries(
        self, seed_refs: tuple[str, ...] = ()
    ) -> tuple[DisclosureSearchEntry, ...]:
        operations = JoinedOperations()
        result = await operations.run(lambda: self._view.search_entries(seed_refs))
        operations.check_cancelled()
        return result

    async def inspect(
        self,
        ref: str,
        *,
        query: str | None = None,
        continuation: str | ModelRead | None = None,
    ) -> InspectPage:
        day = _source_day(ref)
        try:
            if day is not None and day != self._day:
                def read() -> InspectPage:
                    view = self._history(day) if self._history and day < self._day else None
                    if view is None or view.day != day:
                        raise ContextInspectRequestError(
                            ContextInspectFailureReason.UNKNOWN_REF, prompt_text.NO_HISTORY_DAY
                        )
                    return view.inspect(ref, query=query, continuation=continuation)

                operations = JoinedOperations()
                page = await operations.run(read)
                operations.check_cancelled()
                return page
            return await self._source.inspect(
                ref,
                query=query,
                continuation=continuation,
                expected_revision=self._snapshot.revision,
            )
        except SessionInspectRequestError as exc:
            raise ContextInspectRequestError(
                ContextInspectFailureReason(exc.reason.value),
                str(exc),
                constraint=exc.constraint,
            ) from exc
        except SessionError as exc:
            if day is not None and day != self._day:
                raise ContextInspectRequestError(
                    ContextInspectFailureReason.UNKNOWN_REF, prompt_text.NO_HISTORY_DAY
                ) from exc
            raise RuntimeSessionBridge().from_session_error(exc) from exc

    async def close(self) -> None:
        pass


class SessionSegmentProvider:
    def __init__(
        self,
        source: SessionService,
        source_day: Callable[[], CalendarDay] | None = None,
    ) -> None:
        self._source = source
        self._source_day = source_day

    async def open(self, info: TurnInfo) -> SessionSegment:
        day = (
            self._source_day()
            if self._source_day is not None
            else CalendarDay(info.day)
        )
        try:
            view = await self._source.snapshot_view(day)
            source = SessionService(view)
            snapshot = await source.background_snapshot(day)
        except SessionError as exc:
            raise RuntimeSessionBridge().from_session_error(exc) from exc
        return SessionSegment(source, snapshot, day, view=view)


class UpdatingSessionSegment(SessionSegment):
    """A fixed history source with explicitly installed semantic changes."""

    def __init__(
        self,
        source: SessionService,
        snapshot: SessionBackgroundSnapshot,
        day: CalendarDay,
        *,
        view: SessionView,
        writer: SessionOrganizeService,
        facts: Callable[[], ContextTurnFacts],
        history: Callable[[CalendarDay], SessionView | None] | None,
    ) -> None:
        super().__init__(source, snapshot, day, view=view, history=history)
        self._writer, self._facts = writer, facts

    async def prepare(self, updates: tuple[SessionRefresh, ...]) -> PreparedSession:
        evidence = SessionEvidence(self._facts())
        try:
            annotations = await self._writer.annotation_snapshot()
            view = replace(self._view, annotations=annotations, evidence=evidence)
            background = await SessionService(view).background_snapshot(self._day)
            return PreparedSession(
                view,
                background.fit(self._snapshot.budget_tokens, previous=self._snapshot),
            )
        except SessionError as exc:
            raise RuntimeSessionBridge().from_session_error(exc) from exc

    def install(self, prepared: PreparedSession) -> None:
        self._view = prepared.view
        self._source = SessionService(prepared.view)
        self._snapshot = prepared.background


class UpdatingSessionProvider(SessionSegmentProvider):
    def __init__(
        self,
        source: SessionService,
        writer: SessionOrganizeService,
        facts: Callable[[], ContextTurnFacts],
        history: Callable[[CalendarDay], SessionView | None] | None = None,
    ) -> None:
        super().__init__(source)
        self._writer, self._facts = writer, facts
        self._history = history

    async def open(self, info: TurnInfo) -> UpdatingSessionSegment:
        day = CalendarDay(info.day)
        try:
            view = await self._source.snapshot_view(day)
            source = SessionService(view)
            snapshot = await source.background_snapshot(day)
        except SessionError as exc:
            raise RuntimeSessionBridge().from_session_error(exc) from exc
        return UpdatingSessionSegment(
            source, snapshot, day, view=view, writer=self._writer, facts=self._facts,
            history=self._history,
        )


def session_segment_registration(
    source: SessionService,
    *,
    source_day: Callable[[], CalendarDay] | None = None,
    budget: SegmentBudgetSpec = DEFAULT_CONTEXT_BUDGET,
    writer: SessionOrganizeService | None = None,
    facts: Callable[[], ContextTurnFacts] | None = None,
    history: Callable[[CalendarDay], SessionView | None] | None = None,
) -> ReadOnlySegmentRegistration | SegmentRegistration[SessionRefresh, PreparedSession]:
    descriptor = SegmentDescriptor(
        "session",
        "session",
        SegmentSlot.BACKGROUND,
        20,
        ("session:",),
        SegmentShape.MAP,
        frozenset(
            {
                SegmentCapability.INSPECT,
                SegmentCapability.QUERY,
                SegmentCapability.SEARCH,
                SegmentCapability.RECLAIM,
            }
        ),
        budget,
    )
    if writer is not None and facts is not None:
        return SegmentRegistration(
            descriptor,
            UpdatingSessionProvider(source, writer, facts, history),
            SESSION_CONTEXT_UPDATE,
            SessionRefresh,
            decode_session_refresh,
        )
    return ReadOnlySegmentRegistration(
        descriptor, SessionSegmentProvider(source, source_day)
    )


class SessionTurnCompletionHandler:
    def __init__(
        self,
        session: SessionEngine,
        *,
        runtime_bridge: RuntimeSessionBridge | None = None,
    ) -> None:
        self._session = session
        self._runtime_bridge = runtime_bridge or RuntimeSessionBridge()

    async def handle(self, completion: TurnCompletion) -> None:
        output: SessionOutputRecord | None = None
        if (
            completion.final_status is TurnOutcomeStatus.ANSWERED
            and completion.output is not None
        ):
            output = SessionOutputRecord(
                text=completion.output.text,
                references=completion.output.references,
            )
        try:
            operations = JoinedOperations()
            await operations.run(
                lambda: self._session.record_turn(
                    completion.context_completion,
                    day=completion.active_day,
                    status=completion.final_status,
                    failure=completion.failure,
                    finish_failures=completion.finish_failures,
                    output=output,
                    exhausted=completion.exhausted,
                )
            )
            operations.check_cancelled()
        except SessionError as exc:
            raise self._runtime_bridge.from_session_error(exc) from exc
