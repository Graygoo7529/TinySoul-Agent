"""Owner-neutral Context pressure recovery contracts."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Protocol

from tinysoul.infra.json import JsonValue
from tinysoul.runtime import RunScope, Signal
from .errors import LoopContractError


class PressureRecoveryStatus(StrEnum):
    RECOVERED = "recovered"
    NO_PROGRESS = "no_progress"
    FAILED = "failed"


@dataclass(frozen=True)
class PressureRecoveryResult:
    status: PressureRecoveryStatus
    reclaimed_tokens: int
    evicted_background_refs: tuple[str, ...] = field(default_factory=tuple)
    error: str = ""
    signals: tuple[Signal, ...] = ()

    def __post_init__(self) -> None:
        if not isinstance(self.status, PressureRecoveryStatus):
            raise LoopContractError("Pressure recovery requires a typed status")
        if (
            isinstance(self.reclaimed_tokens, bool)
            or not isinstance(self.reclaimed_tokens, int)
            or self.reclaimed_tokens < 0
        ):
            raise LoopContractError("Pressure recovery reclaimed size is invalid")
        signals = tuple(self.signals)
        if any(not isinstance(signal, Signal) for signal in signals):
            raise LoopContractError("Pressure recovery requires typed signals")
        object.__setattr__(self, "signals", signals)

    @property
    def changed(self) -> bool:
        return self.status is PressureRecoveryStatus.RECOVERED


class PressureRecovery(Protocol):
    def recover(
        self,
        *,
        payload: Mapping[str, JsonValue],
        scope: RunScope,
    ) -> PressureRecoveryResult: ...


def participating_segments(payload: Mapping[str, JsonValue]) -> frozenset[str] | None:
    values = payload.get("segment_ids")
    return (
        frozenset(ref for ref in values if isinstance(ref, str))
        if isinstance(values, list)
        else None
    )


def required_tokens(
    payload: Mapping[str, JsonValue],
    *,
    target_ratio: float,
) -> int:
    window = _non_negative_int(payload.get("effective_window_tokens"), positive=True)
    messages = _non_negative_int(payload.get("estimated_message_tokens"))
    tools = _non_negative_int(payload.get("estimated_non_message_tokens"))
    output = _non_negative_int(payload.get("reserved_output_tokens"))
    if window is None or messages is None or tools is None or output is None:
        return 0  # Byte-only limits are not repaired by shrinking text.
    return max(
        int(payload.get("provider_reported_limit") is True),
        messages - max(0, int(window * target_ratio) - tools - output),
    )


def _non_negative_int(
    value: JsonValue | None,
    *,
    positive: bool = False,
) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    if value < 0 or (positive and value <= 0):
        return None
    return value
