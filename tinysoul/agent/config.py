"""Process-level Agent configuration."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from tinysoul.infra.config import ConfigError, reject_unknown_keys


@dataclass(frozen=True)
class AgentSettings:
    """Bounded retention for completed root requests."""

    retained_outcomes: int = 32
    timezone: str = "Asia/Shanghai"

    def __post_init__(self) -> None:
        try:
            ZoneInfo(self.timezone)
        except (ValueError, ZoneInfoNotFoundError, TypeError) as exc:
            raise ConfigError(
                "Invalid application timezone",
                key="agent.timezone",
                expected="IANA timezone",
            ) from exc
        if type(self.retained_outcomes) is not int or self.retained_outcomes <= 0:
            raise ConfigError(
                "Agent retained_outcomes must be positive",
                key="agent.retained_outcomes",
                value=self.retained_outcomes,
                expected="positive int",
            )


def parse_agent_settings(tree: Mapping[str, object]) -> AgentSettings:
    reject_unknown_keys(tree, {"retained_outcomes", "timezone"}, key="agent")
    zone = tree.get("timezone", AgentSettings.timezone)
    if not isinstance(zone, str):
        raise ConfigError("Expected IANA timezone", key="agent.timezone")
    value = tree.get("retained_outcomes", AgentSettings.retained_outcomes)
    if type(value) is not int:
        raise ConfigError(
            "Agent retained_outcomes must be an integer",
            key="agent.retained_outcomes",
            value=value,
            expected="positive int",
        )
    return AgentSettings(retained_outcomes=value, timezone=zone)
