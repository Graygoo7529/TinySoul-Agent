"""Turn trace heap and pending user inputs."""

from __future__ import annotations

from tinysoul.llm.protocol.tokens import estimate_message_tokens

from dataclasses import dataclass, field, replace
from enum import StrEnum
from time import time
from uuid import uuid4

from tinysoul.infra.json import JsonObject, JsonValue, dumps_json, to_json_object
from tinysoul.kernel.action.call import ActionCall, ExecutionFact, ExecutionState
from tinysoul.kernel.action.result import ActionResult
from tinysoul.kernel.identity import TurnIdentity, TurnIdentityError
from tinysoul.kernel.interaction import (
    QuestionAnswer,
    QuestionContent,
    input_narrative,
    attached_text,
)
from tinysoul.llm.protocol.messages import (
    AssistantMessage,
    ImageOrderPart,
    ImagePart,
    JsonPart,
    Message,
    TextPart,
    ToolResultMessage,
    UserMessage,
)
from tinysoul.llm.protocol.tools import ToolKind
from tinysoul.prompts.kernel import context as prompt_text
from tinysoul.runtime import CyclePhase

from ..errors import (
    ContextContractError,
    ContextInspectFailureReason,
    ContextInspectRequestError,
    ContextInvariantError,
)


class TraceKind(StrEnum):
    """Kinds of canonical turn trace entries."""

    DECISION = "decision"
    ACTION_RESULT = "action_result"
    PHASE_NOTE = "phase_note"
    INPUT = "input"
    VISUAL = "visual"


def phase_note_text(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ContextContractError("Trace phase note requires non-empty text")
    return " ".join(value.split())


def parse_trace_reference(ref: str) -> str:
    """Parse the stable trace identity while keeping syntax owned by Context."""
    resource, marker, fragment = ref.partition("#")
    if not resource.startswith("turn:trace/"):
        raise ContextContractError("Reference is not a trace resource")
    turn_id = resource.removeprefix("turn:trace/")
    try:
        TurnIdentity.parse(turn_id)
    except TurnIdentityError as exc:
        raise ContextContractError("Invalid Trace Turn identity") from exc
    if marker:
        kind, separator, value = fragment.partition("/")
        if (
            kind not in {"entry", "action", "input", "node"}
            or not separator
            or not value.isascii()
            or not value.isdecimal()
            or str(int(value)) != value
            or (kind in {"entry", "node"} and int(value) == 0)
        ):
            raise ContextContractError("Trace reference fragment is invalid")
    return turn_id


class TraceFactKind(StrEnum):
    """Owner-observed order, never a claim about external causal time."""

    INPUT_INSTALLED = "input_installed"
    INPUT_VISIBLE = "input_visible"
    ACTION_REQUESTED = "action_requested"
    ACTION_STARTED = "action_started"
    ACTION_SETTLED = "action_settled"
    ACTION_CANCELLED = "action_cancelled"
    ACTION_NOT_EXECUTED = "action_not_executed"
    ACTION_UNKNOWN = "action_unknown"
    ENTRY = "entry"


@dataclass(frozen=True)
class TraceFact:
    sequence: int
    kind: TraceFactKind
    ref: str
    cycle_id: str = ""
    admission_sequence: int | None = None

    def __post_init__(self) -> None:
        if type(self.sequence) is not int or self.sequence <= 0:
            raise ContextInvariantError("Trace fact sequence must be positive")
        if not isinstance(self.kind, TraceFactKind) or not self.ref:
            raise ContextInvariantError("Trace fact requires a kind and reference")
        if self.admission_sequence is not None and (
            type(self.admission_sequence) is not int or self.admission_sequence <= 0
        ):
            raise ContextInvariantError("Admission sequence must be positive")


class TraceHeapNodeKind(StrEnum):
    """Kinds of immutable nodes in the compressed trace hierarchy."""

    LEAF = "leaf"
    BRANCH = "branch"


@dataclass(frozen=True)
class TraceEntry:
    """One canonical trace record plus an optional foldable visible overlay."""

    entry_id: str
    kind: TraceKind
    message: Message
    cycle_id: str = ""
    phase: CyclePhase | None = None
    visible_overlay: Message | None = None
    origin_refs: tuple[str, ...] = field(default_factory=tuple)
    admission_sequence: int | None = None
    input_id: str = ""

    def __post_init__(self) -> None:
        if not self.entry_id:
            raise ContextInvariantError("TraceEntry.entry_id must be non-empty")
        if not isinstance(self.kind, TraceKind):
            raise ContextInvariantError("TraceEntry.kind must be a TraceKind")
        if self.phase is not None and not isinstance(self.phase, CyclePhase):
            raise ContextInvariantError("TraceEntry.phase must be a CyclePhase")
        if any(not isinstance(ref, str) or not ref for ref in self.origin_refs):
            raise ContextInvariantError(
                "TraceEntry origin_refs must contain non-empty strings"
            )
        if len(set(self.origin_refs)) != len(self.origin_refs):
            raise ContextInvariantError("TraceEntry origin_refs must be unique")

    @property
    def visible_message(self) -> Message:
        return self.visible_overlay or self.message

    def to_semantic(self) -> JsonObject:
        return _semantic_trace_entry(self)

    @property
    def clue(self) -> str:
        return _entry_clue(self)


@dataclass(frozen=True)
class TraceHeapNode:
    """One immutable trace heap node."""

    node_id: str
    kind: TraceHeapNodeKind
    level: int
    entry_ids: tuple[str, ...] = field(default_factory=tuple)
    child_ids: tuple[str, ...] = field(default_factory=tuple)
    cycle_ids: tuple[str, ...] = field(default_factory=tuple)
    trace_kinds: tuple[str, ...] = field(default_factory=tuple)
    action_names: tuple[str, ...] = field(default_factory=tuple)
    token_count: int = 0
    clue: str = ""

    def __post_init__(self) -> None:
        if not self.node_id:
            raise ContextInvariantError("TraceHeapNode.node_id must be non-empty")
        if not isinstance(self.kind, TraceHeapNodeKind):
            raise ContextInvariantError(
                "TraceHeapNode.kind must be a TraceHeapNodeKind"
            )
        if self.level < 0:
            raise ContextInvariantError("TraceHeapNode.level cannot be negative")
        if self.token_count < 0:
            raise ContextInvariantError("TraceHeapNode.token_count cannot be negative")
        if self.kind is TraceHeapNodeKind.LEAF:
            if not self.entry_ids or self.child_ids:
                raise ContextInvariantError(
                    "A leaf TraceHeapNode requires entries and no children"
                )
        elif not self.child_ids or self.entry_ids:
            raise ContextInvariantError(
                "A branch TraceHeapNode requires children and no entries"
            )

    def to_header(self, *, turn_id: str) -> JsonObject:
        value: JsonObject = {
            "ref": _node_ref(turn_id, self.node_id),
            "kind": self.kind.value,
            "clue": self.clue,
        }
        if self.kind is TraceHeapNodeKind.LEAF:
            value["interaction_count"] = len(self.entry_ids)
        else:
            value["child_count"] = len(self.child_ids)
        if self.trace_kinds:
            value["interaction_kinds"] = list(self.trace_kinds)
        if self.action_names:
            value["actions"] = list(self.action_names)
        return to_json_object(value)


@dataclass(frozen=True)
class TraceCompactionReport:
    """Result of one lossless trace compaction pass."""

    changed: bool
    compacted_count: int
    folded_overlay_count: int
    reclaimed_tokens: int
    remaining_hot_count: int
    node_refs: tuple[str, ...] = field(default_factory=tuple)


@dataclass(frozen=True)
class TraceAction:
    """One call's canonical facts, keyed by Cycle and call sequence."""

    cycle_id: str
    call: ActionCall
    state: ExecutionState = ExecutionState.REQUESTED
    invoke_id: str | None = None
    result: ActionResult | None = None

    def __post_init__(self) -> None:
        if not self.cycle_id or not isinstance(self.call, ActionCall):
            raise ContextInvariantError("Trace Action requires Cycle and call identity")
        if not isinstance(self.state, ExecutionState):
            raise ContextInvariantError("Trace Action requires an execution state")
        if (self.state is ExecutionState.SETTLED) != (self.result is not None):
            raise ContextInvariantError("Only settled Trace Actions contain a result")
        if self.result is not None and not isinstance(self.result, ActionResult):
            raise ContextInvariantError("Trace Action requires a typed result")
        if self.result is not None and (
            self.result.call_id != self.call.call_id
            or self.result.action_name != self.call.action_name
            or self.result.sequence != self.call.sequence
            or self.result.invoke_id != self.invoke_id
        ):
            raise ContextInvariantError("Trace Action result identity does not match")


@dataclass(frozen=True)
class SealedTurnTrace:
    """Immutable canonical entries transferred once at Turn completion."""

    turn_id: str
    entries: tuple[TraceEntry, ...]
    actions: tuple[TraceAction, ...] = field(default=(), repr=False)
    timeline: tuple[TraceFact, ...] = ()

    def __post_init__(self) -> None:
        if not self.turn_id:
            raise ContextInvariantError("SealedTurnTrace.turn_id must be non-empty")
        if any(
            not isinstance(item, TraceFact) or item.sequence != index
            for index, item in enumerate(self.timeline, start=1)
        ):
            raise ContextInvariantError("Sealed Trace requires ordered fact references")
        if any(not isinstance(item, TraceAction) for item in self.actions):
            raise ContextInvariantError("Sealed Trace requires typed Action facts")
        identities = {(item.cycle_id, item.call.sequence) for item in self.actions}
        if len(identities) != len(self.actions):
            raise ContextInvariantError(
                "Sealed Trace contains duplicate Action identities"
            )
        if any(
            item.state in {ExecutionState.REQUESTED, ExecutionState.STARTED}
            for item in self.actions
        ):
            raise ContextInvariantError("Sealed Trace contains unsettled Actions")


class TurnTraceHeap:
    """Append-only canonical trace with a compact, recoverable visible hierarchy."""

    def __init__(
        self,
        *,
        turn_id: str,
        chunk_tokens: int = 12288,
        branch_factor: int = 4,
        min_hot_entries: int = 2,
    ) -> None:
        if not turn_id:
            raise ContextContractError("TurnTraceHeap.turn_id must be non-empty")
        if chunk_tokens <= 0:
            raise ContextContractError("TurnTraceHeap.chunk_tokens must be positive")
        if branch_factor < 2:
            raise ContextContractError("TurnTraceHeap.branch_factor must be at least 2")
        if min_hot_entries < 0:
            raise ContextContractError(
                "TurnTraceHeap.min_hot_entries cannot be negative"
            )
        self._turn_id = turn_id
        self._chunk_tokens = chunk_tokens
        self._branch_factor = branch_factor
        self._min_hot_entries = min_hot_entries
        self._entries: list[TraceEntry] = []
        self._hot_entry_ids: list[str] = []
        self._nodes: dict[str, TraceHeapNode] = {}
        self._root_ids: list[str] = []
        self._actions: dict[tuple[str, int], TraceAction] = {}
        self._timeline: list[TraceFact] = []
        self._protected_overlays: set[str] = set()

    def record_fact(
        self,
        kind: TraceFactKind,
        ref: str,
        *,
        cycle_id: str = "",
        admission_sequence: int | None = None,
    ) -> None:
        self._timeline.append(
            TraceFact(len(self._timeline) + 1, kind, ref, cycle_id, admission_sequence)
        )

    def timeline(self) -> tuple[TraceFact, ...]:
        return tuple(self._timeline)

    def actions(self) -> tuple[TraceAction, ...]:
        """Read canonical request order without settling or sealing any call."""
        return tuple(self._actions.values())

    def action_ref(self, cycle_id: str, sequence: int) -> str:
        occurrence = tuple(self._actions).index((cycle_id, sequence))
        return f"{self.head_ref()}#action/{occurrence}"

    def entry_ref(self, entry_id: str) -> str:
        return f"{self.head_ref()}#entry/{entry_id}"

    def input_ref(self, occurrence: int) -> str:
        return f"{self.head_ref()}#input/{occurrence}"

    def mark_consumed(self, messages: tuple[Message, ...]) -> None:
        """Release after a completed decision, including explicit text fallback.

        This unlocks reclamation, not proof of visual perception. A later task
        can still use the original image until capacity actually requires it.
        """
        for entry in self.hot_entries():
            if entry.visible_overlay is not None and entry.visible_overlay in messages:
                self._protected_overlays.discard(entry.entry_id)

    def attach_images(
        self,
        refs: tuple[str, ...],
        images: tuple[ImagePart | None, ...],
        *,
        limit: int | None,
    ) -> None:
        """Attach to the just-prepared entry, reclaiming only unlocked older visuals."""
        if not refs:
            return
        entry = self._entries[-1]
        if entry.kind is TraceKind.VISUAL:
            # Reopening the same unchanged selection refreshes the newest view,
            # not a second copy of its pixels in the same prompt.
            for index, old in enumerate(self._entries[:-1]):
                if (
                    old.kind is TraceKind.VISUAL
                    and old.origin_refs == refs
                    and old.visible_overlay
                    and old.entry_id not in self._protected_overlays
                    and tuple(
                        p for p in old.visible_overlay.parts if isinstance(p, ImagePart)
                    )
                    == images
                ):
                    self._entries[index] = replace(old, visible_overlay=None)
        pixels: list[ImagePart] = []
        positions: list[int] = []
        missing: list[int] = []
        sizes = [
            (
                i,
                sum(
                    len(p.data)
                    for p in old.visible_message.parts
                    if isinstance(p, ImagePart)
                ),
            )
            for i, old in enumerate(self._entries)
            if old.visible_overlay
        ]
        used = sum(size for _, size in sizes)
        available = iter(
            (i, size)
            for i, size in sizes
            if size and self._entries[i].entry_id not in self._protected_overlays
        )
        for index_in_message, (_, image) in enumerate(zip(refs, images, strict=True), 1):
            if image and limit is not None:
                while used + len(image.data) > limit:
                    removal = next(available, None)
                    if removal is None:
                        image = None
                        break
                    index, freed = removal
                    self._entries[index] = replace(
                        self._entries[index], visible_overlay=None
                    )
                    used -= freed
            if image:
                positions.append(index_in_message)
                pixels.append(image)
                used += len(image.data)
            else:
                missing.append(index_in_message)
        # Canonical text stands alone after folding. Only the request overlay
        # replaces the references-only notice with the actual visual selection.
        parts = [entry.message.parts[0]]
        if missing:
            parts.append(TextPart(prompt_text.omitted_images(tuple(missing))))
        if positions:
            order = tuple(positions)
            parts.append(ImageOrderPart(prompt_text.image_order(order), order))
        visible = UserMessage.from_parts(*parts, *pixels, label=entry.message.label)
        self._entries[-1] = replace(entry, visible_overlay=visible)
        self._protected_overlays.add(entry.entry_id)

    def release_images(self) -> None:
        for i, entry in enumerate(self._entries):
            if (
                entry.kind in (TraceKind.INPUT, TraceKind.VISUAL)
                and entry.visible_overlay
            ):
                self._entries[i] = replace(entry, visible_overlay=None)
                self._protected_overlays.discard(entry.entry_id)

    def append_visual(self, refs: tuple[str, ...], *, cycle_id: str) -> None:
        self._append(
            TraceKind.VISUAL,
            UserMessage.from_parts(
                TextPart(attached_text("", refs)),
                TextPart(prompt_text.REFERENCES_ONLY),
                label="trace_visual",
            ),
            cycle_id=cycle_id,
            phase=CyclePhase.PHASE3,
            origin_refs=refs,
        )

    def register_action_calls(
        self, calls: tuple[ActionCall, ...], *, cycle_id: str
    ) -> None:
        for call in calls:
            key = (cycle_id, call.sequence)
            previous = self._actions.get(key)
            if previous is not None:
                if previous.call != call:
                    raise ContextInvariantError("Trace Action call identity changed")
                continue
            self._actions[key] = TraceAction(cycle_id=cycle_id, call=call)
            self.record_fact(
                TraceFactKind.ACTION_REQUESTED, self.action_ref(*key), cycle_id=cycle_id
            )

    def record_action_result(self, result: ActionResult, *, cycle_id: str) -> None:
        key = (cycle_id, result.sequence)
        previous = self._actions.get(key)
        if previous is None:
            raise ContextInvariantError("Action result has no registered call")
        if previous.invoke_id is not None and previous.invoke_id != result.invoke_id:
            raise ContextInvariantError("Action result invocation identity changed")
        candidate = replace(
            previous,
            state=ExecutionState.SETTLED,
            invoke_id=result.invoke_id,
            result=result,
        )
        if previous == candidate:
            return
        if previous.state not in {ExecutionState.REQUESTED, ExecutionState.STARTED}:
            raise ContextInvariantError("Settled Action facts cannot change")
        self._actions[key] = candidate
        self.record_fact(
            TraceFactKind.ACTION_SETTLED, self.action_ref(*key), cycle_id=cycle_id
        )

    def record_execution(self, fact: ExecutionFact) -> None:
        """Accept execution facts independently of model-view preparation."""
        if fact.framework.turn_id != self._turn_id:
            raise ContextInvariantError("Execution fact belongs to another Turn")
        key = (fact.framework.cycle_id, fact.call.sequence)
        previous = self._actions.get(key)
        if previous is None or previous.call != fact.call:
            raise ContextInvariantError("Execution must reference its registered call")
        candidate = replace(
            previous,
            state=fact.state,
            invoke_id=fact.framework.invoke_id,
            result=fact.result,
        )
        if previous == candidate:
            return
        if previous.invoke_id and previous.invoke_id != candidate.invoke_id:
            raise ContextInvariantError("Action invocation identity changed")
        transitions = {
            ExecutionState.REQUESTED: {
                ExecutionState.REQUESTED,
                ExecutionState.STARTED,
                ExecutionState.NOT_EXECUTED,
            },
            ExecutionState.STARTED: {
                ExecutionState.SETTLED,
                ExecutionState.CANCELLED,
                ExecutionState.UNKNOWN,
            },
        }
        if fact.state not in transitions.get(previous.state, set()):
            raise ContextInvariantError("Settled execution facts cannot be changed")
        self._actions[key] = candidate
        if fact.state is not ExecutionState.REQUESTED:
            self.record_fact(
                TraceFactKind(f"action_{fact.state.value}"),
                self.action_ref(*key),
                cycle_id=key[0],
            )

    @property
    def turn_id(self) -> str:
        return self._turn_id

    def entries(self) -> tuple[TraceEntry, ...]:
        """Return every canonical entry, including entries moved into cold nodes."""

        return tuple(self._entries)

    def hot_entries(self) -> tuple[TraceEntry, ...]:
        by_id = {entry.entry_id: entry for entry in self._entries}
        return tuple(by_id[entry_id] for entry_id in self._hot_entry_ids)

    def nodes(self) -> tuple[TraceHeapNode, ...]:
        return tuple(self._nodes.values())

    def head_ref(self) -> str:
        return f"turn:trace/{self._turn_id}"

    def resolve_reference(self, ref: str) -> str:
        """Validate a trace ref against this heap before an owner read."""
        turn_id = parse_trace_reference(ref)
        if turn_id != self._turn_id:
            raise ContextInspectRequestError(
                ContextInspectFailureReason.INVALID_REF,
                prompt_text.TRACE_REF_DOES_NOT_BELONG_TO_THE_ACTIVE_TURN,
                constraint={"ref": ref},
            )
        if ref == self.head_ref():
            return ref
        prefix = f"{self.head_ref()}#entry/"
        if ref.startswith(prefix):
            entry_id = ref[len(prefix) :]
            if any(entry.entry_id == entry_id for entry in self._entries):
                return ref
            raise ContextInspectRequestError(
                ContextInspectFailureReason.UNKNOWN_REF,
                prompt_text.UNKNOWN_TRACE_ENTRY,
                constraint={"ref": ref},
            )
        if ref.startswith(f"{self.head_ref()}#action/"):
            value = ref.removeprefix(f"{self.head_ref()}#action/")
            if value.isascii() and value.isdigit() and int(value) < len(self._actions):
                return ref
            raise ContextInspectRequestError(
                ContextInspectFailureReason.UNKNOWN_REF,
                prompt_text.UNKNOWN_TRACE_ACTION,
                constraint={"ref": ref},
            )
        if ref.startswith(f"{self.head_ref()}#input/"):
            return ref
        self._node_for_ref(ref)
        return ref

    def append_decision(
        self,
        message: AssistantMessage,
        *,
        cycle_id: str = "",
        phase: CyclePhase | None = None,
    ) -> TraceEntry:
        return self._append(TraceKind.DECISION, message, cycle_id=cycle_id, phase=phase)

    def append_input(
        self, item: PendingInput, *, initial: bool = False, when: str = ""
    ) -> TraceEntry:
        text = input_narrative(item.text, initial=initial)
        if item.reply_to and item.answer is not None:
            question = next(
                (
                    fact.result
                    for fact in self._actions.values()
                    if fact.result is not None
                    and fact.result.result_id == item.reply_to
                    and fact.call.action_name == "core.ask"
                ),
                None,
            )
            if question is not None:
                text = QuestionContent.from_json(question.payload).reply_narrative(
                    item.answer
                )
        text = attached_text(text, item.attachments)
        if when:
            text = f"[{when}] {text}"
        return self._append(
            TraceKind.INPUT,
            UserMessage.from_parts(
                TextPart(text),
                *((TextPart(prompt_text.REFERENCES_ONLY),) if item.attachments else ()),
                label="trace_input",
            ),
            input_id=item.input_id,
        )

    def append_action_result(
        self,
        message: ToolResultMessage,
        *,
        cycle_id: str = "",
        canonical_message: ToolResultMessage | None = None,
        origin_refs: tuple[str, ...] = (),
    ) -> TraceEntry:
        return self._append(
            TraceKind.ACTION_RESULT,
            canonical_message or message,
            cycle_id=cycle_id,
            phase=CyclePhase.PHASE3,
            visible_overlay=message if canonical_message is not None else None,
            origin_refs=origin_refs,
        )

    def append_phase_note(
        self,
        note: str,
        *,
        cycle_id: str = "",
        phase: CyclePhase | None = None,
        admission_sequence: int | None = None,
    ) -> TraceEntry:
        message = UserMessage.from_text(phase_note_text(note), label="phase_note")
        return self._append(
            TraceKind.PHASE_NOTE,
            message,
            cycle_id=cycle_id,
            phase=phase,
            admission_sequence=admission_sequence,
        )

    def compact(self, *, required_tokens: int) -> TraceCompactionReport:
        if required_tokens < 0:
            raise ContextContractError("required_tokens cannot be negative")
        before_tokens = self.visible_token_count()
        folded = self._fold_overlays(required_tokens)
        reclaimed = before_tokens - self.visible_token_count()
        compacted: list[TraceEntry] = []
        available = max(0, len(self._hot_entry_ids) - self._min_hot_entries)
        if reclaimed < required_tokens and available:
            compacted = self._take_compaction_entries(
                required_tokens=max(0, required_tokens - reclaimed),
                limit=available,
            )
            self._append_leaf_nodes(compacted)
            self._coalesce_roots()
            reclaimed = before_tokens - self.visible_token_count()
        refs = tuple(_node_ref(self._turn_id, node_id) for node_id in self._root_ids)
        return TraceCompactionReport(
            changed=bool(folded or compacted),
            compacted_count=len(compacted),
            folded_overlay_count=folded,
            reclaimed_tokens=max(0, reclaimed),
            remaining_hot_count=len(self._hot_entry_ids),
            node_refs=refs,
        )

    def _fold_overlays(self, required_tokens: int) -> int:
        """Fold the oldest unlocked pages only until the visible stack meets its target."""
        folded = 0
        remaining = required_tokens
        for index, entry in enumerate(self._entries):
            if remaining <= 0:
                break
            if (
                entry.visible_overlay is None
                or entry.entry_id in self._protected_overlays
            ):
                continue
            saved = estimate_message_tokens(
                entry.visible_overlay
            ) - estimate_message_tokens(entry.message)
            if saved <= 0:
                continue
            self._entries[index] = replace(entry, visible_overlay=None)
            remaining -= saved
            folded += 1
        return folded

    def inspect(self, ref: str) -> JsonObject:
        if ref == self.head_ref():
            return self._head_payload()
        node = self._node_for_ref(ref)
        if node.kind is TraceHeapNodeKind.LEAF:
            return {"kind": "context_trace_leaf", "ref": ref}
        children = tuple(
            self._nodes[child_id].to_header(turn_id=self._turn_id)
            for child_id in node.child_ids
        )
        return to_json_object(
            {"kind": "context_trace_branch", "ref": ref, "nodes": children}
        )

    def leaf_entries(self, ref: str) -> tuple[TraceEntry, ...]:
        """Return the immutable entries of one inspected leaf."""

        node = self._node_for_ref(ref)
        if node.kind is not TraceHeapNodeKind.LEAF:
            raise ContextInspectRequestError(
                ContextInspectFailureReason.REF_NOT_LEAF,
                prompt_text.INSPECT_LEAF_REQUIRED,
                constraint={"ref": ref},
            )
        by_id = {entry.entry_id: entry for entry in self._entries}
        return tuple(by_id[entry_id] for entry_id in node.entry_ids)

    def entries_for_ref(self, ref: str) -> tuple[TraceEntry, ...]:
        if ref == self.head_ref():
            return self.entries()
        prefix = f"{self.head_ref()}#entry/"
        if ref.startswith(prefix):
            entries = tuple(
                item for item in self._entries if item.entry_id == ref[len(prefix) :]
            )
            if entries:
                return entries
            raise ContextInspectRequestError(
                ContextInspectFailureReason.UNKNOWN_REF,
                prompt_text.UNKNOWN_TRACE_ENTRY,
                constraint={"ref": ref},
            )
        node = self._node_for_ref(ref)
        if node.kind is TraceHeapNodeKind.LEAF:
            return self.leaf_entries(ref)
        pending = list(node.child_ids)
        ids: set[str] = set()
        while pending:
            child = self._nodes[pending.pop()]
            ids.update(child.entry_ids)
            pending.extend(child.child_ids)
        return tuple(entry for entry in self._entries if entry.entry_id in ids)

    def render_messages(self) -> tuple[Message, ...]:
        messages: list[Message] = []
        if self._root_ids:
            messages.append(
                UserMessage.from_text(
                    prompt_text.trace_directory(
                        self.head_ref(),
                        tuple(
                            (
                                _node_ref(self._turn_id, node_id),
                                self._nodes[node_id].clue,
                            )
                            for node_id in self._root_ids
                        ),
                    ),
                    label="trace_heap_head",
                )
            )
        messages.extend(entry.visible_message for entry in self.hot_entries())
        return tuple(messages)

    def visible_token_count(self) -> int:
        return sum(
            estimate_message_tokens(message) for message in self.render_messages()
        )

    def seal(self) -> SealedTurnTrace:
        for key, item in tuple(self._actions.items()):
            if item.state is ExecutionState.REQUESTED:
                self._actions[key] = replace(item, state=ExecutionState.NOT_EXECUTED)
                self.record_fact(
                    TraceFactKind.ACTION_NOT_EXECUTED,
                    self.action_ref(*key),
                    cycle_id=key[0],
                )
        return SealedTurnTrace(
            turn_id=self._turn_id,
            entries=tuple(
                replace(e, visible_overlay=None)
                if e.kind in (TraceKind.INPUT, TraceKind.VISUAL)
                else e
                for e in self.entries()
            ),
            actions=tuple(self._actions.values()),
            timeline=self.timeline(),
        )

    def _append(
        self,
        kind: TraceKind,
        message: Message,
        *,
        cycle_id: str = "",
        phase: CyclePhase | None = None,
        visible_overlay: Message | None = None,
        origin_refs: tuple[str, ...] = (),
        admission_sequence: int | None = None,
        input_id: str = "",
    ) -> TraceEntry:
        entry = TraceEntry(
            entry_id=str(len(self._entries) + 1),
            kind=kind,
            message=message,
            cycle_id=cycle_id,
            phase=phase,
            visible_overlay=visible_overlay,
            origin_refs=origin_refs,
            admission_sequence=admission_sequence,
            input_id=input_id,
        )
        self._entries.append(entry)
        self._hot_entry_ids.append(entry.entry_id)
        if visible_overlay is not None:
            self._protected_overlays.add(entry.entry_id)
        return entry

    def _take_compaction_entries(
        self,
        *,
        required_tokens: int,
        limit: int,
    ) -> list[TraceEntry]:
        by_id = {entry.entry_id: entry for entry in self._entries}
        selected_ids: list[str] = []
        selected_tokens = 0
        target_tokens = max(required_tokens, self._chunk_tokens)
        index = 0
        while index < len(self._hot_entry_ids):
            cycle_id = by_id[self._hot_entry_ids[index]].cycle_id
            group: list[str] = []
            group_end = index
            while group_end < len(self._hot_entry_ids):
                entry_id = self._hot_entry_ids[group_end]
                entry = by_id[entry_id]
                if group and entry.cycle_id != cycle_id:
                    break
                group.append(entry_id)
                group_end += 1
                if not cycle_id:
                    break
            if group_end > limit or any(
                item in self._protected_overlays for item in group
            ):
                break
            index = group_end
            selected_ids.extend(group)
            selected_tokens += sum(
                estimate_message_tokens(by_id[item].message) for item in group
            )
            if selected_tokens >= target_tokens:
                break
        selected = [by_id[entry_id] for entry_id in selected_ids]
        # A tiny overlay can cost less than its canonical message. It was worth
        # keeping while hot, but a cold node only needs the canonical entry.
        discard = {
            entry.entry_id for entry in selected if entry.visible_overlay is not None
        }
        if discard:
            self._entries = [
                replace(entry, visible_overlay=None)
                if entry.entry_id in discard
                else entry
                for entry in self._entries
            ]
        self._hot_entry_ids = self._hot_entry_ids[len(selected_ids) :]
        return selected

    def _append_leaf_nodes(self, entries: list[TraceEntry]) -> None:
        current: list[TraceEntry] = []
        current_tokens = 0
        for entry in entries:
            size = estimate_message_tokens(entry.message)
            if current and current_tokens + size > self._chunk_tokens:
                self._append_leaf(current)
                current = []
                current_tokens = 0
            current.append(entry)
            current_tokens += size
        if current:
            self._append_leaf(current)

    def _append_leaf(self, entries: list[TraceEntry]) -> None:
        node = TraceHeapNode(
            node_id=str(len(self._nodes) + 1),
            kind=TraceHeapNodeKind.LEAF,
            level=0,
            entry_ids=tuple(entry.entry_id for entry in entries),
            cycle_ids=tuple(
                dict.fromkeys(entry.cycle_id for entry in entries if entry.cycle_id)
            ),
            trace_kinds=tuple(sorted({entry.kind.value for entry in entries})),
            action_names=tuple(sorted(_action_names(entries))),
            token_count=sum(
                estimate_message_tokens(entry.message) for entry in entries
            ),
            clue="; ".join(_entry_clue(entry) for entry in entries)[:360],
        )
        self._nodes[node.node_id] = node
        self._root_ids.append(node.node_id)

    def _coalesce_roots(self) -> None:
        while len(self._root_ids) >= self._branch_factor:
            child_ids = tuple(self._root_ids[: self._branch_factor])
            children = [self._nodes[child_id] for child_id in child_ids]
            node = TraceHeapNode(
                node_id=str(len(self._nodes) + 1),
                kind=TraceHeapNodeKind.BRANCH,
                level=max(child.level for child in children) + 1,
                child_ids=child_ids,
                cycle_ids=tuple(
                    dict.fromkeys(
                        cycle_id for child in children for cycle_id in child.cycle_ids
                    )
                ),
                trace_kinds=tuple(
                    sorted({kind for child in children for kind in child.trace_kinds})
                ),
                action_names=tuple(
                    sorted({name for child in children for name in child.action_names})
                ),
                token_count=sum(child.token_count for child in children),
                clue="; ".join(child.clue for child in children)[:360],
            )
            self._nodes[node.node_id] = node
            self._root_ids = [node.node_id, *self._root_ids[self._branch_factor :]]

    def _head_payload(self) -> JsonObject:
        return to_json_object(
            {
                "kind": "context_trace_head",
                "ref": self.head_ref(),
                "nodes": [
                    self._nodes[node_id].to_header(turn_id=self._turn_id)
                    for node_id in self._root_ids
                ],
            }
        )

    def _node_for_ref(self, ref: str) -> TraceHeapNode:
        prefix = f"{self.head_ref()}#node/"
        if not ref.startswith(prefix):
            raise ContextInspectRequestError(
                ContextInspectFailureReason.INVALID_REF,
                prompt_text.TRACE_REF_DOES_NOT_BELONG_TO_THE_ACTIVE_TURN,
                constraint={"ref": ref},
            )
        node_id = ref[len(prefix) :]
        node = self._nodes.get(node_id)
        if node is None:
            raise ContextInspectRequestError(
                ContextInspectFailureReason.UNKNOWN_REF,
                prompt_text.UNKNOWN_CONTEXT_TRACE_REF,
                constraint={"ref": ref},
            )
        return node


class PendingInputs:
    """The full list of user inputs for the current turn."""

    def __init__(self) -> None:
        self._inputs: list[PendingInput] = []

    def add(
        self,
        text: str,
        *,
        merged: bool = False,
        input_id: str = "",
        reply_to: str = "",
        received_at: float | None = None,
        answer: QuestionAnswer | None = None,
        attachments: tuple[str, ...] = (),
        images: tuple[ImagePart | None, ...] = (),
    ) -> PendingInput:
        if not text and not attachments:
            raise ContextContractError("Pending input text must be non-empty")
        item = PendingInput(
            input_id=input_id or f"input_{uuid4().hex}",
            text=text,
            received_at=time() if received_at is None else received_at,
            merged=merged,
            reply_to=reply_to,
            answer=answer,
            attachments=attachments,
            images=images,
        )
        self._inputs.append(item)
        return item

    def unmerged(self) -> tuple[PendingInput, ...]:
        return tuple(item for item in self._inputs if not item.merged)

    def mark_merged(self, input_ids: tuple[str, ...]) -> None:
        ids = set(input_ids)
        unknown = ids - {item.input_id for item in self._inputs}
        if unknown:
            raise ContextContractError(
                f"Unknown pending input id: {sorted(unknown)[0]}"
            )
        self._inputs = [
            replace(item, merged=True, images=()) if item.input_id in ids else item
            for item in self._inputs
        ]

    def all(self) -> tuple[PendingInput, ...]:
        return tuple(self._inputs)

    def render_messages(self) -> tuple[Message, ...]:
        return tuple(
            UserMessage.from_text(
                attached_text(item.text, item.attachments), label="user_input"
            )
            for item in self._inputs
            if item.merged
        )


@dataclass(frozen=True)
class PendingInput:
    """One user input received for the current turn."""

    input_id: str
    text: str
    received_at: float
    merged: bool = False
    reply_to: str = ""
    answer: QuestionAnswer | None = None
    attachments: tuple[str, ...] = ()
    images: tuple[ImagePart | None, ...] = field(default=(), repr=False)

    def __post_init__(self) -> None:
        if not self.input_id:
            raise ContextInvariantError("PendingInput.input_id must be non-empty")
        if not self.text and not self.attachments:
            raise ContextInvariantError("PendingInput.text must be non-empty")
        if self.answer is not None and not isinstance(self.answer, QuestionAnswer):
            raise ContextInvariantError("PendingInput.answer must be typed")


def _entry_clue(entry: TraceEntry) -> str:
    semantic = _semantic_trace_entry(entry)
    pieces = [
        value if isinstance(value, str) else dumps_json(value)
        for key, value in semantic.items()
        if key in {"content", "result", "failure", "actions", "controls"}
    ]
    if isinstance(entry.message, ToolResultMessage):
        pieces.insert(0, entry.message.tool_name)
    elif isinstance(entry.message, AssistantMessage):
        pieces.extend(call.name for call in entry.message.tool_calls)
    return " ".join(" ".join(pieces).split())[:240] or entry.kind.value


def _semantic_trace_entry(entry: TraceEntry) -> JsonObject:
    message = entry.message
    content = _semantic_parts(message)
    if isinstance(message, AssistantMessage):
        value: JsonObject = {"kind": "decision"}
        if content:
            value["content"] = content[0] if len(content) == 1 else content
        actions: list[JsonValue] = [
            to_json_object({"action": call.name, "request": call.arguments})
            for call in message.tool_calls
            if call.kind is ToolKind.ACTION
        ]
        controls: list[JsonValue] = [
            to_json_object({"control": call.name, "request": call.arguments})
            for call in message.tool_calls
            if call.kind is ToolKind.CONTROL
        ]
        if actions:
            value["actions"] = actions
        if controls:
            value["controls"] = controls
        return to_json_object(value)
    if isinstance(message, ToolResultMessage):
        value = {
            "kind": "action_result",
            "action": message.tool_name,
            "outcome": message.status.value,
        }
        envelope = (
            content[0] if len(content) == 1 and isinstance(content[0], dict) else None
        )
        if envelope is not None:
            status = envelope.get("status")
            if isinstance(status, str) and status:
                value["outcome"] = status
            payload = envelope.get("payload")
            if isinstance(payload, dict) and payload:
                value["result"] = payload
            failure = envelope.get("failure")
            if isinstance(failure, dict) and failure:
                value["failure"] = {
                    key: failure[key]
                    for key in ("reason", "disposition", "feedback", "constraint")
                    if key in failure
                }
        elif content:
            value["result"] = content[0] if len(content) == 1 else content
        if entry.origin_refs:
            value["references"] = list(entry.origin_refs)
        return to_json_object(value)
    value = {"kind": entry.kind.value}
    if content:
        value["content"] = content[0] if len(content) == 1 else content
    return to_json_object(value)


def _semantic_parts(message: Message) -> list[JsonValue]:
    values: list[JsonValue] = []
    for part in message.parts:
        if isinstance(part, TextPart):
            values.append(part.text)
        elif isinstance(part, JsonPart):
            values.append(part.value)
    return values


def _node_ref(turn_id: str, node_id: str) -> str:
    return f"turn:trace/{turn_id}#node/{node_id}"


def _action_names(entries: list[TraceEntry]) -> set[str]:
    names: set[str] = set()
    for entry in entries:
        message = entry.message
        if isinstance(message, AssistantMessage):
            names.update(call.name for call in message.tool_calls)
        elif isinstance(message, ToolResultMessage):
            names.add(message.tool_name)
    return names
