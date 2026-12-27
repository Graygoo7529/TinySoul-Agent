from __future__ import annotations
import asyncio
import sys
from pathlib import Path
import httpx
import pytest
from tinysoul.agent import UserTurnRequest
from tinysoul.gateway.endpoint import EndpointEngine
from tinysoul.gateway.endpoint.http import create_endpoint_app
from tinysoul.infra.config import ConfigMutation
from tinysoul.infra import DependencyCheck, DependencyChecker, DependencyRequirement
from tinysoul.infra.references import ReferenceError
from tinysoul.kernel.context import ContextEngine
from tinysoul.kernel.context.errors import ContextContractError, ContextInvariantError
from tinysoul.llm.protocol.responses import RawResponse, TaskResult
from tinysoul.llm.protocol.tools import ToolCallRecord, ToolKind
from tinysoul.plugins.workspace.services import WorkspaceService
from tests.agent.support import (
    _LLM,
    _create,
)

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("operation", ("apply", "reload"))
@pytest.mark.parametrize("owner", ("web", "resource"))
async def test_capability_activation_config_failure_preserves_generation_and_saved_state(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    operation: str,
    owner: str,
) -> None:
    missing = False

    def check(
        _checker: DependencyChecker, requirements: tuple[DependencyRequirement, ...]
    ) -> tuple[DependencyCheck, ...]:
        return tuple(
            DependencyCheck(
                requirement_id=item.id,
                available=not (missing and owner == "resource"),
                missing_modules=(
                    (item.modules[0],) if missing and owner == "resource" else ()
                ),
            )
            for item in requirements
        )

    monkeypatch.setattr(DependencyChecker, "check_all", check)
    endpoints: list[EndpointEngine] = []
    agent = await _create(tmp_path, _LLM(), endpoints=endpoints)
    await agent.start()
    controller = agent.runtime.configuration

    def mutation(path: str, value: bool | float) -> ConfigMutation:
        source = next(
            item for item in controller.environment.sources if path in item.values
        )
        return ConfigMutation(source.source_id, path, "set", value)

    def files() -> dict[Path, bytes]:
        return {
            path.relative_to(agent.runtime.project_root): path.read_bytes()
            for path in (agent.runtime.project_root / "configs").rglob("*.toml")
        }

    def body(change: ConfigMutation) -> dict[str, object]:
        return {
            "operations": [{
                "source_id": change.source_id,
                "path": change.path,
                "op": change.op,
                "value": change.value,
            }]
        }

    try:
        # Explicitly disable unrelated adapters instead of depending on template defaults.
        await agent.patch_config(
            tuple(
                mutation(path, False)
                for path in (
                    "capabilities.web.download.enabled",
                    "capabilities.web.search_by_kimi.enabled",
                    "capabilities.web.discover_pages.enabled",
                    "capabilities.web.fetch_with_defuddle.enabled",
                    "capabilities.web.fetch_with_trafilatura.enabled",
                    "capabilities.web.fetch_with_kimi.enabled",
                    "capabilities.resource.convert_with_markitdown.enabled",
                    "capabilities.resource.convert_with_pypdf.enabled",
                )
            )
        )
        await agent.reload_config()
        old_generation = agent.runtime.generation_handle.snapshot().generation
        workspace = agent.services.get(WorkspaceService)
        before_workspace = await workspace.snapshot()
        endpoint = endpoints[0]
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(
                app=create_endpoint_app(endpoint, endpoint.settings)
            ),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            # A pre-existing saved edit must survive either rejected activation.
            saved = await client.patch(
                "/v2/config",
                json=body(mutation("capabilities.expand.timeout_seconds", 71.0)),
            )
            assert saved.status_code == 200 and saved.json()["pending_reload"] is True
            enabled_key = (
                "capabilities.web.search_by_kimi.enabled" if owner == "web"
                else "capabilities.resource.convert_with_pypdf.enabled"
            )
            candidate = mutation(enabled_key, True)
            missing = True
            if operation == "reload":
                saved = await client.patch("/v2/config", json=body(candidate))
                assert saved.status_code == 200 and saved.json()["state"] == "saved"
            before_files = files()
            rejected = await client.post(
                f"/v2/config/{operation}",
                json=body(candidate) if operation == "apply" else None,
            )
            assert rejected.status_code == 422, rejected.text
            error = rejected.json()["error"]
            assert error["code"] == "config.invalid"
            assert error["details"]["key"] == (
                "capabilities.web.kimi.api_key_env"
                if owner == "web"
                else "capabilities.resource.dependencies.pypdf"
            )
            assert "value" not in error["details"]
            assert files() == before_files
            assert agent.runtime.generation_handle.snapshot().generation is old_generation
            assert await workspace.snapshot() == before_workspace
            assert (await client.get("/v2/config")).json()["pending_reload"] is True

            # Repair the candidate without giving tests any real external credential.
            missing = False
            repaired = mutation(enabled_key, owner == "resource")
            accepted = await client.post("/v2/config/apply", json=body(repaired))
            assert accepted.status_code == 200, accepted.text
            assert accepted.json()["state"] == "active"
            assert accepted.json()["pending_reload"] is False
            assert agent.runtime.generation_handle.snapshot().generation is not old_generation
            assert await agent.services.get(WorkspaceService).snapshot() == before_workspace
            expanded = controller.environment.section_tree("capabilities.expand")
            assert expanded["timeout_seconds"] == 71.0
    finally:
        await agent.shutdown()


async def test_v2_turn_admission_question_budget_and_result_share_sdk_owner(
    tmp_path: Path,
) -> None:
    llm = _LLM()
    for call in reversed(
        (
            ToolCallRecord(
                "select_question",
                "select_action_domains",
                {"domains": ["core"]},
                ToolKind.CONTROL,
            ),
            ToolCallRecord(
                "ask",
                "core.ask",
                {
                    "question": "Choose a direction",
                    "options": [
                        {
                            "id": "a",
                            "label": "Execute",
                            "description": "Use the approved plan",
                        }
                    ],
                },
                ToolKind.ACTION,
            ),
        )
    ):
        llm.results.appendleft(
            TaskResult.success(
                raw_response=RawResponse("", "fake", "fake", tool_calls=(call,)),
                answer=None,
                tool_calls=(call,),
            )
        )
    endpoints: list[EndpointEngine] = []
    agent = await _create(tmp_path, llm, endpoints=endpoints, max_cycles=1)
    await agent.start()
    app = create_endpoint_app(endpoints[0], endpoints[0].settings)
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            response = await client.post(
                "/v2/requests",
                json={"text": "/reply literal user task", "command_id": "main"},
            )
            assert response.status_code == 202
            assert response.json()["request_id"] == "main"
            await asyncio.wait_for(llm.started.wait(), 3)
            duplicate = await client.post(
                "/v2/requests",
                json={"text": "/reply literal user task", "command_id": "main"},
            )
            assert duplicate.json()["request_id"] == "main"
            assert (
                await client.post(
                    "/v2/requests", json={"text": "different", "command_id": "main"}
                )
            ).status_code == 409
            queued = await client.post(
                "/v2/requests", json={"text": "later", "command_id": "queued"}
            )
            assert queued.json()["request_id"] == "queued"
            appended = await client.post(
                "/v2/requests/queued/input",
                json={"text": "More context", "input_id": "extra"},
            )
            assert appended.status_code == 200 and appended.json()["accepted"]
            repeat = await client.post(
                "/v2/requests/queued/input",
                json={"text": "More context", "input_id": "extra"},
            )
            assert not repeat.json()["accepted"]
            full = await client.post("/v2/requests", json={"text": "overflow"})
            assert (
                full.status_code == 409
                and full.json()["error"]["code"] == "agent.queue_full"
            )
            runtime = (await client.get("/v2/status")).json()
            assert runtime["protocol_version"] == 2
            assert runtime["runtime"]["active_request_id"] == "main"
            assert runtime["runtime"]["queued_request_ids"] == ["queued"]
            assert runtime["runtime"] == agent.runtime_status()
            waiting_projection = (
                await client.get("/v2/requests/queued/interactions")
            ).json()
            assert waiting_projection["items"] == []
            assert waiting_projection["queued_request"]["delivery"] == "queued"
            assert (
                waiting_projection["pending_items"][0]["payload"]["text"]
                == "More context"
            )
            overview = (await client.get("/v2/requests/main/context")).json()
            assert overview["segments"] and overview["generation_id"]
            assert overview["captured_at"]
            assert (
                await client.get("/v2/requests/main/context/segments/inputs")
            ).status_code == 200
            assert (await client.get("/v2/expand/servers")).status_code == 200
            assert (await client.get("/v2/subagent")).status_code == 200
            assert (await client.get("/v2/home/catalog")).status_code == 200
            assert (await client.get("/v2/memory/catalog")).status_code == 200
            assert (await client.get("/v2/memory/active")).status_code == 200
            assert (await client.post("/v2/requests/queued/cancel")).json()["accepted"]
            assert (await client.get("/v2/requests/queued")).json()["result"][
                "request_failure"
            ] == "cancelled"
            llm.release.set()
            async with asyncio.timeout(4):
                while True:
                    snapshot = agent.request_snapshot("main")
                    assert snapshot is not None and snapshot.result is None
                    if snapshot.question is not None:
                        break
                    await asyncio.sleep(0.01)
            restored = (await client.get("/v2/requests/main")).json()
            assert snapshot is not None and restored == snapshot.to_json()
            assert restored["wait_reason"] == "budget"
            interactions = (await client.get("/v2/requests/main/interactions")).json()
            assert any(
                item["role"] == "agent.question" and item["options"][0]["id"] == "a"
                for item in interactions["items"]
            )
            assert (
                await client.post(
                    "/v2/requests/main/reply",
                    json={
                        "question_id": "stale",
                        "answer": {"kind": "text", "text": "A"},
                    },
                )
            ).status_code == 409
            assert (
                await client.post(
                    "/v2/requests/main/reply",
                    json={
                        "question_id": restored["question"]["question_id"],
                        "answer": {
                            "kind": "choice",
                            "option_id": "a",
                            "comment": "Proceed",
                        },
                    },
                )
            ).json()["accepted"]
            async with asyncio.timeout(4):
                while True:
                    budget = agent.request_snapshot("main")
                    assert budget is not None and budget.result is None
                    if budget.budget_request is not None:
                        break
                    await asyncio.sleep(0.01)
            assert budget is not None and budget.budget_request is not None
            grant = {
                "budget_request_id": budget.budget_request.request_id,
                "count": 1,
            }
            assert (
                await client.post(
                    "/v2/requests/main/grant", json={**grant, "count": True}
                )
            ).status_code == 422
            assert (await client.post("/v2/requests/main/grant", json=grant)).json()[
                "accepted"
            ]
            handle = agent.commands.request("main")
            assert handle is not None
            result = await asyncio.wait_for(handle.wait(), 5)
            current = (await client.get("/v2/requests/main")).json()
            assert current["state"] == "finished"
            assert current["result"] == result.to_json()
            assert current["result"]["output"]["text"] == "done"
            assert "context_completion" not in current["result"]
            saved = (await client.get("/v2/requests/main/interactions")).json()
            assert (
                saved["day"] == current["result"]["active_day"]
                and saved["generation_id"]
            )
            assert any(
                item["role"] == "user.reply"
                and item["answer"]["option_id"] == "a"
                and "Execute" in item["text"]
                for item in saved["items"]
            )
            assert (await client.get("/v2/requests/main/context")).status_code == 409
            assert (await client.get("/v2/session/turns")).status_code == 200
            assert (await client.get("/v2/session/map")).status_code == 200
            assert (await client.get("/v2/days")).status_code == 200
            unresolved = await client.get(
                "/v2/resources/resolve",
                params={"ref": "memory:latest", "day": "2000-01-01"},
            )
            assert unresolved.status_code == 422
            memory_fragment = await client.get(
                "/v2/resources/resolve",
                params={
                    "ref": "memory:current#notes",
                    "day": saved["day"],
                },
            )
            assert memory_fragment.status_code == 200
            assert memory_fragment.json()["locator"] == {
                "ref": "memory:current#notes",
                "day": saved["day"],
            }
            resolved = (
                await client.get(
                    "/v2/resources/resolve",
                    params={"ref": "workspace:note.md", "turn_id": handle.turn_id},
                )
            ).json()
            assert resolved["locator"]["day"] == saved["day"]
            late_input = await client.post(
                "/v2/requests/main/input", json={"text": "too late"}
            )
            assert (
                late_input.status_code == 409
                and late_input.json()["error"]["code"] == "turn.command_rejected"
            )
            missing_input = await client.post(
                "/v2/requests/missing/input", json={"text": "unknown"}
            )
            assert (
                missing_input.status_code == 404
                and missing_input.json()["error"]["code"] == "turn.not_found"
            )
            assert (await client.get("/v2/requests/missing")).status_code == 404
            assert (await client.get("/v1/status")).status_code == 404
            assert all(
                path.startswith("/v2/")
                for path in (await client.get("/openapi.json")).json()["paths"]
            )
            assert (await client.post("/v2/reset")).status_code == 404
    finally:
        llm.release.set()
        await agent.shutdown()


@pytest.mark.parametrize("branch", ("syntax", "owner"))
async def test_trace_locator_only_translates_context_contract_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, branch: str
) -> None:
    llm = _LLM()
    endpoints: list[EndpointEngine] = []
    agent = await _create(tmp_path, llm, endpoints=endpoints)
    await agent.start()
    try:
        handle = await agent.submit_turn(
            UserTurnRequest("Read Trace", request_id="2026-10-06/1000")
        )
        await asyncio.wait_for(llm.started.wait(), 5)
        service = agent.runtime.service_access
        valid_ref = f"turn:trace/{handle.turn_id}"
        invalid_ref = (
            "turn:trace/" if branch == "syntax" else valid_ref + "#entry/missing"
        )
        resolved = await service.resolve_resource(valid_ref, turn_id=handle.turn_id)
        locator = resolved["locator"]
        assert isinstance(locator, dict)
        assert locator["ref"] == valid_ref
        with pytest.raises(ReferenceError) as rejected:
            await service.resolve_resource(invalid_ref, turn_id=handle.turn_id)
        assert isinstance(rejected.value.__cause__, ContextContractError)

        app = create_endpoint_app(endpoints[0], endpoints[0].settings)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            response = await client.get(
                "/v2/resources/resolve",
                params={"ref": invalid_ref, "turn_id": handle.turn_id},
            )
            assert response.status_code == 422
            assert response.json()["error"]["code"] == "resource.invalid_reference"

            unexpected = (
                RuntimeError("private parser details")
                if branch == "syntax"
                else ContextInvariantError("private owner details")
            )

            def broken_parser(ref: str) -> str:
                raise unexpected

            def broken_owner(self: ContextEngine, ref: str) -> str:
                raise unexpected

            with monkeypatch.context() as patch:
                if branch == "syntax":
                    patch.setattr(
                        "tinysoul.agent.services.parse_trace_reference", broken_parser
                    )
                else:
                    patch.setattr(ContextEngine, "resolve_reference", broken_owner)
                with pytest.raises(type(unexpected)) as propagated:
                    await service.resolve_resource(valid_ref, turn_id=handle.turn_id)
                assert propagated.value is unexpected
                response = await client.get(
                    "/v2/resources/resolve",
                    params={"ref": valid_ref, "turn_id": handle.turn_id},
                )
                assert response.status_code == 500
                assert response.json()["error"]["code"] == "endpoint.internal"
                assert "private" not in response.text
    finally:
        llm.release.set()
        await agent.shutdown()


async def test_v2_job_stop_uses_turn_owner_and_sdk_projection(tmp_path: Path) -> None:
    llm = _LLM()
    for call in reversed(
        (
            ToolCallRecord(
                "select_execution",
                "select_action_domains",
                {"domains": ["execution"]},
                ToolKind.CONTROL,
            ),
            ToolCallRecord(
                "start",
                "execution.start",
                {
                    "interpreter": "python",
                    "source_ref": "workspace:long.py",
                    "interactive": True,
                },
                ToolKind.ACTION,
            ),
            ToolCallRecord(
                "select_ask",
                "select_action_domains",
                {"domains": ["core"]},
                ToolKind.CONTROL,
            ),
            ToolCallRecord(
                "ask", "core.ask", {"question": "Continue?"}, ToolKind.ACTION
            ),
        )
    ):
        llm.results.appendleft(
            TaskResult.success(
                raw_response=RawResponse("", "fake", "fake", tool_calls=(call,)),
                answer=None,
                tool_calls=(call,),
            )
        )
    endpoints: list[EndpointEngine] = []
    agent = await _create(tmp_path, llm, endpoints=endpoints)
    await agent.start()
    try:
        await agent.patch_config(
            (
                ConfigMutation(
                    source_id="project:configs/execution.toml",
                    path="execution.enabled",
                    op="set",
                    value=True,
                ),
                ConfigMutation(
                    source_id="project:configs/execution.toml",
                    path="execution.interpreters.python.executable",
                    op="set",
                    value=sys.executable,
                ),
            )
        )
        await agent.reload_config()
        await agent.services.get(WorkspaceService).write_text(
            "workspace:long.py", "import sys; sys.stdin.read()"
        )
        llm.release.set()
        active = await agent.submit_turn(UserTurnRequest("Run", request_id="owner"))
        async with asyncio.timeout(5):
            while active.question is None:
                assert not active.done, active.result
                await asyncio.sleep(0.01)
        snapshots = agent.turn_jobs(active.request_id)
        assert snapshots and not snapshots[0].state.terminal
        endpoint = endpoints[0]
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(
                app=create_endpoint_app(endpoint, endpoint.settings)
            ),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            jobs = (await client.get("/v2/requests/owner/jobs")).json()["jobs"]
            assert jobs == [item.to_json() for item in snapshots]
            job_id = snapshots[0].job_id
            detail = await client.get(f"/v2/requests/owner/jobs/{job_id}")
            assert detail.status_code == 200 and detail.json()["job_id"] == job_id
            output = await client.get(f"/v2/requests/owner/jobs/{job_id}/output")
            assert output.status_code == 200 and "items" in output.json()
            again = await client.get(f"/v2/requests/owner/jobs/{job_id}/output")
            assert again.json() == output.json()
            invalid_output = await client.get(
                f"/v2/requests/owner/jobs/{job_id}/output",
                params={"continuation": "invalid"},
            )
            assert invalid_output.status_code == 422
            for cursor in ('{"stdout":0}', '{"text":0}', '{"stdout":1,"stderr":0}'):
                bad = await client.get(
                    f"/v2/requests/owner/jobs/{job_id}/output",
                    params={"cursor": cursor},
                )
                assert bad.status_code == 422 and bad.json()["error"]["code"] == "job.invalid_cursor"
            assert (
                await client.post(f"/v2/requests/wrong/jobs/{job_id}/stop")
            ).status_code == 404
            stopped = await client.post(f"/v2/requests/owner/jobs/{job_id}/stop")
            assert stopped.status_code == 200 and stopped.json()["state"] in {
                "cancelled",
                "succeeded",
            }
            current = agent.turn_jobs("owner")
            assert current and stopped.json() == current[0].to_json()
            assert not active.cancel_requested
            await client.post("/v2/requests/owner/cancel")
            await asyncio.wait_for(active.wait(), 5)
            assert (await client.get("/v2/requests/owner/jobs")).json()["jobs"] == []
            assert (
                await client.post(f"/v2/requests/owner/jobs/{job_id}/stop")
            ).status_code == 404
    finally:
        await agent.shutdown()


async def test_session_context_routes_track_empty_active_final_and_day_rollover(
    tmp_path: Path,
) -> None:
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from tests.agent.support import _Clock

    clock = _Clock()
    llm = _LLM()
    endpoints: list[EndpointEngine] = []
    agent = await _create(tmp_path, llm, clock=clock, endpoints=endpoints)
    await agent.start()
    endpoint = endpoints[0]
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(
                app=create_endpoint_app(endpoint, endpoint.settings)
            ),
            base_url="http://test",
            headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            initial = await client.get("/v2/context/session")
            assert initial.status_code == 200
            assert initial.json()["available"] is False
            assert initial.json()["state"] == "empty"
            assert initial.json()["scenario"] == "user"
            assert (
                await client.get("/v2/context/session/segments/inputs")
            ).status_code == 409
            assert (await client.get("/v2/context/session/background")).status_code == 409

            handle = await agent.submit_turn(
                UserTurnRequest("Inspect session context", request_id="u1")
            )
            await asyncio.wait_for(llm.started.wait(), 5)
            active = await client.get("/v2/context/session")
            assert active.status_code == 200
            active_body = active.json()
            assert active_body["available"] is True
            assert active_body["state"] == "active"
            assert active_body["turn_id"] == handle.turn_id

            llm.release.set()
            await asyncio.wait_for(handle.wait(), 5)

            final = await client.get("/v2/context/session")
            assert final.status_code == 200
            final_body = final.json()
            assert final_body["available"] is True
            assert final_body["state"] == "final"
            assert final_body["turn_id"] == handle.turn_id
            assert final_body["window"]["used_message_tokens"] > 0

            seg = await client.get("/v2/context/session/segments/inputs")
            assert seg.status_code == 200
            assert seg.json()["turn_id"] == handle.turn_id
            assert "Inspect session context" in str(seg.json()["messages"])

            unknown_seg = await client.get("/v2/context/session/segments/no_such_seg")
            assert unknown_seg.status_code == 404

            bg = await client.get("/v2/context/session/background")
            assert bg.status_code == 200
            assert bg.json()["turn_id"] == handle.turn_id
            assert bg.json()["snapshot_available"] is True

            # Advancing CalendarDay clears the previous day's retained snapshot.
            clock.value = datetime(2026, 9, 16, 9, tzinfo=ZoneInfo("Asia/Shanghai"))
            rolled = await client.get("/v2/context/session")
            assert rolled.status_code == 200
            assert rolled.json()["available"] is False
            assert rolled.json()["state"] == "empty"
            assert rolled.json()["day"] == "2026-09-16"
    finally:
        await agent.shutdown()
