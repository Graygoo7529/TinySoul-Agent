from __future__ import annotations
import asyncio
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo
import httpx
import pytest
from tests.support.project import create_test_project
from tinysoul.agent import Agent, HomeService, UserTurnRequest
from tinysoul.agent.composition.builder import standard_agent
from tinysoul.agent.config import AgentSettings
from tinysoul.gateway.endpoint.http import create_endpoint_app
from tinysoul.infra.config import ConfigEnvironment, ConfigError
from tinysoul.infra.time import CalendarDay
from tinysoul.infra.json import JsonObject
from tinysoul.kernel.context.errors import ContextInspectRequestError
from tinysoul.kernel.interaction import AnswerKind, QuestionAnswer
from tinysoul.kernel.loop.interaction.inbox import WaitReason
from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus
from tinysoul.kernel.loop.turn import TurnOutcome
from tinysoul.llm.protocol.responses import RawResponse, TaskResult
from tinysoul.llm.protocol.tools import ToolCallRecord, ToolKind
from tinysoul.plugins.home import AgentHomeEngineBuilder, AgentHomeSettings
from tinysoul.plugins.memory import MemoryEngine, MemoryRef
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.llm.protocol.requests import TaskCall
from tinysoul.llm.protocol.messages import ToolResultMessage, TextPart
from tinysoul.plugins.reflection import (
    ReflectionOutcome,
    ReflectionRequest,
    ReflectionScope,
    ReflectionStatus,
    ReflectionTrigger,
)
from tests.agent.support import (
    _Clock,
    _LLM,
    _create,
)

pytestmark = pytest.mark.integration


async def test_daily_trigger_overviews_follow_each_open_profile(tmp_path):
    clock = _Clock()
    request = ReflectionRequest(scope=ReflectionScope.DAILY, trigger=ReflectionTrigger.SCHEDULED)
    opened: asyncio.Queue[tuple[str, asyncio.Event]] = asyncio.Queue()

    class ObservedLLM(_LLM):
        last_request = ""

        async def run(self, call: TaskCall) -> TaskResult:
            active = agent.commands.active_turn
            if active and isinstance(active.request, ReflectionRequest) and active.request_id != self.last_request:
                self.last_request = active.request_id
                resume = asyncio.Event()
                opened.put_nowait((active.request_id, resume))
                await resume.wait()
            return await super().run(call)

    llm = ObservedLLM()
    llm.release.set()
    endpoints = []
    agent = await _create(tmp_path, llm, clock=clock, endpoints=endpoints, capacity=2)
    endpoint = endpoints[0]
    await agent.start()
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=create_endpoint_app(endpoint, endpoint.settings)),
            base_url="http://test", headers={"Authorization": f"Bearer {'x' * 32}"},
        ) as client:
            layouts = {}
            for scenario in ("home_reflection", "memory_reflection"):
                response = await client.get("/v2/config/context", params={"scenario": scenario})
                response.raise_for_status()
                layouts[scenario] = response.json()
            # Yesterday's Session and a real Home change make both daily tasks runnable.
            user = await agent.submit_turn(UserTurnRequest("Remember this discussion"))
            assert (await user.wait()).status is TurnOutcomeStatus.ANSWERED
            await agent.services.get(HomeService).write_top("home:top/agent/review", "Use short replies.")
            clock.value = datetime(2026, 9, 16, 12, tzinfo=ZoneInfo("Asia/Shanghai"))
            llm.results.extend(_LLM().results)  # Home conclusion
            for action in (
                ToolCallRecord("select", "select_action_domains", {"domains": ["memory"]}, ToolKind.CONTROL),
                ToolCallRecord("write", "memory.write_daily", {"markdown": "Reviewed yesterday."}, ToolKind.ACTION),
            ):
                llm.results.append(TaskResult.success(
                    raw_response=RawResponse("", "fake", "fake", tool_calls=(action,)),
                    answer=None, tool_calls=(action,),
                ))
            llm.results.extend(_LLM().results)
            home, memory = await agent.commands.request_reflection(request)
            for handle, scenario in ((home, "home_reflection"), (memory, "memory_reflection")):
                request_id, resume = await asyncio.wait_for(opened.get(), 5)
                try:
                    assert request_id == handle.request_id
                    route = f"/v2/requests/{request_id}/context"
                    if handle is home:
                        queued = await client.get(f"/v2/requests/{memory.request_id}/context")
                        assert queued.status_code == 404 and queued.json()["error"]["code"] == "turn.resource_not_found"
                    response = await client.get(route)
                    response.raise_for_status()
                    view, layout = response.json(), layouts[scenario]
                    assert view["scenario"] == scenario and view["turn_id"] == handle.turn_id
                    assert view["generation_id"] == layout["generation_id"]
                    assert view["window"]["reference_window_tokens"] == layout["window"]["reference_window_tokens"]
                    for row, declaration in zip(view["segments"], layout["segments"], strict=True):
                        assert all(row[k] == v for k, v in declaration.items() if k != "budget")
                        assert row["budget"]["config"] == declaration["budget"]["config"]
                finally:
                    resume.set()
                result = await asyncio.wait_for(handle.wait(), 10)
                assert isinstance(result.outcome, ReflectionOutcome)
                assert result.outcome.status is ReflectionStatus.COMPLETED, result.outcome
                closed = await client.get(route)
                assert closed.status_code == 409 and closed.json()["error"]["code"] == "context.unavailable"
            assert home.turn_id != memory.turn_id
    finally:
        await agent.shutdown()


@pytest.mark.parametrize("source", ("current", "archive", "daily_only"))
async def test_memory_reflection_revises_daily_from_fixed_target_sources(
    tmp_path: Path, source: str
) -> None:
    from tinysoul.plugins.memory import DailyMemoryDocument, MemorySettings

    clock = _Clock()
    root = tmp_path / "project"
    create_test_project(root)
    target = CalendarDay.parse("2026-09-14" if source == "daily_only" else "2026-09-15")
    if source == "daily_only":
        seed = MemoryEngine(settings=MemorySettings(root=root / "memory"))
        seed.write_document(
            DailyMemoryDocument(
                day=target.value,
                created_on=target.value,
                updated_on=target.value,
                content="Morning notes.",
            )
        )
    llm = _LLM()
    llm.release.set()
    builder = (
        standard_agent(root)
        .with_config_environment(
            ConfigEnvironment.from_project_root(
                root, env={}, overrides={"reflection.schedule.enabled": False}
            )
        )
        .with_agent_settings(AgentSettings())
        .with_calendar_clock(clock)
        .with_llm_runner(llm)
    )
    agent = await Agent.assemble(builder.build())
    await agent.start()
    try:
        user = await agent.submit_turn(UserTurnRequest("Remember this discussion"))
        assert (await user.wait()).status is TurnOutcomeStatus.ANSWERED
        if source == "archive":
            clock.value = datetime(2026, 9, 16, 12, tzinfo=ZoneInfo("Asia/Shanghai"))
        for index, trigger in enumerate(
            (ReflectionTrigger.MANUAL, ReflectionTrigger.SCHEDULED)
        ):
            content = (
                "Morning and afternoon, reorganized."
                if index == 0
                else "Morning revised, afternoon and evening."
            )
            calls = [
                ToolCallRecord(
                    "select_memory",
                    "select_action_domains",
                    {"domains": ["memory"]},
                    ToolKind.CONTROL,
                )
            ]
            if index or source == "daily_only":
                calls.extend(
                    (
                        ToolCallRecord(
                            "recall_daily",
                            "memory.inspect",
                            {"ref": str(MemoryRef.daily(target.value))},
                            ToolKind.ACTION,
                        ),
                        ToolCallRecord(
                            "select_write",
                            "select_action_domains",
                            {"domains": ["memory"]},
                            ToolKind.CONTROL,
                        ),
                    )
                )
            calls.append(
                ToolCallRecord(
                    "write_daily",
                    "memory.write_daily",
                    {"markdown": content},
                    ToolKind.ACTION,
                )
            )
            for call in calls:
                llm.results.append(
                    TaskResult.success(
                        raw_response=RawResponse(
                            "", "fake", "fake", tool_calls=(call,)
                        ),
                        answer=None,
                        tool_calls=(call,),
                    )
                )
            llm.results.extend(_LLM().results)
            llm.started.clear()
            llm.release.clear()
            handle = await agent.submit_turn(
                ReflectionRequest(
                    scope=ReflectionScope.MEMORY,
                    trigger=trigger,
                    target_day=target,
                )
            )
            try:
                await asyncio.wait_for(llm.started.wait(), 5)
                ctx = next(p.context for p in agent.runtime.generation_handle.snapshot().generation.profiles
                           if p.context.turn_active)
                rows = ctx.installed_overview()["segments"]
                assert isinstance(rows, list)
                budgets = {str(row["id"]): row["budget"] for row in rows if isinstance(row, dict)}
                archive_budget = budgets["workspace_archive"]
                assert archive_budget == budgets["workspace"] and isinstance(archive_budget, dict)
                assert archive_budget["config"] == {"max_tokens": "workspace.max_context_tokens"}
                assert "session" in budgets and "trace" in budgets
                if source != "archive":
                    with pytest.raises(ContextInspectRequestError) as unbound:
                        await ctx.inspect(f"workspace_archive:{target}")
                    assert unbound.value.reason.value == "unknown_ref"
            finally:
                llm.release.set()
            result = await asyncio.wait_for(handle.wait(), 10)
            assert isinstance(result.outcome, ReflectionOutcome)
            turn = next(
                task.turn_outcome
                for task in result.outcome.tasks
                if task.turn_outcome is not None
            )
            assert turn.status is TurnOutcomeStatus.COMPLETED, turn.failure
            assert turn.active_day == clock.today()
            assert turn.context_completion is not None
            segments = turn.context_completion.segments
            session = segments["session"]
            assert isinstance(session, dict) and session["day"] == str(target)
            if source == "archive":
                archived = segments["workspace_archive"]
                assert isinstance(archived, dict) and archived["source_day"] == str(
                    target
                )
            else:
                archived = segments["workspace_archive"]
                assert isinstance(archived, dict) and archived["source_day"] is None
            persisted = (
                root / "memory" / MemoryRef.daily(target.value).relative_path
            ).read_text(encoding="utf-8")
            assert content in persisted
        records = tuple((root / "runtime" / "session").rglob("turns/*.json"))
        assert len(records) == (0 if source == "archive" else 1)
    finally:
        await agent.shutdown()


async def test_reflection_reads_archived_pages_and_searches_the_target_day(tmp_path):
    clock = _Clock()
    target = clock.today()
    ref = f"workspace_archive:{target}/report.md"
    local = "workspace:report.md"
    plan = "workspace:plan.md"
    prior_plan = f"workspace_archive:{target}/plan.md"
    text = "# Prior report\n" + "Yesterday's findings.\n" * 1000 + "FINAL: archived."

    def cycle(name: str, params: JsonObject) -> list[TaskResult]:
        calls = (
            ToolCallRecord(
                "select",
                "select_action_domains",
                {"domains": [name.split(".")[0]]},
                ToolKind.CONTROL,
            ),
            ToolCallRecord(name, name, params, ToolKind.ACTION),
        )
        return [
            TaskResult.success(
                raw_response=RawResponse("", "fake", "fake", tool_calls=(c,)),
                answer=None,
                tool_calls=(c,),
            )
            for c in calls
        ]

    class ReadingLLM(_LLM):
        async def run(self, call: TaskCall) -> TaskResult:
            # Script the next page request with the real settled ActionResult,
            # never a guessed cursor or a second read of the archive by the test.
            if not self.results:
                ctx = next(
                    p.context
                    for p in agent.runtime.generation_handle.snapshot().generation.profiles
                    if p.context.turn_active
                )
                last = ctx.current_facts().actions[-1].result
                assert (
                    last is not None
                    and last.action_name == "core.context.inspect"
                    and last.status.value == "success"
                )
                token = last.payload["next_continuation"]
                if isinstance(token, str):
                    pages = [part.text for m in call.messages.messages if isinstance(m, ToolResultMessage)
                             and m.tool_name == "core.context.inspect" for part in m.parts if isinstance(part, TextPart)]
                    assert pages and pages[-1].count(token) == 1 and len(token) <= 16
                    self.results.extend(
                        cycle(
                            "core.context.inspect", {"continuation": token}
                        )
                    )
                else:
                    self.results.extend(
                        cycle("core.context.inspect", {"ref": prior_plan})
                    )
                    self.results.extend(cycle("workspace.inspect", {"ref": plan}))
                    for anchor in (ref, local):
                        self.results.extend(
                            cycle(
                                "core.context.search",
                                {
                                    "source": {
                                        "kind": "backlinks",
                                        "scope": "session",
                                        "anchor_ref": anchor,
                                    }
                                },
                            )
                        )
                    self.results.extend(
                        cycle(
                            "memory.write_daily",
                            {"markdown": "Reviewed the prior report."},
                        )
                    )
                    self.results.extend(_LLM().results)
            return await super().run(call)

    llm = ReadingLLM()
    llm.release.set()
    agent = await _create(tmp_path, llm, clock=clock)
    await agent.start()
    try:
        await agent.services.get(WorkspaceService).write_text(local, text)
        await agent.services.get(WorkspaceService).write_text(plan, "proposal A")
        await agent.services.get(WorkspaceService).pin((plan,))
        llm.results.extendleft(reversed(cycle("core.context.inspect", {"ref": ref})))
        user = await agent.submit_turn(
            UserTurnRequest("Decided A. Check the [report](workspace:report.md)")
        )
        prior = (await user.wait()).outcome
        assert isinstance(prior, TurnOutcome) and prior.context_completion is not None
        denied = prior.context_completion.trace.actions[0].result
        assert denied and denied.failure and denied.failure.reason == "unknown_ref"
        clock.value = datetime(2026, 9, 16, 12, tzinfo=ZoneInfo("Asia/Shanghai"))
        llm.results.extend(_LLM().results)
        today = await agent.submit_turn(
            UserTurnRequest("Today's [report](workspace:report.md)")
        )
        assert (await today.wait()).status is TurnOutcomeStatus.ANSWERED
        await agent.services.get(WorkspaceService).write_text(
            local, "Today's different report."
        )
        await agent.services.get(WorkspaceService).write_text(
            plan, "new-only proposal B", overwrite=True
        )

        start = len(llm.calls)
        llm.results.extend(cycle("core.context.inspect", {"ref": ref}))
        handle = await agent.submit_turn(
            ReflectionRequest(
                scope=ReflectionScope.MEMORY,
                trigger=ReflectionTrigger.MANUAL,
                target_day=target,
            )
        )
        result = await asyncio.wait_for(handle.wait(), 15)
        assert isinstance(result.outcome, ReflectionOutcome)
        turn = result.outcome.tasks[-1].turn_outcome
        assert (
            turn
            and turn.status is TurnOutcomeStatus.COMPLETED
            and turn.context_completion
        )
        actions = [a.result for a in turn.context_completion.trace.actions if a.result]
        historical = next(a for a in actions if a.payload.get("ref") == prior_plan)
        assert historical.payload["view"] == "metadata"
        assert historical.payload["body_status"] == "not_archived"
        assert (
            historical.trace_projection
            and historical.trace_projection.origin_refs == (prior_plan,)
        )
        assert historical.trace_projection.canonical_payload["view"] == "metadata"
        assert "new-only proposal B" not in str(historical.trace_projection)
        requests = [str(call.messages.messages) for call in llm.calls[start:]]
        assert any(
            prior_plan in message and "new-only proposal B" not in message
            for message in requests
        )
        assert any("new-only proposal B" in message for message in requests)
        chunks = []
        for page in (
            r
            for r in actions
            if r.action_name == "core.context.inspect" and r.payload["ref"] == ref
        ):
            assert page.trace_projection and page.trace_projection.origin_refs == (ref,)
            assert page.trace_projection.canonical_payload["ref"] == ref
            items = page.payload["items"]
            assert (
                isinstance(items, list)
                and len(items) == 1
                and isinstance(items[0], dict)
            )
            assert items[0]["ref"] == ref
            chunks.append(items[0]["text"])
        assert len(chunks) > 1 and "".join(str(chunk) for chunk in chunks) == text
        yesterday_hits, today_hits = [
            r.payload["items"]
            for r in actions
            if r.action_name == "core.context.search"
        ]
        assert isinstance(yesterday_hits, list) and user.turn_id is not None
        assert any(
            isinstance(hit, dict)
            and hit["ref"] == f"session:turn/{user.turn_id}#input/0"
            for hit in yesterday_hits
        )
        assert today_hits == []
    finally:
        await agent.shutdown()


async def test_home_reflection_waits_and_retains_full_turn_without_user_session(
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
                {"question": "Keep this preference?"},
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
    llm.release.set()
    agent = await _create(tmp_path, llm)
    root = tmp_path / "project"
    home = AgentHomeEngineBuilder(
        AgentHomeSettings(
            original_root=root / "home",
            runtime_root=root / "runtime" / "home",
        )
    ).build()
    home.write_top("home:top/agent/preference", "Use concise explanations.")
    await agent.start()
    try:
        handle = await agent.submit_turn(
            ReflectionRequest(
                scope=ReflectionScope.HOME,
                trigger=ReflectionTrigger.MANUAL,
                instructions="Only review the requested communication preference.",
            )
        )
        assert await agent.submit_turn(handle.request) is handle
        async with asyncio.timeout(4):
            while handle.wait_reason is not WaitReason.INPUT:
                assert not handle.done
                await asyncio.sleep(0.01)
        question = handle.question
        assert question is not None
        ctx = next(p.context for p in agent.runtime.generation_handle.snapshot().generation.profiles
                   if p.context.turn_active)
        rows = ctx.installed_overview()["segments"]
        assert isinstance(rows, list)
        assert any(isinstance(row, dict) and row["id"] == "home" and isinstance(row["budget"], dict)
                   and isinstance(row["budget"]["config"], dict)
                   and row["budget"]["config"]["mode"] == "home.context.mode" for row in rows)
        assert any(
            "Only review the requested communication preference." in str(call)
            for call in llm.calls
        )
        with pytest.raises(ConfigError) as busy:
            await agent.reload_config()
        assert busy.value.key == "config.activation_unavailable"
        await agent.reply(
            handle.request_id,
            question.question_id,
            QuestionAnswer(AnswerKind.TEXT, text="Keep it"),
        )
        result = await asyncio.wait_for(handle.wait(), 5)
        assert isinstance(result.outcome, ReflectionOutcome)
        assert result.outcome.status is ReflectionStatus.COMPLETED
        turn = result.outcome.tasks[-1].turn_outcome
        assert turn is not None and turn.context_completion is not None
        assert turn.context_completion.inputs[-1].reply_to == question.question_id
        assert result.outcome.to_json()["tasks"]
        assert not tuple((root / "runtime" / "session").rglob("turns/*.json"))
    finally:
        await agent.shutdown()
