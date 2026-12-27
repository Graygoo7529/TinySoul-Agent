"""Scoped SDK services and immutable projections of the active generation."""

from __future__ import annotations

from collections.abc import AsyncGenerator, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.infra.json import JsonObject, JsonValue, to_json_object
from tinysoul.infra.paging import DEFAULT_PAGE_CHARS, PageOptions
from tinysoul.infra.references import (
    ReferenceError,
    ResourceLocator,
    append_locator_fragment,
)
from tinysoul.infra.services import ServiceScope
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.context import ContextEngine
from tinysoul.kernel.context.builtin.trace import parse_trace_reference
from tinysoul.kernel.context.errors import (
    ContextContractError,
    ContextInspectRequestError,
)
from tinysoul.kernel.identity import TurnIdentity, TurnIdentityError
from tinysoul.kernel.jobs import JobSnapshot
from tinysoul.kernel.jobs.failures import JobError, JobRequestError
from tinysoul.kernel.loop.assembly import TurnProfile
from tinysoul.kernel.loop.turn import TurnOutcome
from tinysoul.kernel.registration import ServiceLifetime, ServiceRegistry
from tinysoul.llm.execution.effort import EffortUpdate, ReasoningEffortControl
from tinysoul.plugins.capabilities.expand.engine import ExpandEngine
from tinysoul.plugins.capabilities.subagent.engine import SubagentEngine
from tinysoul.plugins.home.engine import AgentHomeEngine
from tinysoul.plugins.home.refs import parse_home_ref
from tinysoul.plugins.memory import MemoryEngine
from tinysoul.plugins.memory.refs import MemoryRef
from tinysoul.plugins.reflection.errors import ReflectionError
from tinysoul.plugins.reflection.failures import ReflectionFailureKind
from tinysoul.plugins.session import SessionEngine
from tinysoul.plugins.session.errors import (
    SessionError,
    SessionInspectFailureReason,
    SessionInspectRequestError,
)
from tinysoul.plugins.session.views import SessionView
from tinysoul.plugins.session.views.interaction import project_current_interactions
from tinysoul.plugins.workspace.engine import WorkspaceArchiveView, WorkspaceEngine
from tinysoul.plugins.workspace.inspection.models import WorkspaceBlobRead
from tinysoul.runtime import RuntimeException, RuntimeGenerationError, RuntimeHandle

from .dispatch.scheduler import RootScheduler
from .errors import (
    AgentClosedError,
    AgentContractError,
    AgentEffortControlUnavailableError,
    AgentGenerationMismatchError,
    AgentServiceStaleError,
    AgentServiceUnavailableError,
    AgentTurnUnavailableError,
)
from .handles import TurnSnapshot
from .lifecycle.generation import AgentGeneration
from .requests import UserTurnRequest


class AgentRuntimeServices:
    """Bind each acquired service to one generation and, when applicable, day."""

    def __init__(
        self,
        handle: RuntimeHandle[AgentGeneration],
        scheduler: RootScheduler,
        accepting: Callable[[], bool],
    ) -> None:
        self._handle = handle
        self._scheduler = scheduler
        self._accepting = accepting
        self._key: tuple[str, CalendarDay | None] | None = None
        self._services: ServiceRegistry | None = None

    @property
    def registry(self) -> ServiceRegistry:
        self._require_open()
        snapshot = self._handle.snapshot()
        day = snapshot.generation.day.active_day
        key = snapshot.generation_id, day
        if self._key != key:
            generation_scope = self._scope(snapshot.generation_id)
            day_scope = self._scope(snapshot.generation_id, day=day, day_bound=True)
            plugin_services = tuple(
                export.bind(
                    day_scope
                    if export.lifetime is ServiceLifetime.DAY
                    else generation_scope
                )
                for export in snapshot.generation.sdk_exports
            )
            self._services = ServiceRegistry(plugin_services)
            self._key = key
        assert self._services is not None
        return self._services

    def _require_open(self) -> None:
        if not self._accepting() or self._handle.closed:
            raise AgentClosedError("Agent services are closed")

    def _scope(
        self,
        generation_id: str,
        *,
        day: CalendarDay | None = None,
        day_bound: bool = False,
    ) -> ServiceScope:
        @asynccontextmanager
        async def lease() -> AsyncGenerator[None]:
            self._require_open()
            try:
                async with self._handle.read() as generation:
                    self._require_open()
                    if self._handle.generation_id != generation_id:
                        raise AgentServiceStaleError(
                            "Service generation has changed; acquire it again"
                        )
                    if not day_bound:
                        yield
                        return
                    if (
                        self._scheduler.active_turn is None
                        and generation.day.current_day() != generation.day.active_day
                    ):
                        transition = await generation.day.preflight(
                            scope=self._scheduler.scope
                        )
                        operations = JoinedOperations()
                        await operations.run(
                            lambda: generation.reflection.refresh_availability(
                                transition, scope=self._scheduler.scope
                            )
                        )
                        operations.check_cancelled()
                    async with generation.day.active_day_lease() as current:
                        if current != day:
                            raise AgentServiceStaleError(
                                "Service CalendarDay has changed; acquire it again"
                            )
                        yield
            except RuntimeGenerationError as exc:
                raise AgentClosedError("Agent services are closed") from exc
            except RuntimeException as exc:
                module, kind = exc.payload.get("module"), exc.payload.get("kind")
                raise AgentServiceUnavailableError(
                    module=module if isinstance(module, str) else "agent",
                    kind=kind if isinstance(kind, str) else "agent.service_unavailable",
                ) from exc
            except ReflectionError as exc:
                raise AgentServiceUnavailableError(
                    module="reflection",
                    kind=ReflectionFailureKind.INVARIANT_VIOLATION.value,
                ) from exc

        return ServiceScope(lease)

    @staticmethod
    def _effort_state(control: ReasoningEffortControl | None, generation_id: str) -> JsonObject:
        return to_json_object({
            "generation_id": generation_id,
            "supported": control is not None,
            "choices": control.choices() if control else {},
            "overrides": control.overrides() if control else {},
        })

    def reasoning_effort_overrides(self) -> JsonObject:
        self._require_open()
        snapshot = self._handle.snapshot()
        return self._effort_state(snapshot.generation.effort_control, snapshot.generation_id)

    @asynccontextmanager
    async def _effort_lease(self, generation_id: str) -> AsyncGenerator[ReasoningEffortControl]:
        self._require_open()
        try:
            async with self._handle.read() as generation:
                self._require_open()
                if generation_id != self._handle.generation_id:
                    raise AgentGenerationMismatchError(self._handle.generation_id)
                if generation.effort_control is None:
                    raise AgentEffortControlUnavailableError("Live effort control is unavailable")
                yield generation.effort_control
        except RuntimeGenerationError as exc:
            raise AgentClosedError("Agent services are closed") from exc

    async def update_reasoning_effort_overrides(
        self, updates: Sequence[EffortUpdate], *, generation_id: str
    ) -> JsonObject:
        async with self._effort_lease(generation_id) as control:
            control.update(updates)
            return self._effort_state(control, generation_id)

    async def clear_reasoning_effort_overrides(
        self, *, generation_id: str, profile: str | None = None
    ) -> JsonObject:
        async with self._effort_lease(generation_id) as control:
            control.clear(profile)
            return self._effort_state(control, generation_id)

    def runtime_status(self, *, credentials: bool = False) -> JsonObject:
        self._require_open()
        snapshot = self._handle.snapshot()
        result: JsonObject = {
            "generation_id": snapshot.generation_id,
            "activity": snapshot.activity.value,
            "activation": snapshot.activation.value,
            "active_day": str(snapshot.generation.day.active_day or ""),
            "active_request_id": self._scheduler.active_turn.request_id
            if self._scheduler.active_turn is not None
            else None,
            "active_turn_id": self._scheduler.active_turn.turn_id
            if self._scheduler.active_turn is not None
            else None,
            "queued_request_ids": list(self._scheduler.queued_request_ids),
            "sources": [
                {
                    "source": item.source,
                    "state": item.state.value,
                    "topics": list(item.topics),
                    "error_type": item.error_type,
                }
                for item in snapshot.generation.sources.statuses
            ],
        }
        if credentials:
            efforts = self._effort_state(snapshot.generation.effort_control, snapshot.generation_id)
            result["llm"] = {
                "reasoning_effort_control": efforts["supported"],
                "reasoning_effort_choices": efforts["choices"],
                "reasoning_effort_overrides": efforts["overrides"],
                "providers": [
                    {
                        "id": item.provider_id,
                        "credential_state": item.state.value,
                        "api_key_envs": list(item.api_key_envs),
                    }
                    for item in snapshot.generation.llm_provider_credentials
                ]
            }
        return result

    def request_snapshot(self, request_id: str) -> TurnSnapshot | None:
        """Project the retained handle and current Job owner in one loop turn."""
        self._require_open()
        handle = self._scheduler.request_handle(request_id)
        return (
            handle.snapshot(
                jobs=self._turn_jobs(handle.turn_id) if handle.turn_id else ()
            )
            if handle
            else None
        )

    def request_directory(self) -> JsonObject:
        self._require_open()
        return self._scheduler.request_directory()

    def _request_turn_id(self, request_id: str) -> str:
        handle = self._scheduler.request_handle(request_id)
        if handle is None or handle.turn_id is None:
            raise AgentTurnUnavailableError("Request has no executing Turn")
        return handle.turn_id

    def _profile_for(self, generation: AgentGeneration, turn_id: str) -> TurnProfile:
        for profile in generation.profiles:
            if profile.context.active_turn_id == turn_id:
                return profile
        raise AgentServiceUnavailableError(module="context", kind="context.unavailable")

    def _context_for(self, generation: AgentGeneration, turn_id: str) -> ContextEngine:
        return self._profile_for(generation, turn_id).context

    @asynccontextmanager
    async def _current_day_generation(
        self,
    ) -> AsyncGenerator[tuple[AgentGeneration, CalendarDay]]:
        self._require_open()
        try:
            async with self._handle.read() as generation:
                self._require_open()
                if (
                    self._scheduler.active_turn is None
                    and generation.day.current_day() != generation.day.active_day
                ):
                    transition = await generation.day.preflight(
                        scope=self._scheduler.scope
                    )
                    operations = JoinedOperations()
                    await operations.run(
                        lambda: generation.reflection.refresh_availability(
                            transition, scope=self._scheduler.scope
                        )
                    )
                    operations.check_cancelled()
                async with generation.day.active_day_lease() as current:
                    yield generation, current
        except RuntimeGenerationError as exc:
            raise AgentClosedError("Agent services are closed") from exc
        except RuntimeException as exc:
            module, kind = exc.payload.get("module"), exc.payload.get("kind")
            raise AgentServiceUnavailableError(
                module=module if isinstance(module, str) else "agent",
                kind=kind if isinstance(kind, str) else "agent.service_unavailable",
            ) from exc
        except ReflectionError as exc:
            raise AgentServiceUnavailableError(
                module="reflection",
                kind=ReflectionFailureKind.INVARIANT_VIOLATION.value,
            ) from exc

    async def session_context_overview(self) -> JsonObject:
        async with self._current_day_generation() as (generation, current):
            profile = generation.user_turn.profile
            snapshot = profile.context.session_overview(day=current.value)
            if snapshot is None:
                return {
                    "available": False,
                    "state": "empty",
                    "generation_id": self._handle.generation_id,
                    "scenario": profile.kind.value,
                    "day": str(current),
                }
            state, captured_at, overview = snapshot
            return {
                "available": True,
                "state": state,
                "generation_id": self._handle.generation_id,
                "scenario": profile.kind.value,
                "captured_at": captured_at,
                **overview,
            }

    async def session_context_segment(
        self, segment_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        async with self._current_day_generation() as (generation, current):
            try:
                return generation.user_turn.profile.context.session_segment(
                    segment_id, page, day=current.value
                )
            except ContextInspectRequestError:
                raise
            except ContextContractError as exc:
                raise AgentServiceUnavailableError(
                    module="context", kind="context.unavailable"
                ) from exc

    async def session_context_background(
        self, page: PageOptions = PageOptions()
    ) -> JsonObject:
        async with self._current_day_generation() as (generation, current):
            try:
                return generation.user_turn.profile.context.session_background(
                    page, day=current.value
                )
            except ContextContractError as exc:
                raise AgentServiceUnavailableError(
                    module="context", kind="context.unavailable"
                ) from exc

    async def context_overview(self, request_id: str) -> JsonObject:
        self._require_open()
        turn_id = self._request_turn_id(request_id)
        async with self._handle.read() as generation:
            profile = self._profile_for(generation, turn_id)
            return {
                "generation_id": self._handle.generation_id,
                "scenario": profile.kind.value,
                "captured_at": datetime.now(timezone.utc).isoformat(),
                **profile.context.installed_overview(),
            }

    async def context_segment(
        self, request_id: str, segment_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        self._require_open()
        turn_id = self._request_turn_id(request_id)
        async with self._handle.read() as generation:
            return self._context_for(generation, turn_id).installed_segment(
                segment_id, page
            )

    async def context_background(
        self, request_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        self._require_open()
        turn_id = self._request_turn_id(request_id)
        async with self._handle.read() as generation:
            return self._context_for(generation, turn_id).installed_background(page)

    async def context_inspect(
        self,
        request_id: str,
        ref: str,
        *,
        query: str | None = None,
        continuation: str | None = None,
    ) -> JsonObject:
        self._require_open()
        turn_id = self._request_turn_id(request_id)
        async with self._handle.read() as generation:
            context = self._context_for(generation, turn_id)
            result = await context.inspect(ref, query=query, continuation=continuation)
            self._context_for(generation, turn_id)
            return result.to_json()

    async def days(
        self, *, before: CalendarDay | None = None, limit: int = 30
    ) -> JsonObject:
        self._require_open()
        PageOptions(limit=limit)
        async with self._handle.read() as generation:
            operations = JoinedOperations()
            days = await operations.run(
                lambda: generation.day.archived_days(before=before, limit=limit)
            )
            current = generation.day.active_day
            if current is not None and (before is None or current < before):
                days = tuple(sorted({current, *days}, reverse=True))
            operations.check_cancelled()
            selected = days[:limit]
            return {
                "items": [
                    {"day": str(day), "active": day == current} for day in selected
                ],
                "next_before": str(selected[-1]) if len(selected) == limit else None,
            }

    async def _session_read(
        self, read: Callable[[SessionView], JsonObject], day: CalendarDay | None
    ) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            async with generation.day.active_day_lease() as current:
                selected = day or current
                owner = generation.plugin_services.get(SessionEngine)

                def project() -> JsonObject:
                    if selected == current:
                        view = owner.read_view(selected)
                    else:
                        archive = generation.day.archive_for(selected)
                        if archive is None or archive.session_root is None:
                            raise AgentTurnUnavailableError(
                                "Requested day was not found"
                            )
                        try:
                            view = owner.archive_view(
                                selected, root=archive.session_root,
                                workspace_status=archive.workspace_status,
                            )
                        except SessionError as exc:
                            raise AgentServiceUnavailableError(
                                module="session", kind="session.archive_unavailable"
                            ) from exc
                    return read(view)

                operations = JoinedOperations()
                result = await operations.run(project)
                operations.check_cancelled()
                return result

    async def session_turns(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject:
        return await self._session_read(lambda view: view.turns(page), day)

    async def memory_active(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            async with generation.day.active_day_lease() as current:
                selected = day or current
                owner = generation.plugin_services.get(MemoryEngine)

                def read() -> JsonObject:
                    archive = (
                        generation.day.archive_for(selected)
                        if selected != current
                        else None
                    )
                    if selected != current and (archive is None or archive.session_root is None):
                        raise AgentTurnUnavailableError("Requested day was not found")
                    return owner.browse_active(
                        selected,
                        archive_root=archive.session_root if archive else None,
                        page=page,
                    )

                operations = JoinedOperations()
                result = await operations.run(read)
                operations.check_cancelled()
                return result

    @asynccontextmanager
    async def _workspace_view(
        self, day: CalendarDay | None
    ) -> AsyncGenerator[WorkspaceEngine | WorkspaceArchiveView]:
        self._require_open()
        async with self._handle.read() as generation:
            async with generation.day.active_day_lease() as current:
                if day is None or day == current:
                    yield generation.workspace
                else:

                    def archived() -> WorkspaceArchiveView:
                        archive = generation.day.archive_for(day)
                        if archive is None:
                            raise AgentTurnUnavailableError(
                                "Requested day was not found"
                            )
                        return generation.workspace.open_archive(archive)

                    operations = JoinedOperations()
                    view = await operations.run(archived)
                    operations.check_cancelled()
                    yield view

    async def workspace_manifest(self, day: CalendarDay | None = None) -> JsonObject:
        async with self._workspace_view(day) as view:
            operations = JoinedOperations()
            result = await operations.run(
                lambda: (
                    view.load_manifest().active_json()
                    if isinstance(view, WorkspaceEngine)
                    else view.manifest.archive_json()
                )
            )
            operations.check_cancelled()
            return result

    async def workspace_text(
        self,
        ref: str,
        day: CalendarDay | None = None,
        *,
        page: PageOptions = PageOptions(),
        full: bool = False,
    ) -> JsonObject:
        async with self._workspace_view(day) as view:
            operations = JoinedOperations()
            result = await operations.run(
                lambda: view.browse_text(ref, page=page, full=full)
            )
            operations.check_cancelled()
            return result

    async def workspace_trash(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            async with generation.day.active_day_lease() as current:
                selected = day or current

                def read() -> JsonObject:
                    if selected == current:
                        items = generation.workspace.trash_items()
                    else:
                        archive = generation.day.archive_for(selected)
                        if archive is None:
                            raise AgentTurnUnavailableError("Requested day was not found")
                        items = generation.workspace.archived_trash_items(archive)
                    return page.render(
                        tuple({"ref": item.ref, **item.to_json()} for item in items),
                        owner="workspace",
                        ref=f"trash:{selected}",
                        base={"day": str(selected)},
                    )

                operations = JoinedOperations()
                result = await operations.run(read)
                operations.check_cancelled()
                return result

    @asynccontextmanager
    async def workspace_blob(
        self, ref: str, day: CalendarDay | None = None
    ) -> AsyncGenerator[WorkspaceBlobRead]:
        async with self._workspace_view(day) as view:
            operations = JoinedOperations()
            blob = await operations.run(lambda: view.open_blob(ref))
            try:
                operations.check_cancelled()
                yield blob
            finally:
                blob.stream.close()

    async def session_interactions(
        self, turn_id: str, day: CalendarDay, page: PageOptions = PageOptions()
    ) -> JsonObject:
        return await self._session_read(
            lambda view: view.interactions(turn_id, page), day
        )

    async def session_background(
        self, turn_id: str, day: CalendarDay, page: PageOptions = PageOptions()
    ) -> JsonObject:
        return await self._session_read(
            lambda view: view.background(turn_id, page), day
        )

    async def session_inspect(
        self,
        day: CalendarDay | None = None,
        *,
        ref: str | None = None,
        query: str | None = None,
        continuation: str | None = None,
    ) -> JsonObject:
        return await self._session_read(
            lambda view: view.inspect(
                ref, query=query, continuation=continuation
            ).to_json(),
            day,
        )

    async def turn_interactions(
        self, request_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        self._require_open()
        handle = self._scheduler.request_handle(request_id)
        if handle is None:
            raise AgentTurnUnavailableError("Turn was not found")
        turn_id = handle.turn_id
        result = handle.result
        if result is not None:
            outcome = result.outcome
            if (
                isinstance(outcome, TurnOutcome)
                and outcome.context_completion is not None
                and turn_id is not None
            ):
                # Only the committed Session record supplies completed user history.
                try:
                    value = await self.session_interactions(
                        turn_id, outcome.active_day, page
                    )
                except AgentTurnUnavailableError:
                    value = {"items": [], "history_unavailable": True}
                except SessionInspectRequestError as exc:
                    if exc.reason is not SessionInspectFailureReason.UNKNOWN_REF:
                        raise
                    value = {"items": [], "history_unavailable": True}
            else:
                value = {"items": []}
            return {
                **value,
                "request_id": request_id,
                "turn_id": turn_id,
                "generation_id": handle.generation_id,
                "day": str(handle.active_day) if handle.active_day else None,
                "state": handle.state.value,
                "pending_items": [],
                "result": result.to_json(),
            }
        async with self._handle.read() as generation:
            pending: tuple[JsonValue, ...] = tuple(
                {"kind": "pending", **item.to_json()}
                for item in handle.inbox.pending_items()
            )
            context = next(
                (
                    profile.context
                    for profile in generation.profiles
                    if turn_id is not None and profile.context.active_turn_id == turn_id
                ),
                None,
            )
            base: JsonObject = {
                "request_id": request_id,
                "turn_id": turn_id,
                "generation_id": handle.generation_id,
                "day": str(handle.active_day) if handle.active_day else None,
                "state": handle.state.value,
            }
            if context is None:
                if isinstance(handle.request, UserTurnRequest):
                    base["queued_request"] = {
                        "text": handle.request.text[:240],
                        "truncated": len(handle.request.text) > 240,
                        "delivery": "queued",
                        **(
                            {
                                "attachment_count": len(handle.attachments),
                                "day": str(handle.attachment_day),
                            }
                            if handle.attachments
                            else {}
                        ),
                    }
                values = ()
            else:
                values = tuple(
                    item.to_json()
                    for item in project_current_interactions(context.current_facts())
                )
            result_page = page.render(
                (*values, *pending), owner="request", ref=request_id, base=base
            )
            visible = result_page.get("items", [])
            if isinstance(visible, list):
                result_page["pending_items"] = [
                    item
                    for item in visible
                    if isinstance(item, dict)
                    and "sequence" in item
                    and "record_id" in item
                ]
                result_page["items"] = [
                    item
                    for item in visible
                    if not (
                        isinstance(item, dict)
                        and "sequence" in item
                        and "record_id" in item
                    )
                ]
            return result_page

    def turn_jobs(self, request_id: str) -> tuple[JobSnapshot, ...] | None:
        self._require_open()
        handle = self._scheduler.request_handle(request_id)
        if handle is None:
            return None
        return self._turn_jobs(handle.turn_id) if handle.turn_id else ()

    def _turn_jobs(self, turn_id: str) -> tuple[JobSnapshot, ...]:
        return self._handle.snapshot().generation.jobs.snapshots(turn_id)

    async def stop_job(self, request_id: str, job_id: str) -> JobSnapshot:
        self._require_open()
        turn_id = self._request_turn_id(request_id)
        try:
            async with self._handle.read() as generation:
                self._require_open()
                operations = JoinedOperations()
                result = await operations.run_async(
                    lambda: generation.jobs.stop(turn_id, job_id, operations=operations)
                )
                operations.check_cancelled()
                return result
        except JobRequestError as exc:
            raise AgentTurnUnavailableError(
                "Job is not available in this Turn"
            ) from exc
        except JobError as exc:
            raise AgentServiceUnavailableError(
                module="jobs", kind=exc.kind.value
            ) from exc

    def _scenario_profile(self, generation: AgentGeneration, scenario: str) -> TurnProfile:
        for profile in generation.profiles:
            if profile.kind.value == scenario:
                return profile
        raise AgentContractError("Unknown scenario")

    async def context_layout(self, *, scenario: str = "user") -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            self._require_open()
            profile = self._scenario_profile(generation, scenario)
            return {
                "generation_id": self._handle.generation_id,
                "scenario": profile.kind.value,
                **profile.context.layout(),
            }

    async def action_catalog(self, *, scenario: str = "user") -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            self._require_open()
            return self._scenario_profile(generation, scenario).action.catalog_json()

    async def job_detail(self, request_id: str, job_id: str) -> JsonObject:
        self._require_open()
        turn_id = self._request_turn_id(request_id)
        async with self._handle.read() as generation:
            operations = JoinedOperations()
            result = await generation.jobs.describe(
                turn_id, job_id, operations=operations
            )
            operations.check_cancelled()
            return result

    async def job_output(
        self, request_id: str, job_id: str, *, cursor: JsonObject | None = None, max_chars: int = DEFAULT_PAGE_CHARS
    ) -> JsonObject:
        self._require_open()
        turn_id = self._request_turn_id(request_id)
        async with self._handle.read() as generation:
            operations = JoinedOperations()
            result = await generation.jobs.output(
                turn_id,
                job_id,
                cursor=cursor,
                max_chars=PageOptions(max_chars=max_chars).max_chars,
                operations=operations,
            )
            operations.check_cancelled()
            day = str(generation.day.active_day)
            locators = result.get("result_locators", [])
            if isinstance(locators, list):
                result["result_locators"] = [
                    {**item, "day": day} for item in locators if isinstance(item, dict)
                ]
            return result

    async def subagent_status(self) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            value = generation.plugin_services.get(SubagentEngine).status_view()
            connections = value.get("connections", [])
            if isinstance(connections, list):
                for item in connections:
                    if isinstance(item, dict) and isinstance(item.get("cwd_ref"), str):
                        item["cwd_locator"] = {
                            "ref": item["cwd_ref"],
                            "day": str(generation.day.active_day),
                        }
            return {
                "generation_id": self._handle.generation_id,
                "day": str(generation.day.active_day),
                **value,
            }

    async def resolve_resource(
        self,
        ref: str,
        *,
        origin_ref: str | None = None,
        day: CalendarDay | None = None,
        turn_id: str | None = None,
        view: str = "effective",
    ) -> JsonObject:
        self._require_open()
        if turn_id is not None:
            try:
                origin_day = TurnIdentity.parse(turn_id).day
            except TurnIdentityError as exc:
                raise ReferenceError("Invalid resource Turn identity") from exc
            if day is not None and day != origin_day:
                raise ReferenceError("Resource origin day does not match its Turn")
            day = origin_day
        if ":" not in ref.partition("#")[0]:
            if not origin_ref:
                raise ReferenceError("Relative resource requires an origin ref")
            async with self._handle.read() as generation:
                if origin_ref.startswith("home:"):
                    ref = generation.plugin_services.get(
                        AgentHomeEngine
                    ).resolve_relative(ref, origin_ref)
                elif origin_ref.startswith("memory:"):
                    ref = generation.plugin_services.get(MemoryEngine).resolve_relative(
                        ref, origin_ref
                    )
                elif origin_ref.startswith("workspace:"):
                    ref = generation.workspace.resolve_relative(ref, origin_ref)
                else:
                    raise ReferenceError("Origin has no relative ref owner")
        resource, marker, fragment = ref.partition("#")
        context: ContextEngine | None = None
        bindings: JsonObject = {}
        if turn_id:
            async with self._handle.read() as generation:
                context = next(
                    (
                        p.context
                        for p in generation.profiles
                        if p.context.active_turn_id == turn_id
                    ),
                    None,
                )
                if context is not None:
                    bindings = context.resolved_references()
        if resource in {"memory:current", "memory:latest", "memory:target"}:
            if context is None and day and turn_id:
                bindings = await self._session_read(
                    lambda session: session.resolved_references(turn_id), day
                )
            locator = bindings.get(resource)
            if isinstance(locator, dict):
                return {
                    "kind": "memory",
                    "locator": append_locator_fragment(locator, fragment),
                    "capabilities": ["read"],
                    "resolved_from": ref,
                }
            # An explicit day binds current/target, but never reconstructs latest.
            if day and not turn_id and resource in {"memory:current", "memory:target"}:
                return {
                    "kind": "memory",
                    "locator": ResourceLocator(ref=ref, day=str(day)).to_json(),
                    "resolved_from": ref,
                    "capabilities": ["read"],
                }
            raise AgentServiceUnavailableError(
                module="resource", kind="resource.unresolved_origin"
            )
        if resource.startswith("home:"):
            parse_home_ref(resource)
            locator = ResourceLocator(ref=ref, view=view)
            kind = "home"
        elif resource.startswith("memory:"):
            memory_ref = MemoryRef.from_resource(resource)
            locator = ResourceLocator(
                ref=str(memory_ref) + ("#" + fragment if marker else "")
            )
            kind = "memory"
        elif resource.startswith("workspace_archive:"):
            target = WorkspaceEngine.canonical_archive_reference(resource, fragment)
            if marker and target.resource == "workspace:":
                raise ReferenceError("Archived Workspace root cannot have a fragment")
            assert target.day is not None
            locator = ResourceLocator(
                ref=target.resource + ("#" + fragment if marker else ""),
                day=target.day.isoformat(),
            )
            kind = "workspace"
        elif resource.startswith("workspace:"):
            if resource == "workspace:" and marker:
                raise ReferenceError("Workspace root cannot have a fragment")
            self._handle.snapshot().generation.workspace.canonical_reference(
                resource, fragment
            )
            if turn_id is not None and day is None:
                raise AgentServiceUnavailableError(
                    module="resource", kind="resource.unresolved_origin"
                )
            current = self._handle.snapshot().generation.day.active_day
            locator = ResourceLocator(ref=ref, day=str(day or current))
            kind = "workspace"
        elif resource.startswith("session:"):
            if day is None:
                raise AgentServiceUnavailableError(
                    module="resource", kind="resource.unresolved_origin"
                )
            locator = ResourceLocator(ref=ref, day=str(day))
            kind = "session"
        elif resource.startswith("turn:trace/"):
            try:
                identity = parse_trace_reference(ref)
            except ContextContractError as exc:
                raise ReferenceError("Invalid trace resource ref") from exc
            if turn_id is not None and identity != turn_id:
                raise ReferenceError("Trace origin does not match its Turn")
            if context is not None and context.active_turn_id == identity:
                try:
                    context.resolve_reference(ref)
                except ContextContractError as exc:
                    raise ReferenceError("Trace resource ref is unavailable") from exc
            locator = ResourceLocator(
                ref=ref, turn_id=identity, day=str(day) if day else ""
            )
            kind = "trace"
        else:
            raise ReferenceError("Resource has no supported owner")
        return {"kind": kind, "locator": locator.to_json(), "capabilities": ["read"]}

    async def expand_servers(self, page: PageOptions = PageOptions()) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            return generation.plugin_services.get(ExpandEngine).servers_view(page)

    async def expand_tools(
        self,
        server_id: str,
        *,
        tool_name: str | None = None,
        page: PageOptions = PageOptions(),
    ) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            return generation.plugin_services.get(ExpandEngine).tools_view(
                server_id, tool_name=tool_name, page=page
            )

    async def expand_refresh(self, server_id: str) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            return await generation.plugin_services.get(ExpandEngine).refresh(server_id)

    async def reflection_status(
        self, *, before: CalendarDay | None = None
    ) -> JsonObject:
        self._require_open()
        async with self._handle.read() as generation:
            self._require_open()
            operations = JoinedOperations()
            try:
                result = await operations.run(
                    lambda: generation.reflection.availability(before=before)
                )
            except ReflectionError as exc:
                raise AgentServiceUnavailableError(
                    module="reflection",
                    kind=ReflectionFailureKind.INVARIANT_VIOLATION.value,
                ) from exc
            operations.check_cancelled()
            return result.to_json()
