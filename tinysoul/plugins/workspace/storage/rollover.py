"""Split the real tree using the frozen day index, never a partially moved tree."""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path

from ..config import WorkspaceSettings
from ..errors import WorkspaceInvariantError, WorkspaceReconciliationError
from .manifest import (
    WorkspaceManifest,
    WorkspaceManifestStore,
    WorkspaceResourceKind,
    WorkspaceResourceRecord,
)
from .reconcile import WorkspaceReconciler, WorkspaceReconcileResult, derive_pins


def _check_path(path: Path) -> None:
    if path.is_symlink() or path.is_junction():
        raise WorkspaceInvariantError("Workspace transition cannot traverse redirects")


def _move(source: Path, destination: Path, *, directory: bool) -> None:
    """A unit may already have moved before the journal step was saved."""
    _check_path(source)
    _check_path(destination)
    present_at_source = source.exists()
    if present_at_source == destination.exists():
        raise WorkspaceInvariantError(
            "Workspace transition has conflicting or missing content"
        )
    present = source if present_at_source else destination
    if not (present.is_dir() if directory else present.is_file()):
        raise WorkspaceInvariantError("Workspace transition resource type changed")
    if present == source:
        destination.parent.mkdir(parents=True, exist_ok=True)
        source.rename(destination)


@dataclass(frozen=True)
class WorkspaceRollover:
    settings: WorkspaceSettings
    store: WorkspaceManifestStore
    discovery: WorkspaceReconciler

    def _archive(self, target: Path) -> WorkspaceManifestStore:
        path = target / ".tinysoul" / "workspace_manifest.json"
        for item in (
            self.settings.root,
            self.store.path.parent,
            self.store.path,
            target,
            path.parent,
            path,
        ):
            _check_path(item)
        return WorkspaceManifestStore(path)

    def freeze(self, day: str, target: Path) -> None:
        archive = self._archive(target)
        if archive.path.exists():
            self._frozen(day, target)
            return
        if target.exists() and any(p.name != ".tinysoul" for p in target.iterdir()):
            raise WorkspaceInvariantError("Cannot freeze a populated Workspace archive")
        scan = self.discovery.reconcile(refresh_projects=True)
        if not scan.complete:
            raise WorkspaceReconciliationError(
                "Workspace archive requires complete discovery"
            )
        if scan.manifest.day != day:
            raise WorkspaceInvariantError("Cannot freeze the wrong Workspace day")
        archive.save(scan.manifest)

    def _frozen(self, day: str, target: Path) -> WorkspaceManifest:
        old = self._archive(target).load()
        if old.day != day or old.schema_version != 7 or old != self.store.load():
            raise WorkspaceInvariantError(
                "Workspace transition does not match frozen index"
            )
        if derive_pins(old, old.explicit_pins) != old:
            raise WorkspaceInvariantError("Inconsistent frozen Workspace pin sources")
        return old

    @staticmethod
    def _retained(old: WorkspaceManifest) -> set[Path]:
        retained = {Path(r.relative_path) for r in old.resources if r.pinned}
        return retained | {p for path in retained for p in path.parents}

    def archive(self, day: str, target: Path, trash: Path) -> None:
        old = self._frozen(day, target)
        root = self.settings.root
        retained = self._retained(old)
        # Parents precede children, so a retained parent has already been checked
        # before either path of a movement is accessed.
        units: list[WorkspaceResourceRecord] = []
        directories = {Path(".")}
        for item in old.resources:
            path = Path(item.relative_path)
            if path.parent not in directories or path.parts[0].lower() == ".tinysoul":
                raise WorkspaceInvariantError("Invalid frozen Workspace tree")
            if item.kind is WorkspaceResourceKind.DIRECTORY:
                directories.add(path)
            if path in retained:
                _check_path(root / path)
                _check_path(target / path)
                if not (root / path).exists():
                    raise WorkspaceInvariantError(
                        "Retained Workspace resource disappeared"
                    )
                if (
                    item.kind is not WorkspaceResourceKind.DIRECTORY
                    and (target / path).exists()
                ):
                    raise WorkspaceInvariantError(
                        "Unexpected retained file in pending archive"
                    )
            elif path.parent == Path(".") or path.parent in retained:
                if any(
                    root / path == p or root / path in p.parents
                    for p in (self.store.path, self.settings.trash_root)
                ):
                    raise WorkspaceInvariantError(
                        "Workspace move contains internal storage"
                    )
                units.append(item)

        source = self.settings.trash_root
        _check_path(source)
        _check_path(trash)
        if not source.exists() and not trash.exists():
            trash.mkdir()
        else:
            _move(source, trash, directory=True)
        for item in units:
            _move(
                root / item.relative_path,
                target / item.relative_path,
                directory=item.kind is WorkspaceResourceKind.DIRECTORY,
            )
        self._verify(old, target)

    def _verify(self, old: WorkspaceManifest, target: Path) -> None:
        retained = self._retained(old)
        for record in old.resources:
            relative = Path(record.relative_path)
            kept = relative in retained
            path = (self.settings.root if kept else target) / relative
            _check_path(path)
            directory = record.kind is WorkspaceResourceKind.DIRECTORY
            if not (path.is_dir() if directory else path.is_file()):
                raise WorkspaceInvariantError("Workspace transition lost a resource")
            if not kept and (self.settings.root / relative).exists():
                raise WorkspaceInvariantError(
                    "Archived resource also exists in active Workspace"
                )

    def activate(
        self, source: Path, previous: str, day: str
    ) -> WorkspaceReconcileResult:
        old = self._archive(source).load()
        current = self.store.load()
        if old.day != previous or old.schema_version != 7:
            raise WorkspaceInvariantError("Invalid Workspace archive for activation")
        if current.day != day and current != old:
            raise WorkspaceInvariantError("Workspace activation source changed")
        self._verify(old, source)
        if current.day == day:
            if (
                current.schema_version != 7
                or current.explicit_pins != old.explicit_pins
            ):
                raise WorkspaceInvariantError("Published Workspace pins changed")
            return WorkspaceReconcileResult(current, current.resources)
        scan = self.discovery.reconcile(
            pins=old.explicit_pins, publish=False, refresh_projects=True
        )
        if not scan.complete:
            raise WorkspaceReconciliationError("New Workspace discovery is incomplete")
        if {r.ref for r in scan.resources if r.pinned} != {
            r.ref for r in old.resources if r.pinned
        }:
            raise WorkspaceInvariantError("Workspace selection changed during rollover")
        active = replace(scan.manifest, day=day)
        self.store.save(active)
        return replace(scan, manifest=active, changed=True)
