from __future__ import annotations

from tinysoul.kernel.context.budget import SegmentBudgetSpec

from pathlib import Path

import pytest

from tests.support.actions import sample_catalog
from tinysoul.infra import JsonObject, JsonValue
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.action import (
    ActionCall,
    ActionExecution,
    ActionExecutionContext,
    ActionFramework,
    ActionResultStatus,
)
from tinysoul.kernel.context import ContextEngineBuilder
from tinysoul.kernel.context.actions import ContextInspectExecutor
from tinysoul.kernel.context.runtime_bridge import RuntimeContextBridge
from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus
from tinysoul.plugins.session import SessionEngine, SessionSettings
from tinysoul.plugins.session.errors import (
    SessionInspectFailureReason,
    SessionInspectRequestError,
)
from tinysoul.plugins.session.projection import session_segment_registration
from tinysoul.plugins.session.records.models import (
    SessionOutputRecord,
)
from tinysoul.plugins.session.records.store import SessionStore
from tinysoul.plugins.session.services import SessionService
from tinysoul.runtime import RunScope

from .synthetic import SyntheticAction, completion

DAY = CalendarDay.parse("2026-07-25")


def test_note_navigation_uses_short_clues_not_the_lookup_corpus(tmp_path):
    from dataclasses import replace

    from tinysoul.kernel.context.builtin.trace import TraceEntry, TraceKind
    from tinysoul.llm import AssistantMessage, UserMessage
    from tinysoul.llm.protocol.tools import ToolCallRecord, ToolKind

    turn = completion(f"{DAY}/1")
    text = "Plan updated: todos: read=done."
    request = ToolCallRecord(
        "intent",
        "set_milestone",
        {"content": "x" * 500 + "lookup-tail"},
        ToolKind.CONTROL,
    )
    entries = (
        TraceEntry("1", TraceKind.PHASE_NOTE, UserMessage.from_text(text)),
        TraceEntry(
            "2",
            TraceKind.DECISION,
            AssistantMessage.from_text("Visible explanation", tool_calls=(request,)),
        ),
        TraceEntry(
            "3",
            TraceKind.PHASE_NOTE,
            UserMessage.from_json(
                {
                    "kind": "wait_resumed",
                    "job_id": "job-9",
                    "reason": "job",
                    "sequence": 19,
                }
            ),
        ),
    )
    session = _session(tmp_path)
    session.record_turn(
        replace(turn, trace=replace(turn.trace, entries=entries)),
        day=DAY,
        output=None,
        status=TurnOutcomeStatus.STOPPED,
        exhausted=False,
    )
    ref = "session:turn/" + turn.turn_id
    parent = _json_object_list(session.inspect(ref).to_json()["items"])
    clues = [
        v["clue"]
        for v in parent
        if v.get("kind") == "child" and "#note/" in str(v["ref"])
    ]
    assert (
        clues[0] == text
        and "set_milestone" in str(clues[1])
        and "lookup-tail" not in str(clues[1])
    )
    assert (
        "Visible explanation" in str(clues[1])
        and "job-9" in str(clues[2])
        and "sequence" not in str(clues[2])
    )
    assert session.inspect(ref + "#note/1", query="lookup-tail").items
    legacy = session.inspect(ref + "#note/2").items[0].unit.data
    assert isinstance(legacy["content"], dict) and legacy["content"]["sequence"] == 19


@pytest.mark.parametrize("filler", ["log output ", "日志详情"])
def test_excerpted_turn_retains_request_and_conclusion_at_both_levels(tmp_path, filler):
    from dataclasses import replace
    from tinysoul.infra.tokens import estimate_text_tokens
    from tinysoul.kernel.context import ContextTurnInput

    session = _session(tmp_path)
    body = filler * 2100
    source = completion(
        "2026-07-25/1",
        ask="Start investigation. " + body + " Diagnose the timeout?",
        actions=(
            SyntheticAction("core.ask", result={"question": "Which file?"}),
            SyntheticAction(
                "workspace.inspect", request={"ref": "workspace:report.md"}
            ),
        ),
        working={"milestones": [{"key": "diagnosis", "content": body}]},
    )
    reply = "Keep this whole reply " * 50
    source = replace(
        source,
        inputs=(
            *source.inputs,
            ContextTurnInput(
                input_id="reply",
                text=reply,
                received_at=2,
                reply_to="result_0",
            ),
        ),
    )
    output = "Finding: " + body + " Final conclusion."
    session.record_turn(
        source,
        day=DAY,
        output=SessionOutputRecord(text=output),
        status=TurnOutcomeStatus.ANSWERED,
        exhausted=False,
    )
    original = session.background_snapshot(DAY)
    # The L1 projection keeps milestones intact; account for them in the Turn budget.
    l1 = original.fit(estimate_text_tokens(body) + 2300)
    assert l1.levels() == (1,) and l1.tokens() <= estimate_text_tokens(body) + 2300
    turn = l1.items[-1]
    interactions = _json_object_list(turn.content["interactions"])
    for item in interactions:
        if item["role"] in ("user.input", "agent.output"):
            assert item["excerpted"] is True and "narrative" not in item
            assert estimate_text_tokens(str(item["text"])) <= 600
    for fact in (
        "Start investigation.",
        "Diagnose the timeout?",
        "Finding:",
        "Final conclusion.",
        "Which file?",
        reply.strip(),
    ):
        assert fact in turn.render()
    action_ref = turn.item_id + "#actions"
    assert action_ref in turn.render() and session.inspect(action_ref).items
    l2 = original.fit(550, previous=l1)
    assert l2.levels() == (2,) and l2.tokens() <= 550
    assert all(
        fact in l2.items[-1].render()
        for fact in (
            "Start investigation.",
            "Diagnose the timeout?",
            "Finding:",
            "Final conclusion.",
        )
    )
    milestone = _json_object_list(l2.items[-1].content["milestones"])[0]
    assert estimate_text_tokens(str(milestone["content"])) <= 50
    assert original.fit(24000, previous=l2).levels() == (2,)
    saved = session.inspect("session:turn/2026-07-25/1#output")
    assert saved.items[0].unit.data["text"] == output


def test_background_is_clean_and_inspect_expands_turn_actions(tmp_path: Path) -> None:
    session = _session(tmp_path)
    session.record_turn(
        completion(
            "2026-07-25/1009",
            ask="create a report",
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
                    result={"attempted": True},
                    failure_reason="provider_unavailable",
                ),
            ),
        ),
        day=DAY,
        output=SessionOutputRecord(
            text="report created",
            references=("workspace:report.md",),
        ),
        status=TurnOutcomeStatus.ANSWERED,
        exhausted=False,
    )

    background = session.background_snapshot(DAY)
    assert background.items[0].content["total_turns"] == 1
    rendered_turn = background.items[1].render()
    assert "\n\n" in rendered_turn
    assert "\\n\\n" not in rendered_turn
    item = background.items[1].content
    assert item["ref"] == "session:turn/2026-07-25/1009"
    assert item["status"] == "answered"
    interactions = _json_object_list(item["interactions"])
    assert interactions[0]["role"] == "user.input"
    assert interactions[0]["text"] == "create a report"
    assert interactions[-1]["role"] == "agent.output"
    assert interactions[-1]["text"] == "report created"
    locator = _json_object_list(interactions[-1]["references"])[0]
    assert locator["target_ref"] == "workspace:report.md" and locator[
        "source_day"
    ] == str(DAY)
    assert [
        value["outcome"] for value in interactions if value["role"] == "agent.action"
    ] == ["success", "failed"]
    action_results = [
        value["result"] for value in interactions if value["role"] == "agent.action"
    ]
    assert action_results == [{"written": True}, {"attempted": True}]
    assert "trace" not in item
    assert "revision" not in item

    turn = (session.inspect("session:turn/2026-07-25/1009")).to_json()
    content = _json_object_list(turn["items"])
    turn_actions = next(item for item in content if item.get("title") == "Actions")
    turn_action_ref = turn_actions["ref"]
    assert isinstance(turn_action_ref, str)
    assert turn_action_ref.endswith("#actions")

    actions = (session.inspect("session:turn/2026-07-25/1009#actions")).to_json()
    headers = _json_object_list(actions["items"])
    assert [header["clue"] for header in headers] == ["success", "failed"]
    failed = _json_object_list(
        (session.inspect(str(headers[1]["ref"]))).to_json()["items"]
    )[0]
    failure = _json_object(failed["failure"])
    assert failure["reason"] == "provider_unavailable"
    assert failed["result"] == {"attempted": True}

    leaf_ref = headers[0]["ref"]
    assert isinstance(leaf_ref, str)
    leaf = (session.inspect(leaf_ref)).to_json()
    detail = _json_object_list(leaf["items"])
    assert detail[0]["request"] == {"ref": "workspace:report.md"}
    assert detail[0]["result"] == {"written": True}


def test_saved_search_evidence_survives_inspect_paging_and_scoped_query(
    tmp_path: Path,
) -> None:
    from tinysoul.kernel.retrieval.contracts import (
        ContentUnit,
        SearchCandidate,
        SearchCoverage,
        SearchPage,
        SourceKind,
    )
    from tinysoul.kernel.retrieval.disclosure import project_candidate

    needle = "手续费为零"
    unsaved = "only in the original document"
    previews = []
    for name in ("transfer", "cash", "card", "wire"):
        ref = f"workspace:{name}.md"
        rate = needle if name == "wire" else "standard fee"
        text = f"{name}: " + "fee schedule; " * 9 + rate + " (see terms)" * 8 + unsaved
        unit = ContentUnit(name, ref, text)
        candidate = SearchCandidate(ref, f"Fees for {name}", (unit,))
        previews.append(project_candidate(candidate, len(text)))
    original = SearchPage(
        "workspace:", SourceKind.QUERY, tuple(previews), SearchCoverage(4, 4, 4, 0, 4, 4)
    )
    saved = original.recollection()
    rows = _json_object_list(saved["selected"])
    assert needle in str(rows[-1]["excerpt"])
    session = _session(tmp_path)
    turn_id = f"{DAY}/1"
    action = SyntheticAction(
        "workspace.search", result=saved, references=tuple(item.ref for item in previews)
    )
    session.record_turn(
        completion(turn_id, actions=(action,)),
        day=DAY,
        output=None,
        status=TurnOutcomeStatus.STOPPED,
        exhausted=False,
    )

    # Open the persisted record afresh; the Workspace documents are not needed.
    reader = _session(tmp_path, max_inspect_chars=1024)
    leaf = f"session:turn/{turn_id}#action/0"
    background = reader.background_snapshot(DAY).items[-1].render()
    assert previews[0].ref in background and needle not in background
    hit = reader.inspect(leaf, query=needle)
    assert [item.unit.ref for item in hit.items] == [leaf]
    assert needle in hit.model_text
    assert not reader.inspect(leaf, query=unsaved).items

    page = reader.inspect(leaf)
    assert page.next_continuation is not None
    parts = []
    while True:
        for item in _json_object_list(page.to_json()["items"]):
            body = item.get("text", item.get("narrative"))
            assert isinstance(body, str) and body in page.model_text
            parts.append(body)
        if page.next_continuation is None:
            break
        page = reader.inspect(leaf, continuation=page.next_continuation)
    body = "".join(parts)
    position = 0
    for row in rows:
        for key in ("title", "ref", "excerpt"):
            value = str(row[key])
            position = body.index(value, position) + len(value)
    assert unsaved not in body


def test_inspect_uses_opaque_continuation_for_oversized_content(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path, max_inspect_chars=1024)
    session.record_turn(
        completion("2026-07-25/1012", ask="q" * 3000),
        day=DAY,
        output=SessionOutputRecord(text="a" * 3000),
        status=TurnOutcomeStatus.ANSWERED,
        exhausted=False,
    )

    first = (session.inspect("session:turn/2026-07-25/1012#input/0")).to_json()
    token = first["next_continuation"]
    assert isinstance(token, str) and token.startswith("v1.")
    assert _json_object_list(first["items"])[0]["kind"] == "content_slice"
    assert "content_fragment" not in first
    assert "cursor" not in first
    second = (
        session.inspect(
            "session:turn/2026-07-25/1012#input/0",
            continuation=token,
        )
    ).to_json()
    fragment = _json_object_list(second["items"])[0]
    assert fragment["text"]

    with pytest.raises(SessionInspectRequestError) as mismatch:
        (session.inspect(None, continuation=token)).to_json()
    assert mismatch.value.reason is SessionInspectFailureReason.INVALID_CONTINUATION


def test_paginated_turn_retains_readable_children_and_action_leaves(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path, max_inspect_chars=1024)
    session.record_turn(
        completion(
            "2026-07-25/1005",
            ask="long input " * 300,
            working={"milestones": [{"state": "done", "text": "report created"}]},
            actions=tuple(
                SyntheticAction(
                    "workspace.inspect",
                    request={"part": index},
                    result={"read": True},
                    references=("workspace:report.md",),
                )
                for index in range(6)
            ),
        ),
        day=DAY,
        output=SessionOutputRecord(text="done"),
        status=TurnOutcomeStatus.ANSWERED,
        exhausted=False,
    )

    def children(ref: str) -> list[str]:
        page = (session.inspect(ref)).to_json()
        assert "next_continuation" in page
        result: list[str] = []
        while True:
            result.extend(
                str(item["ref"])
                for item in _json_object_list(page["items"])
                if item.get("kind") == "child" or item.get("source_kind") == "child"
            )
            token = page.get("next_continuation")
            if token is None:
                return result
            assert isinstance(token, str)
            page = (session.inspect(ref, continuation=token)).to_json()

    turn_children = children("session:turn/2026-07-25/1005")
    assert {ref.partition("#")[2] for ref in turn_children} == {
        "input/0",
        "actions",
        "output",
        "working",
        "resource/0",
    }
    action_collection = next(ref for ref in turn_children if ref.endswith("#actions"))
    actions = children(action_collection)
    assert len(actions) == 6
    for ref in (*turn_children, *actions):
        page = (session.inspect(ref)).to_json()
        assert page["items"] or "content_fragment" in page
    for index, ref in enumerate(actions):
        detail = _json_object_list((session.inspect(ref)).to_json()["items"])[0]
        assert detail["request"] == {"part": index}
        assert detail["result"] == {"read": True}
        assert detail["references"] == ["workspace:report.md"]


def test_map_preserves_all_facts_when_background_is_bounded(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path, max_background_tokens=512)
    for index in range(3):
        session.record_turn(
            completion(f"2026-07-25/{index + 1}", ask=f"question {index}"),
            day=DAY,
            output=SessionOutputRecord(text="x" * 1000),
            status=TurnOutcomeStatus.ANSWERED,
            exhausted=False,
        )

    root = (session.inspect("session:history")).to_json()
    nodes = _json_object_list(root["items"])
    turns = [node for node in nodes if node["kind"] == "child"]
    assert [node["ref"] for node in turns] == [
        f"session:turn/2026-07-25/{index + 1}" for index in range(3)
    ]
    edges = [node for node in nodes if node["kind"] == "relation"]
    assert len([edge for edge in edges if edge["relation"] == "precedes"]) == 2
    assert all(edge["basis"] == "fact" for edge in edges)
    assert not (session.root / "summaries").exists()

    background = session.background_snapshot(DAY)
    head = background.items[0].content
    assert head["ref"] == "session:map"
    assert head["total_turns"] == 3 and head["history"] == "session:history"
    assert background.tokens() <= 512


def test_reconcile_adopts_an_uncommitted_turn_record(tmp_path: Path) -> None:
    session = _session(tmp_path)
    record = completion("2026-07-25/1013")
    from tinysoul.plugins.session.completion import project_turn_record

    store = SessionStore(root=session.root)
    store.save_record_if_absent(
        project_turn_record(
            record,
            day=DAY,
            output=None,
            status=TurnOutcomeStatus.EXHAUSTED,
            exhausted=True,
        )
    )

    result = session.reconcile_active()
    assert result.adopted_turn_refs == ("session:turn/2026-07-25/1013",)
    nodes = _json_object_list((session.inspect("session:history")).to_json()["items"])
    assert nodes[0]["ref"] == "session:turn/2026-07-25/1013"


def test_inspect_rejects_record_outside_authoritative_graph(tmp_path: Path) -> None:
    session = _session(tmp_path)
    for turn_id in ("2026-07-25/1", "2026-07-25/2"):
        session.record_turn(
            completion(turn_id),
            day=DAY,
            output=None,
            status=TurnOutcomeStatus.EXHAUSTED,
            exhausted=True,
        )
    from tinysoul.plugins.session.completion import project_turn_record

    orphan_ref = "session:turn/2026-07-25/1004"
    SessionStore(root=session.root).save_record_if_absent(
        project_turn_record(
            completion("2026-07-25/1004"),
            day=DAY,
            output=None,
            status=TurnOutcomeStatus.STOPPED,
            exhausted=False,
        )
    )

    with pytest.raises(SessionInspectRequestError) as raised:
        (session.inspect(orphan_ref)).to_json()

    assert raised.value.reason is SessionInspectFailureReason.UNKNOWN_REF


async def test_session_inspect_executor_returns_foldable_origin(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path, max_inspect_chars=1024)
    session.record_turn(
        completion("2026-07-25/1011", ask="q" * 3000),
        day=DAY,
        output=None,
        status=TurnOutcomeStatus.EXHAUSTED,
        exhausted=True,
    )
    catalog = sample_catalog()
    action = catalog.get_action("core.context.inspect")
    execution = ActionExecution(
        action=action,
        call=ActionCall(
            call_id="call_inspect",
            action_name=action.name,
            params={"ref": "session:turn/2026-07-25/1011"},
            sequence=1,
        ),
        framework=ActionFramework(
            invoke_id="invoke_inspect",
            batch_id="batch_inspect",
            scope=RunScope(),
            domain="core",
        ),
    )
    context = ContextEngineBuilder(system_text="identity").build()
    context.register_segment(session_segment_registration(SessionService(session)))
    context.begin_turn("inspect prior turn", turn_id="2026-07-25/323")
    await context.open_segments(DAY.value)
    result = await ContextInspectExecutor(
        context,
        runtime_bridge=RuntimeContextBridge(),
    ).execute(execution, ActionExecutionContext())
    await context.close_segments()
    assert result.status is ActionResultStatus.SUCCESS
    assert result.trace_projection is not None
    assert result.trace_projection.origin_refs == ("session:turn/2026-07-25/1011",)
    assert "next_continuation" in result.payload
    assert "next_continuation" not in result.trace_projection.canonical_payload


async def test_session_segment_is_fixed_and_seals_references_not_history(
    tmp_path: Path,
) -> None:
    from tinysoul.kernel.context.errors import ContextInspectRequestError

    session = _session(tmp_path)
    session.record_turn(
        completion("2026-07-25/1006", ask="private prior body"),
        day=DAY,
        output=SessionOutputRecord(text="prior answer"),
        status=TurnOutcomeStatus.ANSWERED,
        exhausted=False,
    )
    context = ContextEngineBuilder(system_text="identity").build()
    context.register_segment(session_segment_registration(SessionService(session)))
    context.begin_turn("next", turn_id="2026-07-25/352")
    await context.open_segments(DAY.value)
    sealed = context.segment_snapshot("session")
    assert sealed["refs"] == ["session:turn/2026-07-25/1006"]
    assert "private prior body" not in str(sealed)
    assert ((await context.inspect("session:map")).to_json())["kind"] == "session_map"
    with pytest.raises(ContextInspectRequestError):
        (await context.inspect("session:turn/2026-07-25/1003")).to_json()
    session.record_turn(
        completion("2026-07-25/1001"),
        day=DAY,
        output=None,
        status=TurnOutcomeStatus.STOPPED,
        exhausted=False,
    )
    assert context.segment_snapshot("session") == sealed
    fixed_map = (await context.inspect("session:history")).to_json()
    assert "session:turn/2026-07-25/1006" in str(fixed_map)
    assert "session:turn/2026-07-25/1001" not in str(fixed_map)
    with pytest.raises(ContextInspectRequestError):
        (await context.inspect("session:turn/2026-07-25/1001")).to_json()
    await context.close_segments()


def test_session_map_relates_occurrences_and_shared_resources(tmp_path: Path) -> None:
    session = _session(tmp_path)
    session.record_turn(
        completion(
            "2026-07-25/1002",
            actions=(
                SyntheticAction(
                    "workspace.inspect",
                    result={"read": True},
                    references=("workspace:report.md",),
                ),
                SyntheticAction(
                    "workspace.inspect",
                    result={"read": True},
                    references=("workspace:report.md",),
                ),
            ),
        ),
        day=DAY,
        output=None,
        status=TurnOutcomeStatus.STOPPED,
        exhausted=False,
    )
    nodes = _json_object_list(
        (session.inspect("session:turn/2026-07-25/1002")).to_json()["items"]
    )
    resources = [
        node
        for node in nodes
        if node["kind"] == "child" and "#resource/" in str(node["ref"])
    ]
    actions = _json_object_list(
        (session.inspect("session:turn/2026-07-25/1002#actions")).to_json()["items"]
    )
    edges = [node for node in nodes if node["kind"] == "relation"]
    assert len(resources) == 1
    assert len({action["ref"] for action in actions}) == 2
    assert all(
        any(
            edge["relation"] == "contains" and edge["target"] == action["ref"]
            for edge in edges
        )
        for action in actions
    )
    assert len([edge for edge in edges if edge["relation"] == "references"]) == 2
    assert all(edge["basis"] == "fact" for edge in edges)


def test_map_rebuilds_replies_and_preserves_historical_resource_binding(
    tmp_path: Path,
) -> None:
    from dataclasses import replace

    from tinysoul.kernel.context import ContextTurnInput

    session = _session(tmp_path)
    source = completion(
        "2026-07-25/1000",
        working={"milestones": [{"state": "blocked", "text": "Needs input"}]},
        actions=(
            SyntheticAction("core.ask", result={"question": "Which file?"}),
            SyntheticAction("core.reason", request={"intent": "Compare inputs"}),
            SyntheticAction(
                "workspace.inspect",
                result={"read": True},
                references=("workspace:report.md",),
            ),
        ),
    )
    source = replace(
        source,
        inputs=(
            source.inputs[0],
            ContextTurnInput(
                text="Report", received_at=2, input_id="reply", reply_to="result_0"
            ),
            ContextTurnInput(text="Keep it brief", received_at=3, input_id="append"),
        ),
    )
    session.record_turn(
        source, day=DAY, output=None, status=TurnOutcomeStatus.STOPPED, exhausted=False
    )
    # No graph database is needed: a fresh owner derives the same relation.
    rebuilt = _session(tmp_path)
    nodes = _json_object_list(
        (rebuilt.inspect("session:turn/2026-07-25/1000")).to_json()["items"]
    )
    reply = next(node for node in nodes if node.get("relation") == "replies_to")
    assert reply["source"] == "session:turn/2026-07-25/1000#input/1"
    assert reply["target"] == "session:turn/2026-07-25/1000#action/0"
    detail = _json_object_list(
        (rebuilt.inspect(str(reply["source"]))).to_json()["items"]
    )[0]
    assert detail["text"] == "Report"
    working = _json_object_list(
        (rebuilt.inspect("session:turn/2026-07-25/1000#working")).to_json()["items"]
    )[0]
    assert working["working"] == source.working
    locator = next(
        node
        for node in nodes
        if node["kind"] == "child" and "#resource/" in str(node["ref"])
    )
    resource = _json_object_list(
        (rebuilt.inspect(str(locator["ref"]))).to_json()["items"]
    )[0]
    assert resource["source_day"] == str(DAY)
    archive = (tmp_path / "archive" / "session").resolve()
    rebuilt.archive_day(DAY, target=archive)
    next_day = CalendarDay.parse("2026-07-26")
    rebuilt.initialize_day(next_day)
    with pytest.raises(SessionInspectRequestError):
        (rebuilt.inspect(str(resource["ref"]))).to_json()
    historical = rebuilt.archive_view(DAY, root=archive)
    assert (
        _json_object_list(
            (historical.inspect(str(resource["ref"]))).to_json()["items"]
        )[0]
        == resource
    )


def test_archive_snapshot_contains_only_validated_roots(tmp_path: Path) -> None:
    session = _session(tmp_path)
    session.record_turn(
        completion("2026-07-25/1010"),
        day=DAY,
        output=SessionOutputRecord(text="done"),
        status=TurnOutcomeStatus.ANSWERED,
        exhausted=False,
    )
    archive = (tmp_path / "archive" / "session").resolve()
    session.archive_day(DAY, target=archive)
    snapshot = session.archive_snapshot(DAY, root=archive)
    assert snapshot.refs == ("session:turn/2026-07-25/1010",)
    assert snapshot.has_facts


def test_hierarchical_map_query_is_scoped_and_continuation_bound(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path, max_inspect_chars=2048)
    for index in range(35):
        session.record_turn(
            completion(
                f"2026-07-25/{index + 1}", ask=f"needle {index}: " + "body " * 80
            ),
            day=DAY,
            output=None,
            status=TurnOutcomeStatus.STOPPED,
            exhausted=False,
        )
    root = _json_object_list((session.inspect("session:history")).to_json()["items"])
    groups = [str(item["ref"]) for item in root if item["kind"] == "child"]
    assert groups == ["session:history/0", "session:history/16", "session:history/32"]
    dated = f"session:history/{DAY}"
    assert [item.unit.ref for item in session.inspect(dated).items] == [
        f"{dated}/{index}" for index in (0, 16, 32)
    ]
    assert [item.unit.ref for item in session.inspect(f"{dated}/16", query="needle 22:").items] == [
        f"session:turn/{DAY}/23#input/0"
    ]
    refs: list[str] = []
    edges: list[tuple[str, str]] = []
    for group in groups:
        token = None
        while True:
            page = (session.inspect(group, continuation=token)).to_json()
            refs.extend(
                str(item["ref"])
                for item in _json_object_list(page["items"])
                if item.get("kind") == "child" or item.get("source_kind") == "child"
            )
            edges.extend(
                (str(item["source"]), str(item["target"]))
                for item in _json_object_list(page["items"])
                if item.get("relation") == "precedes"
            )
            token = page.get("next_continuation")
            if token is None:
                break
            assert isinstance(token, str)
    assert refs == [f"session:turn/2026-07-25/{index + 1}" for index in range(35)]
    assert edges == list(zip(refs, refs[1:]))
    found = _json_object_list(
        (session.inspect("session:history/16", query="needle 22:")).to_json()["items"]
    )
    assert [item["ref"] for item in found] == ["session:turn/2026-07-25/23#input/0"]
    assert (session.inspect("session:history/0", query="needle 22:")).to_json()[
        "items"
    ] == []
    result = (session.inspect("session:map", query="needle")).to_json()
    token = result["next_continuation"]
    assert isinstance(token, str)
    with pytest.raises(SessionInspectRequestError):
        (session.inspect("session:map", query="another", continuation=token)).to_json()


async def test_dated_inspection_is_scoped_and_never_installs_another_day(tmp_path):
    from tinysoul.kernel.context.errors import ContextInspectFailureReason, ContextInspectRequestError
    from tinysoul.plugins.session.projection import SessionSegment

    old = _session(tmp_path / "old", max_inspect_chars=1024)
    old.record_turn(
        completion(f"{DAY}/1", ask="original " * 300),
        day=DAY, output=None, status=TurnOutcomeStatus.STOPPED, exhausted=False,
    )
    archived = old.archive_view(DAY, root=old.root)
    today = CalendarDay.parse("2026-07-26")
    owner = SessionEngine(SessionSettings(root=tmp_path / "today"))
    owner.initialize_day(today)
    view = owner.snapshot_view(today)
    background = view.background_snapshot(today)
    current = SessionSegment(
        SessionService(view), background, today, view=view,
        history=lambda day: archived if day == DAY else None,
    )
    restricted = SessionSegment(SessionService(view), background, today, view=view)
    leaf = f"session:turn/{DAY}/1#input/0"
    page = await current.inspect(leaf)
    assert page.next_continuation and "original" in page.model_text
    resumed = await current.inspect(leaf, continuation=page.next_continuation)
    assert resumed.items[0].start == page.items[-1].end
    assert (await current.inspect("session:history")).items == ()
    assert current.seal()["refs"] == []
    for segment, ref in (
        (restricted, leaf),
        (current, "session:history/2026-07-27"),
        (current, "session:history/2026-07-24"),
    ):
        with pytest.raises(ContextInspectRequestError) as error:
            await segment.inspect(ref)
        assert error.value.reason is ContextInspectFailureReason.UNKNOWN_REF
    with pytest.raises(ContextInspectRequestError) as invalid:
        await current.inspect("session:history/2026-02-31")
    assert invalid.value.reason is ContextInspectFailureReason.INVALID_REF


async def test_session_reclaim_is_governed_by_its_own_watermark(tmp_path: Path) -> None:
    from tinysoul.kernel.context.segments import TurnInfo
    from tinysoul.plugins.session.projection import SessionSegmentProvider

    session = _session(tmp_path, max_background_tokens=4000)
    provider = SessionSegmentProvider(SessionService(session))
    minimal = await provider.open(TurnInfo("empty", DAY.value))
    assert minimal.compress_to(0).reclaimed_tokens == 0
    for index in range(8):
        session.record_turn(
            completion(f"2026-07-25/{index + 1}", ask="question " * 120),
            day=DAY,
            output=None,
            status=TurnOutcomeStatus.STOPPED,
            exhausted=False,
        )
    view = await provider.open(TurnInfo("next", DAY.value))
    before = view.seal()
    assert view.compress_to(0).reclaimed_tokens > 0
    assert view.compress_to(0).reclaimed_tokens == 0
    assert view.seal() == before
    assert "question" in str(
        (await view.inspect("session:turn/2026-07-25/1#input/0")).to_json()
    )


def test_inspect_history_compacts_whole_reading_facts_and_preserves_intent(
    tmp_path: Path,
) -> None:
    from tinysoul.kernel.retrieval.disclosure import DisclosureUnit, InspectPage

    ref = "workspace:docs"
    units = tuple(
        DisclosureUnit(f"{ref}/chapter-{i}.md", f"Chapter {i}", "Evidence " * 10)
        for i in range(25)
    )
    page = InspectPage(
        ref,
        "Audit documentation",
        "directory",
        tuple(unit.select(0, len(unit.text)) for unit in units),
        "old-token",
    )
    canonical = page.canonical_payload
    session = _session(tmp_path)
    session.record_turn(
        completion(
            "2026-07-25/1010",
            actions=(
                SyntheticAction(
                    "workspace.inspect",
                    request={
                        "ref": ref,
                        "view": "directory",
                        "continuation": "old-token",
                    },
                    result=canonical,
                    references=(ref,),
                ),
            ),
        ),
        day=DAY,
        output=None,
        status=TurnOutcomeStatus.STOPPED,
        exhausted=False,
    )
    original = session.background_snapshot(DAY)
    turn = next(item for item in original.items if item.item_id.endswith("/1010"))
    interactions = _json_object_list(turn.content["interactions"])
    action = interactions[-1]
    reduced = _json_object(action["result"])
    assert action["request"] == {"ref": ref, "view": "directory"}
    assert "result_excerpt" not in action and "request_excerpt" not in action
    assert reduced["item_count"] == 25 and reduced["has_more"] is True
    assert len(_json_object_list(reduced["coverage"])) < len(
        _json_object_list(canonical["coverage"])
    )
    assert ref in turn.render() and "Audit documentation" in turn.render()
    assert "old-token" not in turn.render()
    budget = original.tokens() - 1
    compact = original.fit(budget)
    assert compact.tokens() <= budget
    saved = session.inspect("session:turn/2026-07-25/1010#action/0").items[0].unit.data
    assert saved["result"] == canonical


def _session(
    tmp_path: Path,
    *,
    max_background_tokens: int = 24000,
    max_inspect_chars: int = 8000,
) -> SessionEngine:
    session = SessionEngine(
        SessionSettings(
            root=tmp_path / "runtime" / "session",
            context=SegmentBudgetSpec.fixed(
                max_background_tokens, 0.65
            ),
            max_inspect_chars=max_inspect_chars,
        )
    )
    session.initialize_day(DAY)
    return session


def _json_object(value: JsonValue) -> JsonObject:
    assert isinstance(value, dict)
    return value


def _json_object_list(value: JsonValue) -> list[JsonObject]:
    assert isinstance(value, list)
    return [_json_object(item) for item in value]
