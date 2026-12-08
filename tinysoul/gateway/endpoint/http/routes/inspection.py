"""Read-only Turn, Context and committed Session projections."""

from fastapi import FastAPI, Query
from pydantic import BaseModel, ConfigDict, Field, Json, StrictInt
from typing import Annotated
from tinysoul.infra.json import to_json_object

from tinysoul.infra.paging import DEFAULT_PAGE_CHARS, PageOptions
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.identity import TurnIdentity

from ...engine import EndpointEngine
from ..schemas import (
    ContextMessagesResponse,
    ContextOverviewResponse,
    InteractionPageResponse,
    JobDetailResponse,
    JobOutputResponse,
    PageResponse,
    SessionContextOverviewResponse,
)


class JobOutputQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cursor: Json[dict[str, StrictInt]] | None = None
    max_chars: int = Field(default=DEFAULT_PAGE_CHARS, ge=1024, le=65536)


def register_inspection_routes(app: FastAPI, engine: EndpointEngine) -> None:
    @app.get("/v2/subagent")
    async def subagent():
        return await engine.inspection.subagent_status()

    @app.get("/v2/expand/servers")
    async def expand_servers(continuation: str | None = None, limit: int = 30):
        return await engine.inspection.expand_servers(PageOptions(continuation, limit))

    @app.get("/v2/expand/tools")
    async def expand_tools(
        server_id: str,
        tool_name: str | None = None,
        continuation: str | None = None,
        limit: int = 30,
        max_chars: int = DEFAULT_PAGE_CHARS,
    ):
        return await engine.inspection.expand_tools(
            server_id,
            tool_name=tool_name,
            page=PageOptions(continuation, limit, max_chars),
        )

    @app.post("/v2/expand/servers/{server_id}/refresh")
    async def expand_refresh(server_id: str):
        return await engine.inspection.expand_refresh(server_id)

    @app.get(
        "/v2/requests/{request_id}/jobs/{job_id}",
        response_model=JobDetailResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def job(request_id: str, job_id: str):
        return await engine.inspection.job_detail(request_id, job_id)

    @app.get(
        "/v2/requests/{request_id}/jobs/{job_id}/output",
        response_model=JobOutputResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def output(
        request_id: str,
        job_id: str,
        options: Annotated[JobOutputQuery, Query()],
    ):
        return await engine.inspection.job_output(
            request_id, job_id, cursor=None if options.cursor is None else to_json_object(options.cursor), max_chars=options.max_chars
        )

    @app.get("/v2/days")
    async def days(before: str | None = None, limit: int = Query(30, ge=1, le=100)):
        return await engine.inspection.days(
            before=CalendarDay.parse(before) if before else None, limit=limit
        )

    @app.get(
        "/v2/requests/{request_id}/interactions",
        response_model=InteractionPageResponse,
        response_model_exclude_unset=True,
    )
    async def interactions(
        request_id: str,
        continuation: str | None = None,
        limit: int = 30,
        max_chars: int = DEFAULT_PAGE_CHARS,
    ):
        return await engine.inspection.turn_interactions(
            request_id, PageOptions(continuation, limit, max_chars)
        )

    @app.get(
        "/v2/context/session",
        response_model=SessionContextOverviewResponse,
        response_model_exclude_unset=True,
    )
    async def session_context():
        return await engine.inspection.session_context_overview()

    @app.get(
        "/v2/context/session/segments/{segment_id}",
        response_model=ContextMessagesResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def session_context_segment(
        segment_id: str,
        continuation: str | None = None,
        max_chars: int = DEFAULT_PAGE_CHARS,
    ):
        return await engine.inspection.session_context_segment(
            segment_id, PageOptions(continuation, max_chars=max_chars)
        )

    @app.get(
        "/v2/context/session/background",
        response_model=PageResponse,
        response_model_exclude_unset=True,
    )
    async def session_context_background(
        continuation: str | None = None, max_chars: int = DEFAULT_PAGE_CHARS
    ):
        return await engine.inspection.session_context_background(
            PageOptions(continuation, max_chars=max_chars)
        )

    @app.get(
        "/v2/requests/{request_id}/context",
        response_model=ContextOverviewResponse,
        response_model_exclude_unset=True,
    )
    async def context(request_id: str):
        return await engine.inspection.context_overview(request_id)

    @app.get(
        "/v2/requests/{request_id}/context/segments/{segment_id}",
        response_model=ContextMessagesResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def segment(
        request_id: str,
        segment_id: str,
        continuation: str | None = None,
        max_chars: int = DEFAULT_PAGE_CHARS,
    ):
        return await engine.inspection.context_segment(
            request_id, segment_id, PageOptions(continuation, max_chars=max_chars)
        )

    @app.get(
        "/v2/requests/{request_id}/context/inspect",
        response_model=PageResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def inspect_context(
        request_id: str,
        ref: str,
        query: str | None = None,
        continuation: str | None = None,
    ):
        return await engine.inspection.context_inspect(
            request_id, ref, query=query, continuation=continuation
        )

    @app.get(
        "/v2/requests/{request_id}/context/background",
        response_model=PageResponse,
        response_model_exclude_unset=True,
    )
    async def context_background(
        request_id: str, continuation: str | None = None, max_chars: int = DEFAULT_PAGE_CHARS
    ):
        return await engine.inspection.context_background(
            request_id, PageOptions(continuation, max_chars=max_chars)
        )

    @app.get(
        "/v2/session/turns/{day}/{sequence}/background",
        response_model=PageResponse,
        response_model_exclude_unset=True,
    )
    async def session_background(
        day: str, sequence: int, continuation: str | None = None, max_chars: int = DEFAULT_PAGE_CHARS
    ):
        return await engine.inspection.session_background(
            str(TurnIdentity(CalendarDay.parse(day), sequence)),
            CalendarDay.parse(day),
            PageOptions(continuation, max_chars=max_chars),
        )

    @app.get("/v2/session/turns")
    async def turns(
        day: str | None = None,
        continuation: str | None = None,
        limit: int = 30,
        max_chars: int = DEFAULT_PAGE_CHARS,
    ):
        return await engine.inspection.session_turns(
            CalendarDay.parse(day) if day else None,
            PageOptions(continuation, limit, max_chars),
        )

    @app.get(
        "/v2/session/turns/{day}/{sequence}",
        response_model=InteractionPageResponse,
        response_model_exclude_unset=True,
    )
    async def session_turn(
        day: str, sequence: int, continuation: str | None = None, max_chars: int = DEFAULT_PAGE_CHARS
    ):
        return await engine.inspection.session_interactions(
            str(TurnIdentity(CalendarDay.parse(day), sequence)),
            CalendarDay.parse(day),
            PageOptions(continuation, max_chars=max_chars),
        )

    @app.get(
        "/v2/session/map",
        response_model=PageResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def session_map(day: str | None = None, continuation: str | None = None):
        return await engine.inspection.session_inspect(
            CalendarDay.parse(day) if day else None,
            ref="session:map",
            continuation=continuation,
        )

    @app.get(
        "/v2/session/inspect",
        response_model=PageResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def inspect_session(
        day: str,
        ref: str | None = None,
        query: str | None = None,
        continuation: str | None = None,
    ):
        return await engine.inspection.session_inspect(
            CalendarDay.parse(day), ref=ref, query=query, continuation=continuation
        )
