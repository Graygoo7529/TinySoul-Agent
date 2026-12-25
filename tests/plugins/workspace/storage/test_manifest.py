from pathlib import Path
import json

import pytest

from tinysoul.plugins.workspace.config import WorkspaceSettings
from tinysoul.plugins.workspace.errors import WorkspaceInvariantError
from tinysoul.plugins.workspace.refs import WorkspaceRef
from tinysoul.plugins.workspace.storage.manifest import (
    WorkspaceManifest,
    WorkspaceManifestStore,
    WorkspaceResourceKind,
    WorkspaceResourceRecord,
)
from tinysoul.plugins.workspace.storage.reconcile import WorkspaceReconciler
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceContractError
from tinysoul.infra.time import CalendarDay


def test_legacy_upgrade_only_after_complete_discovery(tmp_path: Path) -> None:
    settings = WorkspaceSettings(root=tmp_path, max_files=1)
    settings.manifest_path.parent.mkdir()
    legacy = {"schema_version": 5, "day": "2026-12-25", "resources": []}
    settings.manifest_path.write_text(json.dumps(legacy))
    owner = WorkspaceEngineBuilder(settings).build()
    (tmp_path / "a").touch()
    (tmp_path / "b").touch()
    assert not owner.reconcile().complete
    assert json.loads(settings.manifest_path.read_text()) == legacy
    (tmp_path / "b").unlink()
    assert owner.reconcile().manifest.schema_version == 6


def test_pin_sources_follow_owner_moves_trash_and_project_edits(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.initialize_day(CalendarDay.parse("2026-12-25"))
    target = "workspace:docs/a.png"
    project = "workspace:projects/shell.project.md"
    engine.write_text(target, "metadata only")
    engine.pin((target,))
    item = engine.write_text(
        project, "---\nroots: {repo: relative}\n---\n![capture](../docs/a.png)"
    )
    assert item.suffix == ".md" and item.project and item.project.diagnostic
    assert engine.stat(target).pin_sources == ("explicit", project)
    assert engine.pin((target,), pinned=False).records[0].pin_sources == (project,)
    engine.trash_resource(project)
    assert not engine.stat(target).pinned
    engine.pin(("workspace:docs", target))
    engine.move("workspace:docs", "workspace:plan")
    deleted = engine.trash_resource("workspace:plan")
    assert not engine.snapshot().explicit_pins
    engine.restore_resource(deleted.ref)
    assert engine.snapshot().explicit_pins == ("workspace:plan", "workspace:plan/a.png")
    engine.pin(("workspace:plan/a.png",), pinned=False)
    assert engine.stat("workspace:plan/a.png").pin_sources == ("inherited",)
    for ref in (
        "workspace:",
        "workspace:jobs/x",
        "workspace:plan#abc",
        "workspace:connections",
    ):
        with pytest.raises(WorkspaceContractError):
            engine.pin((ref,))
    engine.path_for("workspace:plan/a.png").unlink()
    engine.path_for("workspace:plan").rmdir()
    assert not engine.reconcile().manifest.explicit_pins


def test_workspace_storage_schema_is_explicit_and_round_trips(tmp_path: Path) -> None:
    store = WorkspaceManifestStore(tmp_path / ".tinysoul" / "workspace_manifest.json")
    record = WorkspaceResourceRecord(
        ref="workspace:notes.md",
        relative_path="notes.md",
        kind=WorkspaceResourceKind.TEXT,
        media_type="text/markdown",
        suffix=".md",
        summary="Markdown text, 5 bytes",
        size=5,
        mtime_ns=1,
    )
    manifest = WorkspaceManifest(day="2026-09-19", resources=(record,))
    store.save(manifest)
    assert store.load() == manifest


def test_workspace_storage_rejects_old_cas_fields(tmp_path: Path) -> None:
    path = tmp_path / "manifest.json"
    path.write_text('{"schema_version":4,"day":"","resources":[]}', encoding="utf-8")
    with pytest.raises(WorkspaceInvariantError):
        WorkspaceManifestStore(path).load()


def test_workspace_storage_reconciles_files_without_content_cas(tmp_path: Path) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "notes.md").write_text("hello", encoding="utf-8")
    settings = WorkspaceSettings(root=root)
    result = WorkspaceReconciler(
        settings=settings,
        manifest_store=WorkspaceManifestStore(settings.manifest_path),
    ).reconcile()
    assert result.complete
    assert result.resources[0].ref == str(WorkspaceRef.from_relative_path("notes.md"))
