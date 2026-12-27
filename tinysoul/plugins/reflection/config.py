"""Reflection lifecycle and scheduling configuration."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import time as WallTime
from pathlib import Path
from typing import cast

from tinysoul.infra.config import ConfigError, reject_unknown_keys
from tinysoul.kernel.loop.config import TurnSettings, parse_turn_settings
from tinysoul.plugins.archive import DEFAULT_ARCHIVED_WORKSPACE_RETENTION_DAYS


@dataclass(frozen=True)
class ReflectionScheduleSettings:
    enabled: bool = True
    daily_time: WallTime = WallTime(hour=0, minute=15)

    def __post_init__(self) -> None:
        if not isinstance(self.enabled, bool):
            raise ConfigError(
                "Reflection schedule enabled must be a boolean",
                key="reflection.schedule.enabled",
                value=self.enabled,
                expected="bool",
            )
        if (
            not isinstance(self.daily_time, WallTime)
            or self.daily_time.tzinfo is not None
            or self.daily_time.second
            or self.daily_time.microsecond
        ):
            raise ConfigError(
                "Reflection daily time must use local HH:MM minute precision",
                key="reflection.schedule.daily_time",
                value=self.daily_time,
                expected="HH:MM",
            )


@dataclass(frozen=True)
class ReflectionSettings:
    archived_workspace_retention_days: int = DEFAULT_ARCHIVED_WORKSPACE_RETENTION_DAYS
    archived_trash_retention_days: int = 14
    archive_root: Path = Path("archive")
    home: TurnSettings = field(default_factory=TurnSettings)
    memory: TurnSettings = field(default_factory=TurnSettings)
    schedule: ReflectionScheduleSettings = field(
        default_factory=ReflectionScheduleSettings
    )

    def __post_init__(self) -> None:
        for name, days in (
            ("archived_workspace_retention_days", self.archived_workspace_retention_days),
            ("archived_trash_retention_days", self.archived_trash_retention_days),
        ):
            if type(days) is not int or days < 0:
                raise ConfigError(
                    "Expected a non-negative number of calendar days",
                    key=f"reflection.{name}",
                )
        if not isinstance(self.archive_root, Path):
            raise ConfigError(
                "Reflection archive_root must be a path",
                key="reflection.archive_root",
                value=self.archive_root,
                expected="path",
            )
        for name in ("home", "memory"):
            if not isinstance(getattr(self, name), TurnSettings):
                raise ConfigError(
                    "Reflection scenario settings are invalid", key=f"reflection.{name}"
                )
        if not isinstance(self.schedule, ReflectionScheduleSettings):
            raise ConfigError(
                "Reflection schedule is invalid",
                key="reflection.schedule",
                value=self.schedule,
                expected="ReflectionScheduleSettings",
            )


def parse_reflection_settings(
    tree: Mapping[str, object],
    *,
    project_root: Path | None = None,
) -> ReflectionSettings:
    if "archive_access_days" in tree:
        raise ConfigError(
            "Remove archive_access_days and choose archived_workspace_retention_days "
            "explicitly (0 disables deletion). This setting physically removes files.",
            key="reflection.archive_access_days",
        )
    reject_unknown_keys(
        tree,
        {
            "archived_workspace_retention_days",
            "archived_trash_retention_days",
            "archive_root",
            "home",
            "memory",
            "schedule",
        },
        key="reflection",
    )

    def days(name: str, default: int) -> int:
        value = tree.get(name, default)
        if type(value) is not int:
            raise ConfigError("Expected integer", key=f"reflection.{name}")
        return value

    archive_value = tree.get("archive_root", "archive")
    if not isinstance(archive_value, str) or not archive_value:
        raise ConfigError(
            "Reflection archive_root must be a non-empty path string",
            key="reflection.archive_root",
            value=archive_value,
            expected="str",
        )
    archive_root = Path(archive_value)
    if not archive_root.is_absolute():
        archive_root = (project_root or Path.cwd()) / archive_root
    return ReflectionSettings(
        archived_workspace_retention_days=days(
            "archived_workspace_retention_days",
            ReflectionSettings.archived_workspace_retention_days,
        ),
        archived_trash_retention_days=days(
            "archived_trash_retention_days",
            ReflectionSettings.archived_trash_retention_days,
        ),
        archive_root=archive_root,
        home=parse_turn_settings(tree.get("home"), key="reflection.home"),
        memory=parse_turn_settings(tree.get("memory"), key="reflection.memory"),
        schedule=_parse_schedule(tree.get("schedule")),
    )


def _parse_schedule(value: object) -> ReflectionScheduleSettings:
    if value is None:
        return ReflectionScheduleSettings()
    if not isinstance(value, Mapping):
        raise ConfigError(
            "Reflection schedule must be a table",
            key="reflection.schedule",
            value=value,
            expected="table",
        )
    table = cast(Mapping[str, object], value)
    reject_unknown_keys(table, {"enabled", "daily_time"}, key="reflection.schedule")
    enabled = table.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ConfigError(
            "Reflection schedule enabled must be a boolean",
            key="reflection.schedule.enabled",
            value=enabled,
            expected="bool",
        )
    return ReflectionScheduleSettings(
        enabled=enabled,
        daily_time=_parse_wall_time(table.get("daily_time")),
    )


def _parse_wall_time(value: object) -> WallTime:
    if value is None:
        return ReflectionScheduleSettings.daily_time
    if not isinstance(value, str):
        raise ConfigError(
            "Reflection daily time must be a string",
            key="reflection.schedule.daily_time",
            value=value,
            expected="HH:MM",
        )
    try:
        parsed = WallTime.fromisoformat(value)
    except ValueError as exc:
        raise ConfigError(
            "Reflection daily time is invalid",
            key="reflection.schedule.daily_time",
            value=value,
            expected="HH:MM",
        ) from exc
    return parsed
