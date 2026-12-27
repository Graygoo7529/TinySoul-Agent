from __future__ import annotations

from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus

from dataclasses import dataclass, field
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

import tinysoul.plugins.archive.transition.coordinator as daily_module
from tinysoul.plugins.home import (
    AgentHomeEngine,
    AgentHomeEngineBuilder,
    AgentHomeSettings,
)
from tinysoul.infra.time import CalendarDay
from tinysoul.plugins.archive import DailyLifecycleCoordinator
from tinysoul.plugins.memory import MemoryEngine, MemorySettings
from tinysoul.plugins.archive.errors import (
    ArchiveContractError,
    ArchiveInvariantError,
)
from tinysoul.runtime import (
    ObservationEmitter,
    ObservationEvent,
    ObservationLevel,
    RunLevel,
    RunScope,
)
from tinysoul.plugins.session import SessionEngine, SessionOutputRecord, SessionSettings
from tests.plugins.session.synthetic import completion
from tinysoul.plugins.workspace import (
    WorkspaceEngine,
    WorkspaceEngineBuilder,
    WorkspaceSettings,
)
from tinysoul.plugins.workspace.errors import WorkspaceIOError
from tinysoul.plugins.workspace.storage.manifest import WorkspaceManifestStore

OLD_DAY = CalendarDay.parse("2026-07-11")
NEW_DAY = CalendarDay.parse("2026-07-12")
THIRD_DAY = CalendarDay.parse("2026-07-13")
ROLLOVER_TIME = datetime(
    2026,
    7,
    12,
    0,
    0,
    1,
    123456,
    tzinfo=ZoneInfo("Asia/Shanghai"),
)
SECOND_ROLLOVER_TIME = datetime(
    2026,
    7,
    13,
    0,
    0,
    1,
    123456,
    tzinfo=ZoneInfo("Asia/Shanghai"),
)


def test_pinned_project_stays_in_place_with_historical_metadata(
    tmp_path: Path,
) -> None:
    _, workspace, _, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:notes/plan.md", "old")
    workspace.write_text("workspace:other.md", "temporary")
    workspace.write_text(
        "workspace:projects/app.project.md", "[Plan](../notes/plan.md#todo)"
    )
    workspace.pin(("workspace:notes/plan.md",))
    inode = (workspace.root / "notes/plan.md").stat().st_ino
    workspace.mkdir("workspace:empty")
    workspace.pin(("workspace:empty",))
    workspace.write_text("workspace:notes/tmp.md", "tmp")
    outcome = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    view = workspace.open_archive(outcome.archives[0])
    assert workspace.snapshot().explicit_pins == (
        "workspace:empty",
        "workspace:notes/plan.md",
    )
    assert (workspace.root / "empty").is_dir()
    assert (workspace.root / "notes/plan.md").stat().st_ino == inode
    assert (view.root / "notes/tmp.md").read_text() == "tmp"
    assert not (view.root / "notes/plan.md").exists()
    assert not (view.root / "projects").exists()
    assert workspace.read_text("workspace:notes/plan.md").text == "old"
    assert not workspace.path_for("workspace:other.md").exists()
    workspace.write_text("workspace:notes/plan.md", "today", overwrite=True)
    archived = view.inspect(f"workspace_archive:{OLD_DAY}/notes/plan.md#L1")
    assert archived.view == "metadata"
    assert archived.metadata["body_status"] == "not_archived"
    assert "workspace:notes/plan.md" in archived.model_text
    assert "today" not in archived.model_text
    assert archived.canonical_payload["view"] == "metadata"
    assert (view.root / "other.md").exists()
    workspace.pin(("workspace:notes/plan.md",), pinned=False)
    workspace.trash_resource("workspace:projects/app.project.md")
    assert not workspace.stat("workspace:notes/plan.md").pinned
    later = coordinator.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert (workspace.open_archive(later.archives[0]).root / "notes/plan.md").read_text() == "today"
    assert not (view.root / "notes/plan.md").exists()


def test_workspace_expires_from_publication_not_source_day(tmp_path):
    session, workspace, _, _ = _daily_system(tmp_path)
    coordinator = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive",
        session=session,
        workspace=workspace,
        memory=_memory(tmp_path, session),
        archived_workspace_retention_days=90,
        archived_trash_retention_days=0,
    )
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:original.md", "original")
    workspace.write_text("workspace:keep.md", "pinned")
    workspace.pin(("workspace:keep.md",))
    workspace.write_text("workspace:removed.md", "trash")
    workspace.trash_resource("workspace:removed.md")
    session.record_turn(
        completion(f"{OLD_DAY}/1"), day=OLD_DAY, status=TurnOutcomeStatus.ANSWERED,
        output=SessionOutputRecord(text="preserved"), exhausted=False,
    )
    published = ROLLOVER_TIME + timedelta(days=150)
    archive = coordinator.ensure_active_day(CalendarDay(published.date()), now=published).archives[0]
    assert archive.session_root and archive.workspace_root
    files = {p: p.read_bytes() for p in archive.session_root.rglob("*") if p.is_file()}
    assert coordinator.archived_days() == (OLD_DAY,)
    assert coordinator.archive_for(OLD_DAY) == archive

    before = published + timedelta(days=89)
    coordinator.ensure_active_day(CalendarDay(before.date()), now=before)
    assert (archive.workspace_root / "original.md").read_text() == "original"
    due = published + timedelta(days=90)
    coordinator.ensure_active_day(CalendarDay(due.date()), now=due)
    assert coordinator.archived_days(before=CalendarDay(published.date()), limit=1) == (OLD_DAY,)
    expired = coordinator.archive_for(OLD_DAY)
    assert expired and expired.workspace_expired and expired.workspace_root is None
    assert not archive.workspace_root.exists()
    assert workspace.archived_trash_items(expired)
    assert coordinator.session_archive_for(OLD_DAY) == archive.session_root
    assert all(path.read_bytes() == data for path, data in files.items())
    assert workspace.read_text("workspace:keep.md").text == "pinned"


def test_retirement_precedes_cleanup_and_survives_failure_and_restart(tmp_path, monkeypatch):
    session, workspace, _, _ = _daily_system(tmp_path)
    observations = _RecordingObservations()

    def coordinator(days: int) -> DailyLifecycleCoordinator:
        return DailyLifecycleCoordinator(
            archive_root=tmp_path / "archive", session=session, workspace=workspace,
            memory=_memory(tmp_path, session), archived_workspace_retention_days=days,
            observations=observations,
        )

    daily = coordinator(1)
    daily.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:original.md", "old")
    archive = daily.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives[0]
    path = archive.workspace_root
    assert path
    # Candidate activation may finish rollover, but must not delete data.
    daily.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME, allow_cleanup=False)
    assert path.is_dir()
    with monkeypatch.context() as patch:
        def blocked(target: Path) -> None:
            assert target == path
            raise OSError("held by another process")

        patch.setattr(daily_module.shutil, "rmtree", blocked)
        daily.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert path.is_dir()
    assert any(e.name == "daily.archive.cleanup_failed" for e in observations.events)
    fresh = coordinator(0)
    retiring = fresh.archive_for(OLD_DAY)
    assert retiring and retiring.workspace_expired and retiring.workspace_root is None
    fresh.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert not path.exists() and fresh.session_archive_for(OLD_DAY) == archive.session_root
    # A later, unrelated directory at the retired path must survive.
    path.mkdir()
    marker = path / "foreign"
    marker.write_text("unrelated")
    reopened = coordinator(0)
    reopened.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert marker.read_text() == "unrelated"
    record = reopened.archive_for(OLD_DAY)
    assert record and record.workspace_expired


def test_legacy_archive_gets_one_full_retention_period_on_catalog_upgrade(tmp_path):
    session, workspace, _, owner = _daily_system(tmp_path)
    owner.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:before.txt", "keep")
    old = owner.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives[0]
    index = tmp_path / "archive/catalog.json"
    index.write_text(json.dumps({
        "schema_version": 1,
        "entries": [{"day": str(OLD_DAY), "archive_name": old.root.name}],
    }))
    upgraded = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive", session=session, workspace=workspace,
        memory=_memory(tmp_path, session), archived_workspace_retention_days=1,
    )
    later = ROLLOVER_TIME + timedelta(days=180)
    assert upgraded.archive_for(OLD_DAY) == old
    upgraded.ensure_active_day(CalendarDay(later.date()), now=later)
    assert upgraded.archive_for(OLD_DAY) == old
    later += timedelta(days=1)
    upgraded.ensure_active_day(CalendarDay(later.date()), now=later)
    assert not (old.root / "workspace").exists()
    assert upgraded.session_archive_for(OLD_DAY) == old.session_root


def test_failure_to_record_retirement_blocks_deletion_not_rollover(tmp_path, monkeypatch):
    from tinysoul.plugins.archive.catalog import ArchiveCatalog, Retention

    session, workspace, _, _ = _daily_system(tmp_path)
    daily = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive", session=session, workspace=workspace,
        memory=_memory(tmp_path, session), archived_workspace_retention_days=1,
    )
    daily.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:original.md", "untouched")
    old = daily.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives[0]
    save = ArchiveCatalog.save

    def fail_retirement(catalog, entries):
        if entries[OLD_DAY].workspace is Retention.RETIRING:
            raise ArchiveInvariantError("cannot persist retirement")
        save(catalog, entries)

    monkeypatch.setattr(ArchiveCatalog, "save", fail_retirement)
    outcome = daily.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert outcome.active_day == THIRD_DAY
    assert (old.root / "workspace/original.md").read_text() == "untouched"
    expired = daily.archive_for(OLD_DAY)
    assert expired and expired.workspace_expired and expired.workspace_root is None


@pytest.mark.parametrize("damage", ["redirect", "mismatch", "incomplete"])
def test_cleanup_rejects_unverified_participants(tmp_path, monkeypatch, damage):
    session, workspace, _, _ = _daily_system(tmp_path)
    daily = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive", session=session, workspace=workspace,
        memory=_memory(tmp_path, session), archived_workspace_retention_days=1,
    )
    daily.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:protected.md", "untouched")
    old = daily.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives[0]
    if damage == "redirect":
        original = Path.is_junction
        monkeypatch.setattr(Path, "is_junction", lambda p: p == old.workspace_root or original(p))
    else:
        journal = old.root / "transition.json"
        data = json.loads(journal.read_text())
        if damage == "mismatch":
            data["archive_name"] = "foreign"
        else:
            data["completed_steps"].pop()
        journal.write_text(json.dumps(data))
    outcome = daily.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert outcome.active_day == THIRD_DAY
    assert (old.root / "workspace/protected.md").read_text() == "untouched"
    assert (old.root / "session/manifest.json").is_file()


def test_growing_pinned_directory_stays_and_only_trash_expires(
    tmp_path: Path,
) -> None:
    session, _, _, _ = _daily_system(tmp_path)
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "runtime/workspace")
    ).build()
    coordinator = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive",
        session=session,
        workspace=workspace,
        memory=_memory(tmp_path, session),
        archived_workspace_retention_days=0,
        archived_trash_retention_days=1,
    )
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:dir/a", "123")
    workspace.pin(("workspace:dir",))
    workspace.write_text("workspace:dir/b", "123456789")
    workspace.write_text("workspace:remove", "temp")
    workspace.trash_resource("workspace:remove")
    archive = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives[0]
    assert workspace.path_for("workspace:dir/b").read_text() == "123456789"
    assert archive.workspace_root and archive.session_root
    assert not (archive.workspace_root / "dir").exists()
    assert any((archive.root / "trash").iterdir())
    coordinator.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert not (archive.root / "trash").exists()
    assert archive.workspace_root.is_dir()
    assert (
        workspace.path_for("workspace:dir/a").is_file()
        and archive.session_root.is_dir()
    )


@pytest.mark.parametrize("conflict", [False, True])
def test_split_tree_can_resume_from_disk_without_overwriting_conflicts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, conflict: bool
) -> None:
    _, workspace, _, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:notes/a.md", "first")
    workspace.write_text("workspace:notes/b.md", "second")
    workspace.write_text("workspace:notes/plan.md", "kept")
    workspace.pin(("workspace:notes/plan.md",))
    inode = workspace.path_for("workspace:notes/plan.md").stat().st_ino
    original = Path.rename

    def interrupt(path: Path, target: Path) -> Path:
        if path.name == "b.md":
            raise OSError("interrupted")
        return original(path, target)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "rename", interrupt)
        with pytest.raises(ArchiveInvariantError):
            coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    frozen = _only_pending(tmp_path) / "workspace"
    assert (frozen / "notes/a.md").read_text() == "first"
    assert (workspace.root / "notes/b.md").read_text() == "second"
    session = SessionEngine(SessionSettings(root=tmp_path / "runtime/session"))
    fresh = WorkspaceEngineBuilder(workspace.settings).build()
    restart = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive",
        session=session,
        workspace=fresh,
        memory=_memory(tmp_path, session),
    )
    if conflict:
        collision = fresh.root / "notes/a.md"
        collision.write_text("new")
        with pytest.raises(ArchiveInvariantError):
            restart.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
        assert collision.read_text() == "new"
        assert (frozen / "notes/a.md").read_text() == "first"
        collision.unlink()
    outcome = restart.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert outcome.resumed and fresh.active_day == NEW_DAY
    assert fresh.path_for("workspace:notes/plan.md").stat().st_ino == inode
    root = outcome.archives[0].workspace_root
    assert root is not None
    assert (root / "notes/b.md").read_text() == "second"
    assert not (root / "notes/plan.md").exists()


def test_legacy_journal_is_readable_only_after_publication(tmp_path: Path) -> None:
    _, workspace, _, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    root = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives[0].root
    path = root / "transition.json"
    value = json.loads(path.read_text())
    value.pop("layout")
    value["schema_version"] = 1
    value["completed_steps"].remove("workspace_prepared")
    path.write_text(json.dumps(value))
    assert coordinator.archive_for(OLD_DAY)
    pending = root.rename(root.parent / f".pending-{value['operation_id']}")
    before = workspace.settings.manifest_path.read_bytes()
    with pytest.raises(ArchiveInvariantError, match="previous version"):
        coordinator.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)
    assert workspace.settings.manifest_path.read_bytes() == before
    assert (pending / "transition.json").exists()


def test_day_freeze_uses_real_project_links_and_moves_opaque_descendants(
    tmp_path: Path,
) -> None:
    _, workspace, _, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:a.md", "a")
    workspace.write_text("workspace:b.md", "b")
    workspace.write_text("workspace:app.project.md", "[keep](a.md)")
    project = workspace.root / "app.project.md"
    original = project.stat()
    project.write_text("[keep](b.md)")
    os.utime(project, ns=(original.st_atime_ns, original.st_mtime_ns))
    for parent in ("retained", "ordinary"):
        ignored = workspace.root / parent / "node_modules"
        ignored.mkdir(parents=True)
        (ignored / "opaque").touch()
    workspace.pin(("workspace:retained",))
    archive = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives[0]
    assert (workspace.root / "b.md").read_text() == "b"
    assert archive.workspace_root
    assert (archive.workspace_root / "a.md").read_text() == "a"
    assert (archive.workspace_root / "ordinary/node_modules/opaque").is_file()
    assert (workspace.root / "retained/node_modules/opaque").is_file()


def test_rollover_refuses_incomplete_scan_and_foreign_volume(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    session, workspace, _, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:notes/first", "first")
    small = WorkspaceEngineBuilder(
        WorkspaceSettings(root=workspace.root, max_files=1)
    ).build()
    limited = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive",
        session=session,
        workspace=small,
        memory=_memory(tmp_path, session),
    )
    before = workspace.settings.manifest_path.read_bytes()
    with pytest.raises(ArchiveInvariantError):
        limited.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert workspace.settings.manifest_path.read_bytes() == before
    real_stat = Path.stat

    def other_device(path: Path, *, follow_symlinks: bool = True) -> os.stat_result:
        result = real_stat(path, follow_symlinks=follow_symlinks)
        if path != tmp_path / "archive":
            return result
        fields = list(result)
        fields[2] = result.st_dev + 1
        return os.stat_result(fields)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "stat", other_device)
        with pytest.raises(ArchiveInvariantError, match="volume"):
            coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert session.active_day == workspace.active_day == OLD_DAY
    assert (workspace.root / "notes/first").read_text() == "first"


def test_frozen_index_write_failure_leaves_session_and_contents_in_place(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    session, workspace, _, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:ordinary", "original")
    save = WorkspaceManifestStore.save

    def fail_freeze(store, manifest):
        if tmp_path / "archive" in store.path.parents:
            raise WorkspaceIOError("injected freeze failure")
        save(store, manifest)

    with monkeypatch.context() as patch:
        patch.setattr(WorkspaceManifestStore, "save", fail_freeze)
        with pytest.raises(ArchiveInvariantError):
            coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert session.active_day == workspace.active_day == OLD_DAY
    assert (workspace.root / "ordinary").read_text() == "original"
    outcome = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert (
        outcome.resumed and (outcome.archives[0].root / "workspace/ordinary").is_file()
    )


def test_daily_lifecycle_initializes_session_workspace_and_active_memory(
    tmp_path: Path,
) -> None:
    session, workspace, home, coordinator = _daily_system(tmp_path)
    home_manifest_before = _home_manifest_bytes(home)

    outcome = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    assert outcome.active_day == NEW_DAY
    assert outcome.archives == ()
    assert session.active_day == NEW_DAY
    assert workspace.active_day == NEW_DAY
    assert (session.root / "Memory.md").is_file()
    assert _home_manifest_bytes(home) == home_manifest_before
    assert not (tmp_path / "archive").exists()


def test_daily_rollover_archives_session_workspace_and_trash_but_preserves_home(
    tmp_path: Path,
) -> None:
    session, workspace, home, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    session.record_turn(
        completion("2026-07-11/1000"),
        status=TurnOutcomeStatus.ANSWERED,
        output=SessionOutputRecord(text="old answer"),
        exhausted=False,
        day=OLD_DAY,
    )
    workspace.write_text("workspace:kept.md", "old workspace")
    workspace.write_text("workspace:discard.md", "discard")
    workspace.trash_resource(
        "workspace:discard.md",
    )
    home.write_resource(
        "home:resource/skills/refactor/references/new.md",
        "runtime-only home resource",
    )
    home_manifest_before = _home_manifest_bytes(home)

    outcome = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    assert len(outcome.archives) == 1
    archive = outcome.archives[0].root
    assert archive == tmp_path / "archive" / "20260712T000001.123456+0800"
    assert archive is not None
    assert (archive / "session" / "turns" / "1000.json").is_file()
    assert (archive / "workspace" / "kept.md").read_text(encoding="utf-8") == (
        "old workspace"
    )
    assert any((archive / "trash").rglob("*.json"))
    assert not (archive / "home").exists()
    transition = json.loads((archive / "transition.json").read_text(encoding="utf-8"))
    assert transition["from_day"] == str(OLD_DAY)
    assert transition["to_day"] == str(NEW_DAY)
    assert "settlement_status" not in transition
    assert transition["completed_steps"] == [
        "workspace_prepared",
        "session_archived",
        "workspace_archived",
        "active_initialized",
    ]

    assert session.active_day == NEW_DAY
    assert session.revision == 0
    assert workspace.active_day == NEW_DAY
    assert workspace.load_manifest().resources == ()
    assert (
        home.runtime_root / "skills" / "refactor" / "references" / "new.md"
    ).read_text(encoding="utf-8") == "runtime-only home resource"
    assert _home_manifest_bytes(home) == home_manifest_before
    assert coordinator.session_archive_for(OLD_DAY) == archive / "session"
    assert coordinator.session_archive_for(NEW_DAY) is None
    assert not tuple((tmp_path / "archive").glob(".pending-*"))


def test_daily_transition_observations_report_bounded_terminal_facts(
    tmp_path: Path,
) -> None:
    observations = _RecordingObservations()
    _, workspace, _, coordinator = _daily_system(
        tmp_path,
        observations=observations,
    )
    scope = RunScope().push(RunLevel.MODULE, "daily_lifecycle")
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME, scope=scope)
    workspace.write_text("workspace:private.md", "private workspace body")

    coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME, scope=scope)

    assert [event.name for event in observations.events] == [
        "daily.transition.started",
        "daily.transition.completed",
    ]
    assert [event.level for event in observations.events] == [
        ObservationLevel.VERBOSE,
        ObservationLevel.NORMAL,
    ]
    completed = observations.events[-1]
    assert completed.scope == scope
    assert completed.payload["from_day"] == str(OLD_DAY)
    assert completed.payload["to_day"] == str(NEW_DAY)
    assert "private workspace body" not in repr(observations.events)
    assert str(tmp_path) not in repr(observations.events)


def test_daily_rollover_resume_does_not_touch_home(
    tmp_path: Path,
) -> None:
    session, workspace, home, _ = _daily_system(tmp_path)
    failing_workspace = _FailAfterArchiveWorkspace(workspace)
    coordinator = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive",
        session=session,
        workspace=failing_workspace,
        memory=_memory(tmp_path, session),
    )
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:old.md", "old")
    home.write_resource("home:resource/skills/refactor/notes.md", "keep home")
    home_manifest_before = _home_manifest_bytes(home)

    with pytest.raises(ArchiveInvariantError, match="WorkspaceIOError"):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    pending = tuple((tmp_path / "archive").glob(".pending-*"))
    assert len(pending) == 1
    assert (pending[0] / "workspace" / "old.md").is_file()
    assert workspace.active_day == OLD_DAY
    assert (
        home.read_resource("home:resource/skills/refactor/notes.md").text == "keep home"
    )
    assert _home_manifest_bytes(home) == home_manifest_before

    resumed = DailyLifecycleCoordinator(
        archive_root=tmp_path / "archive",
        session=session,
        workspace=workspace,
        memory=_memory(tmp_path, session),
    ).ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    assert resumed.resumed is True
    assert len(resumed.archives) == 1
    assert (resumed.archives[0].root / "workspace" / "old.md").is_file()
    assert not (resumed.archives[0].root / "home").exists()
    assert session.active_day == NEW_DAY
    assert workspace.active_day == NEW_DAY
    assert (
        home.read_resource("home:resource/skills/refactor/notes.md").text == "keep home"
    )
    assert _home_manifest_bytes(home) == home_manifest_before


def test_daily_initial_journal_failure_discards_empty_pending_and_keeps_old_day(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session, workspace, home, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    marker, protected_before = _protected_state(tmp_path, home)
    original_write = daily_module.atomic_write_text

    def fail_initial_journal(path: Path, text: str, *, encoding: str = "utf-8") -> None:
        raise OSError("injected initial journal failure")

    monkeypatch.setattr(daily_module, "atomic_write_text", fail_initial_journal)
    with pytest.raises(ArchiveInvariantError, match="journal"):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    assert session.active_day == OLD_DAY
    assert workspace.active_day == OLD_DAY
    assert not tuple((tmp_path / "archive").glob(".pending-*"))
    _assert_protected_state(home, marker, protected_before)

    monkeypatch.setattr(daily_module, "atomic_write_text", original_write)
    assert coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME).archives


def test_daily_resumes_session_move_when_step_journal_write_failed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session, workspace, home, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    session.record_turn(
        completion("2026-07-11/1001"),
        status=TurnOutcomeStatus.ANSWERED,
        output=SessionOutputRecord(text="saved"),
        exhausted=False,
        day=OLD_DAY,
    )
    marker, protected_before = _protected_state(tmp_path, home)
    original_write = daily_module.atomic_write_text
    writes = 0

    def fail_second_journal(path: Path, text: str, *, encoding: str = "utf-8") -> None:
        nonlocal writes
        writes += 1
        if writes == 3:
            raise OSError("injected session step journal failure")
        original_write(path, text, encoding=encoding)

    monkeypatch.setattr(daily_module, "atomic_write_text", fail_second_journal)
    with pytest.raises(ArchiveInvariantError, match="journal"):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    pending = _only_pending(tmp_path)
    assert (pending / "session" / "turns" / "1001.json").is_file()
    assert session.active_day is None
    assert workspace.active_day == OLD_DAY
    _assert_protected_state(home, marker, protected_before)

    monkeypatch.setattr(daily_module, "atomic_write_text", original_write)
    resumed = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert resumed.resumed is True
    assert resumed.archives
    assert session.active_day == NEW_DAY
    assert workspace.active_day == NEW_DAY
    _assert_protected_state(home, marker, protected_before)


def test_daily_resumes_after_trash_move_before_workspace_move(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session, workspace, home, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    workspace.write_text("workspace:trash-window.md", "trash me")
    workspace.trash_resource(
        "workspace:trash-window.md",
    )
    workspace.write_text("workspace:keep-window.md", "keep me")
    marker, protected_before = _protected_state(tmp_path, home)
    original_rename = Path.rename
    failed = False

    def fail_workspace_move(source: Path, target: Path) -> Path:
        nonlocal failed
        if not failed and source == workspace.root / "keep-window.md":
            failed = True
            raise OSError("injected workspace move failure")
        return original_rename(source, target)

    monkeypatch.setattr(Path, "rename", fail_workspace_move)
    with pytest.raises(ArchiveInvariantError, match="Workspace"):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    pending = _only_pending(tmp_path)
    assert (pending / "trash").is_dir()
    assert not (workspace.root / ".tinysoul" / "trash").exists()
    assert (workspace.root / "keep-window.md").is_file()
    _assert_protected_state(home, marker, protected_before)

    monkeypatch.setattr(Path, "rename", original_rename)
    resumed = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert resumed.resumed is True
    assert resumed.archives
    assert (resumed.archives[0].root / "workspace" / "keep-window.md").is_file()
    assert (resumed.archives[0].root / "trash").is_dir()
    _assert_protected_state(home, marker, protected_before)


def test_daily_resumes_after_active_init_before_step_journal_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session, workspace, home, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    marker, protected_before = _protected_state(tmp_path, home)
    original_write = daily_module.atomic_write_text
    writes = 0

    def fail_active_step(path: Path, text: str, *, encoding: str = "utf-8") -> None:
        nonlocal writes
        writes += 1
        if writes == 5:
            raise OSError("injected active init journal failure")
        original_write(path, text, encoding=encoding)

    monkeypatch.setattr(daily_module, "atomic_write_text", fail_active_step)
    with pytest.raises(ArchiveInvariantError, match="journal"):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    assert session.active_day == NEW_DAY
    assert workspace.active_day == NEW_DAY
    assert _only_pending(tmp_path).is_dir()
    _assert_protected_state(home, marker, protected_before)

    monkeypatch.setattr(daily_module, "atomic_write_text", original_write)
    resumed = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert resumed.resumed is True
    assert resumed.archives
    _assert_protected_state(home, marker, protected_before)


def test_daily_resumes_final_archive_rename_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    observations = _RecordingObservations()
    session, workspace, home, coordinator = _daily_system(
        tmp_path,
        observations=observations,
    )
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    marker, protected_before = _protected_state(tmp_path, home)
    original_replace = daily_module.os.replace
    failed = False

    def fail_final_replace(source: Path, target: Path) -> None:
        nonlocal failed
        if not failed and Path(source).name.startswith(".pending-"):
            failed = True
            raise OSError("injected final archive rename failure")
        original_replace(source, target)

    monkeypatch.setattr(daily_module.os, "replace", fail_final_replace)
    with pytest.raises(ArchiveInvariantError, match="finalize"):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    pending = _only_pending(tmp_path)
    transition = json.loads((pending / "transition.json").read_text(encoding="utf-8"))
    assert transition["completed_steps"] == [
        "workspace_prepared",
        "session_archived",
        "workspace_archived",
        "active_initialized",
    ]
    assert session.active_day == NEW_DAY
    assert workspace.active_day == NEW_DAY
    _assert_protected_state(home, marker, protected_before)
    assert [event.name for event in observations.events] == [
        "daily.transition.started",
        "daily.transition.failed",
    ]

    monkeypatch.setattr(daily_module.os, "replace", original_replace)
    resumed = coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)
    assert resumed.resumed is True
    assert resumed.archives
    assert [event.name for event in observations.events[-2:]] == [
        "daily.transition.started",
        "daily.transition.recovered",
    ]
    assert observations.events[-1].level is ObservationLevel.NORMAL
    _assert_protected_state(home, marker, protected_before)


def test_daily_recovers_pending_then_rolls_forward_again_for_current_day(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session, workspace, home, coordinator = _daily_system(tmp_path)
    coordinator.ensure_active_day(OLD_DAY, now=ROLLOVER_TIME)
    marker, protected_before = _protected_state(tmp_path, home)
    original_write = daily_module.atomic_write_text
    writes = 0

    def fail_session_step(path: Path, text: str, *, encoding: str = "utf-8") -> None:
        nonlocal writes
        writes += 1
        if writes == 2:
            raise OSError("injected old pending transition")
        original_write(path, text, encoding=encoding)

    monkeypatch.setattr(daily_module, "atomic_write_text", fail_session_step)
    with pytest.raises(ArchiveInvariantError):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    monkeypatch.setattr(daily_module, "atomic_write_text", original_write)
    outcome = coordinator.ensure_active_day(THIRD_DAY, now=SECOND_ROLLOVER_TIME)

    archives = tuple(
        path
        for path in (tmp_path / "archive").iterdir()
        if path.is_dir() and not path.name.startswith(".pending-")
    )
    assert len(archives) == 2
    assert outcome.active_day == THIRD_DAY
    assert tuple(item.day for item in outcome.archives) == (OLD_DAY, NEW_DAY)
    index = json.loads((tmp_path / "archive/catalog.json").read_text())
    assert all(entry["retained_from"] == str(THIRD_DAY) for entry in index["entries"])
    assert session.active_day == THIRD_DAY
    assert workspace.active_day == THIRD_DAY
    assert not tuple((tmp_path / "archive").glob(".pending-*"))
    _assert_protected_state(home, marker, protected_before)


def test_daily_lifecycle_rejects_overlapping_archive_before_initialization(
    tmp_path: Path,
) -> None:
    session, workspace, home, _ = _daily_system(tmp_path)
    home_manifest_before = _home_manifest_bytes(home)
    coordinator = DailyLifecycleCoordinator(
        archive_root=tmp_path / "runtime",
        session=session,
        workspace=workspace,
        memory=_memory(tmp_path, session),
    )

    with pytest.raises(ArchiveContractError, match="overlaps"):
        coordinator.ensure_active_day(NEW_DAY, now=ROLLOVER_TIME)

    assert session.active_day is None
    assert workspace.active_day is None
    assert _home_manifest_bytes(home) == home_manifest_before


@dataclass
class _FailAfterArchiveWorkspace:
    engine: WorkspaceEngine
    failed: bool = False

    @property
    def root(self) -> Path:
        return self.engine.root

    @property
    def active_day(self) -> CalendarDay | None:
        return self.engine.active_day

    def initialize_day(self, day: CalendarDay) -> object:
        return self.engine.initialize_day(day)

    def transition_layout(self) -> tuple[str, ...]:
        return self.engine.transition_layout()

    def prepare_archive(self, day: CalendarDay, *, target: Path) -> None:
        self.engine.prepare_archive(day, target=target)

    def activate_day(
        self, day: CalendarDay, *, previous: CalendarDay, source: Path
    ) -> None:
        self.engine.activate_day(day, previous=previous, source=source)

    def archive_day(
        self,
        day: CalendarDay,
        *,
        workspace_target: Path,
        trash_target: Path,
    ) -> None:
        self.engine.archive_day(
            day,
            workspace_target=workspace_target,
            trash_target=trash_target,
        )
        if not self.failed:
            self.failed = True
            raise WorkspaceIOError("injected Workspace failure after archive")


def _daily_system(
    root: Path,
    *,
    observations: ObservationEmitter | None = None,
) -> tuple[
    SessionEngine,
    WorkspaceEngine,
    AgentHomeEngine,
    DailyLifecycleCoordinator,
]:
    original_home = root / "home"
    core = original_home / "agent" / "AGENT.md"
    core.parent.mkdir(parents=True)
    core.write_text("core", encoding="utf-8")
    session = SessionEngine(SessionSettings(root=root / "runtime" / "session"))
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=root / "runtime" / "workspace")
    ).build()
    home = AgentHomeEngineBuilder(
        AgentHomeSettings(
            original_root=original_home,
            runtime_root=root / "runtime" / "home",
        )
    ).build()
    coordinator = DailyLifecycleCoordinator(
        archive_root=root / "archive",
        session=session,
        workspace=workspace,
        memory=_memory(root, session),
        observations=observations,
    )
    return session, workspace, home, coordinator


def _home_manifest_bytes(home: AgentHomeEngine) -> bytes:
    return (home.runtime_root / ".tinysoul" / "home_overlay.json").read_bytes()


def _memory(root: Path, session: SessionEngine) -> MemoryEngine:
    return MemoryEngine(
        settings=MemorySettings(root=root / "memory"),
        active_session_root=session.root,
    )


def _protected_state(
    root: Path,
    home: AgentHomeEngine,
) -> tuple[Path, tuple[bytes, bytes]]:
    marker = root / "memory" / ".tinysoul" / "lifecycle-probe"
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text("memory must stay unchanged", encoding="utf-8")
    return marker, (_home_manifest_bytes(home), marker.read_bytes())


def _assert_protected_state(
    home: AgentHomeEngine,
    marker: Path,
    expected: tuple[bytes, bytes],
) -> None:
    assert (_home_manifest_bytes(home), marker.read_bytes()) == expected


def _only_pending(root: Path) -> Path:
    pending = tuple((root / "archive").glob(".pending-*"))
    assert len(pending) == 1
    return pending[0]


@dataclass
class _RecordingObservations:
    events: list[ObservationEvent] = field(default_factory=list)

    def enabled(self, level: ObservationLevel) -> bool:
        return True

    def emit(self, event: ObservationEvent) -> None:
        self.events.append(event)
