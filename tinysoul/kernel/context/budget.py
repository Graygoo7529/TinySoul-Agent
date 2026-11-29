"""Segment declarations and window arithmetic; owners decide what to fold."""

from __future__ import annotations
from collections.abc import Mapping
from dataclasses import dataclass, fields
from enum import StrEnum
from math import isfinite

from tinysoul.infra.config import ConfigError, reject_unknown_keys
from tinysoul.infra.json import JsonObject


class BudgetMode(StrEnum):
    FIXED = "fixed"
    POOL_SHARE = "pool_share"
    EXEMPT = "exempt_unbounded"


@dataclass(frozen=True)
class SegmentBudgetConfig:
    """Editable owner fields, independent of the currently selected budget mode."""

    mode: str | None = None
    pool_share: str | None = None
    min_tokens: str | None = None
    max_tokens: str | None = None
    target_ratio: str | None = None

    def __post_init__(self) -> None:
        paths = self.to_json()
        if not paths or any(
            not isinstance(path, str) or not path or path != path.strip()
            for path in paths.values()
        ):
            raise ConfigError("Budget mapping requires non-empty field paths", key="context")

    @classmethod
    def full(cls, prefix: str) -> SegmentBudgetConfig:
        return cls(**{f.name: f"{prefix}.{f.name}" for f in fields(cls)})

    def to_json(self) -> JsonObject:
        return {
            f.name: path
            for f in fields(self)
            if (path := getattr(self, f.name)) is not None
        }

    def error_key(self, field: str) -> str:
        path = getattr(self, field)
        if path is not None:
            return path
        # A non-editable quantity has no field link; identify its owner instead.
        owner_path = next(p for p in self.to_json().values() if isinstance(p, str))
        return owner_path.rpartition(".")[0] or owner_path


@dataclass(frozen=True)
class SegmentBudgetSpec:
    mode: BudgetMode = BudgetMode.EXEMPT
    max_tokens: int | None = None
    pool_share: float | None = None
    min_tokens: int = 0
    target_ratio: float = 1.0
    global_reclaim: bool = False
    config: SegmentBudgetConfig | None = None

    def error_key(self, field: str, *, fallback: str = "context") -> str:
        return self.config.error_key(field) if self.config is not None else fallback

    def __post_init__(self) -> None:
        if self.config is not None and not isinstance(self.config, SegmentBudgetConfig):
            raise ConfigError("Invalid segment budget field mapping", key="context")
        key = self.error_key
        if not isinstance(self.mode, BudgetMode):
            raise ConfigError("Invalid segment budget mode", key=key("mode"))
        if self.mode is BudgetMode.EXEMPT and self.config is not None:
            raise ConfigError("Exempt budgets have no editable fields", key=key("mode"))
        if self.max_tokens is not None and (
            type(self.max_tokens) is not int or self.max_tokens <= 0
        ):
            raise ConfigError("Invalid maximum token budget", key=key("max_tokens"))
        if self.mode is BudgetMode.FIXED and self.max_tokens is None:
            raise ConfigError("Fixed budgets require max_tokens", key=key("max_tokens"))
        if self.mode is BudgetMode.POOL_SHARE and (
            type(self.pool_share) not in (int, float)
            or self.pool_share is None
            or not isfinite(self.pool_share)
            or self.pool_share <= 0
        ):
            raise ConfigError("Pool weight must be finite and positive", key=key("pool_share"))
        if type(self.min_tokens) is not int or not 0 <= self.min_tokens <= (
            self.max_tokens or self.min_tokens
        ):
            raise ConfigError("Invalid minimum token budget", key=key("min_tokens"))
        if (
            type(self.target_ratio) not in (int, float)
            or not 0 < self.target_ratio <= 1
        ):
            raise ConfigError("Invalid budget target ratio", key=key("target_ratio"))

    @classmethod
    def fixed(
        cls, maximum: int, ratio: float, config: SegmentBudgetConfig | None = None
    ) -> SegmentBudgetSpec:
        return cls(BudgetMode.FIXED, maximum, target_ratio=ratio, config=config)

    def to_json(self) -> JsonObject:
        return {
            "mode": self.mode.value,
            "max_tokens": self.max_tokens,
            "pool_share": self.pool_share,
            "min_tokens": self.min_tokens,
            "target_ratio": None if self.mode is BudgetMode.EXEMPT else self.target_ratio,
            "global_reclaim": self.global_reclaim,
            "config": self.config.to_json() if self.config else None,
        }

    def resolve(self, pool: int, weight: float) -> ResolvedSegmentBudget:
        maximum = self.max_tokens
        if self.mode is BudgetMode.POOL_SHARE:
            assert self.pool_share is not None and weight > 0
            share = max(self.min_tokens, int(pool * (self.pool_share / weight)))
            maximum = min(share, maximum) if maximum is not None else share
        return ResolvedSegmentBudget(
            self,
            maximum,
            int(maximum * self.target_ratio) if maximum is not None else None,
        )


@dataclass(frozen=True)
class ResolvedSegmentBudget:
    spec: SegmentBudgetSpec
    effective_max_tokens: int | None
    target_tokens: int | None

    def to_json(self) -> JsonObject:
        spec = self.spec
        return {
            "mode": spec.mode.value,
            "effective_max_tokens": self.effective_max_tokens,
            "target_tokens": self.target_tokens,
            "pool_share": spec.pool_share,
            "target_ratio": spec.target_ratio
            if self.target_tokens is not None
            else None,
            "global_reclaim": spec.global_reclaim,
            "config": spec.config.to_json() if spec.config else None,
        }


@dataclass(frozen=True)
class SegmentUsage:
    total: int
    countable: int
    budget: ResolvedSegmentBudget

    def projection(self, summary: str) -> JsonObject:
        split = self.budget.spec.global_reclaim
        return {
            "tokens": self.total,
            "budget": self.budget.to_json(),
            "compaction": {
                "compressed": bool(summary),
                "summary": summary,
                "baseline_tokens": self.total - self.countable if split else None,
                "dynamic_tokens": self.countable if split else None,
            },
        }


def parse_segment_budget(
    tree: Mapping[str, object], default: SegmentBudgetSpec, *, key: str
) -> SegmentBudgetSpec:
    reject_unknown_keys(
        tree,
        {"mode", "min_tokens", "max_tokens", "pool_share", "target_ratio"},
        key=key,
    )

    def field_key(name: str) -> str:
        return default.error_key(name, fallback=f"{key}.{name}")

    try:
        mode = BudgetMode(tree.get("mode", default.mode))
    except (ValueError, TypeError) as exc:
        raise ConfigError("Invalid budget mode", key=field_key("mode")) from exc
    if mode is BudgetMode.EXEMPT:
        raise ConfigError("Choose fixed or pool_share", key=field_key("mode"))
    maximum = tree.get("max_tokens", default.max_tokens if not tree else None)
    weight = tree.get("pool_share", default.pool_share)
    floor = tree.get("min_tokens", default.min_tokens)
    ratio = tree.get("target_ratio", default.target_ratio)
    if maximum is not None and type(maximum) is not int:
        raise ConfigError("Expected integer max_tokens", key=field_key("max_tokens"))
    if type(floor) is not int:
        raise ConfigError("Expected integer min_tokens", key=field_key("min_tokens"))
    if not isinstance(weight, (float, int)) or isinstance(weight, bool):
        raise ConfigError("Expected numeric pool_share", key=field_key("pool_share"))
    if not isinstance(ratio, (float, int)) or isinstance(ratio, bool):
        raise ConfigError("Expected numeric target_ratio", key=field_key("target_ratio"))
    return SegmentBudgetSpec(
        mode,
        maximum,
        float(weight) if mode is BudgetMode.POOL_SHARE else None,
        floor if mode is BudgetMode.POOL_SHARE else 0,
        float(ratio),
        True,
        default.config,
    )
