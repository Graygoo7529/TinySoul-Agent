"""TurnTrace compaction policy."""

from __future__ import annotations

from dataclasses import dataclass

from .errors import ContextInvariantError
from .builtin.trace import TraceCompactionReport, TurnTraceHeap


@dataclass(frozen=True)
class ContextPressureReport:
    changed: bool
    reclaimed_tokens: int
    evicted_background_refs: tuple[str, ...] = ()


class ContextCompressor:
    """Create and compact lossless TurnTrace heaps."""

    def __init__(
        self,
        *,
        chunk_tokens: int,
        branch_factor: int,
        min_hot_entries: int,
    ) -> None:
        if chunk_tokens <= 0:
            raise ContextInvariantError(
                "ContextCompressor.chunk_tokens must be positive"
            )
        if branch_factor < 2:
            raise ContextInvariantError(
                "ContextCompressor.branch_factor must be at least 2"
            )
        if min_hot_entries < 0:
            raise ContextInvariantError(
                "ContextCompressor.min_hot_entries cannot be negative"
            )
        self._chunk_tokens = chunk_tokens
        self._branch_factor = branch_factor
        self._min_hot_entries = min_hot_entries

    def new_trace(self, turn_id: str) -> TurnTraceHeap:
        return TurnTraceHeap(
            turn_id=turn_id,
            chunk_tokens=self._chunk_tokens,
            branch_factor=self._branch_factor,
            min_hot_entries=self._min_hot_entries,
        )

    def compress(
        self,
        trace: TurnTraceHeap,
        *,
        required_tokens: int,
    ) -> TraceCompactionReport:
        return trace.compact(required_tokens=required_tokens)
