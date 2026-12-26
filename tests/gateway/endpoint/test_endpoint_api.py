from __future__ import annotations

from collections.abc import AsyncGenerator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path
from typing import Self
from zoneinfo import ZoneInfo

import httpx
import httpx2
import pytest
from fastapi.testclient import TestClient

from tinysoul.agent import AgentEffortControlUnavailableError, EffortUpdate, ReflectionRequest, TurnHandle, TurnSnapshot, UserTurnRequest
from tinysoul.agent.errors import (
    AgentSDKError,
    AgentServiceStaleError,
    AgentServiceUnavailableError,
)
from tinysoul.agent.observation.outputs import ObservationRoute, ObservationRouter
from tinysoul.gateway.endpoint import (
    EndpointContractError,
    EndpointEngine,
    EndpointEventBuffer,
    EndpointSettings,
)
from tinysoul.gateway.endpoint.http import EndpointASGIServer, create_endpoint_app
from tinysoul.gateway.endpoint.http.schemas import (
    ConfigCatalogResponse,
    ConfigMutationResponse,
    ConfigResponse,
    ModelCapabilityLookupResponse,
    NetworkStatusResponse,
)
from tinysoul.gateway.presentation import PresentationService
from tinysoul.infra.config import ConfigController, ConfigEnvironment
from tinysoul.infra.json import JsonObject
from tinysoul.infra.paging import PageOptions
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.interaction import QuestionAnswer
from tinysoul.kernel.jobs import JobSnapshot
from tinysoul.kernel.loop.interaction.inbox import InboxReceipt
from tinysoul.kernel.registration import Service, ServiceRegistry
from tinysoul.plugins.archive import DailyLifecycleCoordinator
from tinysoul.plugins.memory import MemoryEngine, MemorySettings
from tinysoul.plugins.reflection import ReflectionAvailability, ReflectionScope
from tinysoul.plugins.session import SessionEngine, SessionSettings
from tinysoul.plugins.workspace import (
    WorkspaceEngineBuilder,
    WorkspaceSettings,
)
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.runtime import (
    ObservationEvent,
    ObservationLevel,
    RuntimeException,
)

DAY = CalendarDay.parse("2026-07-19")
TOKEN = "endpoint-test-token-0000000000000000"


def test_workspace_paging_full_text_and_single_byte_ranges(tmp_path: Path) -> None:
    engine, _, _ = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    text = "line\n" * 900
    assert (
        client.put(
            "/v2/workspace/resource",
            headers=_auth(),
            json={"ref": "workspace:paged.txt", "text": text},
        ).status_code
        == 200
    )
    first = client.get(
        "/v2/workspace/resource",
        headers=_auth(),
        params={"ref": "workspace:paged.txt", "max_chars": 1024},
    ).json()
    assert first["truncated"] and not first["complete"] and first["editable"]
    assert first["locator"]["day"] == str(DAY)
    full = client.get(
        "/v2/workspace/resource",
        headers=_auth(),
        params={"ref": "workspace:paged.txt", "full": True},
    ).json()
    assert full["text"] == text and full["complete"]
    for header, expected in (
        ("bytes=1-4", text.encode()[1:5]),
        ("bytes=-4", text.encode()[-4:]),
    ):
        response = client.get(
            "/v2/workspace/blob",
            headers={**_auth(), "Range": header},
            params={"ref": "workspace:paged.txt"},
        )
        assert response.status_code == 206 and response.content == expected
    invalid = client.get(
        "/v2/workspace/blob",
        headers={**_auth(), "Range": "bytes=99999-"},
        params={"ref": "workspace:paged.txt"},
    )
    assert invalid.status_code == 416
    missing = client.get(
        "/v2/workspace/resource",
        headers=_auth(),
        params={"ref": "workspace:missing.txt"},
    )
    assert (
        missing.status_code == 404
        and missing.json()["error"]["code"] == "workspace.not_found"
    )


@pytest.mark.parametrize("value", [0.0, -1.0, True])
def test_endpoint_settings_reject_invalid_websocket_heartbeat(
    value: float | bool,
) -> None:
    with pytest.raises(EndpointContractError, match="heartbeat"):
        EndpointSettings(token=TOKEN, websocket_heartbeat_seconds=value)


def test_unbound_endpoint_has_no_context_layout(tmp_path: Path) -> None:
    engine, _, _ = _engine(tmp_path)
    engine.unbind()
    client = TestClient(create_endpoint_app(engine, engine.settings))
    response = client.get("/v2/config/context", headers=_auth())
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "service.unavailable"


def test_endpoint_auth_input_and_status(tmp_path: Path) -> None:
    engine, gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))

    assert client.get("/v2/status").status_code == 401
    assert client.post("/v2/restart").status_code == 401
    unavailable = client.post("/v2/restart", headers=_auth())
    assert unavailable.status_code == 409
    assert unavailable.json()["error"]["code"] == "endpoint.lifecycle_unavailable"
    preflight = client.options(
        "/v2/status",
        headers={
            "Origin": "http://localhost:5173",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Authorization",
        },
    )
    assert preflight.status_code == 200
    status = client.get("/v2/status", headers=_auth()).json()
    assert status["ready"] is True
    assert status["active_day"] == str(DAY)
    assert status["event_journal"]["enabled"] is False
    assert status["event_journal"]["degraded"] is False
    assert status["event_journal"] == {
        "enabled": False,
        "degraded": False,
        "oldest_sequence": None,
        "latest_sequence": 0,
    }
    openapi = client.get("/openapi.json", headers=_auth()).json()
    assert "/v2/events" in openapi["paths"]
    assert "/v2/config/actions" in openapi["paths"]
    assert "/v2/config/context" in openapi["paths"]
    assert "/v2/actions/catalog" not in openapi["paths"]
    assert "/v2/config/validate" not in openapi["paths"]
    assert "/v2/config/sections/{section_id}" not in openapi["paths"]
    assert "/v2/workspace/blob" in openapi["paths"]
    assert "put" in openapi["paths"]["/v2/workspace/blob"]
    assert "/v2/reflection/decision" not in openapi["paths"]
    for path, method in (
        ("/v2/status", "get"),
        ("/v2/requests/{request_id}", "get"),
        ("/v2/requests/{request_id}/context", "get"),
        ("/v2/resources/resolve", "get"),
    ):
        response_schema = openapi["paths"][path][method]["responses"]["200"]["content"][
            "application/json"
        ]["schema"]
        assert response_schema.get("$ref") or response_schema.get("properties")
    critical_response_fields = {
        ("/v2/config", "get"): {
            "view",
            "activity",
            "pending_reload",
            "sources",
            "fields",
        },
        ("/v2/config/apply", "post"): {
            "state",
            "generation_id",
            "pending_reload",
            "changed_fields",
        },
        ("/v2/home/content", "get"): {"items", "next_continuation", "content_fragment"},
        ("/v2/home/search", "post"): {
            "result_handle",
            "source",
            "items",
            "coverage",
            "page",
        },
        ("/v2/requests/{request_id}", "get"): {
            "turn_id",
            "question",
            "budget_request",
            "result",
        },
        ("/v2/requests/{request_id}/jobs/{job_id}/output", "get"): {
            "job_id",
            "items",
            "next_cursor",
            "result_locators",
        },
    }
    for (path, method), fields in critical_response_fields.items():
        schema = openapi["paths"][path][method]["responses"]["200"]["content"][
            "application/json"
        ]["schema"]
        if "$ref" in schema:
            schema = openapi["components"]["schemas"][schema["$ref"].rsplit("/", 1)[-1]]
        assert fields <= set(schema.get("properties", {}))
    assert all(
        set(methods) == {"get"}
        for path, methods in openapi["paths"].items()
        if path.startswith("/v2/session/")
    )

    response = client.post(
        "/v2/requests", headers=_auth(),
        json={"kind": "user", "text": "hello", "metadata": {"client_id": "ui"},
              "command_id": "command_ui"},
    )
    assert response.status_code == 202
    assert response.json()["request_id"] == "command_ui"
    assert response.json()["state"] == "queued"
    assert gateway.inputs == [("hello", "endpoint", {"client_id": "ui"})]

    reflection = client.get("/v2/reflection", headers=_auth()).json()
    assert reflection["availability"]["checked_day"] == str(DAY)
    assert reflection["availability"]["home_pending"] is False
    response = client.post(
        "/v2/reflection",
        headers=_auth(),
        json={"kind": "memory", "target_day": "2026-07-18", "command_id": "work_ui"},
    )
    assert response.status_code == 202
    assert response.json()["command_id"] == "work_ui"
    assert gateway.reflection_requests == [
        (
            ReflectionScope.MEMORY,
            CalendarDay.parse("2026-07-18"),
            "endpoint",
        )
    ]

    missing_target = client.post(
        "/v2/reflection",
        headers=_auth(),
        json={"kind": "memory"},
    )
    assert missing_target.status_code == 422
    assert missing_target.json()["error"]["code"] == "turn.target_day_required"


def test_endpoint_hides_unexpected_exception_details(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine, _gateway, _events = _engine(tmp_path)

    def fail_status() -> JsonObject:
        raise OSError("B:\\private\\workspace")

    monkeypatch.setattr(engine.runtime, "status", fail_status)
    client = TestClient(
        create_endpoint_app(engine, engine.settings),
        raise_server_exceptions=False,
    )

    response = client.get("/v2/status", headers=_auth())

    assert response.status_code == 500
    assert response.json() == {
        "error": {
            "code": "endpoint.internal",
            "message": "Endpoint request failed.",
            "details": {"error_type": "OSError"},
        }
    }
    assert "private" not in response.text


@pytest.mark.parametrize(
    ("failure", "code"),
    (
        (AgentServiceStaleError("private details"), "service.stale"),
        (
            AgentServiceUnavailableError(
                module="workspace", kind="workspace.io_failed"
            ),
            "service.unavailable",
        ),
    ),
)
def test_endpoint_workspace_preserves_sdk_service_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    failure: AgentSDKError,
    code: str,
) -> None:
    engine, _gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))

    @asynccontextmanager
    async def unavailable(self: WorkspaceService) -> AsyncGenerator[WorkspaceService]:
        raise failure
        yield self

    monkeypatch.setattr(WorkspaceService, "operation", unavailable)
    for response in (
        client.get("/v2/workspace/manifest", headers=_auth()),
        client.put(
            "/v2/workspace/resource",
            headers=_auth(),
            json={"ref": "workspace:note.txt", "text": "content"},
        ),
    ):
        assert response.status_code == (409 if code == "service.stale" else 503)
        assert response.json()["error"]["code"] == code
        assert "private" not in response.text
    assert not (tmp_path / "workspace" / "note.txt").exists()


def test_endpoint_workspace_overwrite_trash_and_restore(tmp_path: Path) -> None:
    engine, gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))

    manifest = client.get("/v2/workspace/manifest", headers=_auth()).json()
    created = client.put(
        "/v2/workspace/resource",
        headers=_auth(),
        json={
            "ref": "workspace:notes/demo.md",
            "text": "first",
        },
    )
    assert created.status_code == 200
    body = created.json()
    assert (
        client.get("/v2/workspace/manifest", headers=_auth()).json() == body["manifest"]
    )
    assert gateway.observed[-1].name == "workspace.changed"
    replayed = engine.events.replay(
        after=0,
        mode=ObservationLevel.NORMAL,
        limit=20,
    )
    assert replayed.events[-1].name == "workspace.changed"

    read = client.get(
        "/v2/workspace/resource",
        headers=_auth(),
        params={"ref": "workspace:notes/demo.md"},
    ).json()
    assert read["text"] == "first"
    assert "digest" not in read

    stale = client.put(
        "/v2/workspace/resource",
        headers=_auth(),
        json={
            "ref": "workspace:notes/demo.md",
            "text": "stale",
            "overwrite": False,
        },
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "workspace.conflict"

    trashed = client.post(
        "/v2/workspace/trash",
        headers=_auth(),
        json={
            "ref": "workspace:notes/demo.md",
        },
    )
    assert trashed.status_code == 200
    trash = trashed.json()["trash"]
    assert trash["ref"].startswith("trash:workspace/")

    for invalid in ({}, {"ref": "workspace:notes/demo.md", "trash_ref": trash["ref"]}):
        assert (
            client.post(
                "/v2/workspace/restore", headers=_auth(), json=invalid
            ).status_code
            == 422
        )
    restored = client.post(
        "/v2/workspace/restore",
        headers=_auth(),
        json={"ref": "workspace:notes/demo.md"},
    )
    assert restored.status_code == 200
    assert restored.json()["record"]["ref"] == "workspace:notes/demo.md"


def test_endpoint_workspace_directory_edit_move_tags_and_rejects_old_guards(
    tmp_path: Path,
) -> None:
    engine, gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    assert (
        client.post(
            "/v2/workspace/directory", headers=_auth(), json={"ref": "workspace:notes"}
        ).status_code
        == 200
    )
    created = client.put(
        "/v2/workspace/resource",
        headers=_auth(),
        json={"ref": "workspace:notes/a.md", "text": "old"},
    )
    assert created.status_code == 200
    tagged = client.put(
        "/v2/workspace/tags",
        headers=_auth(),
        json={"ref": "workspace:notes/a.md", "tags": ["pinned", "important"]},
    )
    assert tagged.status_code == 404
    edited = client.post(
        "/v2/workspace/edit",
        headers=_auth(),
        json={
            "ref": "workspace:notes/a.md",
            "edits": [{"old_text": "old", "new_text": "new"}],
        },
    )
    assert edited.status_code == 200
    moved = client.post(
        "/v2/workspace/move",
        headers=_auth(),
        json={"source_ref": "workspace:notes", "target_ref": "workspace:renamed"},
    )
    assert moved.status_code == 200
    assert any(
        item["ref"] == "workspace:renamed/a.md"
        for item in moved.json()["manifest"]["resources"]
    )
    assert (
        client.get(
            "/v2/workspace/resource",
            headers=_auth(),
            params={"ref": "workspace:renamed/a.md"},
        ).json()["text"]
        == "new"
    )
    assert (
        client.put(
            "/v2/workspace/resource",
            headers=_auth(),
            json={
                "ref": "workspace:renamed/a.md",
                "text": "unsafe",
                "overwrite": True,
                "expected_digest": "old",
            },
        ).status_code
        == 422
    )


def test_endpoint_workspace_insert_shares_owner_and_rejects_invalid_positions(
    tmp_path: Path,
) -> None:
    engine, _gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    created = client.put(
        "/v2/workspace/resource", headers=_auth(),
        json={"ref": "workspace:a.md", "text": "A\nB\n"},
    )
    assert created.status_code == 200
    assert client.post("/v2/workspace/insert", headers=_auth()).status_code == 404
    body = {
        "ref": "workspace:a.md",
        "edits": [{"old_text": "A", "new_text": "X", "position": "after"}],
    }
    result = client.post("/v2/workspace/edit", headers=_auth(), json=body)
    assert result.status_code == 200
    assert result.json()["record"]["ref"] == body["ref"]
    assert any(
        item["ref"] == body["ref"]
        for item in result.json()["manifest"]["resources"]
    )
    for position in (True, "1", -1):
        invalid = client.post(
            "/v2/workspace/edit",
            headers=_auth(),
            json={
                **body,
                "edits": [{"old_text": "A", "new_text": "X", "position": position}],
            },
        )
        assert invalid.status_code == 422
    rejected = client.post(
        "/v2/workspace/edit",
        headers=_auth(),
        json={**body, "edits": [{"old_text": "missing", "new_text": "X"}]},
    )
    assert rejected.status_code == 409 and "anchor not found" in rejected.text
    current = client.get(
        "/v2/workspace/resource", headers=_auth(), params={"ref": body["ref"]}
    )
    assert current.json()["text"] == "A\nX\nB\n"


def test_endpoint_workspace_blob_round_trip(tmp_path: Path) -> None:
    engine, _gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    data = b"\x00\x01\x02tiny-soul"

    written = client.put(
        "/v2/workspace/blob",
        headers={**_auth(), "Content-Type": "application/octet-stream"},
        params={
            "ref": "workspace:assets/data.bin",
        },
        content=data,
    )

    assert written.status_code == 200
    record = written.json()["record"]
    assert record["kind"] == "binary"
    response = client.get(
        "/v2/workspace/blob",
        headers=_auth(),
        params={"ref": record["ref"]},
    )
    assert response.status_code == 200
    assert response.content == data
    assert response.headers["x-tinysoul-size"] == str(len(data))
    assert response.headers["x-tinysoul-ref"] == record["ref"]


def test_workspace_observation_failure_does_not_change_mutation_result(
    tmp_path: Path,
) -> None:
    engine, gateway, events = _engine(tmp_path, event_max_bytes=1)
    client = TestClient(create_endpoint_app(engine, engine.settings))

    response = client.put(
        "/v2/workspace/resource",
        headers=_auth(),
        json={
            "ref": "workspace:committed.md",
            "text": "committed",
        },
    )

    assert response.status_code == 200
    assert (
        client.get("/v2/workspace/manifest", headers=_auth()).json()
        == response.json()["manifest"]
    )
    assert gateway.observed[-1].name == "workspace.changed"
    assert events.latest_sequence == 0


def test_endpoint_event_replay_filter_and_websocket_auth(tmp_path: Path) -> None:
    engine, _gateway, events = _engine(tmp_path, websocket_heartbeat_seconds=0.05)
    after = events.latest_sequence
    events.write(
        ObservationEvent(
            name="turn.started",
            level=ObservationLevel.NORMAL,
            source="test",
        )
    )
    events.write(
        ObservationEvent(
            name="llm.model.request",
            level=ObservationLevel.MODEL,
            source="test",
            payload={"messages": [{"role": "user", "content": "complete"}]},
        )
    )
    client = TestClient(create_endpoint_app(engine, engine.settings))

    normal = client.get(
        "/v2/events",
        headers=_auth(),
        params={"after": after, "mode": "normal"},
    ).json()
    assert [event["name"] for event in normal["events"]] == ["turn.started"]

    with client.websocket_connect("/v2/events/ws") as websocket:
        websocket.send_json({"token": TOKEN, "after": after, "mode": "model"})
        authenticated = websocket.receive_json()
        assert authenticated["type"] == "authenticated"
        assert authenticated["instance_id"] == engine.settings.instance_id
        page = websocket.receive_json()
        assert page["type"] == "events"
        assert [event["name"] for event in page["events"]] == [
            "turn.started",
            "llm.model.request",
        ]


@pytest.mark.parametrize(
    "cursor", ({"instance_id": "previous", "after": 100}, {"after": 100})
)
def test_v2_replay_resets_old_instance_or_future_cursor(
    tmp_path: Path, cursor: dict[str, str | int]
) -> None:
    engine, _, events = _engine(tmp_path, websocket_heartbeat_seconds=0.05)
    events.write(
        ObservationEvent(
            name="turn.started", source="test", level=ObservationLevel.NORMAL
        )
    )
    client = TestClient(create_endpoint_app(engine, engine.settings))
    page = client.get("/v2/events", headers=_auth(), params=cursor).json()
    assert page["gap"] and page["instance_id"] == engine.settings.instance_id
    assert page["events"][-1]["name"] == "turn.started"
    with client.websocket_connect("/v2/events/ws") as websocket:
        websocket.send_json({"token": TOKEN, **cursor})
        assert websocket.receive_json()["protocol_version"] == 2
        replay = websocket.receive_json()
        assert replay["gap"] and replay["events"] == page["events"]
        heartbeat = websocket.receive_json()
        assert heartbeat["type"] == "heartbeat"
        assert heartbeat["next_sequence"] == page["next_sequence"]


async def test_endpoint_asgi_server_uses_prebound_random_port(tmp_path: Path) -> None:
    engine, _gateway, _events = _engine(tmp_path)
    server = EndpointASGIServer(
        engine=engine,
        settings=replace(engine.settings, port=0),
    )
    await server.start()
    try:
        async with httpx.AsyncClient(trust_env=False) as client:
            response = await client.get(
                f"http://{engine.settings.host}:{server.port}/v2/health",
                timeout=5.0,
            )
        assert response.status_code == 200
        assert response.json() == {"ok": True}
    finally:
        await server.stop()


async def test_endpoint_asgi_server_accepts_explicit_non_loopback_bind(
    tmp_path: Path,
) -> None:
    engine, _gateway, _events = _engine(tmp_path)
    settings = replace(engine.settings, host="0.0.0.0", port=0)
    server = EndpointASGIServer(engine=engine, settings=settings)
    await server.start()
    try:
        async with httpx.AsyncClient(trust_env=False) as client:
            response = await client.get(
                f"http://127.0.0.1:{server.port}/v2/health",
                timeout=5.0,
            )
        assert response.status_code == 200
    finally:
        await server.stop()


def test_execution_output_encoding_uses_existing_config_routes(tmp_path: Path) -> None:
    from tinysoul.plugins.execution.config import parse_execution_settings

    (tmp_path / "tinysoul.toml").write_text(
        '[execution.interpreters.python]\noutput_encoding = "utf-8"\n', encoding="utf-8"
    )

    def validate(candidate: ConfigEnvironment) -> None:
        parse_execution_settings(candidate.section_tree("execution"))

    controller = ConfigController(root=tmp_path,
        environment=ConfigEnvironment.from_project_root(tmp_path, env={}), validator=validate)
    engine, _, _ = _engine(tmp_path, config=controller)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    path = "execution.interpreters.python.output_encoding"
    status = client.get("/v2/config", headers=_auth()).json()
    assert status["fields"][path]["writable"]
    catalog = client.get("/v2/config/catalog", headers=_auth()).json()
    assert any(field["path"] == path for field in catalog["fields"])
    operation = {"source_id": "project:tinysoul.toml", "path": path, "op": "set", "value": "gbk"}
    response = client.patch("/v2/config", headers=_auth(), json={"operations": [operation]})
    assert response.status_code == 200 and response.json()["state"] == "saved"
    invalid = client.patch("/v2/config", headers=_auth(), json={"operations": [{**operation, "value": "hex_codec"}]})
    assert invalid.status_code == 422
    assert invalid.json()["error"]["code"] == "config.invalid"
    saved = parse_execution_settings(ConfigEnvironment.from_project_root(tmp_path, env={}).section_tree("execution"))
    assert saved.interpreters[0].output_encoding == "gbk"


def test_config_routes_read_and_patch_project_source(tmp_path: Path) -> None:
    config_dir = tmp_path / "configs"
    config_dir.mkdir()
    (tmp_path / "tinysoul.toml").write_text(
        '[config]\ninclude = ["configs/action.toml"]\n',
        encoding="utf-8",
    )
    target = config_dir / "action.toml"
    target.write_text(
        "[capabilities.expand]\ntimeout_seconds = 10.0\n",
        encoding="utf-8",
    )
    controller = ConfigController(
        root=tmp_path,
        environment=ConfigEnvironment.from_project_root(tmp_path, env={}),
    )
    engine, _gateway, _events = _engine(tmp_path, config=controller)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    body = {
        "operations": [
            {
                "source_id": "project:configs/action.toml",
                "path": "capabilities.expand.timeout_seconds",
                "op": "set",
                "value": 30.0,
            }
        ]
    }

    status = client.get("/v2/config", headers=_auth())
    assert status.status_code == 200
    ConfigResponse.model_validate(status.json())
    assert (
        status.json()["fields"]["capabilities.expand.timeout_seconds"]["writable"]
        is True
    )

    catalog = client.get("/v2/config/catalog", headers=_auth())
    assert catalog.status_code == 200
    ConfigCatalogResponse.model_validate(catalog.json())
    assert any(
        field["path"] == "capabilities.expand.timeout_seconds"
        for field in catalog.json()["fields"]
    )

    invalid_requests = (
        {
            "operations": [
                {
                    "source_id": "project:configs/action.toml",
                    "path": "capabilities.expand.timeout_seconds",
                    "op": "set",
                }
            ]
        },
        {
            "operations": [
                {
                    "source_id": "project:configs/action.toml",
                    "path": "capabilities.expand.timeout_seconds",
                    "op": "set",
                    "value": None,
                }
            ]
        },
        {
            "operations": [
                {
                    "source_id": "project:configs/action.toml",
                    "path": "capabilities.expand.timeout_seconds",
                    "op": "delete",
                    "value": 1,
                }
            ]
        },
        {
            "operations": [
                {
                    "source_id": "project:configs/action.toml",
                    "path": "capabilities.expand.timeout_seconds",
                    "op": "other",
                }
            ]
        },
    )
    for invalid in invalid_requests:
        response = client.patch("/v2/config", headers=_auth(), json=invalid)
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "request.invalid"

    assert client.get("/v2/config/validate", headers=_auth()).status_code == 404
    assert (
        client.get(
            "/v2/config/sections/action",
            headers=_auth(),
        ).status_code
        == 404
    )

    patched = client.patch("/v2/config", headers=_auth(), json=body)
    assert patched.status_code == 200
    ConfigMutationResponse.model_validate(patched.json())
    assert patched.json()["state"] == "saved"
    assert "timeout_seconds = 30.0" in target.read_text(encoding="utf-8")


def test_network_status_projects_root_and_consumer_routes(tmp_path: Path) -> None:
    (tmp_path / "tinysoul.toml").write_text(
        """
[infra.network]
mode = "override"
http_proxy = "http://127.0.0.1:7897"
https_proxy = "http://user:secret@127.0.0.1:7897"

[llm.providers.demo]
enabled = true
api_key_envs = ["DEMO_API_KEY"]

[llm.providers.demo.network]
mode = "direct"

[llm.providers.demo.endpoints.openai-chat]
base_url = "https://example.invalid/v1"

[llm.providers.demo.endpoints.anthropic-messages]
base_url = "https://example.invalid/anthropic"
[llm.providers.demo.endpoints.anthropic-messages.network]
mode = "override"
https_proxy = "http://endpoint:8000"

[[infra.model_services.providers]]
id = "embedding"
adapter = "openai_embedding"
base_url = "https://example.invalid/v1"
api_key_env = "EMBEDDING_API_KEY"

[capabilities.expand.network]
mode = "override"
https_proxy = "http://mcp:8000"
[capabilities.expand.servers.example]
enabled = false

[capabilities.subagent.network]
mode = "direct"
[capabilities.subagent.agents.example]
enabled = false

[capabilities.web.network]
mode = "override"
https_proxy = "http://web:8000"

[execution.network]
mode = "direct"
[execution.interpreters.cmd.network]
mode = "override"
https_proxy = "http://terminal:8000"
""",
        encoding="utf-8",
    )
    engine, _gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))

    response = client.get("/v2/config/network", headers=_auth())

    assert response.status_code == 200
    NetworkStatusResponse.model_validate(response.json())
    body = response.json()
    assert body["root"]["mode"] == "override"
    assert body["root"]["effective"]["https_proxy"] == {
        "scheme": "http",
        "host": "127.0.0.1",
        "port": 7897,
    }
    consumer = next(
        item
        for item in body["consumers"]
        if item["path"] == "llm.providers.demo.network"
    )
    assert consumer["mode"] == "direct"
    assert consumer["effective"]["http_proxy"] is None
    assert body["root"]["parent_path"] is None
    assert "secret" not in response.text and "user:" not in response.text
    routes = {item["path"]: item for item in body["consumers"]}
    for path, parent, host in (
        (
            "llm.providers.demo.endpoints.openai-chat.network",
            "llm.providers.demo.network",
            None,
        ),
        (
            "llm.providers.demo.endpoints.anthropic-messages.network",
            "llm.providers.demo.network",
            "endpoint",
        ),
        (
            "infra.model_services.providers.embedding.network",
            "infra.network",
            "127.0.0.1",
        ),
        (
            "capabilities.expand.servers.example.network",
            "capabilities.expand.network",
            "mcp",
        ),
        (
            "capabilities.subagent.agents.example.network",
            "capabilities.subagent.network",
            None,
        ),
        ("capabilities.web.kimi.network", "capabilities.web.network", "web"),
        ("execution.interpreters.python.network", "execution.network", None),
        ("execution.interpreters.cmd.network", "execution.network", "terminal"),
    ):
        route = routes[path]
        assert route["parent_path"] == parent
        proxy = route["effective"]["https_proxy"]
        assert (proxy["host"] if proxy else None) == host
    assert (
        routes["infra.model_services.providers.embedding.network"]["source"]
        == "project:tinysoul.toml"
    )


def test_network_status_uses_saved_settings_and_environment(tmp_path: Path) -> None:
    config_file = tmp_path / "tinysoul.toml"
    config_file.write_text('[infra.network]\nmode = "inherit"\n', encoding="utf-8")
    (tmp_path / ".env").write_text(
        "https_proxy=http://project:8000\nhttp_proxy=http://project:8000\n",
        encoding="utf-8",
    )
    controller = ConfigController(
        root=tmp_path,
        environment=ConfigEnvironment.from_project_root(
            tmp_path, env={"HTTPS_PROXY": "http://process:9000"}
        ),
    )
    engine, _gateway, _events = _engine(tmp_path, config=controller)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    response = client.get("/v2/config/network", headers=_auth())
    assert response.status_code == 200
    effective = response.json()["root"]["effective"]
    assert effective["http_proxy"]["host"] == "project"
    assert effective["https_proxy"]["host"] == "process"

    config_file.write_text('[infra.network]\nmode = "direct"\n', encoding="utf-8")
    response = client.get("/v2/config/network", headers=_auth())
    assert response.json()["root"]["effective"]["https_proxy"] is None
    assert controller.environment.section_tree("infra")["network"] == {
        "mode": "inherit"
    }


def test_network_status_uses_configuration_failure_contract(tmp_path: Path) -> None:
    (tmp_path / "tinysoul.toml").write_text(
        '[execution.network]\nmode = "unknown"\n', encoding="utf-8"
    )
    engine, _gateway, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    response = client.get("/v2/config/network", headers=_auth())
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "config.invalid"
    assert response.json()["error"]["details"]["key"] == "execution.network.mode"


@pytest.mark.parametrize("operation", ("apply", "reload"))
def test_nonconfiguration_activation_failure_keeps_500_and_saved_file(
    tmp_path: Path,
    operation: str,
) -> None:
    config_dir = tmp_path / "configs"
    config_dir.mkdir()
    (tmp_path / "tinysoul.toml").write_text(
        '[config]\ninclude = ["configs/action.toml"]\n',
        encoding="utf-8",
    )
    target = config_dir / "action.toml"
    original = "[capabilities.expand]\ntimeout_seconds = 10.0\n"
    target.write_text(original, encoding="utf-8")

    def fail_activation(_candidate: ConfigEnvironment):
        raise RuntimeException(
            reason="runtime.startup_failed",
            message="candidate failed",
        )

    controller = ConfigController(
        root=tmp_path,
        environment=ConfigEnvironment.from_project_root(tmp_path, env={}),
        activator=fail_activation,
    )
    engine, _gateway, _events = _engine(tmp_path, config=controller)
    client = TestClient(create_endpoint_app(engine, engine.settings))

    response = client.patch(
        "/v2/config",
        headers=_auth(),
        json={
            "operations": [
                {
                    "source_id": "project:configs/action.toml",
                    "path": "capabilities.expand.timeout_seconds",
                    "op": "set",
                    "value": 30.0,
                }
            ]
        },
    )

    assert response.status_code == 200
    assert response.json()["state"] == "saved"
    assert target.read_text(encoding="utf-8") != original
    saved = target.read_bytes()
    reload_response = client.post(
        f"/v2/config/{operation}",
        headers=_auth(),
        json=(
            {"operations": [{
                "source_id": "project:configs/action.toml",
                "path": "capabilities.expand.timeout_seconds",
                "op": "set",
                "value": 40.0,
            }]}
            if operation == "apply" else None
        ),
    )
    assert reload_response.status_code == 500
    assert reload_response.json()["error"]["code"] == "config.activation_failed"
    assert target.read_bytes() == saved


def test_expand_local_failure_http_code_keeps_one_owner_prefix(tmp_path: Path) -> None:
    from tinysoul.plugins.capabilities.expand.failures import ExpandFailure, ExpandRequestError

    engine, _gateway, _events = _engine(tmp_path)
    app = create_endpoint_app(engine, engine.settings)

    @app.get("/test-expand-failure")
    async def reject() -> None:
        raise ExpandRequestError(ExpandFailure.ARGUMENTS, "Invalid tool arguments")

    with TestClient(app) as client:
        response = client.get("/test-expand-failure", headers=_auth())
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "expand.invalid_arguments"


def test_anthropic_model_capability_lookup_uses_saved_binding_without_exposing_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from types import SimpleNamespace

    from tinysoul.gateway.endpoint.engine import configuration as configuration_module
    from tinysoul.infra.network import ResolvedNetwork
    from tinysoul.llm.adapter.anthropic import models as model_module

    captured: dict[str, object] = {}

    class FakeProvider:
        id = "anthropic"

        def endpoint(self, _mode: object) -> object:
            return SimpleNamespace(base_url="https://anthropic.example/v1")

        def resolve_api_key(self, _environment: object) -> str:
            return "secret-test-key"

        def resolved_headers(
            self, _mode: object, _environment: object
        ) -> dict[str, str]:
            return {"X-Route": "test-route"}

        def resolved_network(
            self, _mode: object, parent: ResolvedNetwork
        ) -> ResolvedNetwork:
            captured["network"] = parent
            return parent

    class FakeClient:
        def __init__(self, **kwargs: object) -> None:
            captured.update(kwargs)
            self.models = self

        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *_args: object) -> None:
            transport = captured["http_client"]
            assert isinstance(transport, httpx2.AsyncClient)
            await transport.aclose()

        async def retrieve(self, model_id: str) -> object:
            captured["model_id"] = model_id
            return SimpleNamespace(
                id=model_id,
                display_name="Claude Example",
                lifecycle="active",
                max_input_tokens=200_000,
                max_tokens=32_000,
                capabilities=SimpleNamespace(
                    thinking=SimpleNamespace(
                        supported=True,
                        types=SimpleNamespace(
                            adaptive=SimpleNamespace(supported=True),
                            enabled=SimpleNamespace(supported=True),
                            between_tools=SimpleNamespace(supported=False),
                            disabled=SimpleNamespace(supported=True),
                        ),
                    ),
                    effort=SimpleNamespace(
                        supported=True,
                        low=SimpleNamespace(supported=True),
                        medium=SimpleNamespace(supported=True),
                        high=SimpleNamespace(supported=True),
                        xhigh=None,
                        max=None,
                    ),
                ),
            )

    class FakeParser:
        def parse(self, _tree: object) -> object:
            return SimpleNamespace(provider=lambda _provider_id: FakeProvider())

    monkeypatch.setattr(configuration_module, "LLMConfigParser", FakeParser)
    monkeypatch.setattr(model_module, "AsyncAnthropic", FakeClient)

    (tmp_path / "tinysoul.toml").write_text(
        '[infra.network]\nmode = "direct"\n', encoding="utf-8"
    )
    engine, _, _events = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    response = client.post(
        "/v2/config/models/anthropic-capabilities",
        headers=_auth(),
        json={"provider_id": "anthropic", "model_id": "claude-sonnet-latest"},
    )

    assert response.status_code == 200
    ModelCapabilityLookupResponse.model_validate(response.json())
    assert response.json() == {
        "provider_id": "anthropic",
        "model_id": "claude-sonnet-latest",
        "display_name": "Claude Example",
        "lifecycle": "active",
        "max_input_tokens": 200_000,
        "max_tokens": 32_000,
        "thinking": {
            "supported": True,
            "choices": ["adaptive", "enabled", "disabled"],
        },
        "reasoning_effort": {
            "supported": True,
            "choices": ["low", "medium", "high"],
        },
    }
    assert captured.pop("network") == ResolvedNetwork()
    transport = captured.pop("http_client")
    assert isinstance(transport, httpx2.AsyncClient)
    assert transport.is_closed
    assert captured == {
        "api_key": "secret-test-key",
        "base_url": "https://anthropic.example/v1",
        "default_headers": {"X-Route": "test-route"},
        "max_retries": 0,
        "timeout": 30,
        "model_id": "claude-sonnet-latest",
    }
    assert "secret-test-key" not in response.text


def test_preset_http_changes_preserve_default_reset_and_recapture(
    tmp_path: Path,
) -> None:
    (tmp_path / "tinysoul.toml").write_text(
        '[llm.tasks.main]\nmodels = ["model-a"]\n', encoding="utf-8"
    )
    engine, _, _ = _engine(tmp_path)
    client = TestClient(create_endpoint_app(engine, engine.settings))
    created = client.post(
        "/v2/config/presets",
        headers=_auth(),
        json={"name": "Current", "include_budgets": False},
    )
    assert created.status_code == 200
    record = created.json()
    assert record["matches_current"] is True and record["changes"] == []
    assert record["definition"]["values"]["loop.cycle.phase1_task_profile"] is None
    changed = client.patch(
        "/v2/config",
        headers=_auth(),
        json={
            "operations": [
                {
                    "op": "set",
                    "source_id": "project:tinysoul.toml",
                    "path": "llm.tasks.main.temperature",
                    "value": 0.8,
                }
            ]
        },
    )
    assert changed.status_code == 200
    path = f"/v2/config/presets/{record['id']}"
    detail = client.get(path, headers=_auth()).json()
    assert detail["matches_current"] is False
    assert detail["changes"] == [
        {
            "path": ["llm", "tasks", "main", "temperature"],
            "before": 0.8,
            "after": None,
        }
    ]
    updated = client.put(
        path, headers=_auth(), json={"capture": {"include_budgets": False}}
    )
    assert updated.status_code == 200
    assert updated.json()["changes"] == []
    assert (
        updated.json()["definition"]["values"]["llm.tasks"]["main"]["temperature"]
        == 0.8
    )


def _engine(
    tmp_path: Path,
    *,
    event_max_bytes: int = 1024 * 1024,
    websocket_heartbeat_seconds: float = 15.0,
    config: ConfigController | None = None,
) -> tuple[EndpointEngine, _EndpointCommands, EndpointEventBuffer]:
    session = SessionEngine(SessionSettings(root=tmp_path / "session"))
    events = EndpointEventBuffer(capacity=32, max_bytes=event_max_bytes)
    gateway = _EndpointCommands()
    observations = ObservationRouter(
        routes=(
            ObservationRoute(sink=events, mode=ObservationLevel.MODEL),
            ObservationRoute(sink=gateway, mode=ObservationLevel.MODEL),
        ),
    )
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace"),
        observations=observations,
    ).build()
    memory = MemoryEngine(
        settings=MemorySettings(root=tmp_path / "memory"),
        active_session_root=session.root,
    )
    daily = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive",
        session=session,
        workspace=workspace,
        memory=memory,
    )
    daily.ensure_active_day(
        DAY,
        now=datetime(2026, 7, 19, 9, 0, tzinfo=ZoneInfo("Asia/Shanghai")),
    )
    if config is None and not (tmp_path / "tinysoul.toml").exists():
        (tmp_path / "tinysoul.toml").write_text("", encoding="utf-8")
    settings = EndpointSettings(
        token=TOKEN,
        websocket_heartbeat_seconds=websocket_heartbeat_seconds,
    )
    engine = EndpointEngine(
        presentation=PresentationService(tmp_path),
        settings=settings,
        events=events,
        commands=gateway,
        available=lambda: True,
        services=_EndpointServices(WorkspaceService(workspace)),
        config=config
        or ConfigController(
            root=tmp_path,
            environment=ConfigEnvironment.from_project_root(tmp_path, env={}),
        ),
    )
    return engine, gateway, events


class _EndpointServices:
    def __init__(self, workspace: WorkspaceService) -> None:
        self.registry = ServiceRegistry((Service(WorkspaceService, workspace),))

    def request_directory(self) -> JsonObject:
        return {"items": [], "completed_limit": 0}

    def reasoning_effort_overrides(self) -> JsonObject:
        return {"generation_id": "test", "supported": False, "choices": {}, "overrides": {}}

    async def update_reasoning_effort_overrides(
        self, updates: Sequence[EffortUpdate], *, generation_id: str
    ) -> JsonObject:
        raise AgentEffortControlUnavailableError("Test service has no effort control")

    async def clear_reasoning_effort_overrides(
        self, *, generation_id: str, profile: str | None = None
    ) -> JsonObject:
        raise AgentEffortControlUnavailableError("Test service has no effort control")

    async def workspace_manifest(self, day: CalendarDay | None = None) -> JsonObject:
        async with self.registry.get(WorkspaceService).operation() as service:
            return (await service.load_manifest()).active_json()

    async def job_detail(self, request_id: str, job_id: str) -> JsonObject:
        raise AgentSDKError("Test service has no Jobs")

    async def job_output(
        self, request_id: str, job_id: str, *, cursor: JsonObject | None = None, max_chars: int = 16384
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Jobs")

    async def subagent_status(self) -> JsonObject:
        return {"targets": [], "connections": []}

    async def expand_servers(self, page: PageOptions = PageOptions()) -> JsonObject:
        return {"items": []}

    async def expand_tools(
        self,
        server_id: str,
        *,
        tool_name: str | None = None,
        page: PageOptions = PageOptions(),
    ) -> JsonObject:
        raise AgentSDKError("Test service has no MCP")

    async def expand_refresh(self, server_id: str) -> JsonObject:
        raise AgentSDKError("Test service has no MCP")

    async def resolve_resource(
        self,
        ref: str,
        *,
        origin_ref: str | None = None,
        day: CalendarDay | None = None,
        turn_id: str | None = None,
        view: str = "effective",
    ) -> JsonObject:
        raise AgentSDKError("Test service has no resource resolver")

    async def days(
        self, *, before: CalendarDay | None = None, limit: int = 30
    ) -> JsonObject:
        return {"items": [{"day": str(DAY), "active": True}]}

    async def turn_interactions(
        self, request_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Turn")

    async def session_context_overview(self) -> JsonObject:
        return {
            "available": False,
            "state": "empty",
            "generation_id": "test",
            "scenario": "user",
            "day": str(DAY),
        }

    async def session_context_segment(
        self, segment_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentServiceUnavailableError(
            module="context", kind="context.unavailable"
        )

    async def session_context_background(
        self, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentServiceUnavailableError(
            module="context", kind="context.unavailable"
        )

    async def context_overview(self, request_id: str) -> JsonObject:
        raise AgentSDKError("Test service has no Context")

    async def context_segment(
        self, request_id: str, segment_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Context")

    async def context_background(
        self, request_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Context")

    async def context_inspect(
        self,
        request_id: str,
        ref: str,
        *,
        query: str | None = None,
        continuation: str | None = None,
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Context")

    async def session_turns(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject:
        return {"items": []}

    async def session_interactions(
        self, turn_id: str, day: CalendarDay, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Session")

    async def session_background(
        self, turn_id: str, day: CalendarDay, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Session")

    async def session_inspect(
        self,
        day: CalendarDay | None = None,
        *,
        ref: str | None = None,
        query: str | None = None,
        continuation: str | None = None,
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Session")

    async def memory_active(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject:
        raise AgentSDKError("Test service has no Memory")

    async def workspace_text(
        self,
        ref: str,
        day: CalendarDay | None = None,
        *,
        page: PageOptions = PageOptions(),
        full: bool = False,
    ) -> JsonObject:
        async with self.registry.get(WorkspaceService).operation() as service:
            return await service.browse_text(ref, page=page, full=full)

    async def workspace_trash(
        self, day: CalendarDay | None = None, page: PageOptions = PageOptions()
    ) -> JsonObject:
        async with self.registry.get(WorkspaceService).operation() as service:
            items = await service.trash_items()
            return page.render(
                tuple({"ref": item.ref, **item.to_json()} for item in items),
                owner="workspace",
                ref=f"trash:{DAY}",
                base={"day": str(DAY)},
            )

    @asynccontextmanager
    async def workspace_blob(self, ref: str, day: CalendarDay | None = None):
        async with self.registry.get(WorkspaceService).operation() as service:
            blob = await service.open_blob(ref)
            try:
                yield blob
            finally:
                blob.stream.close()

    def request_snapshot(self, request_id: str) -> TurnSnapshot | None:
        return None

    def turn_jobs(self, request_id: str) -> tuple[JobSnapshot, ...] | None:
        return None

    async def stop_job(self, request_id: str, job_id: str) -> JobSnapshot:
        raise AgentSDKError("Test service has no Jobs")

    def runtime_status(self, *, credentials: bool = False) -> JsonObject:
        return {
            "generation_id": "test",
            "activity": "idle",
            "active_request_id": None,
            "activation": "active",
            "active_day": str(DAY),
        }

    async def action_catalog(self, *, scenario: str = "user") -> JsonObject:
        return {"domains": [], "actions": []}

    async def context_layout(self, *, scenario: str = "user") -> JsonObject:
        raise AgentSDKError("Test service has no Context assembly")

    async def reflection_status(
        self, *, before: CalendarDay | None = None
    ) -> JsonObject:
        return ReflectionAvailability(checked_day=DAY).to_json()


@dataclass
class _EndpointCommands:
    async def submit_turn(
        self, request: UserTurnRequest | ReflectionRequest
    ) -> TurnHandle:
        if isinstance(request, ReflectionRequest):
            self.reflection_requests.append(
                (request.scope, request.target_day, request.source)
            )
        else:
            self.inputs.append((request.text, request.source, request.metadata))
        return TurnHandle(request)

    async def append_input(
        self,
        request_id: str,
        text: str,
        *,
        input_id: str = "",
        attachments: tuple[str, ...] = (),
        attachment_day: CalendarDay | None = None,
    ) -> InboxReceipt:
        raise AgentSDKError("No active Turn")

    async def reply(
        self,
        request_id: str,
        question_id: str,
        answer: QuestionAnswer,
        *,
        attachment_day: CalendarDay | None = None,
    ) -> InboxReceipt:
        raise AgentSDKError("No active Turn")

    async def grant_cycles(
        self, request_id: str, budget_request_id: str, count: int
    ) -> bool:
        raise AgentSDKError("No active Turn")

    async def cancel_request(self, request_id: str) -> bool:
        return False

    inputs: list[tuple[str, str, JsonObject]] = field(default_factory=list)
    observed: list[ObservationEvent] = field(default_factory=list)
    reflection_requests: list[tuple[ReflectionScope, CalendarDay | None, str]] = field(
        default_factory=list
    )

    def write(self, event: ObservationEvent) -> None:
        self.observed.append(event)


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {TOKEN}"}
