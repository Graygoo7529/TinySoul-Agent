import pytest

from tinysoul.infra.continuation import ContinuationPosition
from tinysoul.infra.json import JsonObject
from tinysoul.kernel.action.catalog.schema import (
    ActionSchemaValidationError,
    validate_action_params,
)
from tinysoul.kernel.retrieval.bookmarks import ReadBookmarks
from tinysoul.kernel.retrieval.contracts import SearchFailure
from tinysoul.kernel.retrieval.disclosure import DisclosureHint, inspect_document
from tests.support.actions import packaged_catalog


@pytest.mark.parametrize("action", ["home.inspect", "memory.inspect"])
def test_direct_references_resume_without_resending_the_view(action):
    owner = action.split(".")[0]
    ref = f"{owner}:doc"
    targets = tuple(
        DisclosureHint(f"{owner}:child/{i}", f"Title {i}", "Explanation")
        for i in range(16)
    )
    book = ReadBookmarks()
    schema = packaged_catalog().get_action(action).tool.schema
    params: JsonObject = {"ref": ref, "view": "direct_refs", "max_chars": 1024}
    with pytest.raises(ActionSchemaValidationError):
        validate_action_params({**params, "continuation": "mixed"}, schema=schema)
    collected = []
    while True:
        validate_action_params(params, schema=schema)
        read = book.open(action, params)
        assert read.selection.params["view"] == "direct_refs"
        page = inspect_document(
            owner=owner,
            ref=ref,
            text="not in this view",
            view="direct_refs",
            direct_refs=targets,
            max_chars=1024,
            continuation=read,
        )
        collected.extend(i.unit.ref for i in page.items)
        assert (
            len(page.model_text) <= 1024 and "not in this view" not in page.model_text
        )
        if not (token := page.next_continuation):
            break
        assert len(token) <= 16 and page.model_text.count(token) == 1
        params = {"continuation": token}
    assert collected == [target.ref for target in targets]


def test_interleaved_positions_replay_and_evict_whole_selections():
    book = ReadBookmarks(max_selections=2, max_positions=2)

    def first(action, ref):
        selection = book.open(action, {"ref": ref}).selection
        return book.save(selection, ContinuationPosition(1)), selection

    a, group = first("home.inspect", "home:a")
    b, _ = first("memory.inspect", "memory:b")
    assert book.open("home.inspect", {"continuation": a}).selection is group
    assert book.save(group, ContinuationPosition(1)) == a
    assert book.save(group, ContinuationPosition(2)) != a
    with pytest.raises(SearchFailure):
        book.save(group, ContinuationPosition(3))
    with pytest.raises(SearchFailure):
        book.open("memory.inspect", {"continuation": a})
    first("home.inspect", "home:c")
    with pytest.raises(SearchFailure):
        book.open("memory.inspect", {"continuation": b})
    book.clear()
    with pytest.raises(SearchFailure):
        book.open("home.inspect", {"continuation": a})


@pytest.mark.parametrize("fragment,first,last", [("", 1, 70), ("#L6-L65", 6, 65)])
def test_medium_document_returns_complete_selected_text_once(fragment, first, last):
    line = "文" * 99 + "\n"
    ref = "home:doc" + fragment
    page = inspect_document(
        owner="home",
        ref=ref,
        text=line * 70,
        direct_refs=(),
        continuation=ReadBookmarks().open("home.inspect", {"ref": ref}),
    )
    (item,) = page.items
    body = line * (last - first + 1)
    assert item.to_json()["text"] == body and "narrative" not in item.to_json()
    assert page.next_continuation is None
    assert item.coverage == {
        "start": 0,
        "end": len(body),
        "total": len(body),
        "complete": True,
        "start_line": first,
        "end_line": last,
        "total_lines": 70,
    }
    assert f"{first}–{last} of 70" in page.model_text


def test_empty_document_has_no_addressable_line():
    page = inspect_document(owner="memory", ref="memory:empty", text="", direct_refs=())
    coverage = page.items[0].coverage
    assert coverage["total_lines"] == 0 and "start_line" not in coverage
