from __future__ import annotations

from dataclasses import replace

import pytest

from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.action import ActionResultStatus
from tinysoul.kernel.action.call import ExecutionState
from tinysoul.kernel.context.builtin.trace import SealedTurnTrace
from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus
from tinysoul.plugins.session.completion import project_turn_record
from tinysoul.plugins.session.records.models import (
    SessionActionOutcome,
    SessionOutputRecord,
)
from tinysoul.plugins.session.views.navigation import project_relations, resource_locator

from .synthetic import SyntheticAction, completion

DAY = CalendarDay.parse("2026-07-25")


@pytest.mark.parametrize(
    ("ref", "locator"),
    [
        (
            "workspace:report.md#L1-L3",
            {"ref": "workspace:report.md#L1-L3", "day": str(DAY)},
        ),
        ("memory:latest", {"ref": "memory:daily/2026-07-24"}),
        ("memory:latest#notes", {"ref": "memory:daily/2026-07-24#notes"}),
        ("memory:current#notes", None),
    ],
)
def test_output_citation_preserves_recorded_binding_and_fragment(ref, locator) -> None:
    facts = replace(
        completion("2026-07-25/10"),
        segments={
            "memory": {
                "resolved_references": {
                    "memory:latest": {"ref": "memory:daily/2026-07-24"},
                }
            }
        },
    )
    record = project_turn_record(
        facts,
        day=DAY,
        output=SessionOutputRecord(text=f"See [source]({ref}).", references=(ref,)),
        exhausted=False,
        status=TurnOutcomeStatus.ANSWERED,
    )
    occurrence = resource_locator(record, ref)
    assert occurrence["target_ref"] == ref
    if locator is None:
        assert occurrence["unresolved_origin"] is True
        assert "locator" not in occurrence
    else:
        assert occurrence["locator"] == locator
    assert any(
        edge["source"] == record.ref + "#output"
        and edge["target"] == occurrence["ref"]
        and edge["relation"] == "references"
        for edge in project_relations(record)
    )


@pytest.mark.parametrize(
    "status",
    [ActionResultStatus.SUCCESS, ActionResultStatus.FAILED, ActionResultStatus.TIMEOUT],
)
@pytest.mark.parametrize("published", [False, True])
def test_answer_interaction_only_deduplicates_published_success(status, published):
    from tinysoul.plugins.session.views.interaction import (
        InteractionRole,
        project_interactions,
    )

    facts = completion(
        "2026-07-25/10",
        actions=(
            SyntheticAction("core.answer", result={"text": "answer"}, status=status),
        ),
    )
    record = project_turn_record(
        facts,
        day=DAY,
        output=SessionOutputRecord("answer") if published else None,
        exhausted=False,
        status=TurnOutcomeStatus.ANSWERED if published else TurnOutcomeStatus.CANCELLED,
    )
    interactions = project_interactions(record)
    actions = [item for item in interactions if item.role is InteractionRole.ACTION]
    assert bool(actions) == (not published or status is not ActionResultStatus.SUCCESS)
    if status is not ActionResultStatus.SUCCESS:
        assert actions[0].content["failure"]


@pytest.mark.parametrize(
    "state",
    [ExecutionState.CANCELLED, ExecutionState.NOT_EXECUTED, ExecutionState.UNKNOWN],
)
def test_unsettled_answer_keeps_execution_fact_without_inventing_result(state):
    from tinysoul.plugins.session.views.interaction import (
        InteractionRole,
        project_interactions,
    )

    facts = completion("2026-07-25/10", actions=(SyntheticAction("core.answer"),))
    fact = replace(facts.trace.actions[0], state=state, result=None)
    facts = replace(facts, trace=replace(facts.trace, actions=(fact,)))
    record = project_turn_record(
        facts, day=DAY, output=None, exhausted=False, status=TurnOutcomeStatus.CANCELLED
    )
    action = next(
        item
        for item in project_interactions(record)
        if item.role is InteractionRole.ACTION
    )
    assert action.content["outcome"] == state.value
    assert action.content["result"] == {}


async def test_ordered_facts_survive_parallel_completion_and_session_reopen(
    tmp_path,
) -> None:
    from tinysoul.kernel.action.call import ActionCall, ActionFramework, ExecutionFact
    from tinysoul.kernel.action.result import ActionResult
    from tinysoul.kernel.context import (
        ContextEngineBuilder,
        build_input_append_signal,
        build_trace_phase_note_signal,
    )
    from tinysoul.kernel.context.builtin.trace import TraceFactKind
    from tinysoul.plugins.session import SessionEngine, SessionSettings
    from tinysoul.plugins.session.records.store import SessionStore
    from tinysoul.runtime import RunLevel, RunScope, SignalBus

    context = ContextEngineBuilder(system_text="test").build()
    turn_id = context.begin_turn("start", turn_id="2026-07-25/1000")
    await context.open_segments(DAY.value)
    scope = RunScope().push(RunLevel.TURN, turn_id)
    calls = tuple(
        ActionCall(f"call_{i}", "test.run", {"task": i}, sequence=i + 1)
        for i in range(5)
    )
    context.register_action_calls(calls, cycle_id="cycle_1")
    frames = tuple(
        ActionFramework(
            invoke_id=f"invoke_{i}",
            batch_id="batch",
            scope=scope,
            domain="test",
            turn_id=turn_id,
            cycle_id="cycle_1",
        )
        for i in range(5)
    )
    for call, frame in zip(calls[:4], frames[:4]):
        context.record_execution(ExecutionFact(call, frame, ExecutionState.STARTED))

    def settle(index: int) -> None:
        call, frame = calls[index], frames[index]
        result = ActionResult.success(
            call_id=call.call_id,
            action_name=call.action_name,
            invoke_id=frame.invoke_id,
            batch_id="batch",
            domain="test",
            sequence=call.sequence,
            payload={"done": index},
        )
        context.record_execution(
            ExecutionFact(call, frame, ExecutionState.SETTLED, result)
        )

    settle(1)
    bus = SignalBus()
    bus.emit(
        build_input_append_signal(
            "changed request",
            input_id="append",
            admission_sequence=4,
            received_at=42,
            scope=scope,
            source="test",
        )
    )
    bus.emit(
        build_trace_phase_note_signal(
            {
                "kind": "environment_event",
                "payload": {"job_id": "job-1", "state": "completed"},
            },
            scope=scope,
            source="test",
        )
    )
    await context.consume_signals(bus)
    context.merge_pending_inputs()
    settle(0)
    for index, state in ((2, ExecutionState.CANCELLED), (3, ExecutionState.UNKNOWN)):
        context.record_execution(ExecutionFact(calls[index], frames[index], state))
    context.compress(required_tokens=100000)
    source = context.end_turn()
    await context.close_segments()

    session = SessionEngine(SessionSettings(root=tmp_path / "session"))
    session.initialize_day(DAY)
    session.record_turn(
        source,
        day=DAY,
        output=SessionOutputRecord(text="final-answer-marker"),
        exhausted=False,
        status=TurnOutcomeStatus.ANSWERED,
    )
    stored = SessionStore(root=session.root).load_record("session:turn/2026-07-25/1000")
    settled = [
        item.ref
        for item in stored.timeline
        if item.kind is TraceFactKind.ACTION_SETTLED
    ]
    assert settled == [
        "session:turn/2026-07-25/1000#action/1",
        "session:turn/2026-07-25/1000#action/0",
    ]
    visible = next(
        index
        for index, item in enumerate(stored.timeline)
        if item.kind is TraceFactKind.INPUT_VISIBLE and item.ref.endswith("#input/1")
    )
    settlements = [
        index
        for index, item in enumerate(stored.timeline)
        if item.kind is TraceFactKind.ACTION_SETTLED
    ]
    assert settlements[0] < visible < settlements[1]
    admitted = next(item for item in stored.timeline if item.admission_sequence == 4)
    assert admitted.ref.endswith("#input/1")
    assert stored.inputs[1].received_at == 42
    assert [item.outcome.value for item in stored.actions[2:]] == [
        "cancelled",
        "unknown",
        "not_executed",
    ]
    assert all(not item.result for item in stored.actions[2:])
    assert len(stored.notes) == 1 and "job-1" in str(stored.notes[0])
    assert "done" not in str(stored.notes)  # No second copy of Action results.
    assert (session.inspect("session:turn/2026-07-25/1000#timeline")).to_json()["items"]
    assert (
        session.inspect("session:turn/2026-07-25/1000#timeline", query="job-1")
    ).to_json()["items"]
    assert (
        session.inspect("session:turn/2026-07-25/1000", query="final-answer-marker")
    ).to_json()["items"]
    assert not (
        session.inspect(
            "session:turn/2026-07-25/1000#timeline", query="final-answer-marker"
        )
    ).to_json()["items"]


def test_completion_projects_typed_action_business_facts() -> None:
    source = completion(
        "2026-07-25/1002",
        ask="write the report",
        actions=(
            SyntheticAction(
                "workspace.compose",
                request={"ref": "workspace:report.md"},
                result={"written": True},
                references=("workspace:report.md",),
            ),
            SyntheticAction(
                "web.search",
                status=ActionResultStatus.FAILED,
                failure_reason="provider_unavailable",
            ),
        ),
    )

    record = project_turn_record(
        source,
        day=DAY,
        output=SessionOutputRecord(text="done"),
        status=TurnOutcomeStatus.ANSWERED,
        exhausted=False,
    )

    assert record.ref == "session:turn/2026-07-25/1002"
    assert [item.outcome for item in record.actions] == [
        SessionActionOutcome.SUCCESS,
        SessionActionOutcome.FAILED,
    ]
    assert record.actions[0].result == {"written": True}
    assert record.actions[0].references == ("workspace:report.md",)
    assert record.actions[1].failure is not None
    assert record.actions[1].failure.reason == "provider_unavailable"


def test_completion_does_not_reconstruct_actions_from_message_pairing() -> None:
    source = completion(
        "2026-07-25/1003",
        actions=(SyntheticAction("workspace.inspect"),),
    )
    broken = replace(
        source,
        trace=SealedTurnTrace(
            turn_id=source.turn_id,
            entries=source.trace.entries[:-1],
            actions=source.trace.actions,
        ),
    )

    record = project_turn_record(
        broken, day=DAY, output=None, exhausted=True, status=TurnOutcomeStatus.EXHAUSTED
    )
    assert len(record.actions) == 1
    assert record.actions[0].outcome is SessionActionOutcome.SUCCESS


@pytest.mark.parametrize(
    "state",
    [
        ExecutionState.CANCELLED,
        ExecutionState.NOT_EXECUTED,
        ExecutionState.UNKNOWN,
    ],
)
def test_completion_preserves_interruption_without_fabricated_result(state) -> None:
    source = completion(
        "2026-07-25/1001", actions=(SyntheticAction("workspace.compose"),)
    )
    source = replace(
        source,
        trace=replace(
            source.trace,
            actions=(replace(source.trace.actions[0], state=state, result=None),),
        ),
    )
    record = project_turn_record(
        source, day=DAY, output=None, exhausted=False, status=TurnOutcomeStatus.STOPPED
    )
    assert record.actions[0].outcome.value == state.value
    assert record.actions[0].failure is None
    assert record.actions[0].result == {}
