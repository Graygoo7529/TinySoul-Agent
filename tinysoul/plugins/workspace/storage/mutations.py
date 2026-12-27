"""Serialized Workspace mutations and explicit committed-side-effect failures."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
import os
from pathlib import Path
from threading import RLock

from tinysoul.infra.filesystem import atomic_copy_file, atomic_write_bytes
from tinysoul.prompts.plugins import workspace as prompt_text
from ..config import WorkspaceSettings
from ..errors import WorkspaceContractError, WorkspaceError, WorkspaceIOError
from ..inspection.models import WorkspaceBundleResult, WorkspaceBundleWrite
from ..refs import WorkspaceRef
from .manifest import (
    WorkspaceManifest,
    WorkspaceManifestStore,
    WorkspaceResourceRecord,
    WorkspaceResourceKind,
)
from .reconcile import WorkspaceReconciler
from .projects import is_input, pinnable
from .trash import WorkspaceTrashItem, WorkspaceTrashStore


class WorkspaceEditPosition(StrEnum):
    REPLACE = "replace"
    BEFORE = "before"
    AFTER = "after"

    @classmethod
    def parse(cls, value: object) -> WorkspaceEditPosition:
        try:
            return cls(value)
        except (TypeError, ValueError) as exc:
            raise WorkspaceContractError("Invalid Workspace edit position") from exc


@dataclass(frozen=True)
class WorkspaceTextEdit:
    old_text: str
    new_text: str
    position: WorkspaceEditPosition = WorkspaceEditPosition.REPLACE

    def __post_init__(self) -> None:
        if (
            not isinstance(self.old_text, str)
            or not self.old_text
            or not isinstance(self.new_text, str)
            or not isinstance(self.position, WorkspaceEditPosition)
            or (self.position != WorkspaceEditPosition.REPLACE and not self.new_text)
        ):
            raise WorkspaceContractError(
                "Workspace edit requires non-empty old_text and text new_text"
            )

    def apply(self, text: str, number: int) -> str:
        anchor = self.old_text.replace("\r\n", "\n")
        new = self.new_text.replace("\r\n", "\n")
        matches: list[tuple[int, int]] = []
        offset = text.find(anchor)
        while offset != -1:
            matches.append((offset, offset + len(anchor)))
            offset = text.find(anchor, offset + 1)
        if not matches:
            # Compare complete LF lines, retaining original offsets and whitespace.
            lines = text.split("\n")
            starts = [0]
            for line in lines:
                starts.append(starts[-1] + len(line) + 1)
            wanted = [s.rstrip(" \t") for s in anchor.removesuffix("\n").split("\n")]
            normalized = [s.rstrip(" \t") for s in lines]
            for i, line in enumerate(normalized):
                if line == wanted[0] and normalized[i : i + len(wanted)] == wanted:
                    end = starts[i + len(wanted)] - int(not anchor.endswith("\n"))
                    if end <= len(text):
                        matches.append((starts[i], end))
        if len(matches) != 1:
            lines = tuple(text.count("\n", 0, start) + 1 for start, _ in matches[:5])
            raise WorkspaceContractError(
                "Workspace edit requires a unique anchor",
                feedback=prompt_text.anchor_problem(number, len(matches), lines),
            )
        start, end = matches[0]
        if self.position is WorkspaceEditPosition.BEFORE:
            end = start
            if (start == 0 or text[start - 1] == "\n") and not new.endswith("\n"):
                new += "\n"
        elif self.position is WorkspaceEditPosition.AFTER:
            start = end
            if (
                (end == len(text) or text[end] == "\n")
                and not text[:end].endswith("\n")
                and not new.startswith("\n")
            ):
                new = "\n" + new
        return text[:start] + new + text[end:]


class WorkspaceMutations:
    """One owner lock covers file changes, metadata and publication inputs."""

    def __init__(
        self,
        *,
        settings: WorkspaceSettings,
        store: WorkspaceManifestStore,
        discovery: WorkspaceReconciler,
        trash: WorkspaceTrashStore,
        lock: RLock,
    ) -> None:
        self._settings, self._store, self._discovery = settings, store, discovery
        self._trash, self._lock = trash, lock

    def _writable_path(self, ref: str) -> Path:
        if "#" in ref:
            raise WorkspaceContractError("Workspace write target cannot include a fragment")
        path = self._discovery.path_for(ref)
        if is_input(ref) or (self._settings.root.resolve() / "inputs") in (
            path,
            *path.parents,
        ):
            raise WorkspaceContractError(
                "Managed Workspace inputs are read-only",
                feedback=prompt_text.INPUT_READ_ONLY,
            )
        return path

    def check_write_target(self, ref: str, *, overwrite: bool = False) -> Path:
        with self._lock:
            path = self._writable_path(ref)
            if path.exists() and (not path.is_file() or not overwrite):
                raise WorkspaceContractError(
                    "Workspace target already exists or is not a file",
                    feedback=prompt_text.WRITE_TARGET_CONFLICT,
                )
            if any(
                parent.exists() and not parent.is_dir() for parent in path.parents
            ):
                raise WorkspaceContractError(
                    "Workspace target parent is not a directory",
                    feedback=prompt_text.WRITE_PARENT_NOT_DIRECTORY,
                )
            return path

    def write_bundle(
        self,
        writes: Sequence[WorkspaceBundleWrite],
        *,
        delete_refs: Sequence[str] = (),
    ) -> WorkspaceBundleResult:
        return self._commit(writes, delete_refs, inputs=False)

    def save_inputs(
        self, writes: Sequence[WorkspaceBundleWrite]
    ) -> WorkspaceBundleResult:
        if any(not is_input(item.ref) or item.overwrite for item in writes):
            raise WorkspaceContractError("Expected new input files only")
        return self._commit(writes, (), inputs=True)

    def _commit(
        self,
        writes: Sequence[WorkspaceBundleWrite],
        delete_refs: Sequence[str],
        *,
        inputs: bool,
    ) -> WorkspaceBundleResult:
        items = tuple(writes)
        if not items or any(
            not isinstance(item, WorkspaceBundleWrite) for item in items
        ):
            raise WorkspaceContractError("Workspace bundle requires typed writes")
        with self._lock:
            deletes = tuple(delete_refs)
            resolve = self._discovery.path_for if inputs else self._writable_path
            paths = tuple(resolve(item.ref) for item in items)
            delete_paths = tuple(self._writable_path(ref) for ref in deletes)
            targets = (*paths, *delete_paths)
            if len(set(targets)) != len(targets):
                raise WorkspaceContractError(
                    "Workspace bundle targets must be unique and separate"
                )
            for path in delete_paths:
                record = self._discovery.inspect_record(path)
                if record.kind is WorkspaceResourceKind.DIRECTORY:
                    raise WorkspaceContractError(
                        "Workspace bundle deletion accepts files only"
                    )
            for item, path in zip(items, paths, strict=True):
                if path.exists() and (not path.is_file() or not item.overwrite):
                    raise WorkspaceContractError(
                        "Workspace target already exists or is not a file",
                        feedback=prompt_text.WRITE_TARGET_CONFLICT,
                    )
                if any(
                    parent.exists() and not parent.is_dir() for parent in path.parents
                ):
                    raise WorkspaceContractError(
                        "Workspace target parent is not a directory",
                        feedback=prompt_text.WRITE_PARENT_NOT_DIRECTORY,
                    )
            if any(
                first in second.parents or second in first.parents
                for index, first in enumerate(targets)
                for second in targets[index + 1 :]
            ):
                raise WorkspaceContractError(
                    "Workspace bundle targets cannot contain one another"
                )
            committed: list[str] = []
            try:
                for item, path in zip(items, paths, strict=True):
                    atomic_write_bytes(path, item.data)
                    committed.append(item.ref)
                for ref in deletes:
                    self.trash_resource(ref)
                    committed.append(ref)
            except OSError as exc:
                raise WorkspaceIOError(
                    "Workspace bundle could not finish writing",
                    committed_refs=tuple(committed),
                ) from exc
            except WorkspaceError as exc:
                nested = exc.committed_refs if isinstance(exc, WorkspaceIOError) else ()
                raise WorkspaceIOError(
                    "Workspace bundle could not finish its changes",
                    committed_refs=tuple(dict.fromkeys((*committed, *nested))),
                ) from exc
            manifest = self._index_after(tuple(committed))
            root = self._settings.root.resolve()
            by_path = {
                root / record.relative_path: record for record in manifest.resources
            }
            return WorkspaceBundleResult(
                manifest, tuple(by_path[path] for path in paths)
            )

    def write_text(
        self, ref: str, text: str, *, overwrite: bool = False
    ) -> WorkspaceResourceRecord:
        self._validate_text(text)
        return self.write_bundle(
            (WorkspaceBundleWrite(ref, text.encode("utf-8"), overwrite),)
        ).records[0]

    def append_text(self, ref: str, text: str) -> WorkspaceResourceRecord:
        self._validate_text(text)
        with self._lock:
            original = self._editable_text(ref)
            return self.write_text(ref, original + text, overwrite=True)

    def edit_text(
        self, ref: str, edits: Sequence[WorkspaceTextEdit]
    ) -> WorkspaceResourceRecord:
        items = tuple(edits)
        if not items or any(not isinstance(item, WorkspaceTextEdit) for item in items):
            raise WorkspaceContractError("Workspace edit requires typed replacements")
        with self._lock:
            updated = self._editable_text(ref)
            # Every replacement is validated before the single file commit.
            for number, item in enumerate(items, 1):
                updated = item.apply(updated, number)
            return self.write_text(ref, updated, overwrite=True)

    def mkdir(self, ref: str) -> WorkspaceResourceRecord:
        with self._lock:
            path = self._writable_path(ref)
            if path.exists():
                raise WorkspaceContractError(
                    "Workspace directory target already exists"
                )
            try:
                path.mkdir(parents=True)
            except OSError as exc:
                raise WorkspaceIOError("Workspace directory cannot be created") from exc
            manifest = self._index_after((ref,))
            return next(record for record in manifest.resources if record.ref == ref)

    def copy(self, source: Path, target_ref: str) -> WorkspaceResourceRecord:
        with self._lock:
            target = self._writable_path(target_ref)
            if target.exists():
                raise WorkspaceContractError(
                    "Copy requires an absent file destination",
                    feedback=prompt_text.COPY_TARGET_EXISTS,
                )
            if any(p.exists() and not p.is_dir() for p in target.parents):
                raise WorkspaceContractError(
                    "Workspace target parent is not a directory",
                    feedback=prompt_text.WRITE_PARENT_NOT_DIRECTORY,
                )
            try:
                atomic_copy_file(source, target)
            except OSError as exc:
                raise WorkspaceIOError("Cannot copy Workspace file") from exc
            manifest = self._index_after((target_ref,))
            root = self._settings.root.resolve()
            return next(
                item for item in manifest.resources
                if root / item.relative_path == target
            )

    def move(self, ref: str, target_ref: str) -> WorkspaceResourceRecord:
        with self._lock:
            source, target = (
                self._writable_path(ref),
                self._writable_path(target_ref),
            )
            if (
                not source.exists()
                or target.exists()
                or source == target
                or source in target.parents
            ):
                raise WorkspaceContractError(
                    "Workspace move source or target is invalid"
                )
            root = self._settings.root.resolve()
            pins = []
            for pin in self._store.load().explicit_pins:
                path = root / WorkspaceRef.parse(pin).relative_path
                if path.is_relative_to(source):
                    moved = target / path.relative_to(source)
                    pin = str(
                        WorkspaceRef.from_relative_path(
                            moved.relative_to(root).as_posix()
                        )
                    )
                pins.append(pin)
            if not all(map(pinnable, pins)):
                raise WorkspaceContractError(
                    "Cannot move pinned files into temporary storage"
                )
            manifest = self._relocate(
                source, target, (ref, target_ref), pins=tuple(pins)
            )
            return next(
                record
                for record in manifest.resources
                if root / record.relative_path == target
            )

    def trash_resource(self, ref: str) -> WorkspaceTrashItem:
        with self._lock:
            current = self._store.load()
            path = self._writable_path(ref)
            original = self._discovery.inspect_record(path)
            ref = original.ref
            children = tuple(
                record
                for record in current.resources
                if record.ref.startswith(ref + "/")
            )
            removed = tuple(
                r for r in current.explicit_pins if r == ref or r.startswith(ref + "/")
            )
            item = self._trash.move_in(
                path, original, children, day=current.day, explicit_pins=removed
            )
            self._index_after((ref,))
            return item

    def restore_resource(self, ref: str) -> WorkspaceResourceRecord:
        with self._lock:
            if ref.startswith("workspace:"):
                path_ref = str(WorkspaceRef.parse(ref))
                day = self._store.load().day
                item = max(
                    (
                        item
                        for item in self._trash.list()
                        if item.day == day and item.original.ref == path_ref
                    ),
                    key=lambda item: (item.trashed_at, item.trash_id),
                    default=None,
                )
                if item is None:
                    raise WorkspaceContractError(
                        "No matching trashed resource",
                        feedback=prompt_text.no_restore_match(path_ref),
                    )
            else:
                item = self._trash.load(ref)
            current = self._store.load()
            if item.day != current.day:
                raise WorkspaceContractError("Workspace Trash belongs to another day")
            target = self._writable_path(item.original.ref)
            if target.exists():
                raise WorkspaceContractError("Workspace restore target already exists")
            manifest = self._relocate(
                self._trash.content_path(item),
                target,
                (item.original.ref,),
                restore=item.explicit_pins,
            )
            return next(
                record
                for record in manifest.resources
                if record.ref == item.original.ref
            )

    def _relocate(
        self,
        source: Path,
        target: Path,
        committed: tuple[str, ...],
        *,
        pins: tuple[str, ...] | None = None,
        restore: tuple[str, ...] = (),
    ) -> WorkspaceManifest:
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(source, target)
        except OSError as exc:
            raise WorkspaceIOError("Workspace resource cannot be moved") from exc
        return self._index_after(committed, pins=pins, restore=restore)

    def _editable_text(self, ref: str) -> str:
        path = self._writable_path(ref)
        record = self._discovery.inspect_record(path)
        if record.kind is not WorkspaceResourceKind.TEXT:
            raise WorkspaceContractError("Workspace edit target must be text")
        try:
            with path.open(encoding="utf-8") as stream:
                text = stream.read(self._settings.max_write_chars + 1)
        except UnicodeError as exc:
            raise WorkspaceContractError("Workspace edit target is not UTF-8") from exc
        except OSError as exc:
            raise WorkspaceIOError("Workspace edit target cannot be read") from exc
        self._validate_text(text)
        return text

    def _validate_text(self, text: str) -> None:
        if not isinstance(text, str) or len(text) > self._settings.max_write_chars:
            raise WorkspaceContractError("Workspace write requires bounded text")
        try:
            text.encode("utf-8")
        except UnicodeError as exc:
            raise WorkspaceContractError("Workspace write must be valid UTF-8") from exc

    def _index_after(
        self,
        committed: tuple[str, ...],
        *,
        pins: tuple[str, ...] | None = None,
        restore: tuple[str, ...] = (),
    ) -> WorkspaceManifest:
        try:
            result = self._discovery.reconcile(
                pins=pins, restore=restore, written=committed
            )
            if not result.complete:
                raise WorkspaceIOError("Workspace index discovery was incomplete")
            return result.manifest
        except WorkspaceError as exc:
            raise WorkspaceIOError(
                "Workspace files changed but index update failed",
                committed_refs=committed,
            ) from exc
