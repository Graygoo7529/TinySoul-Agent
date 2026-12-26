"""Typed boundaries consumed by the Endpoint engines."""

from __future__ import annotations

from collections.abc import Sequence
from contextlib import AbstractAsyncContextManager
from typing import Protocol

from tinysoul.agent.handles import TurnHandle, TurnSnapshot
from tinysoul.agent.requests import UserTurnRequest
from tinysoul.infra.config import ConfigEnvironment, ConfigOperation
from tinysoul.infra.json import JsonObject
from tinysoul.infra.paging import DEFAULT_PAGE_CHARS, PageOptions
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.interaction import QuestionAnswer
from tinysoul.kernel.jobs import JobSnapshot
from tinysoul.kernel.loop.interaction.inbox import InboxReceipt
from tinysoul.kernel.registration import ServiceRegistry
from tinysoul.llm.execution.effort import EffortUpdate
from tinysoul.plugins.reflection import ReflectionRequest
from tinysoul.plugins.workspace.inspection.models import WorkspaceBlobRead


class EndpointLifecycle(Protocol):
    """Host lifecycle operations exposed to the HTTP adapter."""

    async def restart(self) -> JsonObject: ...


class EndpointServices(Protocol):
    @property
    def registry(self) -> ServiceRegistry: ...

    def runtime_status(self, *, credentials: bool = False) -> JsonObject: ...

    def reasoning_effort_overrides(self) -> JsonObject: ...

    async def update_reasoning_effort_overrides(
        self, updates: Sequence[EffortUpdate], *, generation_id: str
    ) -> JsonObject: ...

    async def clear_reasoning_effort_overrides(
        self, *, generation_id: str, profile: str | None = None
    ) -> JsonObject: ...

    async def action_catalog(self, *, scenario: str = "user") -> JsonObject: ...

    async def context_layout(self, *, scenario: str = "user") -> JsonObject: ...

    async def reflection_status(
        self, *, before: CalendarDay | None = None
    ) -> JsonObject: ...

    def request_snapshot(self, request_id: str) -> TurnSnapshot | None: ...

    def request_directory(self) -> JsonObject: ...

    def turn_jobs(self, request_id: str) -> tuple[JobSnapshot, ...] | None: ...

    async def stop_job(self, request_id: str, job_id: str) -> JobSnapshot: ...

    async def job_detail(self, request_id: str, job_id: str) -> JsonObject: ...

    async def job_output(
        self, request_id: str, job_id: str, *, cursor: JsonObject | None = None, max_chars: int = DEFAULT_PAGE_CHARS
    ) -> JsonObject: ...

    async def subagent_status(self) -> JsonObject: ...

    async def resolve_resource(
        self,
        ref: str,
        *,
        origin_ref: str | None = None,
        day: CalendarDay | None = None,
        turn_id: str | None = None,
        view: str = "effective",
    ) -> JsonObject: ...

    async def expand_servers(self, page: PageOptions = PageOptions()) -> JsonObject: ...

    async def expand_tools(
        self,
        server_id: str,
        *,
        tool_name: str | None = None,
        page: PageOptions = PageOptions(),
    ) -> JsonObject: ...

    async def expand_refresh(self, server_id: str) -> JsonObject: ...

    async def days(
        self, *, before: CalendarDay | None = None, limit: int = 30
    ) -> JsonObject: ...

    async def turn_interactions(
        self, request_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def session_context_overview(self) -> JsonObject: ...

    async def session_context_segment(
        self, segment_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def session_context_background(
        self, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def context_overview(self, request_id: str) -> JsonObject: ...

    async def context_segment(
        self, request_id: str, segment_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def context_background(
        self, request_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def context_inspect(
        self,
        request_id: str,
        ref: str,
        *,
        query: str | None = None,
        continuation: str | None = None,
    ) -> JsonObject: ...

    async def session_turns(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def memory_active(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def workspace_manifest(
        self, day: CalendarDay | None = None
    ) -> JsonObject: ...

    async def workspace_text(
        self,
        ref: str,
        day: CalendarDay | None = None,
        *,
        page: PageOptions = PageOptions(),
        full: bool = False,
    ) -> JsonObject: ...

    async def workspace_trash(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    def workspace_blob(
        self, ref: str, day: CalendarDay | None = None
    ) -> AbstractAsyncContextManager[WorkspaceBlobRead]: ...

    async def session_interactions(
        self, turn_id: str, day: CalendarDay, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def session_background(
        self, turn_id: str, day: CalendarDay, page: PageOptions = PageOptions()
    ) -> JsonObject: ...

    async def session_inspect(
        self,
        day: CalendarDay | None = None,
        *,
        ref: str | None = None,
        query: str | None = None,
        continuation: str | None = None,
    ) -> JsonObject: ...


class EndpointTurnCommands(Protocol):
    async def submit_turn(
        self, request: UserTurnRequest | ReflectionRequest
    ) -> TurnHandle: ...

    async def append_input(
        self,
        request_id: str,
        text: str,
        *,
        input_id: str = "",
        attachments: tuple[str, ...] = (),
        attachment_day: CalendarDay | None = None,
    ) -> InboxReceipt: ...

    async def reply(
        self,
        request_id: str,
        question_id: str,
        answer: QuestionAnswer,
        *,
        attachment_day: CalendarDay | None = None,
    ) -> InboxReceipt: ...

    async def grant_cycles(
        self, request_id: str, budget_request_id: str, count: int
    ) -> bool: ...

    async def cancel_request(self, request_id: str) -> bool: ...


class EndpointConfigController(Protocol):
    def status(self, *, view: str = "saved") -> JsonObject: ...

    def catalog(self) -> JsonObject: ...

    @property
    def environment(self) -> ConfigEnvironment: ...

    async def patch(self, mutations: tuple[ConfigOperation, ...]) -> JsonObject: ...

    async def reload(self) -> JsonObject: ...

    async def apply(
        self,
        mutations: tuple[ConfigOperation, ...] = (),
        *,
        preset_id: str | None = None,
    ) -> JsonObject: ...

    def presets(self) -> tuple[JsonObject, ...]: ...

    def preset(self, preset_id: str) -> JsonObject: ...

    async def save_preset(
        self,
        *,
        name: str,
        description: str = "",
        include_budgets: bool = True,
    ) -> JsonObject: ...

    async def update_preset(
        self,
        preset_id: str,
        *,
        name: str | None = None,
        description: str | None = None,
        recapture: bool = False,
        include_budgets: bool = True,
    ) -> JsonObject: ...

    async def delete_preset(self, preset_id: str) -> None: ...
