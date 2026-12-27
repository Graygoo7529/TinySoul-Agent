"""Endpoint runtime status and command engine."""

from __future__ import annotations

from uuid import uuid4

from tinysoul.agent import AgentClosedError, TurnState, UserTurnRequest
from tinysoul.infra.json import JsonObject
from tinysoul.infra.time import CalendarDay, CalendarDayError
from tinysoul.kernel.interaction import QuestionAnswer
from tinysoul.kernel.loop.interaction.inbox import InboxReceipt
from tinysoul.llm.execution.effort import EffortOverrideError, EffortUpdate
from tinysoul.plugins.reflection import (
    ReflectionRequest,
    ReflectionScope,
    ReflectionTrigger,
)
from tinysoul.runtime import RuntimeException

from ..errors import EndpointRequestError
from .context import EndpointEngineContext


class EndpointRuntimeEngine:
    """Translate runtime status and control requests to the App gateway."""

    def __init__(self, context: EndpointEngineContext) -> None:
        self._context = context

    async def status(self) -> JsonObject:
        if not self._context.available:
            return {
                "protocol_version": 2,
                "instance_id": self._context.settings.instance_id,
                "project_identity": self._context.settings.project_identity,
                "ready": False,
                "active_day": "",
                "turn_active": False,
                "runtime": {"state": "unavailable"},
                "latest_event_sequence": self._context.events.latest_sequence,
                "event_journal": self._context.events.journal_status(),
            }
        runtime = self._context.services.runtime_status()
        active_day = runtime["active_day"]
        return {
            "protocol_version": 2,
            "instance_id": self._context.settings.instance_id,
            "project_identity": self._context.settings.project_identity,
            "ready": True,
            "active_day": active_day,
            "turn_active": runtime["active_request_id"] is not None,
            "runtime": runtime,
            "latest_event_sequence": self._context.events.latest_sequence,
            "event_journal": self._context.events.journal_status(),
        }

    def reasoning_efforts(self) -> JsonObject:
        return self._context.services.reasoning_effort_overrides()

    async def patch_reasoning_efforts(self, generation_id: str, updates: tuple[EffortUpdate, ...]) -> JsonObject:
        try:
            return await self._context.services.update_reasoning_effort_overrides(
                updates, generation_id=generation_id
            )
        except EffortOverrideError as exc:
            raise _effort_error(exc) from exc

    async def clear_reasoning_efforts(self, generation_id: str, profile: str | None) -> JsonObject:
        try:
            return await self._context.services.clear_reasoning_effort_overrides(
                generation_id=generation_id, profile=profile
            )
        except EffortOverrideError as exc:
            raise _effort_error(exc) from exc

    async def restart(self) -> JsonObject:
        """Request host controlled Agent generation replacement."""
        try:
            return await self._context.lifecycle.restart()
        except RuntimeException as exc:
            raise EndpointRequestError(
                status_code=503,
                code="agent.restart_failed",
                message="Agent generation could not be restarted.",
                details={"reason": exc.reason},
            ) from exc

    async def create_request(
        self,
        *,
        kind: str,
        text: str,
        target_day: str,
        instructions: str,
        metadata: JsonObject,
        command_id: str = "",
        attachments: tuple[str, ...] = (),
        attachment_day: str | None = None,
    ) -> JsonObject:
        identity = command_id or f"command_{uuid4().hex}"
        request: UserTurnRequest | ReflectionRequest
        if kind == "user":
            if not text.strip() and not attachments:
                raise EndpointRequestError(
                    status_code=422,
                    code="turn.text_required",
                    message="User Turn requires text or images.",
                )
            if target_day or instructions:
                raise EndpointRequestError(
                    status_code=422,
                    code="turn.fields_invalid",
                    message="User Turn accepts text, not Reflection fields.",
                )
            request = UserTurnRequest(
                text,
                source="endpoint",
                metadata=metadata,
                request_id=identity,
                attachments=attachments,
                attachment_day=_attachment_day(attachment_day, attachments),
            )
        else:
            if (
                kind not in {"home", "memory"}
                or text
                or attachments
                or attachment_day is not None
            ):
                raise EndpointRequestError(
                    status_code=422,
                    code="turn.fields_invalid",
                    message="Reflection Turn requires home/memory and instructions.",
                )
            request = ReflectionRequest(
                scope=ReflectionScope(kind),
                trigger=ReflectionTrigger.MANUAL,
                target_day=_parse_target_day(kind, target_day),
                instructions=instructions,
                source="endpoint",
                metadata=metadata,
                request_id=identity,
            )
        handle = await self._context.commands.submit_turn(request)
        return {
            "accepted": True,
            "command_id": identity,
            "request_id": handle.request_id,
            "turn_id": handle.turn_id,
            "kind": kind,
            "state": handle.state.value,
        }

    async def get_request(self, request_id: str) -> JsonObject:
        snapshot = self._context.services.request_snapshot(request_id)
        if snapshot is None:
            raise EndpointRequestError(
                status_code=404, code="turn.not_found", message="Turn was not found."
            )
        return snapshot.to_json()

    async def list_requests(self) -> JsonObject:
        return self._context.services.request_directory()

    def _require_accepting_turn(self, request_id: str) -> None:
        snapshot = self._context.services.request_snapshot(request_id)
        if snapshot is None:
            raise EndpointRequestError(
                status_code=404, code="turn.not_found", message="Turn was not found."
            )
        if snapshot.state is TurnState.FINISHED or snapshot.cancel_requested:
            raise EndpointRequestError(
                status_code=409,
                code="turn.command_rejected",
                message="Turn could not accept this input or waiting decision.",
            )

    async def append_input(
        self,
        request_id: str,
        text: str,
        input_id: str,
        attachments: tuple[str, ...] = (),
        attachment_day: str | None = None,
    ) -> JsonObject:
        parsed_day = _attachment_day(attachment_day, attachments)
        self._require_accepting_turn(request_id)
        try:
            receipt = await self._context.commands.append_input(
                request_id,
                text,
                input_id=input_id,
                attachments=attachments,
                attachment_day=parsed_day,
            )
        except AgentClosedError as exc:
            self._require_accepting_turn(request_id)
            raise exc
        return _receipt_json(receipt)

    async def reply(
        self,
        request_id: str,
        question_id: str,
        answer: QuestionAnswer,
        attachment_day: str | None = None,
    ) -> JsonObject:
        parsed_day = _attachment_day(attachment_day, answer.attachments)
        self._require_accepting_turn(request_id)
        try:
            receipt = await self._context.commands.reply(
                request_id,
                question_id,
                answer,
                attachment_day=parsed_day,
            )
        except AgentClosedError as exc:
            self._require_accepting_turn(request_id)
            raise exc
        return _receipt_json(receipt)

    async def grant(
        self, request_id: str, budget_request_id: str, count: int
    ) -> JsonObject:
        self._require_accepting_turn(request_id)
        try:
            accepted = await self._context.commands.grant_cycles(
                request_id, budget_request_id, count
            )
        except AgentClosedError as exc:
            self._require_accepting_turn(request_id)
            raise exc
        return {
            "request_id": request_id,
            "budget_request_id": budget_request_id,
            "accepted": accepted,
        }

    async def cancel(self, request_id: str) -> JsonObject:
        accepted = await self._context.commands.cancel_request(request_id)
        return {"request_id": request_id, "accepted": accepted}

    async def jobs(self, request_id: str) -> JsonObject:
        jobs = self._context.services.turn_jobs(request_id)
        if jobs is None:
            raise EndpointRequestError(
                status_code=404, code="turn.not_found", message="Turn was not found."
            )
        return {"request_id": request_id, "jobs": [item.to_json() for item in jobs]}

    async def stop_job(self, request_id: str, job_id: str) -> JsonObject:
        if self._context.services.turn_jobs(request_id) is None:
            raise EndpointRequestError(
                status_code=404, code="turn.not_found", message="Turn was not found."
            )
        snapshot = await self._context.services.stop_job(request_id, job_id)
        return snapshot.to_json()


def _effort_error(error: EffortOverrideError) -> EndpointRequestError:
    return EndpointRequestError(
        status_code=422, code="runtime.invalid_reasoning_effort",
        message="The requested reasoning effort update is invalid.",
        details={"reason": error.reason.value, "profile": error.profile,
                 **({"model_id": error.model_id} if error.model_id is not None else {})},
    )


def _attachment_day(day: str | None, refs: tuple[str, ...]) -> CalendarDay | None:
    if day is None:
        return None
    if not refs:
        raise EndpointRequestError(
            status_code=422,
            code="turn.fields_invalid",
            message="Attachment day requires images.",
        )
    return CalendarDay.parse(day)


def _parse_target_day(kind: str, target_day: str) -> CalendarDay | None:
    if kind == "home" and target_day:
        raise EndpointRequestError(
            status_code=422,
            code="turn.target_day_invalid",
            message="Home Turn does not accept target_day.",
        )
    if kind == "memory" and not target_day:
        raise EndpointRequestError(
            status_code=422,
            code="turn.target_day_required",
            message="Memory Turn requires target_day.",
        )
    if not target_day:
        return None
    try:
        return CalendarDay.parse(target_day)
    except CalendarDayError as exc:
        raise EndpointRequestError(
            status_code=422,
            code="turn.target_day_invalid",
            message="target_day must use YYYY-MM-DD.",
        ) from exc


def _receipt_json(receipt: InboxReceipt) -> JsonObject:
    return {
        "sequence": receipt.sequence,
        "record_id": receipt.record_id,
        "accepted": receipt.accepted,
    }
