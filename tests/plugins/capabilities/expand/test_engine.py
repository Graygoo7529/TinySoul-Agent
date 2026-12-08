import asyncio
import sys
from pathlib import Path

import pytest

from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.infra.config import ConfigError
from tinysoul.infra.network import NetworkMode, NetworkPolicy
from tinysoul.infra.process import ManagedProcessRequest, StdioProcess
from tinysoul.plugins.capabilities.expand.config import (
    ExpandSettings,
    MCPServerSettings,
    MCPTransport,
)
from tinysoul.plugins.capabilities.expand.engine import ExpandEngine
from tinysoul.plugins.capabilities.expand.failures import (
    ExpandFailure,
    ExpandRequestError,
)
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceSettings
from tinysoul.plugins.capabilities.expand.runtime_bridge import RuntimeExpandBridge
from tinysoul.runtime import RUNTIME_AGENT_END, RUNTIME_STARTUP_FAILED


def test_expand_runtime_bridge_preserves_boundary_and_local_failure_contracts() -> None:
    bridge = RuntimeExpandBridge()
    error = ConfigError("private", key="k" * 300, expected="e" * 300, value="secret")
    configuration = bridge.from_config_error(error)
    assert configuration.reason == RUNTIME_STARTUP_FAILED
    assert configuration.payload == {
        "module": "expand", "kind": "expand.configuration_failed",
        "key": "k" * 256, "expected": "e" * 256,
    }
    closed = bridge.close_failed(RuntimeError("private process details"))
    assert closed.reason == RUNTIME_AGENT_END
    assert closed.payload == {
        "module": "expand", "kind": "expand.execution_close_failed",
        "error_type": "RuntimeError",
    }
    assert ExpandFailure.ARGUMENTS.value == "invalid_arguments"


@pytest.mark.integration
async def test_real_sdk_stdio_discovery_validation_and_resource_output(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    processes: list[StdioProcess] = []
    start = StdioProcess.start
    monkeypatch.setenv("ALL_PROXY", "http://host:8000")

    async def capture_start(
        request: ManagedProcessRequest,
        *,
        max_message_bytes: int = 8_000_000,
    ) -> StdioProcess:
        assert request.inherit_env is False
        assert request.env is not None
        names = {name.lower() for name in request.env}
        assert (
            "path" in names and not {"http_proxy", "https_proxy", "all_proxy"} & names
        )
        process = await start(request, max_message_bytes=max_message_bytes)
        processes.append(process)
        return process

    monkeypatch.setattr(StdioProcess, "start", capture_start)
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace")
    ).build()
    engine = ExpandEngine(
        ExpandSettings(
            page_size=1,
            network=NetworkPolicy(
                NetworkMode.OVERRIDE, http_proxy="http://parent:8000"
            ),
            servers=(
                MCPServerSettings(
                    "local",
                    enabled=True,
                    command=sys.executable,
                    network=NetworkPolicy(NetworkMode.DIRECT),
                    args=(str(Path(__file__).with_name("fixture_server.py")),),
                ),
            ),
        ),
        root=tmp_path,
        workspace=workspace,
        environment={},
    )
    try:
        overview = engine.servers_view()
        servers = overview["items"]
        assert isinstance(servers, list) and isinstance(servers[0], dict)
        assert (
            not servers[0]["connected"]
            and not servers[0]["discovered"]
            and not processes
        )
        assert engine.tools_view("local")["items"] == [] and not processes
        directory = await engine.discover()
        assert directory.servers[0]["status"] == "available"
        assert {item.name for item in directory.tools} == {"add", "long_text"}
        assert all(not item.problem for item in directory.tools)
        assert len(processes) == 1
        assert engine.tools_view("local", tool_name="add")["items"]
        refreshed = await engine.refresh("local")
        assert refreshed["status"] == "available" and len(processes) == 1
        result = await engine.call(
            "local", "add", {"a": 2, "b": 3}, operations=JoinedOperations()
        )
        assert result["structured"] == {"value": 5}
        with pytest.raises(ExpandRequestError) as raised:
            await engine.call(
                "local", "add", {"a": "wrong", "b": 3}, operations=JoinedOperations()
            )
        assert raised.value.reason is ExpandFailure.ARGUMENTS
        output = await engine.call(
            "local", "long_text", {}, operations=JoinedOperations()
        )
        assert "workspace:mcp/" in str(output)
        assert workspace.snapshot().resources
        from tinysoul.kernel.retrieval.bookmarks import ReadBookmarks

        book = ReadBookmarks()
        page = await engine.inspect(book.open("expand.inspect", {"ref": "mcp:local"}))
        cursor = page.next_continuation
        assert cursor
        assert not processes[0].stdin.is_closing()
        await engine.release_day()
        assert processes[0].stdin.is_closing()
        with pytest.raises(ExpandRequestError) as stale:
            await engine.inspect(book.open("expand.inspect", {"continuation": cursor}))
        assert stale.value.reason is ExpandFailure.INVALID_REQUEST
        rebuilt = await engine.discover()
        assert rebuilt.servers[0]["status"] == "available"
        assert {item.name for item in rebuilt.tools} == {
            item.name for item in directory.tools
        }
        assert len(processes) == 2
        result = await engine.call(
            "local", "add", {"a": 4, "b": 5}, operations=JoinedOperations()
        )
        assert result["structured"] == {"value": 9}
    finally:
        await engine.close()


@pytest.mark.integration
async def test_real_sdk_streamable_http_discovery_and_call(tmp_path: Path) -> None:
    server_process = await StdioProcess.start(
        ManagedProcessRequest(
            (
                sys.executable,
                str(Path(__file__).with_name("fixture_server.py")),
                "--http",
            )
        )
    )
    try:
        ready = await asyncio.wait_for(server_process.stdout.readline(), 10)
        port = int(ready.decode("ascii"))
        engine = ExpandEngine(
            ExpandSettings(
                servers=(
                    MCPServerSettings(
                        "http",
                        enabled=True,
                        transport=MCPTransport.HTTP,
                        url=f"http://127.0.0.1:{port}/mcp",
                    ),
                )
            ),
            root=tmp_path,
            workspace=WorkspaceEngineBuilder(
                WorkspaceSettings(root=tmp_path / "workspace")
            ).build(),
            environment={},
        )
        try:
            directory = await engine.discover()
            assert directory.servers[0]["status"] == "available"
            result = await engine.call(
                "http", "add", {"a": 4, "b": 5}, operations=JoinedOperations()
            )
            assert result["structured"] == {"value": 9}
        finally:
            await engine.close()
    finally:
        await server_process.close()


@pytest.mark.integration
async def test_mcp_error_binary_policy_and_lost_write_reply(tmp_path: Path) -> None:
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace")
    ).build()
    engine = ExpandEngine(
        ExpandSettings(
            timeout_seconds=3,
            servers=(
                MCPServerSettings(
                    "local",
                    enabled=True,
                    command=sys.executable,
                    args=(str(Path(__file__).with_name("fixture_server.py")),),
                    env=(("TINYSOUL_MCP_FIXTURE_EXTENDED", "1"),),
                    tools=(("add", False),),
                ),
            ),
        ),
        root=tmp_path,
        workspace=workspace,
        environment={},
    )
    try:
        assert "add" not in {item.name for item in (await engine.discover()).tools}
        with pytest.raises(ExpandRequestError):
            await engine.call(
                "local", "add", {"a": 1, "b": 2}, operations=JoinedOperations()
            )
        image = await engine.call("local", "image", {}, operations=JoinedOperations())
        assert "workspace:mcp/" in str(image) and "cG5nLWJ5dGVz" not in str(image)
        error = await engine.call(
            "local", "remote_error", {}, operations=JoinedOperations()
        )
        assert error["is_error"] is True
        with pytest.raises(ExpandRequestError) as failure:
            await engine.call("local", "lost_reply", {}, operations=JoinedOperations())
        assert failure.value.reason is ExpandFailure.RESULT_UNKNOWN
        assert (tmp_path / "call-count.txt").read_text(encoding="utf-8") == "1\n"
    finally:
        await engine.close()
