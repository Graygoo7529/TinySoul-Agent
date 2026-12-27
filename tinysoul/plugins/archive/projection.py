"""Archive owner: deterministic rollover journal and frozen-day catalog."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path

from tinysoul.infra.time import CalendarDay

from .errors import ArchiveContractError


@dataclass(frozen=True)
class ArchiveLookup:
    """Only finalized dates; no authority to roll over or modify an archive."""

    find: Callable[[CalendarDay], ArchiveProjection | None]


class ArchivedWorkspaceStatus(StrEnum):
    AVAILABLE = "available"
    EXPIRED = "expired"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True)
class ArchiveProjection:
    """Owner-neutral roots for one finalized Business Day archive."""

    day: CalendarDay
    root: Path
    session_root: Path | None
    workspace_root: Path | None
    trash_root: Path | None = None
    workspace_expired: bool = False

    @property
    def workspace_status(self) -> ArchivedWorkspaceStatus:
        if self.workspace_expired:
            return ArchivedWorkspaceStatus.EXPIRED
        if self.workspace_root is None:
            return ArchivedWorkspaceStatus.UNAVAILABLE
        return ArchivedWorkspaceStatus.AVAILABLE

    def __post_init__(self) -> None:
        if not isinstance(self.day, CalendarDay):
            raise ArchiveContractError("Archive projection day is invalid")
        if type(self.workspace_expired) is not bool or (
            self.workspace_expired and self.workspace_root is not None
        ):
            raise ArchiveContractError("Expired Workspace cannot expose a root")
        for name in ("root", "session_root", "workspace_root", "trash_root"):
            value = getattr(self, name)
            if value is None and name != "root":
                continue
            if not isinstance(value, Path) or not value.is_absolute():
                raise ArchiveContractError(
                    f"Archive projection {name} must be an absolute path"
                )
