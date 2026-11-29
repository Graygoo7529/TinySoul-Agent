"""The Workspace owner preserves metadata and reports committed file effects."""

import os
from pathlib import Path

import pytest

from tinysoul.plugins.workspace import (
    WorkspaceBundleWrite,
    WorkspaceContractError,
    WorkspaceEngineBuilder,
    WorkspaceSettings,
    WorkspaceEditPosition,
    WorkspaceTextEdit,
)
from tinysoul.plugins.workspace.errors import WorkspaceInvariantError, WorkspaceIOError
from tinysoul.plugins.workspace.storage.manifest import (
    WorkspaceManifest,
    WorkspaceManifestStore,
)
from tinysoul.plugins.workspace.storage.reconcile import WorkspaceReconciler


@pytest.mark.parametrize(
    ("old", "position", "expected"),
    (
        ("B", WorkspaceEditPosition.BEFORE, "A\nX\nB\n"),
        ("B", WorkspaceEditPosition.AFTER, "A\nB\nX\n"),
        ("B \t", WorkspaceEditPosition.REPLACE, "A\nX\n"),
    ),
)
def test_edit_matches_and_splices_original_lines(tmp_path, old, position, expected):
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    owner.write_text("workspace:f.txt", "A\r\nB\r\n")
    owner.edit_text("workspace:f.txt", (WorkspaceTextEdit(old, "X", position),))
    assert (tmp_path / "f.txt").read_bytes() == expected.encode()


def test_restore_by_original_ref_selects_latest_remaining_item(tmp_path):
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    ref = "workspace:f.txt"
    owner.write_text(ref, "first")
    first = owner.trash_resource(ref)
    owner.write_text(ref, "second")
    second = owner.trash_resource(ref)
    owner.restore_resource(ref)
    newest = max((first, second), key=lambda entry: (entry.trashed_at, entry.trash_id))
    assert owner.read_text(ref).text == ("second" if newest == second else "first")
    assert newest not in owner.trash_items()


@pytest.mark.parametrize("target", ["empty.txt", "folder", "data.bin", "full.txt"])
def test_edit_rejects_invalid_target_or_capacity_before_commit(
    tmp_path: Path, target: str
) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, max_write_chars=8, max_create_chars=8)
    ).build()
    engine.write_text("workspace:empty.txt", "")
    engine.mkdir("workspace:folder")
    engine.write_text("workspace:full.txt", "12345678")
    (tmp_path / "data.bin").write_bytes(b"\xff\x00")
    engine.reconcile()
    before = engine.snapshot()
    with pytest.raises(WorkspaceContractError):
        engine.edit_text(
            f"workspace:{target}",
            (WorkspaceTextEdit("12345678", "X", WorkspaceEditPosition.AFTER),),
        )
    assert engine.snapshot() == before
    assert engine.read_text("workspace:empty.txt").text == ""
    assert engine.read_text("workspace:full.txt").text == "12345678"
    assert (tmp_path / "data.bin").read_bytes() == b"\xff\x00"


@pytest.mark.parametrize(
    "edits",
    [
        (WorkspaceTextEdit("missing", "x"),),
        (WorkspaceTextEdit("a", "x"),),
        (WorkspaceTextEdit("beta", "new"), WorkspaceTextEdit("missing", "x")),
        (WorkspaceTextEdit("aa", "x"),),
    ],
)
def test_edit_rejects_missing_ambiguous_and_later_failure_without_partial_write(
    tmp_path: Path,
    edits: tuple[WorkspaceTextEdit, ...],
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.write_text("workspace:a.md", "aaa beta")
    before = engine.snapshot()
    with pytest.raises(WorkspaceContractError):
        engine.edit_text("workspace:a.md", edits)
    assert engine.read_text("workspace:a.md").text == "aaa beta"
    assert engine.snapshot() == before


def test_ordered_edit_append_and_explicit_overwrite(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.write_text("workspace:a.md", "first second")
    engine.edit_text(
        "workspace:a.md",
        (
            WorkspaceTextEdit("first", "new"),
            WorkspaceTextEdit("new second", "final"),
        ),
    )
    engine.append_text("workspace:a.md", "\nend")
    assert engine.read_text("workspace:a.md").text == "final\nend"
    with pytest.raises(WorkspaceContractError):
        engine.write_text("workspace:a.md", "replacement")
    engine.write_text("workspace:a.md", "replacement", overwrite=True)
    assert engine.read_text("workspace:a.md").text == "replacement"


def test_directory_move_and_trash_restore_preserve_updated_file(
    tmp_path: Path,
) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace")
    ).build()
    engine.mkdir("workspace:notes")
    engine.write_text("workspace:notes/a.md", "old")
    (engine.root / "notes" / "a.md").write_text("external update", encoding="utf-8")
    engine.reconcile()
    engine.move("workspace:notes", "workspace:moved")
    item = engine.trash_resource("workspace:moved")
    assert not (engine.root / "moved").exists()
    assert engine.trash_items() == (item,)
    engine.restore_resource(item.ref)
    assert engine.trash_items() == ()
    child = engine.stat("workspace:moved/a.md")
    assert engine.read_text(child.ref).text == "external update"


def test_move_and_restore_conflicts_preserve_both_contents(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace")
    ).build()
    engine.write_text("workspace:a.md", "a")
    engine.write_text("workspace:b.md", "b")
    with pytest.raises(WorkspaceContractError):
        engine.move("workspace:a.md", "workspace:b.md")
    item = engine.trash_resource("workspace:a.md")
    engine.write_text("workspace:a.md", "new")
    with pytest.raises(WorkspaceContractError):
        engine.restore_resource(item.ref)
    assert engine.read_text("workspace:a.md").text == "new"
    assert engine.read_text("workspace:b.md").text == "b"
    assert engine.trash_items() == (item,)


def test_index_failure_reports_committed_files_without_claiming_rollback(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()

    def fail_save(self: WorkspaceManifestStore, manifest) -> None:
        raise WorkspaceIOError("private storage failure")

    monkeypatch.setattr(WorkspaceManifestStore, "save", fail_save)
    with pytest.raises(WorkspaceIOError) as raised:
        engine.write_text("workspace:a.md", "committed")
    assert raised.value.committed_refs == ("workspace:a.md",)
    assert (tmp_path / "a.md").read_text(encoding="utf-8") == "committed"
    assert "private" not in str(raised.value)


@pytest.mark.parametrize("operation", ["move", "restore"])
@pytest.mark.parametrize("failure_at", ["move", "index"])
def test_relocation_failure_preserves_metadata_across_owner_reopen(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    operation: str,
    failure_at: str,
) -> None:
    settings = WorkspaceSettings(root=tmp_path / "workspace")
    engine = WorkspaceEngineBuilder(settings).build()
    engine.mkdir("workspace:notes")
    engine.write_text("workspace:notes/a.md", "kept")
    trash = engine.trash_resource("workspace:notes") if operation == "restore" else None
    destination = "workspace:notes" if trash else "workspace:moved"
    source = (
        settings.trash_root / trash.trash_id / "content"
        if trash
        else engine.root / "notes"
    )

    def fail(*args, **kwargs):
        raise WorkspaceIOError("injected private failure")

    replace = os.replace

    def fail_move(src, dst):
        if src == source:
            raise OSError("injected move failure")
        return replace(src, dst)

    with monkeypatch.context() as patch:
        if failure_at == "move":
            patch.setattr(os, "replace", fail_move)
        else:
            patch.setattr(WorkspaceReconciler, "reconcile", fail)
        with pytest.raises(WorkspaceIOError) as raised:
            if trash:
                engine.restore_resource(trash.ref)
            else:
                engine.move("workspace:notes", destination)
        expected = ()
        if failure_at == "index":
            expected = (destination,) if trash else ("workspace:notes", destination)
        assert raised.value.committed_refs == expected

    reopened = WorkspaceEngineBuilder(settings).build()
    assert reopened.reconcile().complete
    if failure_at != "index" and trash:
        assert reopened.trash_items() == (trash,)
        reopened.restore_resource(trash.ref)
    location = destination if failure_at == "index" else "workspace:notes"
    assert reopened.read_text(location + "/a.md").text == "kept"
    assert {record.ref for record in reopened.snapshot().resources} == {
        location,
        location + "/a.md",
    }


@pytest.mark.skipif(os.name != "nt", reason="Windows case-insensitive paths")
@pytest.mark.parametrize("conflict", ["writes", "write_delete", "deletes"])
def test_bundle_rejects_case_aliases_before_any_write(
    tmp_path: Path,
    conflict: str,
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    if conflict != "writes":
        engine.write_text("workspace:a.md", "original")
    if conflict == "writes":
        writes = (
            WorkspaceBundleWrite("workspace:a.md", b"first"),
            WorkspaceBundleWrite("workspace:A.md", b"second"),
        )
        deletes = ()
    else:
        target = "workspace:A.md" if conflict == "write_delete" else "workspace:b.md"
        writes = (WorkspaceBundleWrite(target, b"changed", overwrite=True),)
        deletes = (
            ("workspace:a.md",)
            if conflict == "write_delete"
            else ("workspace:a.md", "workspace:A.md")
        )
    before = engine.snapshot()
    with pytest.raises(WorkspaceContractError):
        engine.write_bundle(writes, delete_refs=deletes)
    assert engine.snapshot() == before
    assert engine.trash_items() == ()
    if conflict == "writes":
        assert not (tmp_path / "a.md").exists()
    else:
        assert engine.read_text("workspace:a.md").text == "original"
        assert not (tmp_path / "b.md").exists()


@pytest.mark.skipif(os.name != "nt", reason="Windows case-insensitive paths")
def test_overwrite_alias_returns_disk_identity_and_preserves_metadata(
    tmp_path: Path,
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    original = engine.write_text("workspace:a.md", "first")
    record = engine.write_text("workspace:A.md", "replacement", overwrite=True)
    assert record.ref == original.ref
    assert engine.read_text(original.ref).text == "replacement"


def test_bundle_failure_preserves_inner_delete_commit(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.write_text("workspace:a.md", "recoverable")

    def fail_save(self: WorkspaceManifestStore, manifest: WorkspaceManifest) -> None:
        raise WorkspaceIOError("private index failure")

    with monkeypatch.context() as patch:
        patch.setattr(WorkspaceManifestStore, "save", fail_save)
        with pytest.raises(WorkspaceIOError) as raised:
            engine.write_bundle(
                (WorkspaceBundleWrite("workspace:b.md", b"created"),),
                delete_refs=("workspace:a.md",),
            )
    assert raised.value.committed_refs == ("workspace:b.md", "workspace:a.md")
    assert not (tmp_path / "a.md").exists()
    assert engine.read_text("workspace:b.md").text == "created"
    assert len(engine.trash_items()) == 1
    assert "private" not in str(raised.value)


def test_incomplete_discovery_keeps_existing_metadata(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, max_files=1)
    ).build()
    engine.write_text("workspace:a.md", "a")
    before = engine.snapshot()
    with pytest.raises(WorkspaceIOError) as failure:
        engine.write_text("workspace:b.md", "b")
    assert failure.value.committed_refs == ("workspace:b.md",)
    assert engine.snapshot() == before and (tmp_path / "b.md").read_text() == "b"
    (tmp_path / "b.md").write_text("b", encoding="utf-8")
    assert not engine.reconcile().complete
    assert engine.snapshot() == before


def test_workspace_matcher_rejects_invalid_or_excessive_regex(tmp_path: Path) -> None:
    from tinysoul.infra.references import ReferenceResolver
    from tinysoul.kernel.retrieval.contracts import (
        QuerySource,
        ResourceScope,
        ResourceScopeKind,
        RetrievalRequest,
        SearchFailure,
        SearchFailureKind,
        TextQuery,
    )
    from tinysoul.plugins.workspace.inspection.search import WorkspaceTextMatcher

    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, max_write_chars=120000)
    ).build()
    engine.write_text("workspace:a.md", "alpha 12\nbeta 34\n")
    scope = ResourceScope(ResourceScopeKind.FILE, "workspace:a.md")
    source = QuerySource(scope, TextQuery(r"alpha\s+\d+"), regex=True)
    corpus = engine.retrieval_corpus(
        RetrievalRequest(source), references=ReferenceResolver()
    )
    matcher = WorkspaceTextMatcher(engine.settings.search)
    assert matcher.match(source, r"alpha\s+\d+", corpus.candidates)
    with pytest.raises(SearchFailure) as invalid:
        matcher.match(source, "[", corpus.candidates)
    assert invalid.value.kind is SearchFailureKind.INVALID_REQUEST
    engine.write_text("workspace:long.txt", "a" * 100000 + "!")
    source = QuerySource(
        ResourceScope(ResourceScopeKind.FILE, "workspace:long.txt"),
        TextQuery(r"(a+)+$"),
        regex=True,
    )
    corpus = engine.retrieval_corpus(
        RetrievalRequest(source), references=ReferenceResolver()
    )
    with pytest.raises(SearchFailure) as timeout:
        matcher.match(source, r"(a+)+$", corpus.candidates)
    assert timeout.value.kind is SearchFailureKind.SCOPE_REQUIRED
    assert matcher.match(source, "!", corpus.candidates)


@pytest.mark.parametrize("document", [None, "not json", '{"trashed_at": NaN}', "{}"])
def test_trash_corruption_is_owner_failure_and_keeps_recoverable_content(
    tmp_path: Path,
    document: str | None,
) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace")
    ).build()
    engine.write_text("workspace:a.md", "recoverable")
    item = engine.trash_resource("workspace:a.md")
    entry = engine.settings.trash_root / item.trash_id
    metadata = entry / "metadata.json"
    if document is None:
        metadata.unlink()
    else:
        metadata.write_text(document, encoding="utf-8")
    with pytest.raises(WorkspaceInvariantError):
        engine.restore_resource(item.ref)
    assert (entry / "content").read_text(encoding="utf-8") == "recoverable"
    assert not (engine.root / "a.md").exists()
