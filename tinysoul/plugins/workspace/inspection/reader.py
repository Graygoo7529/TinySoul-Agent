"""Bounded reads and task-local resource bundles."""

from __future__ import annotations

from tinysoul.kernel.retrieval.bookmarks import ModelRead

from collections.abc import Callable, Sequence
from pathlib import Path
from urllib.parse import unquote

from tinysoul.infra.continuation import (
    ContinuationError,
    ContinuationFailureReason,
    ContinuationPosition,
    OpaqueContinuationCodec,
)
from tinysoul.infra.filesystem import file_digest, read_text_prefix
from tinysoul.infra.json import JsonObject
from tinysoul.infra.paging import PageOptions
from tinysoul.kernel.retrieval.contracts import SearchFailure, SearchFailureKind
from tinysoul.prompts.plugins import workspace as prompt_text
from tinysoul.kernel.retrieval.disclosure import (
    DisclosurePage,
    DisclosureUnit,
    InspectPage,
    DocumentTextUnit,
)

from ..config import WorkspaceSettings
from ..errors import (
    WorkspaceContractError,
    WorkspaceImageValidationError,
    WorkspaceIOError,
)
from ..storage.manifest import WorkspaceResourceKind, WorkspaceResourceRecord
from .classification import image_info
from .models import (
    WorkspaceBlobRead,
    WorkspaceByteRead,
    WorkspaceDocumentRead,
    WorkspaceImageRead,
    WorkspacePromptInput,
    WorkspaceTextRead,
    WorkspaceTextSlice,
)
from .text import read_text_range


class WorkspaceReader:
    def __init__(
        self,
        *,
        settings: WorkspaceSettings,
        stat: Callable[[str], WorkspaceResourceRecord],
        path_for: Callable[[str], Path],
    ) -> None:
        self._settings, self._stat, self._path_for = settings, stat, path_for

    def inspect_file(
        self,
        ref: str,
        record: WorkspaceResourceRecord,
        *,
        day: str,
        continuation: str | ModelRead | None,
        max_chars: int,
        retained: bool = False,
    ) -> InspectPage:
        """Use the record for file access and the public ref for all disclosure."""
        owner = ref.partition(":")[0]
        archived = owner == "workspace_archive"
        _, marker, fragment = ref.partition("#")
        metadata: JsonObject = {
            "ref": ref,
            "title": record.relative_path,
            "summary": record.summary,
            "kind": record.kind.value,
            "media_type": record.media_type,
            "size": record.size,
        }
        if archived:
            metadata["source_day"] = day
        if retained and (record.kind is WorkspaceResourceKind.TEXT or not marker):
            if isinstance(continuation, str):
                raise ContinuationError(
                    ContinuationFailureReason.INVALID,
                    prompt_text.METADATA_HAS_NO_CONTINUATION,
                )
            metadata["body_status"] = "not_archived"
            title = f"{record.relative_path} · {prompt_text.NOT_ARCHIVED}"
            page = DisclosurePage(
                ref,
                "metadata",
                title=title,
                metadata=metadata,
                content=(
                    DisclosureUnit(
                        ref, record.summary, prompt_text.retained_file(record.ref)
                    ),
                ),
            )
            operation = "inspect_metadata"
        elif record.kind is WorkspaceResourceKind.TEXT:
            page = self._inspect_text(record, ref, metadata)
            operation = "inspect"
        elif (
            record.kind is WorkspaceResourceKind.IMAGE
            and not marker
            and isinstance(continuation, ModelRead)
        ):
            image = self.read_image(record.ref)
            metadata.update(width=image.width, height=image.height, size=image.size)
            receipt = prompt_text.image_receipt(
                ref, image.media_type, image.width, image.height, image.size
            )
            page = DisclosurePage(
                ref,
                "image",
                title=record.relative_path,
                metadata=metadata,
                content=(DisclosureUnit(ref, record.relative_path, receipt),),
            )
            operation = "inspect_image"
        else:
            if marker:
                raise WorkspaceContractError(
                    "This resource has no text fragment",
                    feedback=prompt_text.NON_TEXT_RESOURCE_HAS_NO_TEXT_FRAGMENT
                    if archived
                    else "",
                )
            if continuation is not None and not isinstance(continuation, ModelRead):
                if archived:
                    raise ContinuationError(
                        ContinuationFailureReason.INVALID,
                        prompt_text.METADATA_HAS_NO_CONTINUATION,
                    )
                raise WorkspaceContractError("Metadata has no continuation")
            body = prompt_text.inspect_metadata(
                record.kind.value, record.media_type, str(record.size)
            )
            note = (
                prompt_text.ARCHIVED_INSPECT_METADATA_ONLY
                if archived
                else prompt_text.INSPECT_METADATA_ONLY
            )
            page = DisclosurePage(
                ref,
                "metadata",
                title=record.relative_path,
                metadata=metadata,
                content=(
                    DisclosureUnit(ref, record.relative_path, body + "\n" + note),
                ),
            )
            operation = "inspect_metadata"
        return page.render(
            codec=OpaqueContinuationCodec(owner=owner, operation=operation),
            max_chars=max_chars,
            continuation=continuation,
            binding={} if isinstance(continuation, ModelRead) else {"day": day},
        )

    def _inspect_text(
        self,
        record: WorkspaceResourceRecord,
        ref: str,
        metadata: JsonObject,
    ) -> DisclosurePage:
        path = self._path_for(record.ref)
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeError as exc:
            raise WorkspaceContractError(
                "Workspace resource is not UTF-8 text",
                feedback=prompt_text.RESOURCE_NOT_UTF8,
            ) from exc
        except OSError as exc:
            raise WorkspaceIOError("Workspace text cannot be read") from exc
        return self.text_selection(record, ref, text, metadata=metadata)

    @staticmethod
    def text_selection(
        record: WorkspaceResourceRecord, ref: str, text: str, *, metadata: JsonObject
    ) -> DisclosurePage:
        try:
            unit = DocumentTextUnit.from_document(
                ref, record.relative_path, text, unquote(ref.partition("#")[2])
            )
        except SearchFailure as exc:
            if (
                not ref.startswith("workspace_archive:")
                or exc.kind is not SearchFailureKind.INVALID_REQUEST
            ):
                raise
            raise WorkspaceContractError(
                "Invalid archived text fragment", feedback=str(exc)
            ) from exc
        return DisclosurePage(
            ref,
            "content",
            title=record.relative_path,
            metadata=metadata,
            content=(unit,),
        )

    def read_text(self, ref: str, *, max_chars: int | None = None) -> WorkspaceTextRead:
        limit = self._settings.max_inspect_chars if max_chars is None else max_chars
        _positive(limit)
        record = self._stat(ref)
        if record.kind is not WorkspaceResourceKind.TEXT:
            raise WorkspaceContractError(
                "Workspace resource is not readable text",
                feedback=prompt_text.RESOURCE_NOT_TEXT,
            )
        try:
            read = read_text_prefix(self._path_for(ref), max_chars=limit)
        except UnicodeError as exc:
            raise WorkspaceContractError(
                "Workspace resource is not UTF-8 text",
                feedback=prompt_text.RESOURCE_NOT_UTF8,
            ) from exc
        except OSError as exc:
            raise WorkspaceIOError("Workspace text cannot be read") from exc
        return WorkspaceTextRead(record.ref, read.text, read.truncated, record.size)

    def read_bytes(self, ref: str, *, max_bytes: int) -> WorkspaceByteRead:
        _positive(max_bytes)
        record = self._stat(ref)
        if record.kind is WorkspaceResourceKind.DIRECTORY:
            raise WorkspaceContractError("A directory has no file body")
        try:
            with self._path_for(ref).open("rb") as stream:
                data = stream.read(max_bytes + 1)
        except OSError as exc:
            raise WorkspaceIOError("Workspace bytes cannot be read") from exc
        if len(data) > max_bytes:
            raise WorkspaceContractError("Workspace resource exceeds the read limit")
        return WorkspaceByteRead(
            record.ref, data, record.kind, record.media_type, len(data)
        )

    def file_path(self, ref: str) -> Path:
        """Resolve through the view's own eligibility check, including stored body."""
        record = self._stat(ref)
        if record.kind is WorkspaceResourceKind.DIRECTORY:
            raise WorkspaceContractError("A directory has no file body")
        return self._path_for(record.ref)

    def open_blob(self, ref: str) -> WorkspaceBlobRead:
        record = self._stat(ref)
        if record.kind is WorkspaceResourceKind.DIRECTORY:
            raise WorkspaceContractError("A directory has no file body")
        try:
            stream = self._path_for(ref).open("rb")
            stream.seek(0, 2)
            size = stream.tell()
            stream.seek(0)
        except OSError as exc:
            raise WorkspaceIOError("Workspace blob cannot be opened") from exc
        return WorkspaceBlobRead(record.ref, stream, record.media_type, size)

    def browse_text(
        self,
        ref: str,
        *,
        day: str,
        page: PageOptions = PageOptions(),
        full: bool = False,
        editable: bool = True,
    ) -> JsonObject:
        record = self._stat(ref)
        if record.kind is not WorkspaceResourceKind.TEXT:
            raise WorkspaceContractError("Workspace resource is not readable text")
        if full and page.continuation is not None:
            raise WorkspaceContractError("Full text reads cannot use a continuation")
        path = self._path_for(ref)
        codec = OpaqueContinuationCodec(owner="workspace", operation="text")
        try:
            binding: JsonObject = {"day": day, "content": file_digest(path)}
            position = codec.decode(page.continuation, ref=ref, binding=binding)
            read = read_text_range(
                path,
                start_line=1,
                end_line=2**63 - 1,
                cursor=position.item_index,
                max_chars=self._settings.max_write_chars if full else page.max_chars,
            )
        except (OSError, UnicodeError) as exc:
            raise WorkspaceIOError("Workspace text cannot be read") from exc
        if not read.cursor_valid or full and read.truncated:
            raise WorkspaceContractError(
                "Full text exceeds the editable limit or the cursor is invalid"
            )
        value: JsonObject = {
            "ref": ref,
            "locator": {"ref": ref, "day": day},
            "day": day,
            "text": read.text,
            "size": record.size,
            "media_type": record.media_type,
            "editable": editable,
            "truncated": read.truncated,
            "complete": not read.truncated and position.item_index == 0,
        }
        if read.next_cursor is not None:
            value["next_continuation"] = codec.encode(
                ContinuationPosition(item_index=read.next_cursor),
                ref=ref,
                binding=binding,
            )
        return value

    def read_image(
        self, ref: str, *, max_bytes: int | None = None
    ) -> WorkspaceImageRead:
        read = self.read_bytes(
            ref,
            max_bytes=(
                self._settings.max_image_bytes if max_bytes is None else max_bytes
            ),
        )
        if read.kind is not WorkspaceResourceKind.IMAGE:
            raise WorkspaceContractError("Workspace resource is not an image")
        media, width, height = image_info(read.data)
        if media != read.media_type:
            raise WorkspaceImageValidationError(
                "Workspace image bytes do not match its media type"
            )
        return WorkspaceImageRead(
            read.ref, read.data, read.media_type, read.size, width, height
        )

    def read_document(self, ref: str, *, max_bytes: int) -> WorkspaceDocumentRead:
        read = self.read_bytes(ref, max_bytes=max_bytes)
        if read.kind is not WorkspaceResourceKind.DOCUMENT:
            raise WorkspaceContractError("Workspace resource is not a document")
        return WorkspaceDocumentRead(
            read.ref, read.data, read.media_type, Path(ref).suffix.lower(), read.size
        )

    def prepare_task_input(
        self, refs: Sequence[str], *, max_chars_per_resource: int | None = None
    ) -> WorkspacePromptInput:
        self._validate_refs(refs)
        limit = (
            self._settings.max_inspect_chars
            if max_chars_per_resource is None
            else max_chars_per_resource
        )
        _positive(limit)
        reads = tuple(self.read_text(ref, max_chars=limit) for ref in refs)
        return WorkspacePromptInput(
            tuple(
                WorkspaceTextSlice(
                    read.ref, f"prefix:{limit}", read.text, read.truncated, read.size
                )
                for read in reads
            )
        )

    @staticmethod
    def _validate_refs(refs: Sequence[str]) -> None:
        if (
            not refs
            or isinstance(refs, str)
            or any(not isinstance(ref, str) for ref in refs)
            or len(set(refs)) != len(refs)
        ):
            raise WorkspaceContractError(
                "Workspace input requires unique resource refs"
            )


def _positive(value: int) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise WorkspaceContractError("Workspace read bounds must be positive integers")
