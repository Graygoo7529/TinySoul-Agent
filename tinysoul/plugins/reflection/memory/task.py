"""Memory Reflection target readiness and Turn orchestration."""

from __future__ import annotations

from collections.abc import Callable

from tinysoul.prompts.plugins import reflection as prompt_text
from tinysoul.infra.time import CalendarDay
from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.plugins.memory import (
    ActiveMemoryDocument,
    MemoryEngine,
    MemoryError,
    MemoryIOError,
    MemoryKind,
)
from tinysoul.runtime import (
    ObservationEmitter,
    ObservationEvent,
    ObservationLevel,
    RunScope,
    emit_observation,
    observation_enabled,
)
from tinysoul.kernel.loop.interaction.inbox import TurnInbox
from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus
from tinysoul.plugins.session import SessionEngine, SessionError, SessionIOError
from tinysoul.plugins.workspace import WorkspaceEngine, WorkspaceError, WorkspaceIOError

from tinysoul.plugins.archive import ArchiveProjection
from ..errors import ReflectionTaskExecutionError
from ..models import ReflectionTaskKind, ReflectionTaskOutcome, ReflectionTaskStatus
from ..turn import ReflectionTurnEntry
from tinysoul.plugins.memory.actions import MemoryWriteSession
from .context import MemoryReflectionContext


class MemoryReflectionTask:
    """Bind target-day evidence at preparation, including the current day."""

    def __init__(
        self,
        *,
        memory: MemoryEngine,
        session: SessionEngine,
        workspace: WorkspaceEngine,
        target_context: MemoryReflectionContext,
        controller: MemoryWriteSession,
        turn: ReflectionTurnEntry,
        observations: ObservationEmitter,
    ) -> None:
        self._memory = memory
        self._session = session
        self._workspace = workspace
        self._target_context = target_context
        self._controller = controller
        self._turn = turn
        self._observations = observations

    def _historical[T](self, day: CalendarDay, read: Callable[[], T]) -> T | None:
        """A damaged historical participant must not veto unrelated work."""
        try:
            return read()
        except (SessionError, MemoryError, WorkspaceError) as exc:
            if not observation_enabled(self._observations, ObservationLevel.VERBOSE):
                return None
            emit_observation(
                self._observations,
                ObservationEvent(
                    name="reflection.source.unavailable",
                    level=ObservationLevel.VERBOSE,
                    source="reflection.memory",
                    message="A historical source could not be opened.",
                    scope=RunScope(),
                    payload={"day": str(day), "error_type": type(exc).__name__},
                ),
            )
            return None

    def eligible(
        self,
        day: CalendarDay,
        *,
        archive: ArchiveProjection | None,
    ) -> bool:
        daily_exists = self.has_daily(day)
        if archive is None:
            if self._session.active_day != day or self._memory.active_day() != day:
                return daily_exists
            projection = self._session.background_snapshot(day)
            active = self._memory.read_active(day)
            return bool(projection.refs or active.content.strip() or daily_exists)
        root = archive.session_root
        if root is None or daily_exists:
            return daily_exists
        snapshot = self._historical(day, lambda: self._session.archive_snapshot(day, root=root))
        if snapshot and snapshot.refs:
            return True
        active = self._historical(day, lambda: self._memory.read_archived_active(day, root))
        return bool(active and active.content.strip())

    def daily_days(
        self, *, before: CalendarDay | None = None, limit: int = 64
    ) -> tuple[CalendarDay, ...]:
        days = sorted(
            (
                CalendarDay(ref.day)
                for ref in self._memory.refs(kinds=(MemoryKind.DAILY,))
            ),
            reverse=True,
        )
        return tuple(day for day in days if before is None or day < before)[:limit]

    def has_daily(self, day: CalendarDay) -> bool:
        return self._memory.read_daily(day) is not None

    async def run(
        self,
        *,
        active_day: CalendarDay,
        target_day: CalendarDay,
        archive: ArchiveProjection | None,
        scope: RunScope,
        request_id: str,
        turn_id: str,
        inbox: TurnInbox | None = None,
        instructions: str = "",
    ) -> ReflectionTaskOutcome:
        if target_day > active_day:
            return _skipped(target_day, "target_day_is_future")
        operations = JoinedOperations()
        completed = False
        try:
            skipped = await operations.run(
                lambda: self._prepare_source(target_day, archive, active_day=active_day)
            )
            operations.check_cancelled()
            if skipped is not None:
                return skipped
            outcome = await self._turn.run(
                (
                    prompt_text.memory_task(target_day=str(target_day))
                    + (
                        prompt_text.additional_instructions(instructions=instructions)
                        if instructions
                        else ""
                    )
                ),
                active_day=active_day,
                scope=scope,
                request_id=request_id,
                turn_id=turn_id,
                input_source="reflection.memory",
                inbox=inbox,
            )
            if outcome.status is not TurnOutcomeStatus.COMPLETED:
                self._controller.abort()
                completed = True
                return ReflectionTaskOutcome.from_turn(
                    ReflectionTaskKind.MEMORY,
                    outcome,
                    target_day=target_day,
                )
            result = ReflectionTaskOutcome.from_turn(
                ReflectionTaskKind.MEMORY,
                outcome,
                target_day=target_day,
                details=self._controller.finish(),
            )
            completed = True
            return result
        except (MemoryIOError, SessionIOError, WorkspaceIOError) as exc:
            raise ReflectionTaskExecutionError("Memory Reflection task failed") from exc
        finally:
            if not completed:
                self._controller.abort()
            self._target_context.clear()

    def _prepare_source(
        self,
        target_day: CalendarDay,
        archive: ArchiveProjection | None,
        *,
        active_day: CalendarDay,
    ) -> ReflectionTaskOutcome | None:
        if not self.eligible(target_day, archive=archive):
            return _skipped(target_day, "target_sources_empty")
        workspace = None
        workspace_lookup = None
        if target_day == active_day:
            session_view = self._session.snapshot_view(target_day)
            active = self._memory.read_active(target_day)
        else:
            session_view = self._session.empty_view(target_day)
            active = ActiveMemoryDocument(
                day=target_day.value, updated_at=None, content=""
            )
            if archive is not None:
                bound_archive = archive
                workspace_lookup = (
                    lambda day: self._workspace.open_archive(bound_archive)
                    if day == target_day
                    else None
                )
                if archive.workspace_root is not None:
                    workspace = self._historical(
                        target_day, lambda: self._workspace.open_archive(archive)
                    )
                root = archive.session_root
                if root is not None:
                    session_view = self._historical(
                        target_day,
                        lambda: self._session.archive_view(
                            target_day, root=root, workspace_status=archive.workspace_status
                        ),
                    ) or session_view
                    active = self._historical(
                        target_day, lambda: self._memory.read_archived_active(target_day, root)
                    ) or active
        self._target_context.bind(
            target_day=target_day,
            session=session_view,
            workspace=workspace,
            active_memory=active,
            workspace_lookup=workspace_lookup,
        )
        self._controller.begin(target_day=target_day)
        return None


def _skipped(day: CalendarDay, reason: str) -> ReflectionTaskOutcome:
    return ReflectionTaskOutcome(
        kind=ReflectionTaskKind.MEMORY,
        status=ReflectionTaskStatus.SKIPPED,
        target_day=day,
        reason=reason,
    )
