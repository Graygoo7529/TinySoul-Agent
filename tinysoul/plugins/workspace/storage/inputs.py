"""Private, day-scoped upload receipts. Only an admitted Turn creates resources."""

from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path
import re

from tinysoul.infra.filesystem import atomic_write_bytes
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.identity import TurnIdentity
from tinysoul.prompts.plugins import workspace as prompt_text

from ..errors import WorkspaceContractError, WorkspaceIOError
from ..inspection.classification import IMAGE_MEDIA_TYPES, image_info
from ..inspection.models import WorkspaceBundleWrite
from ..inspection.reader import WorkspaceReader


@dataclass(frozen=True)
class InputUpload:
    ticket: str
    day: CalendarDay


@dataclass(frozen=True)
class InputImages:
    """Validated bytes held only during admission, never in the queue or Session."""

    items: tuple[tuple[str, bytes], ...]

    def writes(
        self, turn: TurnIdentity, minute: str, offset: int
    ) -> tuple[WorkspaceBundleWrite, ...]:
        if not re.fullmatch(r"(?:[01]\d|2[0-3])[0-5]\d", minute) or offset < 0:
            raise WorkspaceContractError("Invalid input destination")
        prefix = f"workspace:inputs/{minute}-T{turn.sequence:02d}"
        return tuple(
            WorkspaceBundleWrite(f"{prefix}-{index:02d}{suffix}", data)
            for index, (suffix, data) in enumerate(self.items, offset + 1)
        )


class InputStaging:
    """Called under the Workspace lock. Receipts are not Workspace references."""

    def __init__(self, root: Path, max_bytes: int) -> None:
        self._root = root / ".tinysoul" / "input-staging"
        self._max_bytes = max_bytes

    def _directory(self, day: CalendarDay) -> Path:
        directory = self._root / str(day)
        if any(
            p.is_symlink() or p.is_junction()
            for p in (self._root.parent, self._root, directory)
        ):
            raise WorkspaceIOError("Input staging cannot traverse redirects")
        return directory

    def stage(self, data: bytes, day: CalendarDay) -> InputUpload:
        if not 0 < len(data) <= self._max_bytes:
            raise WorkspaceContractError(
                "Invalid image size", feedback=prompt_text.INPUT_IMAGE_SIZE
            )
        image_info(data)
        return self._store(data, day)

    def _store(self, data: bytes, day: CalendarDay) -> InputUpload:
        # Keep room for the atomic writer's temporary suffix on Windows.
        key = sha256(data).hexdigest()[:32]
        try:
            atomic_write_bytes(self._directory(day) / key, data)
        except OSError as exc:
            raise WorkspaceIOError("Cannot stage image") from exc
        return InputUpload(f"upload:{day}/{key}", day)

    def _read(self, ticket: str, day: CalendarDay) -> bytes:
        key = ticket.removeprefix(f"upload:{day}/")
        if not re.fullmatch("[0-9a-f]{32}", key) or key == ticket:
            raise WorkspaceContractError("Invalid or expired image ticket")
        try:
            path = self._directory(day) / key
            if path.is_symlink() or not path.is_file():
                raise WorkspaceContractError("Prepared image unavailable")
            with path.open("rb") as stream:
                data = stream.read(self._max_bytes + 1)
        except OSError as exc:
            raise WorkspaceIOError("Cannot read prepared image") from exc
        if len(data) > self._max_bytes or sha256(data).hexdigest()[:32] != key:
            raise WorkspaceContractError("Prepared image changed")
        return data

    def select(
        self,
        refs: tuple[str, ...],
        day: CalendarDay,
        limit: int | None,
        *,
        reader: WorkspaceReader | None = None,
    ) -> InputImages:
        if not isinstance(refs, tuple) or not 1 <= len(refs) <= 8:
            raise WorkspaceContractError("Expected 1–8 image positions")
        items = []
        total = 0
        for ref in refs:
            if not isinstance(ref, str) or "#" in ref:
                raise WorkspaceContractError("Attachments require complete images")
            if reader is not None and ref.startswith("workspace:"):
                image = reader.read_image(ref, max_bytes=self._max_bytes)
                data, media = image.data, image.media_type
            else:
                data = self._read(ref, day)
                media, _, _ = image_info(data)
            total += len(data)
            if limit is not None and total > limit:
                raise WorkspaceContractError(
                    "Combined image budget exceeded",
                    feedback=prompt_text.selection_limit(total, limit),
                )
            suffix = next(s for s, m in IMAGE_MEDIA_TYPES.items() if m == media)
            items.append((suffix, data))
        return InputImages(tuple(items))

    def freeze(
        self, refs: tuple[str, ...], day: CalendarDay, reader: WorkspaceReader,
        limit: int | None,
    ) -> tuple[str, ...]:
        images = self.select(refs, day, limit, reader=reader)
        return tuple(
            ref if ref.startswith("upload:") else self._store(data, day).ticket
            for ref, (_, data) in zip(refs, images.items, strict=True)
        )

    def discard_expired(self, day: CalendarDay, queued: set[CalendarDay]) -> None:
        """Remove only owner-created files, keeping accepted cross-day requests."""
        try:
            self._directory(day)
            if not self._root.exists():
                return
            keep = {str(d) for d in queued}
            for path in self._root.iterdir():
                if (
                    not re.fullmatch(r"\d{4}-\d{2}-\d{2}", path.name)
                    or path.name >= str(day) or path.name in keep
                    or path.is_symlink() or path.is_junction() or not path.is_dir()
                ):
                    continue
                for item in path.iterdir():
                    if re.fullmatch("[0-9a-f]{32}", item.name) and item.is_file():
                        item.unlink()
                if not any(path.iterdir()):
                    path.rmdir()
        except OSError as exc:
            raise WorkspaceIOError("Cannot release expired upload storage") from exc
