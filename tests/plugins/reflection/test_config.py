from __future__ import annotations

from pathlib import Path
from typing import cast

import pytest

from tinysoul.infra.config import ConfigError
from tinysoul.kernel.loop import TurnSettings
from tinysoul.plugins.reflection import ReflectionSettings, parse_reflection_settings


def test_clock_is_not_a_reflection_setting() -> None:
    from tinysoul.agent.config import parse_agent_settings

    assert parse_agent_settings({"timezone": "UTC"}).timezone == "UTC"
    with pytest.raises(ConfigError):
        parse_reflection_settings({"timezone": "UTC"})
    for value in ("bad zone", "../localtime", "", False):
        with pytest.raises(ConfigError):
            parse_agent_settings({"timezone": value})


def test_prior_archive_visibility_setting_never_authorizes_deletion() -> None:
    with pytest.raises(ConfigError, match="archived_workspace_retention_days"):
        parse_reflection_settings({"archive_access_days": 7})


@pytest.mark.parametrize("key", ["archived_workspace_retention_days", "archived_trash_retention_days"])
def test_archive_day_limits_require_non_negative_integers(key: str) -> None:
    for days in (-1, False, 0.5, "90"):
        with pytest.raises(ConfigError) as error:
            parse_reflection_settings({key: days})
        assert error.value.key == f"reflection.{key}"
    assert getattr(parse_reflection_settings({key: 0}), key) == 0


@pytest.mark.parametrize("month,day,hours", [(3, 8, 23), (11, 1, 25)])
def test_daily_schedule_uses_elapsed_time(month: int, day: int, hours: int) -> None:
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from tinysoul.plugins.reflection.schedule import ReflectionSchedule

    now = datetime(2026, month, day, 0, 16, tzinfo=ZoneInfo("America/New_York"))
    schedule = ReflectionSchedule(ReflectionSettings().schedule, now=now)
    assert schedule.seconds_until_next(now) == hours * 3600 - 60


def test_reflection_owns_its_turn_budget(tmp_path: Path) -> None:
    settings = parse_reflection_settings(
        {"home": {"max_cycles": 31}},
        project_root=tmp_path,
    )

    assert settings.home == TurnSettings(max_cycles=31)


def test_reflection_turn_budget_defaults_and_rejects_old_loop_shape(
    tmp_path: Path,
) -> None:
    assert parse_reflection_settings({}, project_root=tmp_path).home == TurnSettings()
    with pytest.raises(ConfigError, match="Unknown configuration key"):
        parse_reflection_settings(
            {"reflection": {"max_cycles": 31}},
            project_root=tmp_path,
        )


def test_reflection_settings_require_typed_turn_settings(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="scenario settings"):
        ReflectionSettings(
            archive_root=tmp_path / "archive",
            home=cast(TurnSettings, object()),
        )
