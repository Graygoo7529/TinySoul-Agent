"""Context module configuration parsing."""

from __future__ import annotations

from tinysoul.kernel.context.budget import (
    BudgetMode,
    SegmentBudgetConfig,
    SegmentBudgetSpec,
    parse_segment_budget,
)
from tinysoul.infra.config.validation import config_table

from collections.abc import Mapping
from dataclasses import dataclass

from tinysoul.infra.config import ConfigError, reject_unknown_keys
from tinysoul.infra.continuation import MIN_CONTINUATION_PAGE_CHARS


DEFAULT_TRACE_BUDGET = SegmentBudgetSpec(
    BudgetMode.POOL_SHARE, 49152, 0.6, 8192, 0.6, True, SegmentBudgetConfig.full("context.trace")
)
PLAN_BUDGET_CONFIG = SegmentBudgetConfig(
    max_tokens="context.plan_max_tokens", target_ratio="context.plan_target_ratio"
)


@dataclass(frozen=True)
class ContextSettings:
    """Context composition and compression settings."""

    system_text: str = "You are TinySoul."
    journal: str = ""
    max_window_tokens: int | None = None
    max_image_bytes: int | None = None
    compression_trigger_ratio: float = 0.80
    compression_target_ratio: float = 0.50
    trace: SegmentBudgetSpec = DEFAULT_TRACE_BUDGET
    reserved_overhead_tokens: int = 16384
    plan_max_tokens: int = 2048
    plan_target_ratio: float = 0.70
    trace_chunk_tokens: int = 3072
    trace_branch_factor: int = 4
    trace_min_hot_entries: int = 2
    max_trace_inspect_chars: int = 8192

    def __post_init__(self) -> None:
        if not self.system_text:
            raise ConfigError(
                "Context system_text must be non-empty",
                key="context.system_text",
                value=self.system_text,
                expected="non-empty str",
            )
        if self.max_window_tokens is not None and (
            isinstance(self.max_window_tokens, bool)
            or not isinstance(self.max_window_tokens, int)
            or self.max_window_tokens <= 0
        ):
            raise ConfigError(
                "Context max_window_tokens must be a positive integer",
                key="context.max_window_tokens",
                value=self.max_window_tokens,
                expected="positive int",
            )
        if (
            self.max_image_bytes is not None
            and self.max_image_bytes <= 0
        ):
            raise ConfigError(
                "Context max_image_bytes must be positive",
                key="context.max_image_bytes",
                value=self.max_image_bytes,
                expected="positive int",
            )
        if not 0 < self.compression_trigger_ratio < 1:
            raise ConfigError(
                "Context compression_trigger_ratio must be between 0 and 1",
                key="context.compression_trigger_ratio",
                value=self.compression_trigger_ratio,
                expected="float between 0 and 1",
            )
        if not 0 < self.compression_target_ratio < self.compression_trigger_ratio:
            raise ConfigError(
                "Context compression_target_ratio must be below the trigger ratio",
                key="context.compression_target_ratio",
                value=self.compression_target_ratio,
                expected="float between 0 and compression_trigger_ratio",
            )
        if (
            type(self.reserved_overhead_tokens) is not int
            or self.reserved_overhead_tokens < 0
        ):
            raise ConfigError(
                "Reserve must be nonnegative", key="context.reserved_overhead_tokens"
            )
        SegmentBudgetSpec.fixed(
            self.plan_max_tokens, self.plan_target_ratio, PLAN_BUDGET_CONFIG
        )
        _require_positive(self.trace_chunk_tokens, "trace_chunk_tokens")
        if self.trace_branch_factor < 2:
            raise ConfigError(
                "Context trace_branch_factor must be at least 2",
                key="context.trace_branch_factor",
                value=self.trace_branch_factor,
                expected="int >= 2",
            )
        if self.trace_min_hot_entries < 0:
            raise ConfigError(
                "Context trace_min_hot_entries cannot be negative",
                key="context.trace_min_hot_entries",
                value=self.trace_min_hot_entries,
                expected="non-negative int",
            )
        _require_positive(self.max_trace_inspect_chars, "max_trace_inspect_chars")
        if self.max_trace_inspect_chars < MIN_CONTINUATION_PAGE_CHARS:
            raise ConfigError(
                "Context max_trace_inspect_chars must leave room for response metadata",
                key="context.max_trace_inspect_chars",
                value=self.max_trace_inspect_chars,
                expected=f"int >= {MIN_CONTINUATION_PAGE_CHARS}",
            )


def parse_context_settings(tree: Mapping[str, object]) -> ContextSettings:
    reject_unknown_keys(
        tree,
        {
            "system_text",
            "journal",
            "max_window_tokens",
            "max_image_bytes",
            "compression_trigger_ratio",
            "compression_target_ratio",
            "trace",
            "plan_max_tokens",
            "plan_target_ratio",
            "reserved_overhead_tokens",
            "trace_branch_factor",
            "trace_min_hot_entries",
            "max_trace_inspect_chars",
        },
        key="context",
    )
    trace = dict(config_table(tree.get("trace", {}), key="context.trace"))
    chunk = trace.pop("chunk_tokens", 3072)
    if type(chunk) is not int or chunk <= 0:
        raise ConfigError(
            "Trace chunk size must be positive", key="context.trace.chunk_tokens"
        )
    return ContextSettings(
        trace=parse_segment_budget(trace, DEFAULT_TRACE_BUDGET, key="context.trace"),
        plan_max_tokens=_required_optional_int(tree, "plan_max_tokens", default=2048),
        reserved_overhead_tokens=_required_optional_int(
            tree, "reserved_overhead_tokens", default=16384
        ),
        plan_target_ratio=_optional_float(tree, "plan_target_ratio", default=0.70),
        system_text=_optional_str(
            tree,
            "system_text",
            default=ContextSettings.system_text,
        ),
        journal=_optional_str(tree, "journal", default="", allow_empty=True),
        max_window_tokens=_optional_int(tree, "max_window_tokens", default=None),
        max_image_bytes=_optional_int(
            tree,
            "max_image_bytes",
            default=None,
        ),
        compression_trigger_ratio=_optional_float(
            tree,
            "compression_trigger_ratio",
            default=ContextSettings.compression_trigger_ratio,
        ),
        compression_target_ratio=_optional_float(
            tree,
            "compression_target_ratio",
            default=ContextSettings.compression_target_ratio,
        ),
        trace_chunk_tokens=chunk,
        trace_branch_factor=_required_optional_int(
            tree,
            "trace_branch_factor",
            default=ContextSettings.trace_branch_factor,
        ),
        trace_min_hot_entries=_required_optional_int(
            tree,
            "trace_min_hot_entries",
            default=ContextSettings.trace_min_hot_entries,
        ),
        max_trace_inspect_chars=_required_optional_int(
            tree,
            "max_trace_inspect_chars",
            default=ContextSettings.max_trace_inspect_chars,
        ),
    )


def _optional_str(
    tree: Mapping[str, object],
    name: str,
    *,
    default: str,
    allow_empty: bool = False,
) -> str:
    value = tree.get(name, default)
    if not isinstance(value, str) or (not allow_empty and not value):
        raise ConfigError(
            "Context configuration value must be a string",
            key=f"context.{name}",
            value=value,
            expected="str",
        )
    return value


def _optional_int(
    tree: Mapping[str, object],
    name: str,
    *,
    default: int | None,
) -> int | None:
    value = tree.get(name, default)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(
            "Context configuration value must be an integer",
            key=f"context.{name}",
            value=value,
            expected="int",
        )
    return value


def _required_optional_int(
    tree: Mapping[str, object],
    name: str,
    *,
    default: int,
) -> int:
    value = _optional_int(tree, name, default=default)
    if value is None:
        raise ConfigError(
            "Context configuration value cannot be null",
            key=f"context.{name}",
            value=None,
            expected="int",
        )
    return value


def _optional_float(
    tree: Mapping[str, object],
    name: str,
    *,
    default: float,
) -> float:
    value = tree.get(name, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ConfigError(
            "Context configuration value must be numeric",
            key=f"context.{name}",
            value=value,
            expected="float",
        )
    return float(value)


def _require_positive(value: int, name: str) -> None:
    if value <= 0:
        raise ConfigError(
            "Context configuration value must be positive",
            key=f"context.{name}",
            value=value,
            expected="positive int",
        )
