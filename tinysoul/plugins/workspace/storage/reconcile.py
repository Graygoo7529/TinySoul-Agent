"""Bounded disk discovery without content versions or commit guards."""

from __future__ import annotations

import os
from stat import S_ISDIR, S_ISREG
from dataclasses import dataclass, field, replace
from enum import StrEnum
from pathlib import Path

from tinysoul.infra.filesystem import FilesystemBoundaryError, resolve_under_root
from tinysoul.prompts.plugins import workspace as prompt_text

from ..config import WorkspaceSettings
from ..errors import (
    WorkspaceContractError,
    WorkspaceInputMigrationError,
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
from .projects import is_input, pinnable, read_project


def derive_pins(
    manifest: WorkspaceManifest, pins: tuple[str, ...]
) -> WorkspaceManifest:
    existing = {Path(item.relative_path): item.ref for item in manifest.resources}
    if len(existing) != len(manifest.resources):
        raise WorkspaceInvariantError("Ambiguous Workspace path identities")

    def lookup(ref: str) -> str | None:
        return existing.get(Path(WorkspaceRef.parse(ref).relative_path))

    explicit = {r for ref in pins if (r := lookup(ref)) is not None}
    sources: dict[str, list[str]] = {ref: ["explicit"] for ref in explicit}
    for item in manifest.resources:
        if item.project:
            sources.setdefault(item.ref, []).append("project")
            for target in item.project.linked_refs:
                if (resolved := lookup(target)) and item.ref not in sources.get(
                    resolved, ()
                ):
                    sources.setdefault(resolved, []).append(item.ref)
    records = []
    # Parents precede descendants in canonical ref order.
    for item in manifest.resources:
        direct = sources.get(item.ref, [])
        if not direct and item.ref.rpartition("/")[0] in sources:
            sources[item.ref] = direct = ["inherited"]
        project = item.project
        if project:
            project = replace(
                project,
                unresolved_refs=tuple(
                    r for r in project.linked_refs if lookup(r) is None
                ),
            )
        records.append(replace(item, pin_sources=tuple(direct), project=project))
    return WorkspaceManifest(
        day=manifest.day,
        explicit_pins=tuple(sorted(explicit)),
        resources=tuple(records),
    )


def _check_upgrade(manifest: WorkspaceManifest) -> None:
    for ref in manifest.explicit_pins:
        if is_input(ref):
            raise WorkspaceInputMigrationError(ref)
    for item in manifest.resources:
        if is_input(item.ref) and (
            item.pinned
            or item.kind
            not in (WorkspaceResourceKind.IMAGE, WorkspaceResourceKind.DIRECTORY)
        ):
            raise WorkspaceInputMigrationError(item.ref)
        if item.project and any(map(is_input, item.project.linked_refs)):
            raise WorkspaceInputMigrationError(item.ref)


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
        relative = path.relative_to(self._settings.root.resolve()).as_posix()
        ref = WorkspaceRef.from_relative_path(relative)
        return self._record(ref, self.path_for(ref))

    def _record(self, ref: WorkspaceRef, resolved: Path) -> WorkspaceResourceRecord:
        try:
            stat = resolved.stat(follow_symlinks=False)
            if S_ISDIR(stat.st_mode):
                kind, media_type, suffix, label = (
                    WorkspaceResourceKind.DIRECTORY,
                    "inode/directory",
                    "",
                    "Directory",
                )
            elif S_ISREG(stat.st_mode):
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
            relative_path=ref.relative_path,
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
        refresh_projects: bool = False,
        publish: bool = True,
    ) -> WorkspaceReconcileResult:
        try:
            self._settings.root.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise WorkspaceIOError("Workspace root cannot be prepared") from exc
        current = self._store.load()
        upgrading = current.schema_version < 7
        previous = (
            {}
            if upgrading or refresh_projects
            else {r.ref: r for r in current.resources}
        )
        root = self._settings.root.resolve()
        # Walk top-down from one resolved root. Pruning internal and redirected
        # directories here avoids resolving the same parent chain for each child.
        ignored = {Path(name) for name in (*self._settings.ignore_dirs, ".tinysoul")}
        internal = {self._store.path.resolve(), self._settings.trash_root.resolve()}
        if self._store.path.parent.resolve() != root:
            internal.add(self._store.path.parent.resolve())
        for item in current.resources:
            if (
                item.pinned
                and any(
                    Path(part) in ignored for part in Path(item.relative_path).parts
                )
                and (root / item.relative_path).exists()
            ):
                raise WorkspaceInvariantError(
                    "Ignored paths would hide an existing pin"
                )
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
            if parent.resolve() != parent:
                raise WorkspaceInvariantError(
                    "Workspace directory redirected during discovery"
                )
            names[:] = sorted(name for name in names if Path(name) not in ignored)
            for name in (*names, *sorted(filenames)):
                path = parent / name
                if path in internal:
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
                    ref = WorkspaceRef.from_relative_path(relative)
                    if Path(name) in ignored:
                        raise WorkspaceContractError(
                            "Workspace internal paths are not resources"
                        )
                    record = self._record(ref, path)
                    if (
                        record.kind is WorkspaceResourceKind.TEXT
                        and record.ref.lower().endswith(".project.md")
                        and pinnable(record.ref, legacy=upgrading)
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
                                self.path_for(ref),
                                record.ref,
                                self._settings.max_write_chars,
                                legacy=upgrading,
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
            if upgrading:
                _check_upgrade(current)
                _check_upgrade(replace(current, resources=ordered))
            selected = current.explicit_pins if pins is None else pins
            manifest = derive_pins(
                replace(current, resources=ordered),
                (*selected, *restore),
            )
            ordered = manifest.resources
        changed = manifest != current
        if changed and publish:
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
