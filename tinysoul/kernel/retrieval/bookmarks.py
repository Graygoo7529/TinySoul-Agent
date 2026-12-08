"""Turn-owned model reading positions. Never used by host/SDK pagination."""

from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass, field
from secrets import token_urlsafe
from threading import Lock
from typing import TYPE_CHECKING

from tinysoul.infra.continuation import ContinuationPosition
from tinysoul.infra.json import JsonObject, dumps_json
from tinysoul.prompts.kernel import retrieval as text
from .contracts import SearchFailure, SearchFailureKind

if TYPE_CHECKING:
    from .disclosure import DisclosurePage


@dataclass(eq=False)
class ReadSelection:
    action: str
    params: JsonObject
    binding: str = ""
    positions: dict[ContinuationPosition, str] = field(default_factory=dict)
    navigation: DisclosurePage | None = None


@dataclass(frozen=True)
class ModelRead:
    book: ReadBookmarks
    selection: ReadSelection
    position: ContinuationPosition = ContinuationPosition()


class ReadBookmarks:
    """Evict complete selections. Bound every retained selector, snapshot and key."""

    def __init__(self, *, max_selections: int = 64, max_positions: int = 4096) -> None:
        # ScopedService.local may select and publish an owner page on a worker thread.
        if min(max_selections, max_positions) < 1:
            raise SearchFailure(SearchFailureKind.INVALID_REQUEST, "Invalid read bookmark capacity")
        self._lock = Lock()
        self._max_selections, self._max_positions = max_selections, max_positions
        self._groups: OrderedDict[ReadSelection, None] = OrderedDict()
        self._keys: dict[str, ModelRead] = {}

    def open(self, action: str, params: JsonObject) -> ModelRead:
        if "continuation" in params:
            key = params["continuation"]
            with self._lock:
                read = self._keys.get(key) if isinstance(key, str) else None
                if len(params) != 1 or read is None or read.selection.action != action:
                    raise SearchFailure(
                        SearchFailureKind.VIEW_EXPIRED, text.BOOKMARK_UNKNOWN
                    )
                self._groups.move_to_end(read.selection)
                return read
        if len(dumps_json(params)) > 16_384:
            raise SearchFailure(SearchFailureKind.SCOPE_REQUIRED, text.BOOKMARK_LIMIT)
        return ModelRead(self, ReadSelection(action, dict(params)))

    def save(self, selection: ReadSelection, position: ContinuationPosition) -> str:
        with self._lock:
            return self._save(selection, position)

    def _save(self, selection: ReadSelection, position: ContinuationPosition) -> str:
        if selection.positions and selection not in self._groups:
            raise SearchFailure(SearchFailureKind.VIEW_EXPIRED, text.BOOKMARK_UNKNOWN)
        if key := selection.positions.get(position):
            return key
        if len(selection.positions) >= self._max_positions:
            raise SearchFailure(SearchFailureKind.SCOPE_REQUIRED, text.BOOKMARK_LIMIT)
        if selection not in self._groups and len(self._groups) >= self._max_selections:
            old, _ = self._groups.popitem(last=False)
            for key in old.positions.values():
                del self._keys[key]
        self._groups[selection] = None
        key = token_urlsafe(9)
        while key in self._keys:
            key = token_urlsafe(9)
        selection.positions[position] = key
        self._keys[key] = ModelRead(self, selection, position)
        return key

    def clear(self) -> None:
        with self._lock:
            self._groups.clear()
            self._keys.clear()
