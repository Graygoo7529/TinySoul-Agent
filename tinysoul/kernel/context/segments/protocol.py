"""Explicit Turn segment registration, rendering and prepared updates."""

from __future__ import annotations

from tinysoul.kernel.retrieval.bookmarks import ModelRead

import re
from dataclasses import dataclass
from datetime import date
from enum import StrEnum
from typing import Protocol, runtime_checkable

from tinysoul.infra.json import JsonObject
from tinysoul.infra.references import ResourceLocator
from tinysoul.kernel.retrieval.disclosure import InspectPage
from tinysoul.llm.protocol.messages import Message

from ..disclosure import DisclosureSearchEntry
from ..errors import ContextContractError, ContextInvariantError
from ..providers import SegmentSelectionView
from ..budget import SegmentBudgetSpec


class SegmentSlot(StrEnum):
    BACKGROUND = "background"
    TRACE = "trace"
    WORKING = "working"


class SegmentShape(StrEnum):
    STATE = "state"
    HEAP = "heap"
    STACK = "stack"
    MAP = "map"


class SegmentCapability(StrEnum):
    INSPECT = "inspect"
    SELECT = "select"
    RECLAIM = "reclaim"
    QUERY = "query"
    SEARCH = "search"


@dataclass(frozen=True)
class SegmentDescriptor:
    id: str
    owner: str
    slot: SegmentSlot
    order: int
    ref_prefixes: tuple[str, ...] = ()
    shape: SegmentShape = SegmentShape.STATE
    capabilities: frozenset[SegmentCapability] = frozenset()
    budget: SegmentBudgetSpec = SegmentBudgetSpec()

    def __post_init__(self) -> None:
        if (
            not isinstance(self.id, str)
            or re.fullmatch(r"[a-z][a-z0-9]*(?:_[a-z0-9]+)*", self.id) is None
        ):
            raise ContextContractError("Segment id must use lower_snake_case")
        if not isinstance(self.owner, str) or not self.owner:
            raise ContextContractError("Segment owner must be non-empty")
        if not isinstance(self.slot, SegmentSlot):
            raise ContextContractError("Segment slot must be a SegmentSlot")
        if isinstance(self.order, bool) or not isinstance(self.order, int):
            raise ContextContractError("Segment order must be an integer")
        prefixes = tuple(self.ref_prefixes)
        if any(not isinstance(prefix, str) or not prefix for prefix in prefixes):
            raise ContextContractError(
                "Segment reference routes must be non-empty text"
            )
        object.__setattr__(self, "ref_prefixes", prefixes)
        if not isinstance(self.shape, SegmentShape):
            raise ContextContractError("Segment shape must be a SegmentShape")
        capabilities = frozenset(self.capabilities)
        if any(not isinstance(item, SegmentCapability) for item in capabilities):
            raise ContextContractError("Segment capabilities must be typed")
        if bool(prefixes) != (SegmentCapability.INSPECT in capabilities):
            raise ContextContractError(
                "Inspection capability requires explicit reference routes"
            )
        if (
            SegmentCapability.QUERY in capabilities
            and SegmentCapability.INSPECT not in capabilities
        ):
            raise ContextContractError("Query capability requires inspection")
        object.__setattr__(self, "capabilities", capabilities)

    @property
    def sort_key(self) -> tuple[int, int, str]:
        return tuple(SegmentSlot).index(self.slot), self.order, self.id

    def declaration_json(self) -> JsonObject:
        return {
            "id": self.id,
            "owner": self.owner,
            "slot": self.slot.value,
            "shape": self.shape.value,
            "order": self.order,
            "capabilities": [item.value for item in sorted(self.capabilities)],
        }


@dataclass(frozen=True)
class TurnInfo:
    turn_id: str
    day: date

    def __post_init__(self) -> None:
        if not isinstance(self.turn_id, str) or not self.turn_id:
            raise ContextContractError("Segment Turn identity must be non-empty")
        if not isinstance(self.day, date):
            raise ContextContractError("Segment Turn day must be a date")


@dataclass(frozen=True)
class SegmentProjection:
    descriptor: SegmentDescriptor
    messages: tuple[Message, ...]


class ContextSegment(Protocol):
    """One Turn's view; render and seal perform no I/O."""

    def render(self) -> tuple[Message, ...]: ...

    def seal(self) -> JsonObject: ...

    async def close(self) -> None: ...


@runtime_checkable
class ReferenceBindingSegment(Protocol):
    def resolved_references(self) -> dict[str, ResourceLocator]: ...


@runtime_checkable
class NavigableSegment(Protocol):
    """Owner-provided roots that can be passed directly to Context inspect."""

    def navigation_refs(self) -> tuple[str, ...]: ...


@runtime_checkable
class ReferenceResolvableSegment(Protocol):
    """Owner validation for references that are more specific than a route prefix."""

    def resolve_reference(self, ref: str) -> str: ...


class UpdatingSegment[U, P](ContextSegment, Protocol):
    async def prepare(self, updates: tuple[U, ...]) -> P: ...

    def install(self, prepared: P) -> None: ...


class SegmentProvider[S: ContextSegment](Protocol):
    async def open(self, info: TurnInfo) -> S: ...


@runtime_checkable
class InspectableSegment(Protocol):
    async def inspect(
        self, ref: str, *, query: str | None = None, continuation: str | ModelRead | None = None
    ) -> InspectPage: ...


@runtime_checkable
class SearchableSegment(Protocol):
    async def search_entries(
        self, seed_refs: tuple[str, ...] = ()
    ) -> tuple[DisclosureSearchEntry, ...]: ...


@runtime_checkable
class SelectableSegment(Protocol):
    def selection_view(self) -> SegmentSelectionView: ...


@dataclass(frozen=True)
class SegmentReclaim:
    reclaimed_tokens: int = 0
    evicted_refs: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if (
            isinstance(self.reclaimed_tokens, bool)
            or not isinstance(self.reclaimed_tokens, int)
            or self.reclaimed_tokens < 0
        ):
            raise ContextInvariantError(
                "Segment reclamation must report non-negative estimated tokens"
            )
        refs = tuple(self.evicted_refs)
        if any(not isinstance(ref, str) or not ref for ref in refs):
            raise ContextInvariantError("Reclaimed references must be non-empty text")
        object.__setattr__(self, "evicted_refs", refs)


@runtime_checkable
class CompactedSegment(Protocol):
    """Read a summary of folding already visible in the installed projection."""

    def compaction_summary(self) -> str: ...


@runtime_checkable
class CompressibleSegment(CompactedSegment, Protocol):
    def countable_tokens(self) -> int: ...
    def compress_to(self, target_tokens: int) -> SegmentReclaim: ...
