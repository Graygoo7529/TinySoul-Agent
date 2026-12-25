"""Bounded disk discovery without content versions or commit guards."""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field, replace
from enum import StrEnum
from pathlib import Path

from tinysoul.infra.filesystem import FilesystemBoundaryError, resolve_under_root
from tinysoul.prompts.plugins import workspace as prompt_text

from ..config import WorkspaceSettings
from ..errors import (
    WorkspaceContractError,
    WorkspaceIOError,
    WorkspaceNotFoundError,
    WorkspaceInvariantError,
)
from ..inspection.classification import WorkspaceResourceClassifier
from ..refs import WorkspaceRef
from .manifest import (
    WorkspaceManifest,
    WorkspaceManifestStore,
    WorkspaceResourceKind,
    WorkspaceResourceRecord,
)
from .projects import pinnable, read_project


def derive_pins(
    manifest: WorkspaceManifest, pins: tuple[str, ...]
) -> WorkspaceManifest:
    existing = {item.ref for item in manifest.resources}
    explicit = existing.intersection(pins)
    sources: dict[str, list[str]] = {ref: ["explicit"] for ref in explicit}
    for item in manifest.resources:
        if item.project:
            sources.setdefault(item.ref, []).append("project")
            for target in item.project.linked_refs:
                if target in existing:
                    sources.setdefault(target, []).append(item.ref)
    records = []
    # Parents precede descendants in canonical ref order.
    for item in manifest.resources:
        direct = sources.get(item.ref, [])
        if not direct and item.ref.rpartition("/")[0] in sources:
            sources[item.ref] = direct = ["inherited"]
        records.append(replace(item, pin_sources=tuple(direct)))
    return replace(
        manifest,
        schema_version=6,
        explicit_pins=tuple(sorted(explicit)),
        resources=tuple(records),
    )


def pinned_bytes(manifest: WorkspaceManifest) -> int:
    return sum(r.size for r in manifest.resources if r.pinned)


def carry_forward(settings: WorkspaceSettings, source: Path, day: str) -> None:
    """The pending archive owns this staging tree until its atomic publication."""
    old = WorkspaceManifestStore(
        source / ".tinysoul" / "workspace_manifest.json"
    ).load()
    if not old.day or settings.root.exists():
        raise WorkspaceInvariantError("Cannot replace an unrecognized active Workspace")
    # Belongs to this journal, on the same volume as the archived root.
    stage = source.parent / "next-workspace"
    if stage.is_symlink() or stage.is_junction():
        raise WorkspaceInvariantError("Invalid carry directory")
    if stage.exists():
        shutil.rmtree(stage)
    stage.mkdir()
    target = replace(settings, root=stage, manifest_path=Path(), trash_root=Path())
    store = WorkspaceManifestStore(target.manifest_path)
    original = replace(settings, root=source, manifest_path=Path(), trash_root=Path())
    reader = WorkspaceReconciler(
        settings=original, manifest_store=WorkspaceManifestStore(original.manifest_path)
    )
    # Explicit directories and each project's direct targets form indivisible
    # groups. An overlapping file only consumes the remaining allowance once.
    records = {r.ref: r for r in old.resources if r.pinned and pinnable(r.ref)}
    projects = {r.ref: r.project for r in records.values() if r.project}
    groups = dict.fromkeys((*sorted(projects), *old.explicit_pins))
    selected: set[str] = set()
    skipped = []
    remaining = settings.max_pinned_bytes
    for ref in groups:
        project = projects.get(ref)
        roots = {ref, *(project.linked_refs if project else ())}
        prefixes = tuple(
            r + "/"
            for r in roots
            if r in records and records[r].kind is WorkspaceResourceKind.DIRECTORY
        )
        members = {r for r in roots if r in records}
        if prefixes:
            members.update(r for r in records if r.startswith(prefixes))
        added = members - selected
        cost = sum(records[r].size for r in added)
        if cost > remaining:
            skipped.append(ref)
            continue
        remaining -= cost
        selected.update(added)
    for ref in sorted(selected):
        record = records[ref]
        path = reader.path_for(ref)
        dest = stage / record.relative_path
        if record.kind is WorkspaceResourceKind.DIRECTORY:
            dest.mkdir(parents=True, exist_ok=True)
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, dest)
    store.save(
        WorkspaceManifest(
            day=day,
            carried_from=old.day,
            explicit_pins=tuple(
                r for r in old.explicit_pins if r in selected and r not in skipped
            ),
            skipped_pins=tuple(sorted(skipped)),
        )
    )
    prepared = WorkspaceReconciler(settings=target, manifest_store=store).reconcile()
    if (
        not prepared.complete
        or pinned_bytes(prepared.manifest) > settings.max_pinned_bytes
    ):
        raise WorkspaceInvariantError("Incomplete carry directory")
    os.replace(stage, settings.root)


class WorkspaceDiscoverySkipKind(StrEnum):
    """Stable reasons why disk discovery omitted a resource."""

    INTERNAL = "internal"
    UNSAFE_PATH = "unsafe_path"
    IO_ERROR = "io_error"
    CONTRACT = "contract"
    INVARIANT = "invariant"


class WorkspaceReconcileStatus(StrEnum):
    """Whether disk discovery was complete enough to commit."""

    COMPLETE = "complete"
    INCOMPLETE = "incomplete"


@dataclass(frozen=True)
class WorkspaceDiscoverySkip:
    """One resource omitted during workspace disk discovery."""

    kind: WorkspaceDiscoverySkipKind
    path: str

    def __post_init__(self) -> None:
        if not isinstance(self.kind, WorkspaceDiscoverySkipKind):
            raise WorkspaceContractError(
                "WorkspaceDiscoverySkip.kind must be a WorkspaceDiscoverySkipKind"
            )
        if not self.path:
            raise WorkspaceContractError(
                "WorkspaceDiscoverySkip.path must be non-empty"
            )


@dataclass(frozen=True)
class WorkspaceReconcileResult:
    """Outcome of reconciling the workspace disk with its manifest."""

    manifest: WorkspaceManifest
    resources: tuple[WorkspaceResourceRecord, ...] = field(default_factory=tuple)
    skipped: tuple[WorkspaceDiscoverySkip, ...] = field(default_factory=tuple)
    limit_reached: bool = False
    status: WorkspaceReconcileStatus = WorkspaceReconcileStatus.COMPLETE
    changed: bool = False

    @property
    def complete(self) -> bool:
        return self.status is WorkspaceReconcileStatus.COMPLETE

    @property
    def skipped_count(self) -> int:
        return len(self.skipped)

    def skip_counts(self) -> dict[str, int]:
        counts: dict[str, int] = {}
        for item in self.skipped:
            key = item.kind.value
            counts[key] = counts.get(key, 0) + 1
        return counts


class WorkspaceReconciler:
    def __init__(
        self, *, settings: WorkspaceSettings, manifest_store: WorkspaceManifestStore
    ) -> None:
        self._settings = settings
        self._store = manifest_store
        self._classifier = WorkspaceResourceClassifier()

    def path_for(self, ref: WorkspaceRef | str) -> Path:
        parsed = WorkspaceRef.parse(ref) if isinstance(ref, str) else ref
        if not isinstance(parsed, WorkspaceRef):
            raise WorkspaceContractError("Workspace ref is invalid")
        root = self._settings.root
        parts = parsed.path.parts
        if any(
            part in self._settings.ignore_dirs or part == ".tinysoul" for part in parts
        ):
            raise WorkspaceContractError("Workspace internal paths are not resources")
        if any(
            (root.joinpath(*parts[:index])).is_symlink()
            or (root.joinpath(*parts[:index])).is_junction()
            for index in range(1, len(parts) + 1)
        ):
            raise WorkspaceContractError(
                "Workspace refs cannot traverse filesystem redirects"
            )
        try:
            resolved = resolve_under_root(root, parsed.relative_path)
        except FilesystemBoundaryError as exc:
            raise WorkspaceContractError(
                "Workspace ref escapes its owner root"
            ) from exc
        if self.is_internal_path(resolved):
            raise WorkspaceContractError("Workspace internal paths are not resources")
        return resolved

    def is_internal_path(self, path: Path) -> bool:
        resolved = path.resolve()
        metadata = self._store.path.parent.resolve()
        trash = self._settings.trash_root.resolve()
        return (
            resolved == self._store.path.resolve()
            or resolved == trash
            or trash in resolved.parents
            or (
                metadata != self._settings.root.resolve()
                and (resolved == metadata or metadata in resolved.parents)
            )
        )

    def inspect_record(self, path: Path) -> WorkspaceResourceRecord:
        try:
            relative = path.relative_to(self._settings.root.resolve()).as_posix()
            ref = WorkspaceRef.from_relative_path(relative)
            resolved = self.path_for(ref)
            stat = resolved.stat()
            if resolved.is_dir():
                kind, media_type, suffix, label = (
                    WorkspaceResourceKind.DIRECTORY,
                    "inode/directory",
                    "",
                    "Directory",
                )
            elif resolved.is_file():
                classification = self._classifier.classify(resolved)
                kind, media_type, suffix = (
                    classification.kind,
                    classification.media_type,
                    classification.suffix,
                )
                label = classification.summary_label
            else:
                raise WorkspaceContractError(
                    "Workspace resource must be a regular file or directory"
                )
        except FileNotFoundError as exc:
            raise WorkspaceNotFoundError(
                "Workspace resource does not exist",
                feedback=prompt_text.RESOURCE_NOT_FOUND,
            ) from exc
        except OSError as exc:
            raise WorkspaceIOError("Workspace resource cannot be inspected") from exc
        return WorkspaceResourceRecord(
            ref=str(ref),
            relative_path=relative,
            kind=kind,
            media_type=media_type,
            suffix=suffix,
            summary=label
            if kind is WorkspaceResourceKind.DIRECTORY
            else f"{label}, {stat.st_size} bytes",
            size=0 if kind is WorkspaceResourceKind.DIRECTORY else stat.st_size,
            mtime_ns=stat.st_mtime_ns,
        )

    def reconcile(
        self,
        *,
        pins: tuple[str, ...] | None = None,
        restore: tuple[str, ...] = (),
        written: tuple[str, ...] = (),
    ) -> WorkspaceReconcileResult:
        try:
            self._settings.root.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise WorkspaceIOError("Workspace root cannot be prepared") from exc
        current = self._store.load()
        previous = {r.ref: r for r in current.resources}
        root = self._settings.root.resolve()
        resources: list[WorkspaceResourceRecord] = []
        skipped: list[WorkspaceDiscoverySkip] = []
        limit_reached = False

        def walk_error(error: OSError) -> None:
            skipped.append(
                WorkspaceDiscoverySkip(WorkspaceDiscoverySkipKind.IO_ERROR, "directory")
            )

        for directory, names, filenames in os.walk(
            root, onerror=walk_error, followlinks=False
        ):
            parent = Path(directory)
            names[:] = sorted(
                name
                for name in names
                if name not in self._settings.ignore_dirs and name != ".tinysoul"
            )
            for name in (*names, *sorted(filenames)):
                path = parent / name
                if self.is_internal_path(path):
                    if name in names:
                        names.remove(name)
                    continue
                relative = path.relative_to(root).as_posix()
                if path.is_symlink() or path.is_junction():
                    if name in names:
                        names.remove(name)
                    skipped.append(
                        WorkspaceDiscoverySkip(
                            WorkspaceDiscoverySkipKind.UNSAFE_PATH, relative
                        )
                    )
                    continue
                if len(resources) >= self._settings.max_files:
                    limit_reached = True
                    break
                try:
                    record = self.inspect_record(path)
                    if (
                        record.kind is WorkspaceResourceKind.TEXT
                        and record.ref.lower().endswith(".project.md")
                        and pinnable(record.ref)
                    ):
                        old = previous.get(record.ref)
                        if (
                            old
                            and old.project
                            and record.ref not in written
                            and (old.mtime_ns, old.size)
                            == (record.mtime_ns, record.size)
                        ):
                            project = replace(
                                old.project,
                                roots=tuple(r.refresh() for r in old.project.roots),
                            )
                        else:
                            project = read_project(
                                path, record.ref, self._settings.max_write_chars
                            )
                        record = replace(record, project=project)
                    resources.append(record)
                except WorkspaceContractError:
                    skipped.append(
                        WorkspaceDiscoverySkip(
                            WorkspaceDiscoverySkipKind.CONTRACT, relative
                        )
                    )
                except (WorkspaceIOError, OSError):
                    skipped.append(
                        WorkspaceDiscoverySkip(
                            WorkspaceDiscoverySkipKind.IO_ERROR, relative
                        )
                    )
            if limit_reached:
                break
        ordered = tuple(sorted(resources, key=lambda record: record.ref))
        # An incomplete scan cannot erase metadata for unvisited resources.
        complete = not limit_reached and not any(
            item.kind is not WorkspaceDiscoverySkipKind.UNSAFE_PATH for item in skipped
        )
        manifest = current
        if complete:
            manifest = derive_pins(
                replace(current, resources=ordered),
                current.explicit_pins if pins is None else pins,
            )
            if restore:
                restored = derive_pins(manifest, (*manifest.explicit_pins, *restore))
                if pinned_bytes(restored) <= self._settings.max_pinned_bytes:
                    manifest = restored
            ordered = manifest.resources
        changed = manifest != current
        if changed:
            self._store.save(manifest)
        return WorkspaceReconcileResult(
            manifest=manifest,
            resources=ordered,
            skipped=tuple(skipped),
            limit_reached=limit_reached,
            changed=changed,
            status=(
                WorkspaceReconcileStatus.COMPLETE
                if complete
                else WorkspaceReconcileStatus.INCOMPLETE
            ),
        )
