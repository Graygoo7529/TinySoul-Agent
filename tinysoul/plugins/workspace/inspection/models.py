"""Typed bounded resources and task-local inputs; no filesystem versions."""

from __future__ import annotations

from dataclasses import dataclass
from typing import BinaryIO

from ..errors import WorkspaceContractError
from ..refs import WorkspaceRef
from ..storage.manifest import (
    WorkspaceManifest,
    WorkspaceResourceKind,
    WorkspaceResourceRecord,
)


@dataclass(frozen=True)
class WorkspaceTextRead:
    ref: str
    text: str
    truncated: bool
    size: int


@dataclass(frozen=True)
class WorkspaceByteRead:
    """A complete bounded byte resource for external protocol adapters."""

    ref: str
    data: bytes
    kind: WorkspaceResourceKind
    media_type: str
    size: int


@dataclass(frozen=True)
class WorkspaceBlobRead:
    """Opened owner resource; the caller holds its day lease until close."""

    ref: str
    stream: BinaryIO
    media_type: str
    size: int


@dataclass(frozen=True)
class WorkspaceImageRead:
    """A complete image resource prepared for an LLM image part."""

    ref: str
    data: bytes
    media_type: str
    size: int
    width: int
    height: int


@dataclass(frozen=True)
class WorkspaceDocumentRead:
    """A complete bounded document resource for local conversion."""

    ref: str
    data: bytes
    media_type: str
    suffix: str
    size: int


@dataclass(frozen=True)
class WorkspaceBundleWrite:
    """One validated file write in a serialized Workspace bundle."""

    ref: str
    data: bytes
    overwrite: bool = False

    def __post_init__(self) -> None:
        WorkspaceRef.parse(self.ref)
        if not isinstance(self.data, bytes):
            raise WorkspaceContractError("Workspace bundle data must be bytes")
        if not isinstance(self.overwrite, bool):
            raise WorkspaceContractError("Workspace bundle overwrite must be boolean")


@dataclass(frozen=True)
class WorkspaceBundleResult:
    """Committed records and manifest for one Workspace bundle mutation."""

    manifest: WorkspaceManifest
    records: tuple[WorkspaceResourceRecord, ...]


@dataclass(frozen=True)
class WorkspaceTextSlice:
    """A bounded text slice for temporary workspace prompt input."""

    ref: str
    range_label: str
    text: str
    truncated: bool
    size: int

    def __post_init__(self) -> None:
        if not self.ref:
            raise WorkspaceContractError("WorkspaceTextSlice.ref must be non-empty")
        if not self.range_label:
            raise WorkspaceContractError(
                "WorkspaceTextSlice.range_label must be non-empty"
            )
        if self.size < 0:
            raise WorkspaceContractError("WorkspaceTextSlice.size must be non-negative")


@dataclass(frozen=True)
class WorkspacePromptInput:
    """Workspace text slices for a temporary task prompt."""

    slices: tuple[WorkspaceTextSlice, ...]

    def __post_init__(self) -> None:
        if not self.slices:
            raise WorkspaceContractError(
                "WorkspacePromptInput requires at least one text slice"
            )

    @property
    def truncated(self) -> bool:
        return any(text_slice.truncated for text_slice in self.slices)

    def render(self) -> str:
        return "\n\n".join(
            f"{text_slice.ref} ({text_slice.range_label})\n{text_slice.text}"
            for text_slice in self.slices
        )
