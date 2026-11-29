"""Session configuration."""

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
from pathlib import Path

from tinysoul.infra.config import ConfigError, reject_unknown_keys
from tinysoul.infra.continuation import MIN_CONTINUATION_PAGE_CHARS


DEFAULT_CONTEXT_BUDGET = SegmentBudgetSpec(
    BudgetMode.POOL_SHARE, 24576, 0.25, 4096, 0.65, True, SegmentBudgetConfig.full("session.context")
)


@dataclass(frozen=True)
class SessionSettings:
    root: Path
    context: SegmentBudgetSpec = DEFAULT_CONTEXT_BUDGET
    max_inspect_chars: int = 8192

    def __post_init__(self) -> None:
        if not isinstance(self.root, Path):
            raise ConfigError(
                "Session root must be a path",
                key="session.root",
                value=self.root,
                expected="path",
            )
        if (
            type(self.max_inspect_chars) is not int
            or self.max_inspect_chars < MIN_CONTINUATION_PAGE_CHARS
        ):
            raise ConfigError(
                "Session max_inspect_chars must leave room for response metadata",
                key="session.max_inspect_chars",
                value=self.max_inspect_chars,
                expected=f"int >= {MIN_CONTINUATION_PAGE_CHARS}",
            )


def parse_session_settings(
    tree: Mapping[str, object],
    *,
    project_root: Path,
) -> SessionSettings:
    reject_unknown_keys(
        tree,
        {
            "root",
            "context",
            "max_inspect_chars",
        },
        key="session",
    )
    return SessionSettings(
        root=_path(tree, "root", project_root / "runtime" / "session", project_root),
        context=parse_segment_budget(
            config_table(tree.get("context", {}), key="session.context"),
            DEFAULT_CONTEXT_BUDGET,
            key="session.context",
        ),
        max_inspect_chars=_int(tree, "max_inspect_chars", 8192),
    )


def _path(
    tree: Mapping[str, object],
    name: str,
    default: Path,
    project_root: Path,
) -> Path:
    value = tree.get(name)
    if value is None:
        return default
    if not isinstance(value, str) or not value:
        raise ConfigError(
            "Session path must be a non-empty string",
            key=f"session.{name}",
            value=value,
            expected="str",
        )
    path = Path(value)
    return path if path.is_absolute() else project_root / path


def _int(tree: Mapping[str, object], name: str, default: int) -> int:
    value = tree.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(
            "Session setting must be an integer",
            key=f"session.{name}",
            value=value,
            expected="int",
        )
    return value
