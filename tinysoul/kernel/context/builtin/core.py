"""Core Turn segments: identity, accepted inputs, execution trace and plan."""

from __future__ import annotations

from tinysoul.kernel.retrieval.bookmarks import ModelRead
from tinysoul.prompts.kernel import context as prompt_text
from tinysoul.infra.continuation import ContinuationFailureReason

from collections.abc import Awaitable, Callable, Mapping
from copy import deepcopy
from dataclasses import dataclass, replace
from ..budget import SegmentBudgetSpec

from tinysoul.infra.continuation import (
    ContinuationError,
    OpaqueContinuationCodec,
)
from tinysoul.infra.json import JsonObject
from tinysoul.kernel.context.disclosure import fact_unit
from tinysoul.kernel.interaction import InteractionNarrative
from tinysoul.kernel.retrieval.disclosure import (
    DisclosureHint,
    DisclosurePage,
    DisclosureUnit,
    InspectPage,
)
from tinysoul.llm.protocol.messages import (
    AssistantMessage,
    ImagePart,
    Message,
    SystemMessage,
    ToolResultMessage,
    UserMessage,
)
from tinysoul.runtime import Signal

from ..disclosure import DisclosureReference, DisclosureSearchEntry, query_hint
from ..errors import (
    inspect_continuation_error,
)
from ..segments import (
    ContextSegment,
    ReadOnlySegmentRegistration,
    RegisteredSegment,
    SegmentCapability,
    SegmentDescriptor,
    SegmentReclaim,
    SegmentRegistration,
    SegmentShape,
    SegmentSlot,
    TurnInfo,
)
from ..signals import (
    SIGNAL_INPUT_APPEND,
    SIGNAL_TRACE_APPEND,
    SIGNAL_WORKING_PATCH,
    InputAppend,
    TraceAppend,
    parse_input_append_signal,
    parse_trace_append_signal,
    parse_working_patch_signal,
)
from .trace import PendingInputs, TraceEntry, TurnTraceHeap
from .working import TodoStatus, WorkingContext, WorkingPatch
from tinysoul.llm.protocol.tokens import estimate_messages_tokens

IDENTITY = SegmentDescriptor("identity", "context", SegmentSlot.BACKGROUND, 10)
INPUTS = SegmentDescriptor("inputs", "context", SegmentSlot.BACKGROUND, 30)
TRACE = SegmentDescriptor(
    "trace",
    "context",
    SegmentSlot.TRACE,
    10,
    ref_prefixes=("turn:trace",),
    shape=SegmentShape.STACK,
    capabilities=frozenset(
        {
            SegmentCapability.INSPECT,
            SegmentCapability.QUERY,
            SegmentCapability.SEARCH,
            SegmentCapability.RECLAIM,
        }
    ),
)
PLAN = SegmentDescriptor("plan", "context", SegmentSlot.WORKING, 10)
JOURNAL = SegmentDescriptor("journal", "context", SegmentSlot.BACKGROUND, 39)


def core_descriptors(
    *, trace_budget: SegmentBudgetSpec, plan_budget: SegmentBudgetSpec
) -> dict[str, SegmentDescriptor]:
    descriptors = (
        IDENTITY, INPUTS, JOURNAL,
        replace(TRACE, budget=trace_budget),
        replace(PLAN, budget=plan_budget),
    )
    return {item.id: item for item in descriptors}


@dataclass(frozen=True)
class CoreSegmentProvider[S: ContextSegment]:
    """Bind a newly created core view to its single Turn's registry."""

    segment: S

    async def open(self, info: TurnInfo) -> S:
        return self.segment


@dataclass(frozen=True)
class FixedTextSegment:
    text: str
    identity: bool = False

    def render(self) -> tuple[Message, ...]:
        if not self.text:
            return ()
        if self.identity:
            return (SystemMessage.from_text(self.text, label="identity"),)
        return (UserMessage.from_text(self.text, label="background:journal"),)

    def seal(self) -> JsonObject:
        return {"text": self.text}

    async def close(self) -> None:
        pass


ImageLoader = Callable[[str], Awaitable[ImagePart | None]]


async def prepare_images(
    refs: tuple[str, ...], loader: ImageLoader | None, limit: int | None
) -> tuple[ImagePart | None, ...]:
    items = []
    for ref in refs:
        image = await loader(ref) if loader and limit != 0 else None
        if image and limit is not None:
            if len(image.data) > limit:
                image = None
            else:
                limit -= len(image.data)
        items.append(image)
    return tuple(items)


class InputsSegment:
    def __init__(
        self,
        initial: str | None = None,
        *,
        attachments: tuple[str, ...] = (),
        received_at: float | None = None,
        loader: ImageLoader | None = None,
        limit: int | None = None,
    ) -> None:
        self.loader, self.limit = loader, limit
        self.state = PendingInputs()
        if initial is not None:
            self.state.add(
                initial, merged=True, attachments=attachments, received_at=received_at
            )

    async def prepare(self, updates: tuple[InputAppend, ...]) -> PendingInputs:
        candidate = deepcopy(self.state)
        remaining = self.limit
        if remaining is not None:
            remaining -= sum(
                len(p.data) for item in candidate.unmerged() for p in item.images if p
            )
        for update in updates:
            images = await prepare_images(update.attachments, self.loader, remaining)
            if remaining is not None:
                remaining -= sum(len(p.data) for p in images if p)
            candidate.add(
                update.text,
                attachments=update.attachments,
                images=images,
                input_id=update.input_id,
                reply_to=update.reply_to,
                received_at=update.received_at,
                answer=update.answer,
            )
        return candidate

    def install(self, prepared: PendingInputs) -> None:
        self.state = prepared

    def render(self) -> tuple[Message, ...]:
        return self.state.render_messages()

    def seal(self) -> JsonObject:
        # Typed completion owns input bodies; the segment snapshot only names
        # those same facts, as Session does for its prior-Turn view.
        return {"input_ids": [item.input_id for item in self.state.all()]}

    async def close(self) -> None:
        pass


class PlanSegment:
    def __init__(self) -> None:
        self.state = WorkingContext()
        self._folded: set[str] = set()

    async def prepare(self, updates: tuple[WorkingPatch, ...]) -> WorkingContext:
        candidate = deepcopy(self.state)
        for patch in updates:
            candidate.apply_patch(patch)
        return candidate

    def install(self, prepared: WorkingContext) -> None:
        self.state = prepared
        self._folded.intersection_update(self._finished())

    def render(self) -> tuple[Message, ...]:
        if not self._folded:
            return self.state.render_messages()
        value = self.state.to_json()
        todos = value["todos"]
        assert isinstance(todos, list)
        value["todos"] = [
            t
            for t in todos
            if isinstance(t, dict) and str(t["key"]) not in self._folded
        ]
        value["completed_todos_folded"] = len(self._folded)
        return (UserMessage.from_json(value, label="plan"),)

    def _finished(self) -> tuple[str, ...]:
        return tuple(
            t.key
            for t in self.state.todos()
            if t.status in (TodoStatus.DONE, TodoStatus.CANCELLED)
        )

    def countable_tokens(self) -> int:
        return estimate_messages_tokens(self.render())

    def compress_to(self, target_tokens: int) -> SegmentReclaim:
        before = self.countable_tokens()
        for key in self._finished():
            if self.countable_tokens() <= target_tokens:
                break
            self._folded.add(key)
        return SegmentReclaim(max(0, before - self.countable_tokens()))

    def compaction_summary(self) -> str:
        return f"{len(self._folded)} completed todos folded" if self._folded else ""

    def seal(self) -> JsonObject:
        return self.state.to_json()

    async def close(self) -> None:
        pass


class TraceSegment:
    def __init__(
        self,
        trace: TurnTraceHeap,
        *,
        max_inspect_chars: int,
        input_projection: Callable[[str], InteractionNarrative],
        loader: ImageLoader | None = None,
        limit: int | None = None,
    ) -> None:
        self.state = trace
        self.loader, self.limit = loader, limit
        self._input_projection = input_projection
        self._folded_overlays = 0
        self._max_trace_inspect_chars = max_inspect_chars
        self._trace_continuations = OpaqueContinuationCodec(
            owner="context", operation="inspect"
        )

    async def prepare(self, updates: tuple[TraceAppend, ...]) -> TurnTraceHeap:
        candidate = deepcopy(self.state)
        for update in updates:
            if update.decision is not None:
                candidate.append_decision(
                    update.decision, cycle_id=update.cycle_id, phase=update.phase
                )
            elif update.action_result is not None:
                candidate.append_action_result(
                    update.action_result,
                    cycle_id=update.cycle_id,
                    canonical_message=update.canonical_action_result,
                    origin_refs=update.origin_refs,
                )
            elif update.visual_refs:
                images = await prepare_images(
                    update.visual_refs, self.loader, self.limit
                )
                candidate.append_visual(update.visual_refs, cycle_id=update.cycle_id)
                candidate.attach_images(update.visual_refs, images, limit=self.limit)
            elif update.note is not None:
                candidate.append_phase_note(
                    update.note,
                    cycle_id=update.cycle_id,
                    phase=update.phase,
                    admission_sequence=update.admission_sequence,
                )
        return candidate

    def install(self, prepared: TurnTraceHeap) -> None:
        self.state = prepared

    def render(self) -> tuple[Message, ...]:
        return self.state.render_messages()

    def seal(self) -> JsonObject:
        # Canonical execution facts travel through typed ContextTurnCompletion.
        # The serializable view only identifies the current inspection root.
        return {"ref": self.state.head_ref()}

    def navigation_refs(self) -> tuple[str, ...]:
        return (self.state.head_ref(),)

    def resolve_reference(self, ref: str) -> str:
        return self.state.resolve_reference(ref)

    def countable_tokens(self) -> int:
        return self.state.visible_token_count()

    def compaction_summary(self) -> str:
        count = len(self.state.nodes())
        return (
            f"{count} cold nodes, {self._folded_overlays} folded overlays"
            if count or self._folded_overlays
            else ""
        )

    def compress_to(self, target_tokens: int) -> SegmentReclaim:
        report = self.state.compact(
            required_tokens=max(0, self.countable_tokens() - target_tokens)
        )
        self._folded_overlays += report.folded_overlay_count
        return SegmentReclaim(report.reclaimed_tokens)

    def _entry_content(self, entry: TraceEntry) -> JsonObject:
        content = entry.to_semantic()
        if entry.input_id:
            projection = self._input_projection(entry.input_id)
            content.update(title=projection.title, narrative=projection.text)
        message = entry.message
        if isinstance(message, ToolResultMessage) and message.tool_name == "core.ask":
            fact = next(
                (
                    fact
                    for fact in self.state.actions()
                    if fact.cycle_id == entry.cycle_id
                    and fact.call.call_id == message.call_id
                ),
                None,
            )
            if fact is not None and fact.result is not None:
                content["result"] = fact.result.payload
        return content

    def _entry_unit(self, entry: TraceEntry) -> DisclosureUnit:
        return fact_unit(
            self._entry_content(entry),
            self.state.entry_ref(entry.entry_id),
            f"{entry.kind.value}: {entry.clue[:140]}",
            interaction=self._input_projection(entry.input_id)
            if entry.input_id
            else None,
        )

    async def search_entries(
        self, seed_refs: tuple[str, ...] = ()
    ) -> tuple[DisclosureSearchEntry, ...]:
        entries = (
            self.state.entries()
            if not seed_refs
            else tuple(
                {
                    entry.entry_id: entry
                    for ref in seed_refs
                    for entry in self.state.entries_for_ref(ref)
                }.values()
            )
        )
        if not seed_refs:
            canonical = {
                (action.cycle_id, action.call.call_id)
                for action in self.state.actions()
                if action.result is not None
            }
            entries = tuple(
                entry
                for entry in entries
                if not isinstance(entry.message, ToolResultMessage)
                or (entry.cycle_id, entry.message.call_id) not in canonical
            )
        return tuple(
            DisclosureSearchEntry(
                self.state.entry_ref(entry.entry_id),
                unit.title,
                unit.data,
                "trace",
                references=tuple(DisclosureReference(ref) for ref in entry.origin_refs),
            )
            for entry in entries
            if not _inspect_interaction(entry)
            for unit in (self._entry_unit(entry),)
        )

    async def inspect(
        self,
        ref: str,
        *,
        query: str | None = None,
        continuation: str | ModelRead | None = None,
    ) -> InspectPage:
        if isinstance(continuation, ModelRead) and (
            frozen := continuation.selection.navigation
        ):
            return frozen.render(
                codec=self._trace_continuations,
                continuation=continuation,
                max_chars=self._max_trace_inspect_chars,
                binding={"query": query},
            )
        entries = self.state.entries_for_ref(ref)
        if query is not None:
            matches = []
            for entry in entries:
                if _inspect_interaction(entry):
                    continue
                hint = query_hint(
                    self.state.entry_ref(entry.entry_id),
                    entry.kind.value,
                    self._entry_content(entry),
                    query,
                )
                if hint is not None:
                    matches.append(hint)
            page = DisclosurePage(ref, "context_query", children=tuple(matches))
        elif "#entry/" in ref:
            page = DisclosurePage(
                ref,
                "context_trace_entry",
                content=tuple(self._entry_unit(item) for item in entries),
                sources=tuple(
                    dict.fromkeys(
                        source for item in entries for source in item.origin_refs
                    )
                ),
            )
        else:
            children = []
            structure = self.state.inspect(ref)
            nodes = structure.get("nodes", [])
            assert isinstance(nodes, list)
            for node in nodes:
                assert isinstance(node, dict)
                children.append(
                    DisclosureHint(
                        str(node["ref"]), str(node["kind"]), str(node["clue"])
                    )
                )
            if ref == self.state.head_ref():
                entries = self.state.hot_entries()
            elif structure.get("kind") == "context_trace_branch":
                entries = ()
            children.extend(
                DisclosureHint(
                    self.state.entry_ref(item.entry_id),
                    self._entry_unit(item).title,
                    item.clue,
                )
                for item in entries
            )
            page = DisclosurePage(ref, "context_trace", children=tuple(children))
        try:
            result = page.render(
                codec=self._trace_continuations,
                max_chars=self._max_trace_inspect_chars,
                continuation=continuation,
                binding={"query": query},
            )
            if (
                isinstance(continuation, ModelRead)
                and result.next_continuation
                and page.children
            ):
                if (
                    sum(
                        len(h.ref) + len(h.title) + len(h.clue) + 64
                        for h in page.children
                    )
                    > 65536
                ):
                    raise ContinuationError(
                        ContinuationFailureReason.BUDGET_TOO_SMALL,
                        prompt_text.TRACE_SCOPE_TOO_LARGE,
                    )
                continuation.selection.navigation = page
            return result
        except ContinuationError as exc:
            raise inspect_continuation_error(exc, ref=ref) from exc

    async def close(self) -> None:
        pass


def _working_update(signal: Signal) -> WorkingPatch:
    return parse_working_patch_signal(signal)[1]


def core_registrations(
    *,
    identity: str,
    journal: str,
    inputs: InputsSegment,
    plan: PlanSegment,
    trace: TraceSegment,
    descriptors: Mapping[str, SegmentDescriptor],
) -> tuple[RegisteredSegment, ...]:
    return (
        ReadOnlySegmentRegistration(
            descriptors[IDENTITY.id], CoreSegmentProvider(FixedTextSegment(identity, True))
        ),
        ReadOnlySegmentRegistration(
            descriptors[JOURNAL.id], CoreSegmentProvider(FixedTextSegment(journal))
        ),
        SegmentRegistration(
            descriptors[INPUTS.id],
            CoreSegmentProvider(inputs),
            SIGNAL_INPUT_APPEND,
            InputAppend,
            parse_input_append_signal,
        ),
        SegmentRegistration(
            descriptors[PLAN.id],
            CoreSegmentProvider(plan),
            SIGNAL_WORKING_PATCH,
            WorkingPatch,
            _working_update,
        ),
        SegmentRegistration(
            descriptors[TRACE.id],
            CoreSegmentProvider(trace),
            SIGNAL_TRACE_APPEND,
            TraceAppend,
            parse_trace_append_signal,
        ),
    )


def _inspect_interaction(entry: TraceEntry) -> bool:
    message = entry.message
    if isinstance(message, ToolResultMessage):
        return message.tool_name == "core.context.inspect"
    return (
        isinstance(message, AssistantMessage)
        and bool(message.tool_calls)
        and all(call.name == "core.context.inspect" for call in message.tool_calls)
    )
