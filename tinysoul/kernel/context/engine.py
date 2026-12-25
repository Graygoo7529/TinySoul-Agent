"""Context module assembly facade."""

from __future__ import annotations

from tinysoul.kernel.retrieval.bookmarks import ModelRead, ReadBookmarks

from .budget import SegmentBudgetSpec
from .config import DEFAULT_TRACE_BUDGET, PLAN_BUDGET_CONFIG

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import date, datetime, timezone
from typing import Literal
from uuid import uuid4

from tinysoul.infra.concurrency import CleanupDiagnostic
from tinysoul.infra.clock import CalendarClock, local_minute
from tinysoul.infra.continuation import (
    MIN_CONTINUATION_PAGE_CHARS,
    ContinuationError,
    OpaqueContinuationCodec,
)
from tinysoul.infra.json import JsonObject, to_json_object
from tinysoul.infra.paging import PageOptions
from tinysoul.infra.references import ReferenceResolver
from tinysoul.kernel.action.call import ActionCall, ExecutionFact, ExecutionState
from tinysoul.kernel.action.result import ActionResult
from tinysoul.kernel.identity import TurnIdentity, TurnIdentityError
from tinysoul.kernel.interaction import (
    InteractionNarrative,
    attached_text,
    QuestionAnswer,
    QuestionContent,
    input_projection,
)
from tinysoul.kernel.retrieval.contracts import RefsSource, RetrievalRequest
from tinysoul.kernel.retrieval.disclosure import DisclosurePage, InspectPage
from tinysoul.kernel.retrieval.operations import SearchCorpus
from tinysoul.llm.protocol.cache import PromptCache, PromptCacheBreakpoint
from tinysoul.llm.protocol.messages import MessageStack, Message
from tinysoul.llm.protocol.projection import message_projection
from tinysoul.llm.protocol.tools import ToolCallRecord, ToolScope
from tinysoul.prompts.kernel import context as prompt_text
from tinysoul.runtime import (
    NullObservationEmitter,
    ObservationEmitter,
    ObservationEvent,
    ObservationLevel,
    RunLevel,
    RunScope,
    Signal,
    SignalBus,
    emit_observation,
    observation_enabled,
)

from .background import (
    BackgroundPatch,
    background_projection,
    check_background_patches,
)
from .builtin.core import (
    ImageLoader,
    prepare_images,
    InputsSegment,
    PlanSegment,
    TraceSegment,
    core_descriptors,
    core_registrations,
)
from .builtin.trace import (
    PendingInputs,
    SealedTurnTrace,
    TraceAction,
    TraceCompactionReport,
    TraceFact,
    TraceFactKind,
    TraceKind,
    TurnTraceHeap,
)
from .builtin.working import WorkingContext, WorkingPatch
from .compress import ContextCompressor, ContextPressureReport
from .config import ContextSettings
from .control.tools import (
    CONTROL_SIGNAL_SOURCE,
    ContextControlScopeBuilder,
    ControlCallNormalizer,
    ControlNormalization,
    ControlResult,
    ControlResultStage,
    applied_control_payload,
)
from .disclosure import DisclosureReference, DisclosureSearchEntry, query_hint
from .errors import (
    ContextContractError,
    ContextInspectFailureReason,
    ContextInspectRequestError,
    ContextInvariantError,
    inspect_continuation_error,
)
from .projection.composer import (
    ContextBudget,
    MessageStackComposer,
    estimate_chars,
    estimate_image_bytes,
)
from .prompts import PromptBlock, TaskPrompt
from .providers import SegmentSelectionView
from .search import disclosure_corpus
from .segments import RegisteredSegment, SegmentRegistry, TurnInfo, TurnSegments
from .signals import (
    SIGNAL_BACKGROUND_PATCH,
    SIGNAL_INPUT_APPEND,
    SIGNAL_NAMESPACE,
    SIGNAL_TRACE_APPEND,
    SIGNAL_WORKING_PATCH,
    build_trace_phase_note_signal,
    parse_background_patch_signal,
    parse_input_append_signal,
    parse_working_patch_signal,
)


@dataclass(frozen=True)
class ContextTurnInput:
    """One immutable user input transferred at Turn completion."""

    text: str
    received_at: float
    input_id: str = field(default_factory=lambda: f"input_{uuid4().hex}")
    reply_to: str = ""
    answer: QuestionAnswer | None = None
    attachments: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.text, str) or not (self.text or self.attachments):
            raise ContextContractError("ContextTurnInput.text must be non-empty")
        if (
            isinstance(self.received_at, bool)
            or not isinstance(self.received_at, (int, float))
            or self.received_at < 0
        ):
            raise ContextContractError(
                "ContextTurnInput.received_at must be non-negative"
            )


@dataclass(frozen=True)
class ContextTurnFacts:
    """Read-only input/Action facts while a Turn is still executing."""

    turn_id: str
    inputs: tuple[ContextTurnInput, ...]
    actions: tuple[TraceAction, ...]
    timeline: tuple[TraceFact, ...] = ()

    def __post_init__(self) -> None:
        if not self.turn_id or not self.inputs:
            raise ContextContractError("Current facts require a Turn and its input")
        if any(not isinstance(item, ContextTurnInput) for item in self.inputs):
            raise ContextContractError("Current facts require typed inputs")
        if any(not isinstance(item, TraceAction) for item in self.actions):
            raise ContextContractError("Current facts require typed Actions")


@dataclass(frozen=True)
class ContextTurnCompletion:
    """Typed current-Turn facts transferred once through the completion pipeline."""

    turn_id: str
    inputs: tuple[ContextTurnInput, ...]
    working: JsonObject
    background_refs: tuple[str, ...]
    trace: SealedTurnTrace
    segments: JsonObject = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not self.turn_id:
            raise ContextContractError(
                "ContextTurnCompletion.turn_id must be non-empty"
            )
        inputs = tuple(self.inputs)
        if not inputs or any(not isinstance(item, ContextTurnInput) for item in inputs):
            raise ContextContractError(
                "ContextTurnCompletion.inputs must contain typed inputs"
            )
        object.__setattr__(self, "inputs", inputs)
        object.__setattr__(self, "working", to_json_object(self.working))
        object.__setattr__(self, "segments", to_json_object(self.segments))
        refs = tuple(self.background_refs)
        if any(not isinstance(ref, str) or not ref for ref in refs):
            raise ContextContractError(
                "ContextTurnCompletion.background_refs must contain non-empty strings"
            )
        if len(set(refs)) != len(refs):
            raise ContextContractError(
                "ContextTurnCompletion.background_refs must be unique"
            )
        object.__setattr__(self, "background_refs", refs)
        if not isinstance(self.trace, SealedTurnTrace):
            raise ContextContractError(
                "ContextTurnCompletion.trace must be a SealedTurnTrace"
            )
        if self.trace.turn_id != self.turn_id:
            raise ContextContractError(
                "ContextTurnCompletion trace must belong to the same Turn"
            )
        root = f"turn:trace/{self.turn_id}"
        refs = {
            *(f"{root}#input/{index}" for index in range(len(inputs))),
            *(f"{root}#entry/{item.entry_id}" for item in self.trace.entries),
            *(f"{root}#action/{index}" for index in range(len(self.trace.actions))),
        }
        if any(item.ref not in refs for item in self.trace.timeline):
            raise ContextInvariantError("Turn timeline references an unknown fact")


@dataclass(frozen=True)
class ContextSignalBatch:
    """A replayable group of context signals owned by one active Turn."""

    turn_id: str
    signals: tuple[Signal, ...] = field(default_factory=tuple)

    def __post_init__(self) -> None:
        if not self.turn_id:
            raise ContextContractError("ContextSignalBatch.turn_id must be non-empty")
        signals = tuple(self.signals)
        if any(not isinstance(signal, Signal) for signal in signals):
            raise ContextContractError(
                "ContextSignalBatch.signals must contain Signal values"
            )
        object.__setattr__(self, "signals", signals)


@dataclass(frozen=True)
class RetainedContextSnapshot:
    """Single-slot in-memory projection of the latest finalized Turn Context."""

    turn_id: str
    day: date | None
    captured_at: str
    overview: JsonObject
    segments: Mapping[str, tuple[JsonObject, ...]]
    background: tuple[JsonObject, ...] | None

    def __post_init__(self) -> None:
        if not self.turn_id or not self.captured_at:
            raise ContextContractError(
                "RetainedContextSnapshot requires turn_id and captured_at"
            )


class ContextEngine:
    """Assembled context module entry point for loop integration."""

    def __init__(
        self,
        *,
        config_window_limit: int | None,
        model_window_limit: int | None,
        reserve: int,
        trace_budget: SegmentBudgetSpec,
        plan_budget: SegmentBudgetSpec,
        composer: MessageStackComposer,
        system_text: str,
        compressor: ContextCompressor,
        journal: str,
        registrations: tuple[RegisteredSegment, ...],
        max_trace_inspect_chars: int,
        compression_trigger_ratio: float,
        compression_target_ratio: float,
        observations: ObservationEmitter | None = None,
        clock: CalendarClock | None = None,
    ) -> None:
        self._clock = clock
        self._image_loader: ImageLoader | None = None
        self._config_window_limit = config_window_limit
        self._model_window_limit = model_window_limit
        self._window = min(
            (n for n in (config_window_limit, model_window_limit) if n is not None),
            default=131072,
        )
        self._reserve = reserve
        self._core_descriptors = core_descriptors(
            trace_budget=trace_budget, plan_budget=plan_budget
        )
        self._composer = composer
        self._system_text = system_text
        self._segment_registry = SegmentRegistry()
        self._turn_registry = SegmentRegistry()
        self._segments: TurnSegments | None = None
        self._compressor = compressor
        self._journal = journal
        self._max_trace_inspect_chars = max_trace_inspect_chars
        self._compression_trigger_ratio = compression_trigger_ratio
        self._compression_target_ratio = compression_target_ratio
        self._observations = observations or NullObservationEmitter()
        self._scope_builder = ContextControlScopeBuilder()
        self._normalizer = ControlCallNormalizer()
        self._plan_segment = PlanSegment()
        self._trace_segment = TraceSegment(
            compressor.new_trace("detached"),
            max_inspect_chars=max_trace_inspect_chars,
            input_projection=self._input_projection,
        )
        self._inputs_segment = InputsSegment()
        self._turn_id = ""
        self.bookmarks = ReadBookmarks()
        self._retained: RetainedContextSnapshot | None = None
        for registration in registrations:
            self.register_segment(registration)

    @property
    def _trace(self) -> TurnTraceHeap:
        return self._trace_segment.state

    @property
    def _inputs(self) -> PendingInputs:
        return self._inputs_segment.state

    @property
    def _working(self) -> WorkingContext:
        return self._plan_segment.state

    @property
    def turn_active(self) -> bool:
        return bool(self._turn_id)

    @property
    def compression_trigger_ratio(self) -> float:
        return self._compression_trigger_ratio

    @property
    def compression_target_ratio(self) -> float:
        return self._compression_target_ratio

    def background_refs(self) -> tuple[str, ...]:
        """Return currently loaded background refs without exposing mutable state."""

        return (
            tuple(
                ref
                for refs in self._segments.installed_background_refs().values()
                for ref in refs
            )
            if self._segments
            else ()
        )

    def working_snapshot(self) -> JsonObject:
        """Return a JSON-safe copy of the working context."""

        self._require_turn()
        return to_json_object(self._working.to_json())

    def register_segment(self, registration: RegisteredSegment) -> None:
        self.register_segments((registration,))

    def register_segments(self, registrations: tuple[RegisteredSegment, ...]) -> None:
        """Validate a complete contribution batch before changing the registry."""
        self._segment_registry = self._candidate_segments(registrations)

    def validate_segments(self, registrations: tuple[RegisteredSegment, ...]) -> None:
        """Check contribution routes without installing providers or opening a Turn."""
        self._candidate_segments(registrations)

    def _candidate_segments(
        self, registrations: tuple[RegisteredSegment, ...]
    ) -> SegmentRegistry:
        if self._turn_id or self._segments is not None:
            raise ContextContractError(
                "Segments must be registered before Turn execution"
            )
        candidate = self._segment_registry
        for registration in registrations:
            segment_id = registration.descriptor.id
            if segment_id in self._core_descriptors or segment_id == "task_prompt":
                raise ContextContractError(
                    "Segment id conflicts with a core projection"
                )
            for prefix in registration.descriptor.ref_prefixes:
                if any(
                    prefix.startswith(reserved) or reserved.startswith(prefix)
                    for descriptor in self._core_descriptors.values()
                    for reserved in descriptor.ref_prefixes
                ):
                    raise ContextContractError(
                        "Segment reference route conflicts with a core segment"
                    )
            if registration.signal_name in {
                SIGNAL_WORKING_PATCH,
                SIGNAL_BACKGROUND_PATCH,
                SIGNAL_TRACE_APPEND,
                SIGNAL_INPUT_APPEND,
            }:
                raise ContextContractError(
                    "Segment update route conflicts with a core update"
                )
            candidate = candidate.register(registration)
        return candidate

    def segment_snapshot(self, segment_id: str) -> JsonObject:
        self._require_turn()
        value = (
            self._segments.seal().get(segment_id)
            if self._segments is not None
            else None
        )
        if not isinstance(value, dict):
            raise ContextContractError("No active segment has this identity")
        return to_json_object(value)

    async def close_segments(self) -> tuple[CleanupDiagnostic, ...]:
        self.bookmarks.clear()
        segments = self._segments
        if segments is None:
            return ()
        try:
            return await segments.close()
        finally:
            self._segments = None

    def trace_kinds(self) -> tuple[TraceKind, ...]:
        """Return trace entry kinds for observation and tests."""

        self._require_turn()
        return tuple(entry.kind for entry in self._trace.entries())

    def _input_ref(self, input_id: str) -> str:
        occurrence = tuple(item.input_id for item in self._inputs.all()).index(input_id)
        return self._trace.input_ref(occurrence)

    def bind_image_loader(self, loader: ImageLoader) -> None:
        if self._turn_id or self._image_loader:
            raise ContextContractError("Visual input owner already bound")
        self._image_loader = loader

    def _input_time(self, timestamp: float) -> str:
        return local_minute(
            timestamp,
            self._clock.now().tzinfo if self._clock else None,
            self._turn_id.partition("/")[0],
        )

    def begin_turn(
        self,
        user_input: str,
        *,
        turn_id: str,
        received_at: float | None = None,
        attachments: tuple[str, ...] = (),
    ) -> str:
        if self._turn_id or self._segments is not None:
            raise ContextContractError(
                "Previous Turn must be ended and its segments closed"
            )
        if not user_input and not attachments:
            raise ContextContractError("begin_turn requires non-empty user input")
        try:
            TurnIdentity.parse(turn_id)
        except TurnIdentityError as exc:
            raise ContextContractError("Invalid Turn identity") from exc
        self._turn_id = turn_id
        self._plan_segment = PlanSegment()
        self._trace_segment = TraceSegment(
            self._compressor.new_trace(self._turn_id),
            loader=self._image_loader,
            limit=self._composer.budget.max_image_bytes,
            max_inspect_chars=self._max_trace_inspect_chars,
            input_projection=self._input_projection,
        )
        self._inputs_segment = InputsSegment(
            user_input,
            attachments=attachments,
            received_at=received_at,
            loader=self._image_loader,
            limit=self._composer.budget.max_image_bytes,
        )
        initial = self._inputs.all()[0]
        self._trace.record_fact(
            TraceFactKind.INPUT_INSTALLED, self._input_ref(initial.input_id)
        )
        self._trace.record_fact(
            TraceFactKind.INPUT_VISIBLE, self._input_ref(initial.input_id)
        )
        self._trace.append_input(
            initial, initial=True, when=self._input_time(initial.received_at)
        )
        self._turn_registry = SegmentRegistry(
            (
                *core_registrations(
                    identity=self._system_text,
                    journal=self._journal,
                    inputs=self._inputs_segment,
                    plan=self._plan_segment,
                    trace=self._trace_segment,
                    descriptors=self._core_descriptors,
                ),
                *self._segment_registry.registrations,
            )
        )
        return self._turn_id

    async def open_segments(self, active_day: date) -> None:
        """Open every owner view before the first model task."""
        self._require_turn()
        if not isinstance(active_day, date):
            raise ContextContractError("Segment preparation requires a date")
        if self._segments is not None:
            return
        self._search_day = active_day
        views = self._turn_registry.for_turn(TurnInfo(self._turn_id, active_day))
        await views.open()
        try:
            views.selection_view()  # Reject overlapping dynamic catalogs before publishing views.
            refs = self._inputs.all()[0].attachments
            limit = self._composer.budget.max_image_bytes
            self._trace.attach_images(
                refs, await prepare_images(refs, self._image_loader, limit), limit=limit
            )
        except Exception:
            await views.close()
            raise
        self._segments = views
        self._emit_background_observation(
            name="context.background.snapshot",
            message="Turn background views opened.",
        )

    def _selection_view(self) -> SegmentSelectionView:
        return (
            self._segments.selection_view()
            if self._segments is not None
            else SegmentSelectionView()
        )

    def prompt_cache(self, messages: MessageStack) -> PromptCache:
        """Describe this Turn's routing key and the composition's prefix candidates."""
        self._require_turn()
        boundaries: list[PromptCacheBreakpoint] = []
        for slot in ("background", "trace", "working"):
            indices = [
                index
                for origin in messages.provenance
                if origin.slot == slot
                for index in origin.message_indices
            ]
            if indices:
                boundaries.append(PromptCacheBreakpoint(slot, max(indices)))
        return PromptCache(key=self._turn_id, breakpoints=tuple(boundaries))

    def images_fit(self, messages: tuple[Message, ...]) -> bool:
        limit = self._composer.budget.max_image_bytes
        return limit is None or estimate_image_bytes(messages) <= limit

    def compose(self, task_prompt: TaskPrompt) -> MessageStack:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError(
                "Context segments must be opened before composition"
            )
        if self._clock is not None:
            now = self._clock.now()
            block = PromptBlock.from_text(
                "task_prompt:context:time",
                prompt_text.current_time(
                    now.isoformat(" ", timespec="minutes"),
                    now.weekday(),
                    str(now.tzinfo),
                    str(self._search_day) if now.date() != self._search_day else "",
                ),
            )
            task_prompt = replace(
                task_prompt, input_blocks=(*task_prompt.input_blocks, block)
            )
        return replace(
            self._composer.compose(
                segments=self._segments.render(), task_prompt=task_prompt
            ),
            resolved_references=self._segments.resolved_references(),
        )

    def control_scope(self) -> ToolScope:
        self._require_turn()
        view = self._selection_view()
        return self._scope_builder.build(
            loadable_refs=tuple(
                ref for ref in view.available if ref not in view.loaded
            ),
            loaded_refs=tuple(ref for ref in view.loaded if ref not in view.protected),
        )

    def mark_model_consumed(self, messages: MessageStack) -> None:
        self._require_turn()
        self._trace.mark_consumed(messages.messages)
        if self._segments:
            self._segments.mark_consumed(messages.messages)

    def normalize_controls(
        self,
        tool_calls: tuple[ToolCallRecord, ...],
        *,
        scope: RunScope,
    ) -> ControlNormalization:
        self._require_turn()
        return self._normalizer.normalize(tool_calls, scope=scope)

    def take_signal_batch(self, bus: SignalBus) -> ContextSignalBatch:
        """Remove the current context namespace from the bus as a replayable batch."""

        self._require_turn()
        return ContextSignalBatch(
            turn_id=self._turn_id,
            signals=bus.consume_namespace(SIGNAL_NAMESPACE),
        )

    async def consume_signals(self, bus: SignalBus) -> tuple[ControlResult, ...]:
        """Capture one batch, await its reads, then install its prepared state."""

        return await self.consume_signal_batch(self.take_signal_batch(bus))

    async def consume_signal_batch(
        self,
        batch: ContextSignalBatch,
    ) -> tuple[ControlResult, ...]:
        """Prepare and atomically commit a replayable context signal batch.

        Model control failures become local results; invalid owner updates stop at
        the contract boundary. Valid working/background patches are
        checked against a projected batch state. Lazy background content is fully
        loaded before the first state mutation, so a Runtime Trap can retry this
        exact batch without observing a partial commit.
        """

        self._require_turn()
        if batch.turn_id != self._turn_id:
            raise ContextContractError(
                "Context signal batch belongs to a different active Turn"
            )
        background_before = self.background_refs()
        results: list[ControlResult] = []
        working_candidates: list[tuple[int, Signal, str, WorkingPatch]] = []
        segment_signals: list[tuple[int, Signal]] = []
        background_candidates: list[tuple[int, Signal, str, BackgroundPatch]] = []
        applied_controls: list[tuple[int, Signal]] = []

        for index, signal in enumerate(batch.signals):
            sequence = index + 1
            scope_problem = self._signal_scope_problem(signal)
            if scope_problem:
                if self._segments is not None and self._segments.accepts(signal):
                    raise ContextContractError(
                        "Registered segment update has invalid Turn scope"
                    )
                results.append(
                    _consume_failure(
                        signal,
                        _signal_call_id(signal),
                        sequence,
                        scope_problem,
                    )
                )
                continue
            try:
                if signal.name == SIGNAL_WORKING_PATCH:
                    call_id, patch = parse_working_patch_signal(signal)
                    working_candidates.append((sequence, signal, call_id, patch))
                elif self._segments is not None and self._segments.accepts(signal):
                    segment_signals.append((sequence, signal))
                elif signal.name == SIGNAL_BACKGROUND_PATCH:
                    call_id, patch = parse_background_patch_signal(signal)
                    background_candidates.append((sequence, signal, call_id, patch))
                else:
                    results.append(
                        _consume_failure(
                            signal,
                            "",
                            sequence,
                            f"Unknown context signal: {signal.name}",
                        )
                    )
            except ContextContractError as exc:
                results.append(
                    _consume_failure(
                        signal,
                        _signal_call_id(signal),
                        sequence,
                        str(exc),
                    )
                )

        problems = self._working.check_patch_sequence(
            tuple(patch for _, _, _, patch in working_candidates),
            self._core_descriptors["plan"].budget.max_tokens,
        )
        accepted: list[WorkingPatch] = []
        for (sequence, signal, call_id, patch), problem in zip(
            working_candidates, problems
        ):
            if problem:
                results.append(_consume_failure(signal, call_id, sequence, problem))
            else:
                if signal.source == CONTROL_SIGNAL_SOURCE:
                    applied_controls.append((sequence, signal))
                segment_signals.append((sequence, signal))
                accepted.append(patch)
        if accepted and (note := self._working.change_note(accepted)):
            sequence, last_patch = segment_signals[-1]
            segment_signals.append(
                (
                    sequence,
                    build_trace_phase_note_signal(
                        note,
                        scope=last_patch.scope,
                        source="context.plan",
                    ),
                )
            )
        problems = check_background_patches(
            self._selection_view(),
            tuple(patch for _, _, _, patch in background_candidates),
        )
        for (sequence, signal, call_id, patch), problem in zip(
            background_candidates, problems
        ):
            if problem:
                results.append(_consume_failure(signal, call_id, sequence, problem))
            elif self._segments is not None:
                if signal.source == CONTROL_SIGNAL_SOURCE:
                    applied_controls.append((sequence, signal))
                segment_signals.extend(
                    (sequence, update)
                    for update in self._segments.selection_signals(patch, signal)
                )

        ordered: tuple[Signal, ...] = ()
        if self._segments is not None:
            ordered = tuple(
                signal
                for _, signal in sorted(segment_signals, key=lambda item: item[0])
            )
            entry_count = len(self._trace.entries())
            prepared_segments = await self._segments.prepare(ordered)
            if self._turn_id != batch.turn_id:
                raise ContextContractError("Segment preparation outlived its Turn")
            self._segments.install(prepared_segments)
            entries = iter(self._trace.entries()[entry_count:])
            for signal in ordered:
                if signal.name == SIGNAL_INPUT_APPEND:
                    update = parse_input_append_signal(signal)
                    self._trace.record_fact(
                        TraceFactKind.INPUT_INSTALLED,
                        self._input_ref(update.input_id),
                        admission_sequence=update.admission_sequence,
                    )
                elif signal.name == SIGNAL_TRACE_APPEND:
                    entry = next(entries)
                    self._trace.record_fact(
                        TraceFactKind.ENTRY,
                        self._trace.entry_ref(entry.entry_id),
                        cycle_id=entry.cycle_id,
                        admission_sequence=entry.admission_sequence,
                    )

        background_after = self.background_refs()
        # Publish only after the entire prepared batch was installed. The
        # return value remains the existing failure-only feedback contract.
        for _, signal in sorted(applied_controls, key=lambda item: item[0]):
            emit_observation(
                self._observations,
                ObservationEvent(
                    name="context.control.applied",
                    level=ObservationLevel.VERBOSE,
                    source="context.engine",
                    scope=signal.scope,
                    payload=applied_control_payload(signal),
                ),
            )
        if background_after != background_before:
            before = set(background_before)
            after = set(background_after)
            self._emit_background_observation(
                name="context.background.changed",
                message="Top-level background context changed.",
                loaded_refs=tuple(ref for ref in background_after if ref not in before),
                evicted_refs=tuple(
                    ref for ref in background_before if ref not in after
                ),
            )
        if ordered:
            emit_observation(
                self._observations,
                ObservationEvent(
                    name="context.installed",
                    level=ObservationLevel.VERBOSE,
                    source="context.engine",
                    payload={"turn_id": self._turn_id},
                ),
            )
        return tuple(sorted(results, key=lambda result: result.sequence))

    def merge_pending_inputs(self) -> int:
        self._require_turn()
        unmerged = self._inputs.unmerged()
        self._inputs.mark_merged(tuple(item.input_id for item in unmerged))
        for item in unmerged:
            self._trace.record_fact(
                TraceFactKind.INPUT_VISIBLE, self._input_ref(item.input_id)
            )
            self._trace.append_input(item, when=self._input_time(item.received_at))
            self._trace.attach_images(
                item.attachments,
                item.images,
                limit=self._composer.budget.max_image_bytes,
            )
        return len(unmerged)

    def compress(self, *, required_tokens: int = 1) -> TraceCompactionReport:
        self._require_turn()
        return self._compressor.compress(
            self._trace,
            required_tokens=required_tokens,
        )

    def compact_cycle(self) -> None:
        if self._segments is not None:
            self._segments.compact(
                self._trigger_tokens, self._reserve
            )

    def reclaim_pressure(
        self, *, required_tokens: int, participating: frozenset[str] | None = None
    ) -> ContextPressureReport:
        self._require_turn()
        from .segments import SegmentReclaim

        background_report = (
            self._segments.compact(
                self._trigger_tokens,
                self._reserve,
                gap=required_tokens,
                participating=participating,
            )
            if self._segments is not None
            else SegmentReclaim()
        )
        report = ContextPressureReport(
            changed=bool(background_report.reclaimed_tokens),
            reclaimed_tokens=(background_report.reclaimed_tokens),
            evicted_background_refs=background_report.evicted_refs,
        )
        if background_report.evicted_refs:
            self._emit_background_observation(
                name="context.background.changed",
                message="Top-level background context evicted for budget.",
                evicted_refs=background_report.evicted_refs,
            )
        return report

    def _emit_background_observation(
        self,
        *,
        name: str,
        message: str,
        loaded_refs: tuple[str, ...] = (),
        evicted_refs: tuple[str, ...] = (),
    ) -> None:
        if not observation_enabled(self._observations, ObservationLevel.VERBOSE):
            return
        emit_observation(
            self._observations,
            ObservationEvent(
                name=name,
                level=ObservationLevel.VERBOSE,
                source="context.engine",
                scope=RunScope().push(RunLevel.TURN, self._turn_id),
                message=message,
                payload={
                    "turn_id": self._turn_id,
                    "refs": list(self.background_refs()),
                    "loaded_refs": list(loaded_refs),
                    "evicted_refs": list(evicted_refs),
                },
            ),
        )

    async def inspect(
        self,
        ref: str,
        *,
        query: str | None = None,
        continuation: str | ModelRead | None = None,
    ) -> InspectPage:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError(
                "Context segments must be opened before inspection"
            )
        if query is not None and (not isinstance(query, str) or not query.strip()):
            raise ContextInspectRequestError(
                ContextInspectFailureReason.INVALID_QUERY,
                prompt_text.QUERY_MUST_BE_NON_EMPTY_TEXT,
            )
        fact = next(
            (item for item in self._current_search_facts() if item.ref == ref), None
        )
        if fact is not None:
            page = DisclosurePage(ref, "context_fact", content=(fact.unit(),))
            if query is not None:
                hint = query_hint(ref, fact.title, fact.content, query)
                page = DisclosurePage(
                    ref, "context_query", children=(hint,) if hint else ()
                )
            try:
                return page.render(
                    codec=OpaqueContinuationCodec(
                        owner="context", operation="inspect_fact"
                    ),
                    max_chars=self._max_trace_inspect_chars,
                    continuation=continuation,
                    binding={"query": query},
                )
            except ContinuationError as exc:
                raise inspect_continuation_error(exc, ref=ref) from exc
        return await self._segments.inspect(ref, query=query, continuation=continuation)

    async def search_corpus(
        self, request: RetrievalRequest, *, references: ReferenceResolver
    ) -> SearchCorpus:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError("Context segments must be opened before search")
        seeds = request.source.refs if isinstance(request.source, RefsSource) else ()
        current = (
            self._current_search_facts()
            if getattr(request.source, "scope", "all") in {"all", "trace"}
            else ()
        )
        current_ids = {item.ref for item in current}
        remaining_seeds = tuple(ref for ref in seeds if ref not in current_ids)
        entries = (
            await self._segments.search_entries(
                getattr(request.source, "scope", "all"), remaining_seeds
            )
            if not seeds or remaining_seeds
            else ()
        )
        selected = tuple(
            item
            for item in current
            if not seeds or item.ref in seeds or self._trace.head_ref() in seeds
        )
        return disclosure_corpus((*entries, *selected), request, references)

    def _input_projection(self, input_id: str) -> InteractionNarrative:
        index, item = next(
            (index, item)
            for index, item in enumerate(self._inputs.all())
            if item.input_id == input_id
        )
        if item.answer is not None:
            question = next(
                fact.result
                for fact in self._trace.actions()
                if fact.result is not None and fact.result.result_id == item.reply_to
            )
            return (
                QuestionContent.from_json(question.payload)
                .reply_projection(item.answer)
                .with_attachments(item.attachments)
            )
        return input_projection(
            attached_text(item.text, item.attachments), initial=index == 0
        )

    def _current_search_facts(self) -> tuple[DisclosureSearchEntry, ...]:
        # This is a pure current-fact read. It never seals, settles or renumbers
        # actions, including requested actions preceding a terminal subset.
        result = []
        day = self._search_day
        for item in self._inputs.all():
            ref = self._input_ref(item.input_id)
            projection = self._input_projection(item.input_id)
            result.append(
                DisclosureSearchEntry(
                    ref,
                    projection.title,
                    {
                        "kind": "input",
                        "text": item.text,
                        "reply_to": item.reply_to,
                        "answer": item.answer.to_json() if item.answer else None,
                        "narrative": projection.text,
                    },
                    "trace",
                    day=day,
                    interaction=projection,
                )
            )
        for action in self._trace.actions():
            if action.state in {ExecutionState.REQUESTED, ExecutionState.STARTED}:
                continue
            ref = self._trace.action_ref(action.cycle_id, action.call.sequence)
            content: JsonObject = {
                "kind": "action_fact",
                "action": action.call.action_name,
                "state": action.state.value,
                "request": action.call.params,
            }
            refs = ()
            if action.result is not None:
                content["result"] = action.result.envelope().to_json()
                if action.result.model_text:
                    content["narrative"] = action.result.model_text
                if action.result.trace_projection:
                    refs = tuple(
                        DisclosureReference(target, source_day=day)
                        for target in action.result.trace_projection.origin_refs
                    )
            result.append(
                DisclosureSearchEntry(
                    ref,
                    action.call.action_name,
                    content,
                    "trace",
                    references=refs,
                    day=day,
                )
            )
        return tuple(result)

    def record_execution(self, fact: ExecutionFact) -> None:
        self._require_turn()
        self._trace.record_execution(fact)

    def register_action_calls(
        self, calls: tuple[ActionCall, ...], *, cycle_id: str
    ) -> None:
        self._require_turn()
        self._trace.register_action_calls(calls, cycle_id=cycle_id)

    def record_action_result(self, result: ActionResult, *, cycle_id: str) -> None:
        self._require_turn()
        self._trace.record_action_result(result, cycle_id=cycle_id)

    def seal_trace(self) -> SealedTurnTrace:
        self._require_turn()
        return self._trace.seal()

    @property
    def active_turn_id(self) -> str:
        return self._turn_id if self._segments is not None else ""

    @property
    def _trigger_tokens(self) -> int:
        return int(self._window * self._compression_trigger_ratio)

    def _window_declaration(self) -> JsonObject:
        return {
            "reference_window_tokens": self._window,
            "trigger_ratio": self._compression_trigger_ratio,
            "target_ratio": self._compression_target_ratio,
            "trigger_tokens": self._trigger_tokens,
            "reserved_overhead_tokens": self._reserve,
        }

    def layout(self) -> JsonObject:
        """Describe this assembly without opening or rendering its Turn providers."""
        descriptors = sorted(
            (
                *self._core_descriptors.values(),
                *(r.descriptor for r in self._segment_registry.registrations),
            ),
            key=lambda item: item.sort_key,
        )
        return {
            "window": {
                **self._window_declaration(),
                "config_limit_tokens": self._config_window_limit,
                "model_limit_tokens": self._model_window_limit,
            },
            "segments": [
                {**d.declaration_json(), "budget": d.budget.to_json()} for d in descriptors
            ],
        }

    def installed_overview(self) -> JsonObject:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError("Context segments are unavailable")
        base, pool, sizes = self._segments.budgets(self._trigger_tokens, self._reserve)
        summaries = self._segments.summaries()
        projections = self._segments.render()
        selections = self._segments.selections()
        installed = self._segments.installed_background_refs()
        values = []
        for projection in projections:
            descriptor = projection.descriptor
            selection = selections.get(descriptor.id)
            values.append(
                {
                    **descriptor.declaration_json(),
                    "root_refs": list(
                        self._segments.navigation_refs().get(descriptor.id, ())
                    ),
                    **sizes[descriptor.id].projection(summaries.get(descriptor.id, "")),
                    "chars": estimate_chars(projection.messages),
                    "image_bytes": estimate_image_bytes(projection.messages),
                    "available_refs": list(selection.available) if selection else [],
                    "loaded_refs": list(installed.get(descriptor.id, ())),
                    "protected_refs": list(
                        selection.protected
                        if selection
                        else installed.get(descriptor.id, ())
                    ),
                }
            )
        return to_json_object(
            {
                "turn_id": self._turn_id,
                "day": self._search_day.isoformat() if self._search_day else None,
                "segments": values,
                "resolved_references": self._segments.resolved_references(),
                "measurement": "estimated_tokens",
                "window": {
                    **self._window_declaration(),
                    "fixed_baseline_tokens": base,
                    "elastic_pool_tokens": pool,
                    "used_message_tokens": sum(usage.total for usage in sizes.values()),
                },
            }
        )

    def resolved_references(self) -> JsonObject:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError("Context segments are unavailable")
        return self._segments.resolved_references()

    def resolve_reference(self, ref: str) -> str:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError("Context segments are unavailable")
        return self._segments.resolve_reference(ref)

    def installed_background(self, page: PageOptions = PageOptions()) -> JsonObject:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError("Context segments are unavailable")
        items = background_projection(self._segments.seal())
        return page.render(
            items or (),
            owner="context",
            ref=f"{self._turn_id}:background",
            base={
                "turn_id": self._turn_id,
                "day": self._search_day.isoformat() if self._search_day else None,
                "source": "installed",
                "snapshot_available": items is not None,
            },
        )

    def installed_segment(
        self, segment_id: str, page: PageOptions = PageOptions()
    ) -> JsonObject:
        self._require_turn()
        if self._segments is None:
            raise ContextContractError("Context segments are unavailable")
        projections = self._segments.render()
        offset = 0
        for projection in projections:
            if projection.descriptor.id == segment_id:
                return page.render(
                    tuple(
                        {
                            "message_index": offset + index,
                            "message": message_projection(message),
                        }
                        for index, message in enumerate(projection.messages)
                    ),
                    owner="context",
                    ref=f"{self._turn_id}:{segment_id}",
                    item_field="messages",
                    base={"turn_id": self._turn_id, "segment_id": segment_id},
                )
            offset += len(projection.messages)
        raise ContextInspectRequestError(
            ContextInspectFailureReason.UNKNOWN_REF,
            prompt_text.UNKNOWN_INSTALLED_SEGMENT,
        )

    async def release_day(self) -> tuple[CleanupDiagnostic, ...]:
        self._retained = None
        return ()

    def _capture_retained_snapshot(self) -> RetainedContextSnapshot | None:
        if not self._turn_id or self._segments is None:
            return None
        overview = self.installed_overview()
        projections = self._segments.render()
        segments: dict[str, tuple[JsonObject, ...]] = {}
        offset = 0
        for projection in projections:
            segments[projection.descriptor.id] = tuple(
                to_json_object(
                    {
                        "message_index": offset + index,
                        "message": message_projection(message),
                    }
                )
                for index, message in enumerate(projection.messages)
            )
            offset += len(projection.messages)
        background_items = background_projection(self._segments.seal())
        return RetainedContextSnapshot(
            turn_id=self._turn_id,
            day=self._search_day,
            captured_at=datetime.now(timezone.utc).isoformat(),
            overview=overview,
            segments=segments,
            background=(
                tuple(to_json_object(item) for item in background_items)
                if background_items is not None
                else None
            ),
        )

    def session_overview(
        self, *, day: date | None = None
    ) -> tuple[Literal["active", "final"], str, JsonObject] | None:
        if (
            self._turn_id
            and self._segments is not None
            and (day is None or self._search_day == day)
        ):
            return (
                "active",
                datetime.now(timezone.utc).isoformat(),
                self.installed_overview(),
            )
        if self._retained is not None and (day is None or self._retained.day == day):
            return ("final", self._retained.captured_at, self._retained.overview)
        return None

    def session_segment(
        self,
        segment_id: str,
        page: PageOptions = PageOptions(),
        *,
        day: date | None = None,
    ) -> JsonObject:
        if (
            self._turn_id
            and self._segments is not None
            and (day is None or self._search_day == day)
        ):
            return {"state": "active", **self.installed_segment(segment_id, page)}
        if self._retained is not None and (day is None or self._retained.day == day):
            messages = self._retained.segments.get(segment_id)
            if messages is None:
                raise ContextInspectRequestError(
                    ContextInspectFailureReason.UNKNOWN_REF,
                    prompt_text.UNKNOWN_INSTALLED_SEGMENT,
                )
            return page.render(
                messages,
                owner="context",
                ref=f"{self._retained.turn_id}:{segment_id}",
                item_field="messages",
                base={
                    "turn_id": self._retained.turn_id,
                    "segment_id": segment_id,
                    "state": "final",
                },
            )
        raise ContextContractError("Context segments are unavailable")

    def session_background(
        self,
        page: PageOptions = PageOptions(),
        *,
        day: date | None = None,
    ) -> JsonObject:
        if (
            self._turn_id
            and self._segments is not None
            and (day is None or self._search_day == day)
        ):
            return {"state": "active", **self.installed_background(page)}
        if self._retained is not None and (day is None or self._retained.day == day):
            items = self._retained.background
            return page.render(
                items or (),
                owner="context",
                ref=f"{self._retained.turn_id}:background",
                base={
                    "turn_id": self._retained.turn_id,
                    "day": (
                        self._retained.day.isoformat() if self._retained.day else None
                    ),
                    "source": "installed",
                    "snapshot_available": items is not None,
                    "state": "final",
                },
            )
        raise ContextContractError("Context segments are unavailable")

    def current_facts(self) -> ContextTurnFacts:
        """Capture on the event loop; owners may then read this value off-loop."""
        self._require_turn()
        return ContextTurnFacts(
            self._turn_id,
            tuple(
                ContextTurnInput(
                    text=item.text,
                    attachments=item.attachments,
                    received_at=item.received_at,
                    input_id=item.input_id,
                    reply_to=item.reply_to,
                    answer=item.answer,
                )
                for item in self._inputs.all()
            ),
            self._trace.actions(),
            self._trace.timeline(),
        )

    def end_turn(self) -> ContextTurnCompletion:
        self._require_turn()
        completion = ContextTurnCompletion(
            turn_id=self._turn_id,
            inputs=tuple(
                ContextTurnInput(
                    text=item.text,
                    attachments=item.attachments,
                    received_at=item.received_at,
                    input_id=item.input_id,
                    reply_to=item.reply_to,
                    answer=item.answer,
                )
                for item in self._inputs.all()
            ),
            working=self._working.to_json(),
            background_refs=self.background_refs(),
            trace=self._trace.seal(),
            segments={
                key: value
                for key, value in (
                    self._segments.seal() if self._segments is not None else {}
                ).items()
                if key not in self._core_descriptors
            },
        )
        self._retained = self._capture_retained_snapshot()
        self._trace.release_images()
        self._inputs_segment = InputsSegment()
        self.bookmarks.clear()
        self._turn_id = ""
        return completion

    def abort_turn(self) -> None:
        """Discard the active turn state when summary finalization cannot complete."""

        if not self._turn_id:
            return
        if self._segments is not None:
            self._retained = None
        self._trace.release_images()
        self._inputs_segment = InputsSegment()
        self.bookmarks.clear()
        self._turn_id = ""

    def _require_turn(self) -> None:
        if not self._turn_id:
            raise ContextContractError("No active turn")

    def _signal_scope_problem(self, signal: Signal) -> str:
        turn = signal.scope.nearest(RunLevel.TURN)
        if turn is None:
            return "Context signal has no Turn scope"
        if turn.name != self._turn_id:
            return (
                "Context signal belongs to another Turn: "
                f"expected {self._turn_id}, received {turn.name}"
            )
        return ""


def _consume_failure(
    signal: Signal,
    call_id: str,
    sequence: int,
    model_feedback: str,
) -> ControlResult:
    return ControlResult.failed(
        call_id=call_id or f"signal_{sequence}",
        tool_name=signal.name,
        stage=ControlResultStage.CONSUME,
        sequence=sequence,
        model_feedback=model_feedback,
        frame_data={"signal": signal.name, "source": signal.source},
    )


class ContextEngineBuilder:
    """Assemble a ContextEngine from configuration."""

    @classmethod
    def from_settings(
        cls, settings: ContextSettings, preferred_window: int | None = None
    ) -> ContextEngineBuilder:
        return (
            cls(system_text=settings.system_text)
            .with_budgets(settings, preferred_window)
            .with_journal(settings.journal)
            .with_max_image_bytes(settings.max_image_bytes)
            .with_trace_heap(
                chunk_tokens=settings.trace_chunk_tokens,
                branch_factor=settings.trace_branch_factor,
                min_hot_entries=settings.trace_min_hot_entries,
            )
            .with_max_trace_inspect_chars(settings.max_trace_inspect_chars)
            .with_compression_trigger_ratio(settings.compression_trigger_ratio)
            .with_compression_target_ratio(settings.compression_target_ratio)
        )

    def __init__(self, *, system_text: str) -> None:
        if not system_text:
            raise ContextContractError(
                "ContextEngineBuilder requires non-empty system text"
            )
        self._system_text = system_text
        self._journal = ""
        self._max_image_bytes: int | None = None
        self._trace_budget = DEFAULT_TRACE_BUDGET
        self._plan_budget = SegmentBudgetSpec.fixed(
            2048, 0.70, PLAN_BUDGET_CONFIG
        )
        self._config_window_limit: int | None = None
        self._model_window_limit: int | None = None
        self._reserve = 16384
        self._trace_chunk_tokens = 3072
        self._trace_branch_factor = 4
        self._trace_min_hot_entries = 2
        self._max_trace_inspect_chars = 8192
        self._compression_trigger_ratio = 0.80
        self._compression_target_ratio = 0.50
        self._registrations: list[RegisteredSegment] = []
        self._observations: ObservationEmitter = NullObservationEmitter()

    def with_budgets(
        self, settings: ContextSettings, preferred: int | None
    ) -> ContextEngineBuilder:
        if preferred is not None and (type(preferred) is not int or preferred <= 0):
            raise ContextContractError("Preferred model window must be a positive integer")
        self._config_window_limit = settings.max_window_tokens
        self._model_window_limit = preferred
        self._reserve, self._trace_budget = (
            settings.reserved_overhead_tokens,
            settings.trace,
        )
        self._plan_budget = SegmentBudgetSpec.fixed(
            settings.plan_max_tokens,
            settings.plan_target_ratio,
            PLAN_BUDGET_CONFIG,
        )
        return self

    def with_journal(self, journal: str) -> ContextEngineBuilder:
        self._journal = journal
        return self

    def with_observations(
        self,
        observations: ObservationEmitter,
    ) -> ContextEngineBuilder:
        if not hasattr(observations, "enabled") or not hasattr(observations, "emit"):
            raise ContextContractError(
                "Context observations must provide enabled() and emit()"
            )
        self._observations = observations
        return self

    def with_max_image_bytes(
        self,
        max_image_bytes: int | None,
    ) -> ContextEngineBuilder:
        if max_image_bytes is not None and max_image_bytes <= 0:
            raise ContextContractError("Context image byte budget must be positive")
        self._max_image_bytes = max_image_bytes
        return self

    def with_trace_heap(
        self,
        *,
        chunk_tokens: int,
        branch_factor: int,
        min_hot_entries: int,
    ) -> ContextEngineBuilder:
        if chunk_tokens <= 0:
            raise ContextContractError("Trace chunk_tokens must be positive")
        if branch_factor < 2:
            raise ContextContractError("Trace branch_factor must be at least 2")
        if min_hot_entries < 0:
            raise ContextContractError("Trace min_hot_entries cannot be negative")
        self._trace_chunk_tokens = chunk_tokens
        self._trace_branch_factor = branch_factor
        self._trace_min_hot_entries = min_hot_entries
        return self

    def with_max_trace_inspect_chars(
        self,
        max_chars: int,
    ) -> ContextEngineBuilder:
        if (
            isinstance(max_chars, bool)
            or not isinstance(max_chars, int)
            or max_chars < MIN_CONTINUATION_PAGE_CHARS
        ):
            raise ContextContractError(
                "Trace inspect max_chars must leave room for response metadata"
            )
        self._max_trace_inspect_chars = max_chars
        return self

    def with_compression_target_ratio(
        self,
        ratio: float,
    ) -> ContextEngineBuilder:
        if not 0 < ratio < 1:
            raise ContextContractError(
                "Context compression target ratio must be between 0 and 1"
            )
        self._compression_target_ratio = ratio
        return self

    def with_compression_trigger_ratio(
        self,
        ratio: float,
    ) -> ContextEngineBuilder:
        if not 0 < ratio < 1:
            raise ContextContractError(
                "Context compression trigger ratio must be between 0 and 1"
            )
        self._compression_trigger_ratio = ratio
        return self

    def with_segment(self, registration: RegisteredSegment) -> ContextEngineBuilder:
        self._registrations.append(registration)
        return self

    def build(self, *, clock: CalendarClock | None = None) -> ContextEngine:
        if self._compression_target_ratio >= self._compression_trigger_ratio:
            raise ContextContractError(
                "Context compression target ratio must be below the trigger ratio"
            )
        return ContextEngine(
            clock=clock,
            config_window_limit=self._config_window_limit,
            model_window_limit=self._model_window_limit,
            reserve=self._reserve,
            trace_budget=self._trace_budget,
            plan_budget=self._plan_budget,
            system_text=self._system_text,
            composer=MessageStackComposer(
                budget=ContextBudget(
                    max_image_bytes=self._max_image_bytes,
                ),
            ),
            compressor=ContextCompressor(
                chunk_tokens=self._trace_chunk_tokens,
                branch_factor=self._trace_branch_factor,
                min_hot_entries=self._trace_min_hot_entries,
            ),
            journal=self._journal,
            registrations=tuple(self._registrations),
            max_trace_inspect_chars=self._max_trace_inspect_chars,
            compression_trigger_ratio=self._compression_trigger_ratio,
            compression_target_ratio=self._compression_target_ratio,
            observations=self._observations,
        )


def _signal_call_id(signal: Signal) -> str:
    call_id = signal.payload.get("call_id")
    if isinstance(call_id, str):
        return call_id
    return ""
