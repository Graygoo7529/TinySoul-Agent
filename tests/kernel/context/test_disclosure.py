from datetime import date

import pytest

from tinysoul.infra.references import ReferenceResolver
from tinysoul.kernel.context import ContextEngineBuilder, build_trace_phase_note_signal
from tinysoul.kernel.context.errors import ContextInspectRequestError
from tinysoul.kernel.retrieval.contracts import (
    OperationKind,
    QuerySource,
    RetrievalRequest,
    SourceKind,
    TextQuery,
)
from tinysoul.kernel.retrieval.operations import SearchSession
from tinysoul.kernel.retrieval.policy import RetrievalPolicy
from tinysoul.runtime import RunLevel, RunScope, SignalBus


def test_semantic_pages_preserve_long_question_and_business_content_with_real_coverage():
    from tinysoul.infra.continuation import OpaqueContinuationCodec
    from tinysoul.infra.json import dumps_json
    from tinysoul.kernel.context.disclosure import fact_unit
    from tinysoul.kernel.retrieval.disclosure import DisclosurePage

    ref = "session:turn/2026-10-07/1#action/0"
    question = fact_unit(
        {
            "action": "core.ask",
            "result": {
                "details": "Keep the evidence. " * 150,
                "question": "Which version?",
                "options": [
                    {
                        "id": "full",
                        "label": "Full source",
                        "description": "Keep examples. " * 100,
                    }
                ],
            },
        },
        ref,
    )
    business = fact_unit(
        {"action": "external.query", "result": {"rows": ["row" * 500]}}, ref
    )
    source = DisclosurePage(ref, "session_actions", content=(question, business))
    codec = OpaqueContinuationCodec(owner="test", operation="inspect")
    token = None
    bodies = []
    for _ in range(100):
        page = source.render(codec=codec, max_chars=2048, continuation=token)
        assert len(dumps_json(page.to_json())) <= 2048
        assert len(page.model_text) <= 2048
        assert "content_fragment" not in page.to_json()
        assert "next_continuation" not in page.canonical_payload
        for part in page.items:
            bodies.append(part.unit.text[part.start : part.end])
            assert part.coverage["end"] == part.end
            assert part.coverage["complete"] == (
                part.start == 0 and part.end == len(part.unit.text)
            )
            assert part.unit.ref in page.recollection_text
            if part.unit is question and part.start >= question.sections[1][0]:
                assert (
                    "Full source [full]" in part.title or "Answer policy" in part.title
                )
        token = page.next_continuation
        if token is None:
            break
    else:
        pytest.fail("Disclosure did not finish")
    assert "".join(bodies) == question.text + business.text


def test_inspect_recollection_has_an_overall_budget_and_truthful_summary():
    from tinysoul.infra.continuation import OpaqueContinuationCodec
    from tinysoul.infra.json import dumps_json
    from tinysoul.kernel.retrieval.disclosure import (
        DisclosureHint,
        DisclosurePage,
        DocumentTextUnit,
        compact_recollection,
        render_recollection,
    )

    source = DisclosurePage(
        "workspace:docs",
        "directory",
        title="Documentation",
        children=tuple(
            DisclosureHint(
                f"workspace:docs/chapter-{index}.md",
                f"Chapter {index}",
                "Technical details " * 4,
            )
            for index in range(80)
        ),
    )
    codec = OpaqueContinuationCodec(owner="test", operation="inspect")
    page = source.render(codec=codec, max_chars=8000)
    canonical = page.canonical_payload
    assert canonical["item_count"] == len(page.items) > 10
    assert canonical["partial_count"] == 0
    assert canonical["has_more"] is True
    assert max(len(dumps_json(canonical)), len(page.recollection_text)) <= 1200
    coverage = canonical["coverage"]
    assert isinstance(coverage, list) and 0 < len(coverage) < len(page.items)
    original = [item.recollection() for item in page.items]
    assert all(item in original for item in coverage)
    reduced = compact_recollection(canonical, max_chars=400)
    assert reduced["item_count"] == canonical["item_count"]
    assert reduced["has_more"] is True and reduced["ref"] == source.ref
    assert len(render_recollection(reduced)) <= 400
    assert page.next_continuation is not None
    assert page.next_continuation not in dumps_json(canonical)

    unit = DocumentTextUnit.from_document(
        "workspace:book.md#L40-L400",
        "Chapter on citations",
        "evidence\n" * 600, "L40-L400",
    )
    page = DisclosurePage(unit.ref, "content", content=(unit,)).render(
        codec=codec, max_chars=2048
    )
    reduced = compact_recollection(page.canonical_payload, max_chars=100)
    spans = reduced["coverage"]
    assert isinstance(spans, list) and len(spans) == 1 and isinstance(spans[0], dict)
    assert spans[0]["ref"] == unit.ref and spans[0]["title"] == unit.title
    assert spans[0]["coverage"] == page.items[0].coverage
    assert reduced["item_count"] == reduced["partial_count"] == 1
    # An indivisible target and actual range outrank this intentionally tiny budget.
    assert len(render_recollection(reduced)) > 100


def test_context_date_filter_uses_installed_fact_dates():
    from tinysoul.kernel.context.disclosure import DisclosureSearchEntry
    from tinysoul.kernel.context.search import disclosure_corpus
    from tinysoul.kernel.retrieval.contracts import DirectorySource

    entries = tuple(
        DisclosureSearchEntry(
            f"session:day-{day}",
            "turn",
            {"text": "original interaction"},
            "session",
            day=date(2026, 9, day),
        )
        for day in (20, 21)
    )
    corpus = disclosure_corpus(
        entries,
        RetrievalRequest(
            DirectorySource(
                "session", {"day": {"after": "2026-09-20", "before": "2026-09-22"}}
            ),
        ),
        ReferenceResolver(),
    )
    assert [item.ref for item in corpus.candidates] == ["session:day-21"]
    assert "original interaction" in corpus.candidates[0].content_units[0].text
    assert corpus.candidates[0].content_units[0].text == "original interaction"


def test_disclosure_blank_lines_keep_actual_source_range_and_small_budget_fails():
    from tinysoul.infra.continuation import (
        ContinuationError,
        ContinuationFailureReason,
        OpaqueContinuationCodec,
    )
    from tinysoul.kernel.retrieval.disclosure import DisclosurePage, DocumentTextUnit

    unit = DocumentTextUnit.from_document(
        "workspace:notes.md#L8-L10", "Notes", "\n" * 7 + "first\n\nlast\n", "L8-L10"
    )
    blank = unit.select(6, 7)
    assert blank.coverage["start_line"] == blank.coverage["end_line"] == 9
    assert unit.select(0, 7).coverage["end_line"] == 9
    with pytest.raises(ContinuationError) as failed:
        DisclosurePage(unit.ref, "content", content=(unit,)).render(
            codec=OpaqueContinuationCodec(owner="test", operation="inspect"),
            max_chars=32,
        )
    assert failed.value.reason is ContinuationFailureReason.BUDGET_TOO_SMALL


async def test_trace_navigation_query_and_stable_refs_across_folding() -> None:
    context = (
        ContextEngineBuilder(system_text="test")
        .with_trace_heap(chunk_tokens=150, branch_factor=2, min_hot_entries=0)
        .with_max_trace_inspect_chars(2048)
        .build()
    )
    turn_id = context.begin_turn("follow clues", turn_id="2026-10-06/55")
    await context.open_segments(date(2026, 9, 20))
    scope = RunScope().push(RunLevel.TURN, turn_id)
    root = f"turn:trace/{turn_id}"
    bus = SignalBus()
    for index in range(12):
        bus.emit(
            build_trace_phase_note_signal(
                {"text": f"evidence-{index}: " + "body " * 100},
                scope=scope,
                source="test",
                cycle_id=f"cycle_{index}",
            )
        )
    await context.consume_signals(bus)
    found = (await context.inspect(root, query="evidence-7:")).to_json()
    hit = found["items"]
    assert isinstance(hit, list) and len(hit) == 1 and isinstance(hit[0], dict)
    fact_ref = str(hit[0]["ref"])
    before = (await context.inspect(fact_ref)).to_json()
    unfinished = (await context.inspect(root)).to_json()
    token = unfinished.get("next_continuation")
    assert isinstance(token, str)
    model = context.bookmarks.open("core.context.inspect", {"ref": root})
    key = (await context.inspect(root, continuation=model)).next_continuation
    assert key and len(key) <= 16
    resume = context.bookmarks.open("core.context.inspect", {"continuation": key})
    expected = (await context.inspect(root, continuation=resume)).to_json()
    context.compress(required_tokens=100000)
    assert (await context.inspect(root, continuation=resume)).to_json() == expected
    with pytest.raises(ContextInspectRequestError):
        (await context.inspect(root, continuation=token)).to_json()
    assert (await context.inspect(fact_ref)).to_json() == before
    assert (await context.inspect(root, query="evidence-7:")).to_json() == found
    assert ((await context.inspect(fact_ref, query="evidence-8:")).to_json())[
        "items"
    ] == []

    request = RetrievalRequest(QuerySource("trace", TextQuery("evidence-7:")))
    corpus = await context.search_corpus(request, references=ReferenceResolver())

    async def source(_request):
        return corpus

    page = await SearchSession(
        action_id="core.context.search",
        retrieval_policies=(
            RetrievalPolicy(
                "core.context.search", tuple(SourceKind), tuple(OperationKind)
            ),
        ),
        source=source,
    ).search(request)
    assert page.items[0].ref == fact_ref
    assert (await context.inspect(page.items[0].ref)).to_json() == before

    # Walk only public child refs, including paginated roots and branches.
    pending = [root]
    leaves: set[str] = set()
    visited: set[str] = set()
    while pending:
        ref = pending.pop()
        assert ref not in visited
        visited.add(ref)
        token = None
        while True:
            page = (await context.inspect(ref, continuation=token)).to_json()
            items = page["items"]
            assert isinstance(items, list)
            for item in items:
                assert isinstance(item, dict)
                if item.get("kind") == "child":
                    pending.append(str(item["ref"]))
                else:
                    leaves.add(ref)
            token = page.get("next_continuation")
            if token is None:
                break
            assert isinstance(token, str)
    assert len(leaves) == 13 and fact_ref in leaves  # Includes the initial input.
    with pytest.raises(ContextInspectRequestError):
        (await context.inspect(root, query=" ")).to_json()
    await context.close_segments()


def test_fact_unit_and_session_background_format_search_recollections_and_omit_ephemeral_tokens():
    from tinysoul.infra.json import to_json_object
    from tinysoul.kernel.context.disclosure import fact_unit
    from tinysoul.plugins.session.views.background import render_background

    search_fact = to_json_object(
        {
            "action": "workspace.search",
            "outcome": "success",
            "request": {"continuation": "p_K7d2mQA9"},
            "result": {
                "searched": True,
                "source": "query",
                "scope": "workspace:",
                "shown": 1,
                "offset": 1,
                "has_more": False,
                "incomplete_source": False,
                "selected": [
                    {
                        "ref": "workspace:notes.md",
                        "title": "notes.md",
                        "excerpt": "deployment checklist",
                    }
                ],
            },
        }
    )
    unit = fact_unit(search_fact, "session:turn/2026-12-08/1#action/1")
    assert "Search (query): 1 shown." in unit.text
    assert "workspace:notes.md" in unit.text
    assert "p_K7d2mQA9" not in unit.text
    assert "request: {}" not in unit.text

    rendered_bg = render_background(
        to_json_object(
            {
                "ref": "session:turn/2026-12-08/1",
                "day": "2026-12-08",
                "status": "answered",
                "interactions": [
                    {
                        "role": "agent.action",
                        "ref": "session:turn/2026-12-08/1#action/1",
                        **search_fact,
                    },
                    {
                        "role": "agent.action",
                        "ref": "session:turn/2026-12-08/1#action/2",
                        "action": "execution.collect",
                        "outcome": "success",
                        "request": {
                            "job_id": "job_1",
                            "cursor": {"stdout": 10, "stderr": 0},
                        },
                        "result": {"job_id": "job_1", "state": "completed"},
                    },
                ],
            }
        )
    )
    assert "p_K7d2mQA9" not in rendered_bg
    assert '"stdout": 10' not in rendered_bg
