"""Background context state."""

from __future__ import annotations

from tinysoul.llm.protocol.tokens import estimate_message_tokens

from dataclasses import dataclass, field
from datetime import date
from enum import StrEnum
from typing import TYPE_CHECKING

from tinysoul.prompts.kernel import context as prompt_text
from tinysoul.infra.json import JsonObject
from tinysoul.infra.references import ResourceLocator
from tinysoul.llm.protocol.messages import Message, UserMessage
from tinysoul.runtime import Signal

from .errors import ContextContractError, ContextInvariantError
from .providers import BackgroundCatalog, BackgroundEntryProvider, SegmentSelectionView

if TYPE_CHECKING:
    from .segments import (
        SegmentDescriptor,
        SegmentReclaim,
        SegmentRegistration,
        TurnInfo,
    )


class BackgroundSource(StrEnum):
    """How a background entry entered the context."""

    DEFAULT = "default"
    AUTOMATIC = "automatic"
    PHASE1 = "phase1"


@dataclass(frozen=True)
class BackgroundEntry:
    """One top-level content entry visible in the background context."""

    ref: str
    content: str
    source: BackgroundSource = BackgroundSource.DEFAULT
    owner: str = "context"
    evictable: bool = False

    def __post_init__(self) -> None:
        if not self.ref:
            raise ContextInvariantError("BackgroundEntry.ref must be non-empty")
        if not self.content:
            raise ContextInvariantError("BackgroundEntry.content must be non-empty")
        if not isinstance(self.source, BackgroundSource):
            raise ContextInvariantError(
                "BackgroundEntry.source must be a BackgroundSource"
            )
        if not isinstance(self.owner, str) or not self.owner:
            raise ContextInvariantError("BackgroundEntry.owner must be non-empty")
        if not isinstance(self.evictable, bool):
            raise ContextInvariantError("BackgroundEntry.evictable must be a boolean")


@dataclass(frozen=True)
class BackgroundPatch:
    """A background load/evict request parsed from a signal payload."""

    load_refs: tuple[str, ...] = field(default_factory=tuple)
    evict_refs: tuple[str, ...] = field(default_factory=tuple)

    def is_empty(self) -> bool:
        return not (self.load_refs or self.evict_refs)


class BackgroundContext:
    """Ordered top-level content entries plus the day journal."""

    def __init__(self, *, journal: str = "") -> None:
        self._entries: dict[str, BackgroundEntry] = {}
        self._journal = journal
        self._catalogs: tuple[BackgroundCatalog, ...] = ()

    @property
    def journal(self) -> str:
        return self._journal

    def set_journal(self, journal: str) -> None:
        self._journal = journal

    def reset_catalogs(self, catalogs: tuple[BackgroundCatalog, ...] = ()) -> None:
        self._catalogs = tuple(catalogs)

    def reset_entries(self, entries: tuple[BackgroundEntry, ...] = ()) -> None:
        self._entries = {entry.ref: entry for entry in entries}

    def has(self, ref: str) -> bool:
        return ref in self._entries

    def load(self, entry: BackgroundEntry) -> None:
        """Load or replace one top-level content entry."""

        self._entries[entry.ref] = entry

    def evict(self, ref: str) -> None:
        if ref not in self._entries:
            raise ContextContractError(f"Unknown background entry ref: {ref}")
        del self._entries[ref]

    def entries(self) -> tuple[BackgroundEntry, ...]:
        return tuple(self._entries.values())

    def refs(self) -> tuple[str, ...]:
        return tuple(self._entries)

    def evictable_refs(self) -> tuple[str, ...]:
        return tuple(entry.ref for entry in self._entries.values() if entry.evictable)

    def check_patch(
        self,
        patch: BackgroundPatch,
        *,
        loadable_refs: tuple[str, ...],
        evictable_refs: tuple[str, ...],
    ) -> str:
        """Return a model-facing patch problem, or empty when applicable."""

        return self._check_patch_against_loaded(
            patch,
            loaded=set(self.refs()),
            loadable_refs=loadable_refs,
            evictable_refs=evictable_refs,
        )

    def check_patch_sequence(
        self,
        patches: tuple[BackgroundPatch, ...],
        *,
        loadable_refs: tuple[str, ...],
        evictable_refs: tuple[str, ...],
    ) -> tuple[str, ...]:
        """Validate patches against a projected loaded-ref state."""

        loaded = set(self.refs())
        problems: list[str] = []
        for patch in patches:
            next_loaded = set(loaded)
            problem = self._check_patch_against_loaded(
                patch,
                loaded=next_loaded,
                loadable_refs=loadable_refs,
                evictable_refs=evictable_refs,
            )
            problems.append(problem)
            if not problem:
                loaded = next_loaded
        return tuple(problems)

    def render_messages(self) -> tuple[Message, ...]:
        return self.render_background_messages()

    def render_background_messages(self) -> tuple[Message, ...]:
        messages: list[Message] = []
        if self._journal:
            messages.append(
                UserMessage.from_text(self._journal, label="background:journal")
            )
        for catalog in self._catalogs:
            if not catalog.items:
                continue
            messages.append(
                UserMessage.from_text(
                    prompt_text.background_catalog(
                        catalog.owner,
                        tuple(
                            (item.title, item.description, item.ref)
                            for item in catalog.items
                        ),
                    ),
                    label=f"background:catalog:{catalog.owner}",
                )
            )
        for entry in self._entries.values():
            messages.append(
                UserMessage.from_text(
                    prompt_text.background_content(entry.ref, entry.content),
                    label=f"background:{entry.ref}",
                )
            )
        return tuple(messages)

    @staticmethod
    def _check_patch_against_loaded(
        patch: BackgroundPatch,
        *,
        loaded: set[str],
        loadable_refs: tuple[str, ...],
        evictable_refs: tuple[str, ...],
    ) -> str:
        duplicate = _first_duplicate(patch.load_refs)
        if duplicate:
            return prompt_text.duplicate_background_load(duplicate=duplicate)
        duplicate = _first_duplicate(patch.evict_refs)
        if duplicate:
            return prompt_text.duplicate_background_eviction(duplicate=duplicate)
        conflict = sorted(set(patch.load_refs) & set(patch.evict_refs))
        if conflict:
            return prompt_text.conflicting_background_ref(ref=conflict[0])
        if patch.is_empty():
            return prompt_text.BACKGROUND_PATCH_CONTAINS_NO_REFS
        loadable = set(loadable_refs)
        evictable = set(evictable_refs)
        for ref in patch.load_refs:
            if ref not in loadable:
                return prompt_text.unknown_background_ref(ref=ref)
        for ref in patch.evict_refs:
            if ref not in loaded:
                return prompt_text.background_not_loaded(ref=ref)
            if ref not in evictable:
                return prompt_text.background_not_evictable(ref=ref)
            loaded.remove(ref)
        for ref in patch.load_refs:
            loaded.add(ref)
        return ""


def _first_duplicate(values: tuple[str, ...]) -> str:
    seen: set[str] = set()
    for value in values:
        if value in seen:
            return value
        seen.add(value)
    return ""


def check_background_patches(
    view: SegmentSelectionView,
    patches: tuple[BackgroundPatch, ...],
) -> tuple[str, ...]:
    loaded = set(view.loaded)
    problems: list[str] = []
    for patch in patches:
        candidate = set(loaded)
        problem = BackgroundContext._check_patch_against_loaded(
            patch,
            loaded=candidate,
            loadable_refs=view.available,
            evictable_refs=tuple(
                ref for ref in view.available if ref not in view.protected
            ),
        )
        problems.append(problem)
        if not problem:
            loaded = candidate
    return tuple(problems)


@dataclass(frozen=True)
class HeapUpdate:
    selection: BackgroundPatch = field(default_factory=BackgroundPatch)
    refresh: bool = False

    def __post_init__(self) -> None:
        if not isinstance(self.selection, BackgroundPatch) or not isinstance(
            self.refresh, bool
        ):
            raise ContextContractError(
                "Heap update must use typed selection and refresh"
            )
        if not self.refresh and self.selection.is_empty():
            raise ContextContractError("Heap update cannot be empty")


def decode_heap_update(signal: Signal) -> HeapUpdate:
    fields = signal.payload
    if set(fields) - {"load_refs", "evict_refs", "refresh"}:
        raise ContextContractError("Heap update contains unsupported fields")
    refs: list[tuple[str, ...]] = []
    for name in ("load_refs", "evict_refs"):
        value = fields.get(name, [])
        if not isinstance(value, list) or any(
            not isinstance(ref, str) or not ref for ref in value
        ):
            raise ContextContractError("Heap selection requires resource references")
        refs.append(tuple(ref for ref in value if isinstance(ref, str)))
    refresh = fields.get("refresh", False)
    if not isinstance(refresh, bool):
        raise ContextContractError("Heap refresh must be a boolean")
    return HeapUpdate(BackgroundPatch(*refs), refresh)


@dataclass(frozen=True)
class HeapCandidate:
    catalog: BackgroundCatalog
    entries: tuple[BackgroundEntry, ...]
    protected: tuple[str, ...] = ()
    evictions: tuple[str, ...] = ()


class HeapSegment:
    """Reusable Turn-local heap algorithm; the injected owner reads all content."""

    def __init__(
        self, source: BackgroundEntryProvider, day: date, candidate: HeapCandidate
    ) -> None:
        self._source = source
        self._day = day
        self._catalog = candidate.catalog
        self._view = BackgroundContext()
        self._evicted: set[str] = set()
        self._watermarks: tuple[int, int] | None = None
        self.install(candidate)

    def installed_refs(self) -> tuple[str, ...]:
        return self._view.refs()

    def selection_view(self) -> SegmentSelectionView:
        return SegmentSelectionView(
            self._catalog.loadable_refs,
            self._view.refs(),
            tuple(
                ref
                for ref in self._catalog.default_refs
                if ref not in self._catalog.evictable_default_refs
            ),
        )

    async def prepare(self, updates: tuple[HeapUpdate, ...]) -> HeapCandidate:
        catalog = self._catalog
        entries = {entry.ref: entry for entry in self._view.entries()}
        newly_loaded: list[str] = []
        for update in updates:
            if update.refresh:
                catalog = await self._source.catalog(self._day)
                if catalog.owner != self._catalog.owner:
                    raise ContextInvariantError("Heap refresh changed its owner")
                selected = tuple(dict.fromkeys((*catalog.default_refs, *entries)))
                entries = {
                    ref: await _heap_entry(
                        self._source, self._day, catalog, ref, entries.get(ref)
                    )
                    for ref in selected
                    if ref in catalog.loadable_refs
                }
            patch = update.selection
            if patch.is_empty():
                continue
            protected = tuple(
                ref
                for ref in catalog.default_refs
                if ref not in catalog.evictable_default_refs
            )
            problems = check_background_patches(
                SegmentSelectionView(catalog.loadable_refs, tuple(entries), protected),
                (patch,),
            )
            if problems[0]:
                raise ContextContractError(problems[0])
            for ref in patch.evict_refs:
                del entries[ref]
            for ref in patch.load_refs:
                entry = entries.pop(ref, None)
                entries[ref] = entry or await _heap_entry(
                    self._source, self._day, catalog, ref
                )
                newly_loaded.append(ref)
        protect = (self._protected | set(newly_loaded)).intersection(entries)
        candidate = tuple(entries.values())
        evictions = ()
        if self._watermarks:
            maximum, target = self._watermarks
            evictions = self._victims(candidate, protect, maximum, target)
            for ref in evictions:
                del entries[ref]
        return HeapCandidate(
            catalog, tuple(entries.values()), tuple(sorted(protect)), evictions
        )

    def install(self, prepared: HeapCandidate) -> None:
        self._protected = set(prepared.protected)
        self._catalog = prepared.catalog
        self._evicted.difference_update(entry.ref for entry in prepared.entries)
        self._evicted.update(prepared.evictions)
        self._view.reset_catalogs((prepared.catalog,))
        self._view.reset_entries(prepared.entries)

    def render(self) -> tuple[Message, ...]:
        return self._view.render_messages()

    def seal(self) -> JsonObject:
        return {
            "loaded_refs": list(self._view.refs()),
            "background_entries": [
                {
                    "ref": entry.ref,
                    "title": next(
                        (
                            item.title
                            for item in self._catalog.items
                            if item.ref == entry.ref
                        ),
                        entry.ref,
                    ),
                    "content": entry.content,
                    "owner": entry.owner,
                    "source": entry.source.value,
                    "evictable": entry.evictable,
                }
                for entry in self._view.entries()
            ],
            "resolved_references": {
                ref: locator.to_json()
                for ref, locator in self.resolved_references().items()
            },
        }

    def resolved_references(self) -> dict[str, ResourceLocator]:
        return {
            item.ref: item.resolved_locator
            for item in self._catalog.items
            if item.resolved_locator is not None
        }

    def countable_tokens(self) -> int:
        return sum(
            self._entry_cost(entry) for entry in self._view.entries() if entry.evictable
        )

    @staticmethod
    def _entry_cost(entry: BackgroundEntry) -> int:
        return estimate_message_tokens(
            UserMessage.from_text(
                prompt_text.background_content(entry.ref, entry.content)
            )
        )

    def compaction_summary(self) -> str:
        return f"{len(self._evicted)} entries evicted" if self._evicted else ""

    def set_watermarks(self, maximum: int, target: int) -> None:
        self._watermarks = (maximum, target)

    def _victims(
        self,
        entries: tuple[BackgroundEntry, ...],
        protected: set[str],
        maximum: int,
        target: int,
    ) -> tuple[str, ...]:
        sizes = {e.ref: self._entry_cost(e) for e in entries if e.evictable}
        used = sum(sizes.values())
        refs = []
        if used > maximum:
            for ref, size in sizes.items():  # Least recently loaded first.
                if used <= target:
                    break
                if ref not in protected:
                    refs.append(ref)
                    used -= size
        return tuple(refs)

    def compress_to(self, target_tokens: int) -> SegmentReclaim:
        from .segments import SegmentReclaim

        before = self.countable_tokens()
        refs = self._victims(
            self._view.entries(), self._protected, target_tokens, target_tokens
        )
        for ref in refs:
            self._view.evict(ref)
        self._evicted.update(refs)
        return SegmentReclaim(before - self.countable_tokens(), refs)

    def mark_consumed(self, messages: tuple[Message, ...]) -> None:
        self._protected.difference_update(
            message.label.removeprefix("background:") for message in messages
        )

    async def close(self) -> None:
        self._view.reset_entries()
        self._view.reset_catalogs()


def background_projection(segments: JsonObject) -> tuple[JsonObject, ...] | None:
    """Project installed or committed heap snapshots without reopening sources."""
    snapshots = [
        segment["background_entries"]
        for segment in segments.values()
        if isinstance(segment, dict) and "background_entries" in segment
    ]
    if not snapshots:
        return None
    return tuple(
        entry
        for snapshot in snapshots
        if isinstance(snapshot, list)
        for entry in snapshot
        if isinstance(entry, dict)
    )


async def _heap_entry(
    source: BackgroundEntryProvider,
    day: date,
    catalog: BackgroundCatalog,
    ref: str,
    previous: BackgroundEntry | None = None,
) -> BackgroundEntry:
    content = await source.load(ref, day)
    if ref in catalog.default_refs:
        evictable = ref in catalog.evictable_default_refs
        origin = BackgroundSource.AUTOMATIC if evictable else BackgroundSource.DEFAULT
    else:
        evictable = True
        origin = previous.source if previous is not None else BackgroundSource.PHASE1
    return BackgroundEntry(ref, content, origin, catalog.owner, evictable)


class HeapSegmentProvider:
    def __init__(self, source: BackgroundEntryProvider, *, owner: str) -> None:
        self._source = source
        self._owner = owner

    async def open(self, info: TurnInfo) -> HeapSegment:
        catalog = await self._source.catalog(info.day)
        if catalog.owner != self._owner:
            raise ContextInvariantError(
                "Heap catalog belongs to another registered owner"
            )
        candidate = HeapCandidate(
            catalog,
            tuple(
                [
                    await _heap_entry(self._source, info.day, catalog, ref)
                    for ref in catalog.default_refs
                ]
            ),
        )
        return HeapSegment(self._source, info.day, candidate)


def heap_segment_registration(
    descriptor: SegmentDescriptor,
    source: BackgroundEntryProvider,
    *,
    signal_name: str,
) -> SegmentRegistration[HeapUpdate, HeapCandidate]:
    from .segments import SegmentRegistration

    return SegmentRegistration(
        descriptor,
        HeapSegmentProvider(source, owner=descriptor.owner),
        signal_name,
        HeapUpdate,
        decode_heap_update,
    )
