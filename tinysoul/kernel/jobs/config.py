"""Capacity belongs to the shared Job owner, independently of its backends."""

from tinysoul.kernel.context.budget import SegmentBudgetConfig, SegmentBudgetSpec


from collections.abc import Mapping
from dataclasses import dataclass

from tinysoul.infra.config import ConfigError, reject_unknown_keys

JOBS_BUDGET_CONFIG = SegmentBudgetConfig(
    max_tokens="jobs.max_context_tokens", target_ratio="jobs.context_target_ratio"
)

@dataclass(frozen=True)
class JobSettings:
    retained_capacity: int = 16
    per_turn_live_capacity: int = 1
    max_context_tokens: int = 1536
    context_target_ratio: float = 0.65

    def __post_init__(self) -> None:
        SegmentBudgetSpec.fixed(
            self.max_context_tokens,
            self.context_target_ratio,
            JOBS_BUDGET_CONFIG,
        )
        for name in ("retained_capacity", "per_turn_live_capacity"):
            value = getattr(self, name)
            if type(value) is not int or value <= 0:
                raise ConfigError(
                    "Job capacity must be a positive integer", key=f"jobs.{name}"
                )
        if self.per_turn_live_capacity > self.retained_capacity:
            raise ConfigError(
                "Live Job capacity exceeds retained capacity",
                key="jobs.per_turn_live_capacity",
            )


def parse_job_settings(tree: Mapping[str, object]) -> JobSettings:
    reject_unknown_keys(
        tree,
        {
            "retained_capacity",
            "per_turn_live_capacity",
            "max_context_tokens",
            "context_target_ratio",
        },
        key="jobs",
    )
    retained = tree.get("retained_capacity", 16)
    live = tree.get("per_turn_live_capacity", 1)
    if type(retained) is not int or type(live) is not int:
        raise ConfigError("Job capacities must be integers", key="jobs")
    maximum, ratio = (
        tree.get("max_context_tokens", 1536),
        tree.get("context_target_ratio", 0.65),
    )
    if type(maximum) is not int:
        raise ConfigError(
            "Expected integer max_context_tokens", key=JOBS_BUDGET_CONFIG.error_key("max_tokens")
        )
    if not isinstance(ratio, (int, float)) or isinstance(ratio, bool):
        raise ConfigError(
            "Expected numeric context_target_ratio", key=JOBS_BUDGET_CONFIG.error_key("target_ratio")
        )
    return JobSettings(retained, live, maximum, ratio)
