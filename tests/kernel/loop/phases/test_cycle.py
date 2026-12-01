from __future__ import annotations
from datetime import date as CalendarDate
import pytest
from tinysoul.llm.adapter import ProviderError, ProviderErrorKind, ProviderRequest
from tinysoul.llm.adapter.registry import ProviderRegistry
from tinysoul.llm.errors import TaskCancelled
from tinysoul.llm.execution.task import LLMTaskRunner
from tinysoul.llm.execution.registry import ModelRegistry
from tinysoul.llm.protocol.models import (
    ModelCapability,
    ModelSpec,
    ModelProviderBinding,
)
from tinysoul.llm.protocol.adapter_types import AdapterKind
from tinysoul.llm.protocol.responses import RawResponse
from tinysoul.llm.protocol.routing import ModelChain, RetryPolicy
from tinysoul.runtime import RuntimeException
from tests.llm.execution.support import FakeProvider, _tasks
from tinysoul.kernel.context import ContextEngineBuilder
from tinysoul.kernel.context.builtin.trace import TraceKind
from tinysoul.llm.protocol.tools import ToolCallRecord, ToolKind, ToolUse
from tinysoul.kernel.loop import Phase1Unit, Phase2Unit, Phase3Unit
from tinysoul.kernel.loop.lifecycle.completion import AnswerCompletionDetector
from tinysoul.runtime import CyclePhase, RunLevel, RunScope, SignalBus
from tests.kernel.loop.phases.support import (
    FakeLLM,
    RecordingObservations,
    _action_engine,
    _tool_result,
)


async def test_phase_units_select_normalize_execute_and_trace_answer() -> None:
    context = ContextEngineBuilder(system_text="sys").build()
    turn_id = context.begin_turn("answer now", turn_id="2026-10-06/171")
    await context.open_segments(CalendarDate(2026, 7, 12))
    action = _action_engine()
    bus = SignalBus()
    llm = FakeLLM(
        (
            _tool_result(
                ToolCallRecord(
                    id="select_1",
                    name="select_action_domains",
                    arguments={"domains": ["core"]},
                    kind=ToolKind.CONTROL,
                )
            ),
            _tool_result(
                ToolCallRecord(
                    id="answer_1",
                    name="core.answer",
                    arguments={"guide_blocks": [{"text": "answer"}]},
                    kind=ToolKind.ACTION,
                )
            ),
        )
    )
    observations = RecordingObservations()
    base_scope = (
        RunScope()
        .push(RunLevel.AGENT, "program")
        .push(RunLevel.TURN, turn_id)
        .push(RunLevel.CYCLE, "cycle_1")
    )
    phase1_scope = base_scope.push(RunLevel.PHASE, CyclePhase.PHASE1.value)
    phase2_scope = base_scope.push(RunLevel.PHASE, CyclePhase.PHASE2.value)
    phase3_scope = base_scope.push(RunLevel.PHASE, CyclePhase.PHASE3.value)

    phase1 = await Phase1Unit(
        context=context,
        action=action,
        llm=llm,
        bus=bus,
        task_profile="framework",
    ).run(scope=phase1_scope, cycle_id="cycle_1")
    phase2 = await Phase2Unit(
        context=context,
        action=action,
        llm=llm,
        bus=bus,
        task_profile="framework",
        observations=observations,
    ).run(
        selected_domains=phase1.selected_domains,
        scope=phase2_scope,
        cycle_id="cycle_1",
        turn_id=turn_id,
    )
    phase3 = await Phase3Unit(
        context=context,
        action=action,
        bus=bus,
        observations=observations,
        completion_detector=AnswerCompletionDetector(),
    ).run(
        normalization=phase2.normalization,
        scope=phase3_scope,
        cycle_id="cycle_1",
        turn_id=turn_id,
    )

    assert phase1.selected_domains == ("core",)
    assert phase2.normalization.calls[0].action_name == "core.answer"
    assert phase3.completion is not None
    assert phase3.completion["kind"] == "answer"
    assert phase3.completion["text"] == "done"
    assert str(phase3.completion["result_id"]).startswith("action_result_")
    assert context.trace_kinds() == (
        TraceKind.INPUT,
        TraceKind.DECISION,
        TraceKind.ACTION_RESULT,
    )
    assert all(call.settings.tool_use is ToolUse.REQUIRED for call in llm.calls)
    action_events = [
        event for event in observations.events if event.name.startswith("action.")
    ]
    assert [event.name for event in action_events] == [
        "action.call",
        "action.result",
    ]
    assert [call.profile for call in llm.calls] == ["framework", "framework"]
    assert action_events[0].payload["call_id"] == "answer_1"
    assert action_events[1].payload["call_id"] == "answer_1"


@pytest.mark.parametrize(
    "case",
    [
        "direct",
        "supplement",
        "bad_first",
        "empty_second",
        "bad_domain",
        "pressure_before",
        "pressure_after",
        "exhausted_after",
        "cancel_after",
    ],
)
async def test_real_task_runner_completes_phase1_without_partial_install(
    case, monkeypatch
):
    milestone = ToolCallRecord(
        "same", "set_milestone", {"key": "seen", "content": "Read the evidence"}
    )
    selection = ToolCallRecord("same", "select_action_domains", {"domains": ["core"]})

    class Scripted(FakeProvider):
        async def invoke(self, request: ProviderRequest) -> RawResponse:
            self.requests.append(request)
            if case == "pressure_before" or (
                case == "pressure_after" and len(self.requests) == 2
            ):
                raise ProviderError("capacity", kind=ProviderErrorKind.CONTEXT_LIMIT)
            if len(self.requests) == 1:
                calls = (milestone,)
                if case == "direct":
                    calls = (
                        milestone,
                        ToolCallRecord("second", selection.name, selection.arguments),
                    )
                if case == "bad_first":
                    calls = (ToolCallRecord("x", "unknown", {}),)
            else:
                assert [tool.name for tool in request.tool_scope.visible_tools()] == [
                    selection.name
                ]
                if case == "exhausted_after":
                    raise ProviderError(
                        "not available", kind=ProviderErrorKind.AUTH, http_status=403
                    )
                if case == "cancel_after":
                    raise TaskCancelled("turn_cancelled")
                calls = () if case == "empty_second" else (selection,)
                if case == "bad_domain":
                    calls = (
                        ToolCallRecord("s", selection.name, {"domains": ["unknown"]}),
                    )
            return RawResponse("", "m", self.provider_id, tool_calls=calls)

    seen = []
    context = ContextEngineBuilder(system_text="sys").build()
    original = context.mark_model_consumed

    def mark(messages):
        seen.append(messages)
        original(messages)

    monkeypatch.setattr(context, "mark_model_consumed", mark)
    turn = context.begin_turn("test", turn_id="2026-10-06/17")
    await context.open_segments(CalendarDate(2026, 10, 6))
    events = RecordingObservations()
    provider = Scripted("fake")
    runner = LLMTaskRunner(
        models=ModelRegistry(
            [
                ModelSpec(
                    id="m",
                    adapter=AdapterKind.OPENAI_CHAT,
                    providers=(ModelProviderBinding("fake", "m"),),
                    context_window_tokens=100000,
                    capabilities=frozenset(
                        {ModelCapability.TEXT_INPUT, ModelCapability.TOOL_CALLING}
                    ),
                )
            ]
        ),
        providers=ProviderRegistry([provider]),
        tasks=_tasks(
            ModelChain(
                profile="framework",
                model_ids=("m",),
                retry_policy=RetryPolicy(max_cycles=1),
            )
        ),
        observations=events,
    )
    unit = Phase1Unit(
        context=context,
        action=_action_engine(),
        llm=runner,
        bus=SignalBus(),
        task_profile="framework",
    )
    scope = (
        RunScope()
        .push(RunLevel.AGENT, "root")
        .push(RunLevel.TURN, turn)
        .push(RunLevel.CYCLE, "1")
        .push(RunLevel.PHASE, "phase1")
    )
    if case in {"pressure_before", "pressure_after", "exhausted_after", "cancel_after"}:
        with pytest.raises(
            TaskCancelled if case == "cancel_after" else RuntimeException
        ) as error:
            await unit.run(scope=scope, cycle_id="1")
        if isinstance(error.value, RuntimeException):
            assert error.value.payload["kind"] == (
                "llm.model_chain_exhausted"
                if case == "exhausted_after"
                else "llm.model_context_pressure"
            )
    else:
        result = await unit.run(scope=scope, cycle_id="1")
        assert bool(result.selected_domains) == (case in ("direct", "supplement"))
        if case == "empty_second":
            assert result.failure and "set_milestone" in str(result.failure.feedback)
    assert context.working_snapshot()["milestones"] == (
        [{"key": "seen", "content": "Read the evidence"}]
        if case in ("direct", "supplement")
        else []
    )
    assert seen == (
        [] if case == "pressure_before" else [provider.requests[0].messages]
    )
    requests = [e.payload for e in events.events if e.name == "llm.model.request"]
    assert [p["attempt"] for p in requests] == (
        [1] if case in ("direct", "bad_first", "pressure_before") else [1, 2]
    )
    assert len({str(p["task_id"]) for p in requests}) == 1
