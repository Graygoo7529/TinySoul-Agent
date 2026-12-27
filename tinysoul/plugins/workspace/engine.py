"""Workspace assembly, daily lifecycle and serialized owner operations."""

from __future__ import annotations

from tinysoul.kernel.retrieval.bookmarks import ModelRead

import re
from collections import Counter
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from datetime import date
from pathlib import Path
from threading import RLock
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from tinysoul.plugins.archive.projection import ArchiveProjection

from tinysoul.infra.continuation import OpaqueContinuationCodec
from tinysoul.infra.filesystem import atomic_write_bytes, read_text_prefix
from tinysoul.infra.json import JsonObject
from tinysoul.infra.paging import PageOptions
from tinysoul.infra.references import (
    ReferenceError,
    ReferenceResolver,
    ResourceTarget,
    markdown_references,
    relative_reference,
)
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.identity import TurnIdentity
from tinysoul.kernel.retrieval.contracts import (
    AttributeField,
    AttributeFilters,
    AttributeKind,
    BacklinksSource,
    ContentCoverage,
    ContentUnit,
    DirectorySource,
    EvidenceKind,
    QuerySource,
    RefsSource,
    ResourceScope,
    ResourceScopeKind,
    RetrievalRequest,
    SearchCandidate,
    SearchEvidence,
    SearchFailure,
    SearchFailureKind,
    TextQuery,
)
from tinysoul.kernel.retrieval.disclosure import (
    DisclosurePage,
    DisclosureUnit,
    InspectPage,
    content_units,
    fragment_range,
    range_evidence,
)
from tinysoul.kernel.retrieval.operations import SearchCorpus
from tinysoul.prompts.plugins import workspace as prompt_text
from tinysoul.runtime import NullObservationEmitter, ObservationEmitter

from .config import (
    DEFAULT_EXPAND_DEPTH, DEFAULT_MAX_CONTEXT_TOKENS, DEFAULT_MAX_IMAGE_BYTES,
    WorkspaceSettings,
)
from .errors import (
    WorkspaceArchiveExpiredError,
    WorkspaceArchiveUnavailableError,
    WorkspaceContractError,
    WorkspaceInputMigrationError,
    WorkspaceInvariantError,
    WorkspaceIOError,
    WorkspaceNotFoundError,
    WorkspaceContentNotArchivedError,
    WorkspaceReconciliationError,
)
from .inspection.models import (
    WorkspaceBlobRead,
    WorkspaceBundleResult,
    WorkspaceBundleWrite,
    WorkspaceByteRead,
    WorkspaceDocumentRead,
    WorkspaceImageRead,
    WorkspacePromptInput,
    WorkspaceTextRead,
)
from .inspection.reader import WorkspaceReader
from .refs import WorkspaceRef, parse_archive_resource
from .storage.inputs import InputImages, InputStaging, InputUpload
from .storage.manifest import (
    WorkspaceManifest,
    WorkspaceManifestStore,
    WorkspaceResourceKind,
    WorkspaceResourceRecord,
)
from .storage.mutations import WorkspaceMutations, WorkspaceTextEdit
from .storage.reconcile import (
    WorkspaceReconciler,
    WorkspaceReconcileResult,
    derive_pins,
)
from .storage.projects import is_input, pinnable, read_project
from .storage.rollover import WorkspaceRollover
from .storage.trash import WorkspaceTrashItem, WorkspaceTrashStore

WORKSPACE_SEARCH_FILTERS = AttributeFilters(
    (
        AttributeField("file_type"),
        AttributeField("day", AttributeKind.DATE),
        AttributeField("kind"),
    )
)
from .events import (
    WORKSPACE_ACTION,
    WORKSPACE_OWNER,
    WORKSPACE_WATCH,
    WorkspaceChange,
    WorkspaceChangeOperation,
    WorkspaceEvents,
)
from .observation import emit_workspace_changed


@dataclass(frozen=True)
class WorkspaceExecutionLocation:
    """Physical locations granted only to the execution plugin."""

    cwd: Path
    capture_root: Path
    script_path: Path | None
    workspace_refs: tuple[str, ...]
    result_refs: tuple[str, ...]


def _child_unit(
    ref: str, record: WorkspaceResourceRecord, summary: str
) -> DisclosureUnit:
    name = record.relative_path.rpartition("/")[2]
    return DisclosureUnit(
        ref,
        name,
        summary,
        {
            "ref": ref,
            "title": name,
            "kind": record.kind.value,
            "summary": summary,
        },
    )


def _children_page(
    ref: str,
    units: list[DisclosureUnit],
    *,
    day: str,
    limit: int,
    continuation: str | ModelRead | None,
) -> InspectPage:
    return DisclosurePage(ref, "children", title=ref, content=tuple(units)).render(
        codec=OpaqueContinuationCodec(
            owner=ref.partition(":")[0], operation="inspect_directory"
        ),
        max_chars=limit,
        continuation=continuation,
        binding={"day": day},
    )


@dataclass(frozen=True)
class WorkspaceArchiveView:
    """Fixed metadata and bounded read-only access to archived resources."""

    root: Path
    manifest: WorkspaceManifest
    max_inspect_chars: int
    max_image_bytes: int = DEFAULT_MAX_IMAGE_BYTES
    max_context_tokens: int = DEFAULT_MAX_CONTEXT_TOKENS
    default_expand_depth: int = DEFAULT_EXPAND_DEPTH

    @property
    def day(self) -> str:
        return self.manifest.day

    def _record(self, ref: str) -> WorkspaceResourceRecord:
        for item in self.manifest.resources:
            if item.ref == ref:
                return item
        raise WorkspaceNotFoundError("Archived Workspace resource is absent")

    def _body_record(self, ref: str) -> WorkspaceResourceRecord:
        record = self._record(ref)
        if self.manifest.without_snapshot(record):
            raise WorkspaceContentNotArchivedError(
                "No file snapshot on this day", feedback=prompt_text.NOT_ARCHIVED
            )
        return record

    def reader(self) -> WorkspaceReader:
        # Historical eligibility is fixed by the archived index, not today's
        # discovery exclusions.
        settings = WorkspaceSettings(
            root=self.root, max_inspect_chars=self.max_inspect_chars,
            max_image_bytes=self.max_image_bytes, ignore_dirs=()
        )
        discovery = WorkspaceReconciler(
            settings=settings,
            manifest_store=WorkspaceManifestStore(settings.manifest_path),
        )

        def file_path(ref: str) -> Path:
            path = discovery.path_for(ref)
            if not path.is_file():
                raise WorkspaceNotFoundError(
                    "Archived file missing", feedback=prompt_text.ARCHIVE_UNAVAILABLE
                )
            return path

        return WorkspaceReader(settings=settings, stat=self._body_record, path_for=file_path)

    def browse_text(
        self, ref: str, *, page: PageOptions = PageOptions(), full: bool = False
    ) -> JsonObject:
        return self.reader().browse_text(
            ref, day=self.day, page=page, full=full, editable=False
        )

    def open_blob(self, ref: str) -> WorkspaceBlobRead:
        return self.reader().open_blob(ref)

    def inspect(self, ref: str, *, continuation: str | ModelRead | None = None) -> InspectPage:
        resource, marker, _ = ref.partition("#")
        day, path = parse_archive_resource(resource, has_fragment=bool(marker))
        if str(day) != self.day:
            raise WorkspaceNotFoundError("Resource is outside the bound Workspace day")
        parent = ""
        if path is not None:
            record = self._record(str(path))
            if record.kind is not WorkspaceResourceKind.DIRECTORY:
                return self.reader().inspect_file(
                    ref,
                    record,
                    day=self.day,
                    max_chars=self.max_inspect_chars,
                    continuation=continuation,
                    retained=self.manifest.without_snapshot(record),
                )
            if marker:
                raise WorkspaceContractError(
                    "Directory cannot have a fragment",
                    feedback=prompt_text.NON_TEXT_RESOURCE_HAS_NO_TEXT_FRAGMENT,
                )
            parent = record.relative_path

        # Only the bound manifest is authoritative, including for direct child counts.
        counts: Counter[tuple[str, bool]] = Counter()
        children = []
        for item in self.manifest.resources:
            directory = item.relative_path.rpartition("/")[0]
            counts[directory, item.kind is WorkspaceResourceKind.DIRECTORY] += 1
            if directory == parent:
                children.append(item)
        units = []
        for child in children:
            summary = child.summary
            if self.manifest.without_snapshot(child):
                summary = prompt_text.NOT_ARCHIVED
            if child.kind is WorkspaceResourceKind.DIRECTORY:
                summary = prompt_text.directory_counts(
                    counts[child.relative_path, True],
                    counts[child.relative_path, False],
                )
            units.append(
                _child_unit(
                    f"workspace_archive:{self.day}/{child.relative_path}",
                    child,
                    summary,
                )
            )
        return _children_page(
            ref,
            units,
            day=self.day,
            limit=self.max_inspect_chars,
            continuation=continuation,
        )


@dataclass(frozen=True)
class WorkspaceHistory:
    """One profile's grant, shared by Inspect, visual loading and Copy."""

    lookup: Callable[[CalendarDay], WorkspaceArchiveView | None]

    def resolve(self, ref: str) -> tuple[WorkspaceArchiveView, WorkspaceRef | None]:
        resource, marker, _ = ref.partition("#")
        day, path = parse_archive_resource(resource, has_fragment=bool(marker))
        view = self.lookup(day)
        if view is None or view.day != str(day):
            raise WorkspaceNotFoundError(
                "Workspace archive not available",
                feedback=prompt_text.UNKNOWN_ARCHIVED_WORKSPACE_REFERENCE,
            )
        return view, path

    def file(self, ref: str) -> tuple[WorkspaceReader, str]:
        view, path = self.resolve(ref)
        if not path or "#" in ref:
            raise WorkspaceContractError("Expected a whole archived file")
        return view.reader(), str(path)


class WorkspaceEngine:
    """Single owner of current-day files, metadata, Trash and publication."""

    def __init__(
        self,
        *,
        settings: WorkspaceSettings,
        manifest_store: WorkspaceManifestStore,
        trash_store: WorkspaceTrashStore | None = None,
        observations: ObservationEmitter | None = None,
    ) -> None:
        self._settings = settings
        self._manifest_store = manifest_store
        self._trash_store = trash_store or WorkspaceTrashStore(settings.trash_root)
        self._observations = observations or NullObservationEmitter()
        self._lock = RLock()
        self.events = WorkspaceEvents()
        self._reconciler = WorkspaceReconciler(
            settings=settings, manifest_store=manifest_store
        )
        self._rollover = WorkspaceRollover(settings, manifest_store, self._reconciler)
        self._inputs = InputStaging(settings.root, settings.max_image_bytes)
        self._reader = WorkspaceReader(
            settings=settings,
            stat=lambda ref: self._reconciler.inspect_record(self.path_for(ref)),
            path_for=self.path_for,
        )
        self._mutations = WorkspaceMutations(
            settings=settings,
            store=manifest_store,
            discovery=self._reconciler,
            trash=self._trash_store,
            lock=self._lock,
        )

    @property
    def root(self) -> Path:
        return self._settings.root

    @property
    def settings(self) -> WorkspaceSettings:
        return self._settings

    @property
    def active_day(self) -> CalendarDay | None:
        with self._lock:
            day = self._manifest_store.load().day
            return CalendarDay.parse(day) if day else None

    def initialize_day(self, day: CalendarDay) -> WorkspaceReconcileResult:
        """Bind a valid unassigned active root to one explicit calendar day."""

        with self._lock:
            before = self._manifest_store.load()
            if not isinstance(day, CalendarDay):
                raise WorkspaceContractError("Workspace day must be a CalendarDay")
            if before.day and before.day != str(day):
                raise WorkspaceInvariantError(
                    f"Workspace active day mismatch: expected {day}, found {before.day}"
                )
            if before.schema_version < 7:
                for item in self._trash_store.list():
                    if is_input(item.original.ref):
                        raise WorkspaceInputMigrationError(item.original.ref)
            result = self._reconciler.reconcile()
            if not result.complete:
                raise WorkspaceReconciliationError(
                    "Initial Workspace scan is incomplete"
                )
            if not before.day:
                manifest = replace(result.manifest, day=str(day))
                self._manifest_store.save(manifest)
                result = replace(result, manifest=manifest, changed=True)
        self._emit_change(
            operation=WorkspaceChangeOperation.INITIALIZE,
            before=before,
            after=result.manifest,
        )
        return result

    def require_day(self, day: CalendarDay) -> None:
        with self._lock:
            manifest = self._manifest_store.load()
            if not isinstance(day, CalendarDay) or manifest.day != str(day):
                raise WorkspaceInvariantError(
                    "Workspace is not initialized for the requested business day"
                )

    def transition_layout(self) -> tuple[str, ...]:
        return (
            str(self.root.resolve()),
            str(self._manifest_store.path.resolve()),
            str(self._trash_store.root.resolve()),
            *sorted(self.settings.ignore_dirs),
        )

    def prepare_archive(self, day: CalendarDay, *, target: Path) -> None:
        with self._lock:
            self.require_day(day)
            try:
                self._rollover.freeze(str(day), target)
            except OSError as exc:
                raise WorkspaceIOError("Cannot freeze Workspace") from exc

    def archive_day(
        self,
        day: CalendarDay,
        *,
        workspace_target: Path,
        trash_target: Path,
    ) -> None:
        with self._lock:
            try:
                self._rollover.archive(str(day), workspace_target, trash_target)
            except OSError as exc:
                raise WorkspaceIOError("Workspace cannot be archived") from exc

    def activate_day(
        self, day: CalendarDay, *, previous: CalendarDay, source: Path
    ) -> None:
        with self._lock:
            before = self._manifest_store.load()
            try:
                result = self._rollover.activate(source, str(previous), str(day))
            except OSError as exc:
                raise WorkspaceIOError("Cannot activate new Workspace day") from exc
        self._emit_change(
            operation=WorkspaceChangeOperation.INITIALIZE,
            before=before,
            after=result.manifest,
        )

    def path_for(self, ref: WorkspaceRef | str) -> Path:
        return self._reconciler.path_for(ref)

    def resolve_relative(self, reference: str, origin_ref: str) -> str:
        origin = WorkspaceRef.parse(origin_ref.partition("#")[0])
        return relative_reference(
            reference, source_path=origin.relative_path, prefix="workspace:"
        )

    def load_manifest(self) -> WorkspaceManifest:
        with self._lock:
            return self._manifest_store.load()

    def stat(self, ref: str) -> WorkspaceResourceRecord:
        with self._lock:
            raw = self._reconciler.inspect_record(self.path_for(ref))
            return next(
                (
                    r
                    for r in self._manifest_store.load().resources
                    if r.ref == raw.ref
                    and r.mtime_ns == raw.mtime_ns
                    and r.size == raw.size
                ),
                raw,
            )

    def pin(
        self,
        refs: Sequence[str],
        *,
        pinned: bool = True,
        event_source: str = WORKSPACE_OWNER,
    ) -> WorkspaceBundleResult:
        if (
            isinstance(refs, str)
            or not 1 <= len(refs) <= 32
            or type(pinned) is not bool
            or not all(isinstance(r, str) and pinnable(r) for r in refs)
        ):
            raise WorkspaceContractError(
                "Invalid pin selection", feedback=prompt_text.INVALID_PIN
            )

        def commit() -> WorkspaceBundleResult:
            scan = self._reconciler.reconcile()
            if not scan.complete:
                raise WorkspaceReconciliationError("Pin requires complete discovery")
            current = scan.manifest
            canonical = {Path(r.relative_path): r.ref for r in current.resources}
            requested = tuple(
                canonical.get(Path(WorkspaceRef.parse(ref).relative_path), "")
                for ref in refs
            )
            wanted = set(requested)
            if "" in wanted:
                raise WorkspaceNotFoundError(
                    "Pin target missing", feedback=prompt_text.RESOURCE_NOT_FOUND
                )
            explicit = set(current.explicit_pins)
            updated = derive_pins(
                current, tuple(explicit | wanted if pinned else explicit - wanted)
            )
            if updated != current:
                self._manifest_store.save(updated)
            by_ref = {r.ref: r for r in updated.resources}
            return WorkspaceBundleResult(
                updated, tuple(by_ref[r] for r in dict.fromkeys(requested))
            )

        return self._change(WorkspaceChangeOperation.PIN, commit, source=event_source)

    def inspect(
        self, ref: str, *, continuation: str | ModelRead | None = None, max_chars: int | None = None
    ) -> InspectPage:
        """Disclose the current resource through a bounded, model-free read."""
        limit = self._settings.max_inspect_chars if max_chars is None else max_chars
        if type(limit) is not int or limit < 512:
            raise WorkspaceContractError(
                "Inspect page budget must be at least 512 characters"
            )
        limit = min(limit, self._settings.max_inspect_chars)
        resource, marker, _ = ref.partition("#")
        with self._lock:
            day = self._manifest_store.load().day
            if resource == "workspace:":
                if marker:
                    raise WorkspaceContractError(
                        "Workspace root cannot have a fragment"
                    )
                return self._directory_page(
                    resource, self._settings.root.resolve(), day, continuation, limit
                )
            record = self.stat(resource)
            if record.kind is WorkspaceResourceKind.DIRECTORY:
                if marker:
                    raise WorkspaceContractError("This resource has no text fragment")
                return self._directory_page(
                    resource, self.path_for(resource), day, continuation, limit
                )
            return self._reader.inspect_file(
                ref, record, day=day, continuation=continuation, max_chars=limit
            )

    def write_target_exists(self, ref: str) -> bool:
        with self._lock:
            return self.path_for(ref).exists()

    def check_write_target(self, ref: str, *, overwrite: bool = False) -> None:
        self._mutations.check_write_target(ref, overwrite=overwrite)

    def resolve_working_directory(self, ref: str) -> tuple[Path, str]:
        with self._lock:
            if ref == "workspace:":
                return self.root, ref
            resource, marker, fragment = ref.partition("#")
            path = self.path_for(resource)
            if not marker and path.is_dir():
                return path, ref
            if not (
                pinnable(resource)
                and resource.lower().endswith(".project.md")
                and path.is_file()
            ):
                raise WorkspaceContractError(
                    "Directory required",
                    feedback=prompt_text.EXECUTION_DIRECTORY_REQUIRED,
                )
            try:
                project = read_project(path, resource, self.settings.max_write_chars)
            except OSError as exc:
                raise WorkspaceIOError("Cannot read project") from exc
            if project.diagnostic:
                raise WorkspaceContractError(
                    "Invalid project", feedback=project.diagnostic
                )
            for root in project.roots:
                if (
                    not marker and len(project.roots) == 1
                ) or fragment == f"root/{root.key}":
                    if root.exists:
                        return Path(root.path).resolve(), f"{resource}#root/{root.key}"
                    raise WorkspaceContractError(
                        "Missing project directory",
                        feedback=prompt_text.PROJECT_MISSING,
                    )
            raise WorkspaceContractError(
                "Unknown root", feedback=prompt_text.PROJECT_ROOT
            )

    def prepare_external_cwd(
        self, connection_id: str, *, cwd_ref: str = ""
    ) -> tuple[Path, str]:
        """Resolve an existing explicit cwd, or create an isolated Agent directory."""
        if re.fullmatch(r"connection_[0-9a-f]{32}", connection_id) is None:
            raise WorkspaceContractError("External connection identity is invalid")
        ref = cwd_ref or f"workspace:connections/{connection_id}"
        with self._lock:
            if not cwd_ref:
                self.mkdir(ref)
            return self.resolve_working_directory(ref)

    def prepare_execution(
        self,
        job_id: str,
        *,
        cwd_ref: str = "",
        source_bytes: bytes | None = None,
        source_suffix: str = "",
    ) -> WorkspaceExecutionLocation:
        """Create one Job's output area in the actual daily Workspace."""
        if (
            not isinstance(job_id, str)
            or re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", job_id) is None
        ):
            raise WorkspaceContractError("Execution requires a safe Job identity")
        if not isinstance(cwd_ref, str):
            raise WorkspaceContractError("Execution cwd must be a Workspace reference")
        if source_bytes is not None and (
            not isinstance(source_bytes, bytes)
            or source_suffix not in {".py", ".sh", ".ps1", ".cmd"}
        ):
            raise WorkspaceContractError("Execution source is invalid")
        with self._lock:
            prefix = f"workspace:jobs/{job_id}"
            job_root = self.path_for(prefix)
            cwd, canonical = (
                self.resolve_working_directory(cwd_ref)
                if cwd_ref
                else (job_root, prefix)
            )
            script_path: Path | None = None
            try:
                job_root.mkdir(parents=True, exist_ok=False)
                if source_bytes is not None:
                    script_path = job_root / f"source{source_suffix}"
                    atomic_write_bytes(script_path, source_bytes)
            except (OSError, UnicodeError) as exc:
                raise WorkspaceIOError(
                    "Workspace execution area could not be prepared"
                ) from exc
            return WorkspaceExecutionLocation(
                cwd=cwd,
                capture_root=job_root / "logs",
                script_path=script_path,
                workspace_refs=(
                    prefix,
                    f"{prefix}/logs/stdout.log",
                    f"{prefix}/logs/stderr.log",
                    *((canonical,) if "#root/" in canonical else ()),
                ),
                result_refs=(
                    f"{prefix}/logs/stdout.log",
                    f"{prefix}/logs/stderr.log",
                ),
            )

    def snapshot(self) -> WorkspaceManifest:
        """Return the persisted state used for Context synchronization."""

        return self.load_manifest()

    def archive_snapshot(
        self,
        day: CalendarDay,
        *,
        root: Path,
    ) -> WorkspaceManifest:
        """Load one archived Workspace manifest through the owner boundary."""

        return self.archive_view(day, root=root).manifest

    @staticmethod
    def archived_trash_items(archive: ArchiveProjection) -> tuple[WorkspaceTrashItem, ...]:
        root = archive.trash_root
        return WorkspaceTrashStore(root).list() if root is not None else ()

    def open_archive(self, archive: ArchiveProjection) -> WorkspaceArchiveView:
        if archive.workspace_expired:
            raise WorkspaceArchiveExpiredError(
                "Archived Workspace expired", feedback=prompt_text.ARCHIVE_EXPIRED
            )
        if archive.workspace_root is None:
            raise WorkspaceNotFoundError(
                "Archived Workspace missing", feedback=prompt_text.ARCHIVE_UNAVAILABLE
            )
        try:
            return self.archive_view(archive.day, root=archive.workspace_root)
        except (WorkspaceIOError, WorkspaceInvariantError) as exc:
            raise WorkspaceArchiveUnavailableError(
                "Cannot open archived Workspace", feedback=prompt_text.ARCHIVE_UNAVAILABLE
            ) from exc

    def archive_view(
        self,
        day: CalendarDay,
        *,
        root: Path,
    ) -> WorkspaceArchiveView:
        """Open a narrow read-only view through the Workspace owner."""

        if not isinstance(day, CalendarDay):
            raise WorkspaceContractError("Workspace archive day is invalid")
        if (
            not isinstance(root, Path)
            or not root.is_absolute()
            or root.is_symlink()
            or root.is_junction()
        ):
            raise WorkspaceContractError(
                "Workspace archive root must be an absolute, direct path"
            )
        path = root / ".tinysoul" / "workspace_manifest.json"
        if any(p.is_symlink() or p.is_junction() for p in (path.parent, path)) or not path.is_file():
            raise WorkspaceNotFoundError(
                "Archived manifest missing", feedback=prompt_text.ARCHIVE_UNAVAILABLE
            )
        manifest = WorkspaceManifestStore(path).load()
        if manifest.day != str(day):
            raise WorkspaceInvariantError(
                f"Workspace archive day mismatch: {manifest.day} != {day}"
            )
        return WorkspaceArchiveView(
            root=root.resolve(),
            manifest=manifest,
            max_inspect_chars=self._settings.max_inspect_chars,
            max_image_bytes=self._settings.max_image_bytes,
            max_context_tokens=self._settings.max_context_tokens,
            default_expand_depth=self._settings.default_expand_depth,
        )

    def reconcile(self) -> WorkspaceReconcileResult:
        return self._change(
            WorkspaceChangeOperation.RECONCILE, self._reconciler.reconcile
        )

    def reconcile_external(self) -> WorkspaceReconcileResult:
        return self._change(
            WorkspaceChangeOperation.RECONCILE,
            self._reconciler.reconcile,
            source=WORKSPACE_WATCH,
        )

    def watches_path(self, path: Path) -> bool:
        try:
            relative = path.relative_to(self.root)
            return (
                bool(relative.parts)
                and not any(
                    part in self.settings.ignore_dirs or part == ".tinysoul"
                    for part in relative.parts
                )
                and not self._reconciler.is_internal_path(path)
                and not (path.name.startswith(".") and path.name.endswith(".tmp"))
            )
        except ValueError:
            return False

    def read_text(self, ref: str, *, max_chars: int | None = None) -> WorkspaceTextRead:
        with self._lock:
            return self._reader.read_text(ref, max_chars=max_chars)

    def read_bytes(self, ref: str, *, max_bytes: int) -> WorkspaceByteRead:
        with self._lock:
            return self._reader.read_bytes(ref, max_bytes=max_bytes)

    def browse_text(
        self, ref: str, *, page: PageOptions = PageOptions(), full: bool = False
    ) -> JsonObject:
        with self._lock:
            return self._reader.browse_text(
                ref,
                day=str(self.active_day),
                page=page,
                full=full,
                editable=not is_input(ref),
            )

    def open_blob(self, ref: str) -> WorkspaceBlobRead:
        with self._lock:
            return self._reader.open_blob(ref)

    def _input_day(self) -> CalendarDay:
        day = self.active_day
        if not day:
            raise WorkspaceInvariantError(
                "Input images require an active Workspace day"
            )
        return day

    def stage_input_image(self, data: bytes) -> InputUpload:
        with self._lock:
            return self._inputs.stage(data, self._input_day())

    def discard_expired_uploads(self, queued: set[CalendarDay]) -> None:
        with self._lock:
            self._inputs.discard_expired(self._input_day(), queued)

    def snapshot_images(
        self, refs: tuple[str, ...], *, limit: int | None
    ) -> tuple[str, ...]:
        """Freeze a queued request before any Turn or execution day is known."""
        with self._lock:
            return self._inputs.freeze(refs, self._input_day(), self._reader, limit)

    def select_images(
        self, refs: tuple[str, ...], *, limit: int | None,
        queued_day: CalendarDay | None = None,
    ) -> InputImages:
        with self._lock:
            return self._inputs.select(
                refs, queued_day or self._input_day(), limit,
                reader=None if queued_day else self._reader,
            )

    def commit_images(
        self, turn: TurnIdentity, writes: tuple[WorkspaceBundleWrite, ...]
    ) -> None:
        with self._lock:
            self.require_day(turn.day)
            self._change(
                WorkspaceChangeOperation.BUNDLE,
                lambda: self._mutations.save_inputs(writes),
                source=WORKSPACE_ACTION,
            )

    def read_image(
        self, ref: str, *, max_bytes: int | None = None
    ) -> WorkspaceImageRead:
        with self._lock:
            return self._reader.read_image(ref, max_bytes=max_bytes)

    def copy(
        self, source_ref: str, target_ref: str, *,
        history: WorkspaceHistory | None = None,
        event_source: str = WORKSPACE_OWNER,
    ) -> WorkspaceResourceRecord:
        if "#" in source_ref or "#" in target_ref:
            raise WorkspaceContractError("Copy requires whole files")
        reader, source = self._reader, source_ref
        if history is not None and source_ref.startswith("workspace_archive:"):
            reader, source = history.file(source_ref)
        return self._change(
            WorkspaceChangeOperation.COPY,
            lambda: self._mutations.copy(reader.file_path(source), target_ref),
            source=event_source,
        )

    def read_document(self, ref: str, *, max_bytes: int) -> WorkspaceDocumentRead:
        with self._lock:
            return self._reader.read_document(ref, max_bytes=max_bytes)

    def prepare_task_input(
        self, refs: Sequence[str], *, max_chars_per_resource: int | None = None
    ) -> WorkspacePromptInput:
        with self._lock:
            return self._reader.prepare_task_input(
                refs, max_chars_per_resource=max_chars_per_resource
            )

    def canonical_reference(
        self, resource: str, fragment: str = "", source_day: date | None = None
    ) -> ResourceTarget:
        if resource == "workspace:" and not fragment:
            day = self.active_day
            return ResourceTarget(
                resource, "", source_day or (day.value if day else None)
            )
        try:
            ref = WorkspaceRef.parse(resource)
        except WorkspaceContractError as exc:
            raise ReferenceError("Invalid Workspace reference") from exc
        day = self.active_day
        return ResourceTarget(
            str(ref), fragment, source_day or (day.value if day else None)
        )

    @staticmethod
    def canonical_archive_reference(
        resource: str, fragment: str = "", source_day: date | None = None
    ) -> ResourceTarget:
        """The embedded target day is independent of the referring Turn's day."""
        try:
            day, path = parse_archive_resource(resource, has_fragment=bool(fragment))
        except WorkspaceContractError as exc:
            raise ReferenceError("Invalid archived Workspace reference") from exc
        return ResourceTarget(str(path) if path else "workspace:", fragment, day.value)

    def retrieval_corpus(
        self,
        request: RetrievalRequest,
        *,
        references: ReferenceResolver,
    ) -> SearchCorpus:
        source = request.source
        if not isinstance(
            source, (QuerySource, DirectorySource, RefsSource, BacklinksSource)
        ):
            raise SearchFailure(
                SearchFailureKind.INVALID_REQUEST,
                prompt_text.UNSUPPORTED_WORKSPACE_SOURCE,
            )
        scope_value = getattr(
            source, "scope", ResourceScope(ResourceScopeKind.WORKSPACE)
        )
        if not isinstance(scope_value, ResourceScope):
            raise SearchFailure(
                SearchFailureKind.INVALID_REQUEST,
                prompt_text.WORKSPACE_SOURCE_REQUIRES_A_RESOURCE_SCOPE,
            )
        locator = scope_value.ref
        if scope_value.kind is ResourceScopeKind.DIRECTORY and locator == "workspace:":
            locator = None
        if locator:
            WorkspaceRef.parse(locator.rstrip("/"))
        predicates = WORKSPACE_SEARCH_FILTERS.parse(getattr(source, "where", {}))
        excluded = set()
        for ref in request.exclude_refs:
            resource, _, fragment = ref.partition("#")
            excluded.add((str(WorkspaceRef.parse(resource)), fragment))
        seeds: dict[str, list[tuple[str, str]]] | None = None
        if isinstance(source, RefsSource):
            seeds = {}
            for ref in source.refs:
                resource, _, fragment = ref.partition("#")
                canonical = str(WorkspaceRef.parse(resource))
                if (canonical, fragment) in excluded:
                    continue
                pair = (canonical + ("#" + fragment if fragment else ""), fragment)
                if pair not in seeds.setdefault(canonical, []):
                    seeds[canonical].append(pair)
        if isinstance(source, QuerySource) and not isinstance(source.query, TextQuery):
            raise SearchFailure(
                SearchFailureKind.INVALID_REQUEST,
                prompt_text.WORKSPACE_QUERY_REQUIRES_TEXT,
            )
        query = (
            source.query.text
            if isinstance(source, QuerySource) and isinstance(source.query, TextQuery)
            else ""
        )
        anchor = (
            references.resolve(source.anchor_ref)
            if isinstance(source, BacklinksSource)
            else None
        )
        with self._lock:
            snapshot = self.reconcile()
            if not snapshot.complete:
                raise WorkspaceReconciliationError(
                    "Workspace retrieval requires complete discovery"
                )
            records = snapshot.manifest.resources
            if seeds is not None and set(seeds) - {record.ref for record in records}:
                raise SearchFailure(
                    SearchFailureKind.INVALID_REQUEST,
                    prompt_text.WORKSPACE_REF_IS_UNAVAILABLE,
                )
            remaining = self.settings.search.max_scan_chars
            scanned, complete = 0, True
            candidates: list[SearchCandidate] = []
            day = self.active_day
            for record in records:
                if seeds is not None and record.ref not in seeds:
                    continue
                if seeds is None and (record.ref, "") in excluded:
                    continue
                if locator and not (
                    record.ref.startswith(locator.rstrip("/") + "/")
                    if scope_value.kind is ResourceScopeKind.DIRECTORY
                    else record.ref == locator
                ):
                    continue
                if anchor is not None and (
                    record.suffix.lower() not in {".md", ".markdown"}
                    or record.kind is not WorkspaceResourceKind.TEXT
                ):
                    continue
                attributes: JsonObject = {
                    "file_type": record.suffix,
                    "day": str(day) if day else None,
                    "kind": record.kind.value,
                }
                if not all(predicate.matches(attributes) for predicate in predicates):
                    continue
                coverage = ContentCoverage.FULL
                if record.kind is WorkspaceResourceKind.TEXT:
                    if remaining <= 0:
                        complete = False
                        break
                    try:
                        read = read_text_prefix(
                            self.path_for(record.ref), max_chars=remaining
                        )
                    except (OSError, UnicodeError) as exc:
                        raise WorkspaceIOError(
                            "Workspace search source cannot be read"
                        ) from exc
                    text = read.text
                    remaining -= len(text)
                    if read.truncated:
                        coverage = ContentCoverage.EXCERPT
                        if not isinstance(source, DirectorySource):
                            complete = False
                else:
                    if isinstance(source, QuerySource):
                        continue
                    text = record.relative_path
                    coverage = ContentCoverage.METADATA
                scanned += 1
                if seeds is not None:
                    for ref, fragment in seeds[record.ref]:
                        if coverage is ContentCoverage.METADATA:
                            if fragment:
                                raise SearchFailure(
                                    SearchFailureKind.INVALID_REQUEST,
                                    prompt_text.NON_TEXT_RESOURCE_HAS_NO_TEXT_FRAGMENT,
                                )
                            units = (
                                ContentUnit(record.ref, record.ref, text, "metadata"),
                            )
                        else:
                            first, last = fragment_range(text, fragment)
                            selected = "".join(
                                text.splitlines(keepends=True)[first - 1 : last]
                            )
                            units = content_units(
                                record.ref, selected, first_line=first
                            )
                        candidates.append(
                            SearchCandidate(
                                ref,
                                record.relative_path,
                                units,
                                attributes,
                                content_coverage=coverage,
                            )
                        )
                    continue
                units = (
                    (ContentUnit(record.ref, record.ref, text, "metadata"),)
                    if coverage is ContentCoverage.METADATA
                    else content_units(record.ref, text)
                )
                evidence: list[SearchEvidence] = []
                if anchor is not None:
                    lines = text.splitlines(keepends=True)
                    for reference in markdown_references(text, images=True):
                        try:
                            target = references.resolve(
                                relative_reference(
                                    reference.target,
                                    source_path=record.relative_path,
                                    prefix="workspace:",
                                ),
                                source_day=day.value if day else None,
                            )
                        except ReferenceError:
                            continue
                        if target.matches(anchor):
                            start = sum(
                                len(line) for line in lines[: reference.line - 1]
                            )
                            evidence.extend(
                                range_evidence(
                                    units,
                                    start,
                                    start + len(lines[reference.line - 1]),
                                    kind=EvidenceKind.REFERENCE,
                                    relation="markdown_ref",
                                )
                            )
                    if not evidence:
                        continue
                candidates.append(
                    SearchCandidate(
                        record.ref,
                        record.relative_path,
                        units,
                        attributes,
                        tuple(evidence),
                        coverage,
                    )
                )
            if isinstance(source, RefsSource):
                order = {
                    ref: index for index, ref in enumerate(dict.fromkeys(source.refs))
                }
                candidates.sort(key=lambda item: order.get(item.ref, len(order)))
            return SearchCorpus(tuple(candidates), query, scanned, complete)

    def write_text(
        self, ref: str, text: str, *, overwrite: bool = False, event_source: str = WORKSPACE_OWNER
    ) -> WorkspaceResourceRecord:
        return self._change(
            WorkspaceChangeOperation.WRITE,
            lambda: self._mutations.write_text(ref, text, overwrite=overwrite),
            source=event_source,
        )

    def write_bundle(
        self,
        writes: Sequence[WorkspaceBundleWrite],
        *,
        delete_refs: Sequence[str] = (),
        event_source: str = WORKSPACE_OWNER,
    ) -> WorkspaceBundleResult:
        return self._change(
            WorkspaceChangeOperation.BUNDLE,
            lambda: self._mutations.write_bundle(writes, delete_refs=delete_refs),
            source=event_source,
        )

    def append_text(self, ref: str, text: str, *, event_source: str = WORKSPACE_OWNER) -> WorkspaceResourceRecord:
        return self._change(
            WorkspaceChangeOperation.APPEND,
            lambda: self._mutations.append_text(ref, text),
            source=event_source,
        )

    def edit_text(
        self, ref: str, edits: Sequence[WorkspaceTextEdit], *, event_source: str = WORKSPACE_OWNER
    ) -> WorkspaceResourceRecord:
        return self._change(
            WorkspaceChangeOperation.EDIT,
            lambda: self._mutations.edit_text(ref, edits),
            source=event_source,
        )

    def mkdir(self, ref: str, *, event_source: str = WORKSPACE_OWNER) -> WorkspaceResourceRecord:
        return self._change(
            WorkspaceChangeOperation.MKDIR, lambda: self._mutations.mkdir(ref), source=event_source
        )

    def move(self, ref: str, target_ref: str, *, event_source: str = WORKSPACE_OWNER) -> WorkspaceResourceRecord:
        if "#" in ref or "#" in target_ref:
            raise WorkspaceContractError("Move requires whole resources")
        return self._change(
            WorkspaceChangeOperation.MOVE,
            lambda: self._mutations.move(ref, target_ref),
            source=event_source,
        )

    def trash_resource(self, ref: str, *, event_source: str = WORKSPACE_OWNER) -> WorkspaceTrashItem:
        return self._change(
            WorkspaceChangeOperation.TRASH, lambda: self._mutations.trash_resource(ref), source=event_source
        )

    def restore_resource(self, ref: str, *, event_source: str = WORKSPACE_OWNER) -> WorkspaceResourceRecord:
        return self._change(
            WorkspaceChangeOperation.RESTORE,
            lambda: self._mutations.restore_resource(ref),
            source=event_source,
        )

    def _directory_page(
        self, ref: str, directory: Path, day: str, continuation: str | ModelRead | None, limit: int
    ) -> InspectPage:
        def visible(path: Path) -> bool:
            return (
                path.name not in self._settings.ignore_dirs
                and path.name != ".tinysoul"
                and not path.is_symlink()
                and not path.is_junction()
                and not self._reconciler.is_internal_path(path)
            )

        units: list[DisclosureUnit] = []
        try:
            for path in sorted(directory.iterdir(), key=lambda item: item.name):
                if not visible(path):
                    continue
                child = self._reconciler.inspect_record(path)
                summary = child.summary
                if child.kind is WorkspaceResourceKind.DIRECTORY:
                    children = [p for p in path.iterdir() if visible(p)]
                    dirs = sum(p.is_dir() for p in children)
                    summary = prompt_text.directory_counts(dirs, len(children) - dirs)
                units.append(_child_unit(child.ref, child, summary))
        except OSError as exc:
            raise WorkspaceIOError("Workspace directory could not be read") from exc
        return _children_page(
            ref, units, day=day, limit=limit, continuation=continuation
        )

    def trash_items(self) -> tuple[WorkspaceTrashItem, ...]:
        with self._lock:
            return self._trash_store.list()

    def _change[T](
        self,
        operation: WorkspaceChangeOperation,
        mutation: Callable[[], T],
        *,
        source: str = WORKSPACE_OWNER,
    ) -> T:
        with self._lock:
            before = self._manifest_store.load()
            result = mutation()
            after = self._manifest_store.load()
            written_refs: tuple[str, ...] = ()
            if isinstance(result, WorkspaceBundleResult):
                written_refs = tuple(record.ref for record in result.records)
            elif operation in (
                WorkspaceChangeOperation.WRITE,
                WorkspaceChangeOperation.COPY,
                WorkspaceChangeOperation.APPEND,
                WorkspaceChangeOperation.EDIT,
            ) and isinstance(result, WorkspaceResourceRecord):
                written_refs = (result.ref,)
            change = WorkspaceChange(operation, before, after, written_refs)
            self.events.stage(change, source)
        emit_workspace_changed(self._observations, change=change)
        return result

    def _emit_change(
        self,
        *,
        operation: WorkspaceChangeOperation,
        before: WorkspaceManifest,
        after: WorkspaceManifest,
    ) -> None:
        change = WorkspaceChange(operation, before, after)
        self.events.stage(change)
        emit_workspace_changed(self._observations, change=change)


class WorkspaceEngineBuilder:
    def __init__(
        self,
        settings: WorkspaceSettings,
        *,
        observations: ObservationEmitter | None = None,
    ) -> None:
        self._settings, self._observations = settings, observations

    def build(self) -> WorkspaceEngine:
        if self._settings.root.exists() and not self._settings.root.is_dir():
            raise WorkspaceIOError("Workspace root must be a directory")
        engine = WorkspaceEngine(
            settings=self._settings,
            manifest_store=WorkspaceManifestStore(self._settings.manifest_path),
            observations=self._observations,
        )
        engine.load_manifest()
        return engine
