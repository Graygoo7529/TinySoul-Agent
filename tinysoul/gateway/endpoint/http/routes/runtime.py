"""Runtime status and command routes."""

from typing import Annotated

from fastapi import FastAPI, Query

from tinysoul.infra.json import JsonObject
from tinysoul.llm.execution.effort import EffortUpdate

from ...engine import EndpointEngine
from ..schemas import (
    CommandReceiptResponse,
    RuntimeStatusResponse,
)
from ..schemas.configuration import ReasoningEffortPatch
from ..schemas.responses import ReasoningEffortsResponse


def register_runtime_routes(app: FastAPI, engine: EndpointEngine) -> None:
    @app.get("/v2/runtime/reasoning-efforts", response_model=ReasoningEffortsResponse)
    async def reasoning_efforts() -> JsonObject:
        return engine.runtime.reasoning_efforts()

    @app.patch("/v2/runtime/reasoning-efforts", response_model=ReasoningEffortsResponse)
    async def patch_reasoning_efforts(body: ReasoningEffortPatch) -> JsonObject:
        return await engine.runtime.patch_reasoning_efforts(
            body.generation_id, tuple(EffortUpdate(e.profile, e.model_id, e.effort) for e in body.overrides)
        )

    @app.delete("/v2/runtime/reasoning-efforts", response_model=ReasoningEffortsResponse)
    async def clear_reasoning_efforts(
        generation_id: Annotated[str, Query(min_length=1)], profile: str | None = None,
    ) -> JsonObject:
        return await engine.runtime.clear_reasoning_efforts(generation_id, profile)

    @app.get(
        "/v2/status", response_model=RuntimeStatusResponse, response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def status() -> JsonObject:
        return await engine.runtime.status()

    @app.post(
        "/v2/restart",
        status_code=202,
        response_model=CommandReceiptResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def restart() -> JsonObject:
        return await engine.runtime.restart()
