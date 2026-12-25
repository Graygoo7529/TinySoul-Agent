import asyncio
import sys
from pathlib import Path

import pytest

from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.infra.config import ConfigError
from tinysoul.infra.network import NetworkMode, NetworkPolicy
from tinysoul.infra.process import ManagedProcessRequest, StdioProcess
from tinysoul.kernel.jobs import JobRegistry, JobState
from tinysoul.kernel.loop.interaction.inbox import (
    InboxKind,
    TurnInbox,
    WaitCondition,
    WaitReason,
    WakeReason,
)
from tinysoul.plugins.capabilities.subagent.config import AgentTarget, SubagentSettings
from tinysoul.plugins.capabilities.subagent.engine import SubagentEngine
from tinysoul.plugins.capabilities.subagent.failures import (
    SubagentFailure,
    SubagentRequestError,
)
from tinysoul.plugins.capabilities.subagent.segments.connections import (
    ConnectionsRefresh,
    ConnectionsSegment,
)
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceSettings
from tinysoul.runtime.events import EnvironmentEvent, EventReceipt
from tinysoul.plugins.capabilities.subagent.runtime_bridge import RuntimeSubagentBridge
from tinysoul.runtime import RUNTIME_AGENT_END, RUNTIME_STARTUP_FAILED

TURN_ID = "2026-07-12/1"
NEXT_TURN_ID = "2026-07-12/2"
DAY_TURN_ID = "2026-07-13/1"


def test_subagent_runtime_bridge_preserves_boundary_and_local_failure_contracts() -> None:
    bridge = RuntimeSubagentBridge()
    configuration = bridge.from_config_error(
        ConfigError("private", key="k" * 300, expected="e" * 300, value="secret")
    )
    assert configuration.reason == RUNTIME_STARTUP_FAILED
    assert configuration.payload == {
        "module": "subagent", "kind": "subagent.configuration_failed",
        "key": "k" * 256, "expected": "e" * 256,
    }
    closed = bridge.close_failed(RuntimeError("private process details"))
    assert closed.reason == RUNTIME_AGENT_END
    assert closed.payload == {
        "module": "subagent", "kind": "subagent.execution_close_failed",
        "error_type": "RuntimeError",
    }
    assert SubagentFailure.BUSY.value == "busy"


async def _settled(jobs: JobRegistry, turn: str, identity: str) -> None:
    async with asyncio.timeout(5):
        while not jobs.snapshot(turn, identity).state.terminal or jobs.has_unresolved(
            turn
        ):
            await asyncio.sleep(0.01)


async def _prompt_ready(engine: SubagentEngine, identity: str, prompt: str) -> None:
    async with asyncio.timeout(5):
        while f"ready:{prompt}" not in str(
            await engine.backend(DAY_TURN_ID, identity).collect()
        ):
            await asyncio.sleep(0.01)


@pytest.mark.integration
async def test_project_cwd_reuse_follows_actual_root(tmp_path: Path) -> None:
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path / "work")).build()
    project = "workspace:app.project.md"
    key = project + "#root/repo"
    engine = SubagentEngine(
        SubagentSettings(
            agents=(
                AgentTarget(
                    "local",
                    enabled=True,
                    command=sys.executable,
                    args=(str(Path(__file__).with_name("fixture_agent.py")),),
                ),
            )
        ),
        jobs=JobRegistry(),
        workspace=owner,
        environment={},
    )
    try:
        for name in ("a", "b"):
            root = tmp_path / name
            root.mkdir()
            owner.write_text(
                project,
                f"---\nroots:\n  repo: {root.as_posix()}\n---\n# App",
                overwrite=True,
            )
            assert owner.resolve_working_directory(project) == (root.resolve(), key)
            result = await engine.connect(name, "user", "local", project)
            assert result["cwd_ref"] == key
            if name == "a":
                first = result
            else:
                assert result["connection_id"] != first["connection_id"]
            await engine.close_turn(name)
        isolated = await engine.connect("c", "user", "local")
        assert str(isolated["cwd_ref"]).startswith("workspace:connections/")
        await engine.close_turn("c")
    finally:
        await engine.close()


@pytest.mark.integration
async def test_real_acp_permission_same_turn_reuse_and_new_turn_isolation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ALL_PROXY", "http://host:8000")
    start = StdioProcess.start

    async def capture_start(
        request: ManagedProcessRequest, *, max_message_bytes: int = 8_000_000
    ) -> StdioProcess:
        assert request.inherit_env is False and request.env is not None
        env = {key.lower(): value for key, value in request.env.items()}
        assert env["path"] and env["explicit_token"] == "test-key"
        assert env["https_proxy"] == "http://project:9000"
        assert "all_proxy" not in env and "http_proxy" not in env
        return await start(request, max_message_bytes=max_message_bytes)

    monkeypatch.setattr(StdioProcess, "start", capture_start)
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace")
    ).build()
    jobs, inbox = JobRegistry(), TurnInbox()
    jobs.bind_inbox(TURN_ID, inbox)
    engine = SubagentEngine(
        SubagentSettings(
            stop_timeout_seconds=0.2,
            network=NetworkPolicy(
                NetworkMode.OVERRIDE, https_proxy="http://project:9000"
            ),
            agents=(
                AgentTarget(
                    "local",
                    enabled=True,
                    command=sys.executable,
                    env_refs=(("EXPLICIT_TOKEN", "ACP_TEST_KEY"),),
                    args=(str(Path(__file__).with_name("fixture_agent.py")),),
                ),
            ),
        ),
        jobs=jobs,
        workspace=workspace,
        environment={"ACP_TEST_KEY": "test-key"},
    )
    events: list[EnvironmentEvent] = []

    async def publish(event: EnvironmentEvent) -> EventReceipt:
        events.append(event)
        return EventReceipt(len(events), event.event_id, True)

    await engine.start(publish)
    segment = ConnectionsSegment(engine, TURN_ID)
    try:
        from tests.support.actions import packaged_catalog
        from tinysoul.kernel.action.call import ActionCall
        from tinysoul.kernel.action.execution.executor import (
            ActionExecutionContext,
            ExecutorRegistry,
        )
        from tinysoul.kernel.action.execution.preparation import ActionExecutionBuilder
        from tinysoul.kernel.action.execution.runner import ActionBatchRunner
        from tinysoul.plugins.capabilities.subagent.actions import (
            SubagentAction,
            SubagentOperation,
        )
        from tinysoul.runtime import RunLevel, RunScope

        async def invoke(operation, params, *, turn_id=TURN_ID):
            name = f"subagent.{operation.value}"
            batch = (
                ActionExecutionBuilder()
                .prepare_batch(
                    (ActionCall("call", name, params, 1),),
                    catalog=packaged_catalog(),
                    turn_id=turn_id,
                    scope=RunScope().push(RunLevel.PHASE, "phase3"),
                )
                .batch
            )
            executors = ExecutorRegistry()
            executors.register(name, SubagentAction(engine, operation, "user"))
            (result,) = await ActionBatchRunner(executors=executors).run(
                batch, ActionExecutionContext()
            )
            return result

        listing = await invoke(SubagentOperation.AGENTS, {})
        assert listing.trace_projection and "local" in str(listing.model_text)
        assert "subagent:agents" not in str(listing.model_text)
        connected = await engine.connect(TURN_ID, "user", "local")
        connection = str(connected["connection_id"])
        assert events[-1].target_id == TURN_ID
        assert segment.seal()["connections"] == []
        segment.install(await segment.prepare((ConnectionsRefresh(),)))
        assert connection in str(segment.seal())
        await segment.close()
        assert connection in str(engine.connections(TURN_ID))
        first = await engine.delegate(TURN_ID, connection, "permission background")
        readiness = await asyncio.wait_for(
            inbox.wait_for_cycle(
                WaitCondition(WaitReason.EVENT, 0, event_kind=InboxKind.JOB)
            ),
            5,
        )
        assert readiness.reason is WakeReason.JOB
        assert readiness.wake_job_id == first
        snapshot = jobs.snapshot(TURN_ID, first)
        assert snapshot.state is JobState.WAITING_INPUT
        assert snapshot.pending_inputs[0].to_json()["kind"] == "permission"
        engine.backend(TURN_ID, first).respond(
            snapshot.pending_inputs[0].request_id, "yes_once"
        )
        await _settled(jobs, TURN_ID, first)
        output = await engine.backend(TURN_ID, first).collect()
        collect = await invoke(SubagentOperation.COLLECT, {"job_id": first})
        assert (
            collect.trace_projection
            and collect.payload["next_cursor"] == output["next_cursor"]
        )
        assert "Next collect cursor" not in str(collect.model_text)
        assert "next_cursor" not in collect.trace_projection.canonical_payload
        reread = await invoke(
            SubagentOperation.COLLECT,
            {"job_id": first, "cursor": collect.payload["next_cursor"]},
        )
        assert reread.trace_projection and reread.payload["text"] == ""
        invalid = await invoke(
            SubagentOperation.COLLECT, {"job_id": first, "cursor": {"stdout": 0}}
        )
        assert invalid.failure and invalid.trace_projection is None
        assert "yes_once" in str(output) and "invocation 1; active 1" in str(output)
        second = await engine.delegate(TURN_ID, connection, "next")
        await _settled(jobs, TURN_ID, second)
        assert second != first and "invocation 2; active 0" in str(
            await engine.backend(TURN_ID, second).collect()
        )
        await jobs.cleanup_turn(TURN_ID)
        await engine.close_turn(TURN_ID)
        reused = await engine.connect(NEXT_TURN_ID, "user", "local")
        assert reused["connection_id"] == connection
        third = await engine.delegate(NEXT_TURN_ID, connection, "fresh")
        await _settled(jobs, NEXT_TURN_ID, third)
        assert "session_2; invocation 1" in str(
            await engine.backend(NEXT_TURN_ID, third).collect()
        )
        await jobs.cleanup_turn(NEXT_TURN_ID)
        await engine.close_turn(NEXT_TURN_ID)
        await engine.release_day()
        assert engine.connections(NEXT_TURN_ID)["connections"] == []
        with pytest.raises(SubagentRequestError) as stale:
            await engine.delegate(DAY_TURN_ID, connection, "retired connection")
        assert stale.value.reason is SubagentFailure.INVALID_REQUEST
        connected = await engine.connect(DAY_TURN_ID, "user", "local")
        assert connected["connection_id"] != connection
        connection = str(connected["connection_id"])
        fresh = await engine.delegate(DAY_TURN_ID, connection, "fresh day")
        await _settled(jobs, DAY_TURN_ID, fresh)
        assert "session_1; invocation 1" in str(
            await engine.backend(DAY_TURN_ID, fresh).collect()
        )
        fourth = await engine.delegate(DAY_TURN_ID, connection, "wait_forever")
        await _prompt_ready(engine, fourth, "wait_forever")
        live_collect = await invoke(
            SubagentOperation.COLLECT, {"job_id": fourth}, turn_id=DAY_TURN_ID
        )
        assert "Next collect cursor" in str(live_collect.model_text)
        stopped = await jobs.stop(DAY_TURN_ID, fourth, operations=JoinedOperations())
        assert stopped.state is JobState.CANCELLED
        fifth = await engine.delegate(DAY_TURN_ID, connection, "ignore_cancel")
        await _prompt_ready(engine, fifth, "ignore_cancel")
        await jobs.stop(DAY_TURN_ID, fifth, operations=JoinedOperations())
        assert not jobs.has_unresolved(DAY_TURN_ID)
        assert "unavailable" in str(engine.connections(DAY_TURN_ID))
        await jobs.cleanup_turn(DAY_TURN_ID)
        await engine.close_turn(DAY_TURN_ID)
    finally:
        await jobs.cleanup_turn(TURN_ID)
        await jobs.cleanup_turn(NEXT_TURN_ID)
        await jobs.cleanup_turn(DAY_TURN_ID)
        await engine.close()
