"""Agent Home configuration parsing."""

from __future__ import annotations

from tinysoul.kernel.context.budget import (
    BudgetMode,
    SegmentBudgetConfig,
    SegmentBudgetSpec,
    parse_segment_budget,
)
from tinysoul.infra.config.validation import config_table

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import cast

from tinysoul.infra.config import ConfigError, reject_unknown_keys

DEFAULT_MAX_READ_CHARS = 8192
DEFAULT_MAX_WRITE_CHARS = 32768
DEFAULT_MAX_SKILL_CATALOG_TOKENS = 2048


DEFAULT_CONTEXT_BUDGET = SegmentBudgetSpec(
    BudgetMode.POOL_SHARE, 16384, 0.15, 4096, 0.65, True, SegmentBudgetConfig.full("home.context")
)


@dataclass(frozen=True)
class HomeSearchSettings:
    """Owner source budgets and its optional shared vector dependency."""

    scan_limit: int = 1_000
    max_resource_chars: int = 131072
    embedding_use: str | None = None
    max_embedding_cache_chars: int = 16777216

    def __post_init__(self) -> None:
        for name in ("scan_limit", "max_resource_chars", "max_embedding_cache_chars"):
            value = getattr(self, name)
            if type(value) is not int or value < 1:
                raise ConfigError(
                    "Home source budget must be positive", key=f"home.search.{name}"
                )
        if self.embedding_use is not None and (
            not isinstance(self.embedding_use, str) or not self.embedding_use.strip()
        ):
            raise ConfigError(
                "Home embedding_use must name a logical use",
                key="home.search.embedding_use",
            )


@dataclass(frozen=True)
class AgentHomeSettings:
    """Agent Home module settings."""

    original_root: Path
    runtime_root: Path
    max_read_chars: int = DEFAULT_MAX_READ_CHARS
    max_write_chars: int = DEFAULT_MAX_WRITE_CHARS
    context: SegmentBudgetSpec = DEFAULT_CONTEXT_BUDGET
    max_skill_catalog_tokens: int = DEFAULT_MAX_SKILL_CATALOG_TOKENS
    search: HomeSearchSettings = field(default_factory=HomeSearchSettings)

    def __post_init__(self) -> None:
        if not isinstance(self.original_root, Path):
            raise ConfigError(
                "Agent Home root must be a path",
                key="home.root",
                value=self.original_root,
                expected="path",
            )
        if not isinstance(self.runtime_root, Path):
            raise ConfigError(
                "Agent Home runtime_root must be a path",
                key="home.runtime_root",
                value=self.runtime_root,
                expected="path",
            )
        original_root = self.original_root.resolve()
        runtime_root = self.runtime_root.resolve()
        if (
            original_root == runtime_root
            or original_root in runtime_root.parents
            or runtime_root in original_root.parents
        ):
            raise ConfigError(
                "Agent Home original and runtime roots must not overlap",
                key="home.runtime_root",
                value=str(self.runtime_root),
                expected="non-overlapping path",
            )
        if (
            isinstance(self.max_read_chars, bool)
            or not isinstance(self.max_read_chars, int)
            or self.max_read_chars <= 0
        ):
            raise ConfigError(
                "Agent Home max_read_chars must be positive",
                key="home.max_read_chars",
                value=self.max_read_chars,
                expected="positive int",
            )
        if not isinstance(self.search, HomeSearchSettings):
            raise ConfigError(
                "Agent Home search settings are invalid",
                key="home.search",
                value=type(self.search).__name__,
                expected="HomeSearchSettings",
            )
        if (
            isinstance(self.max_write_chars, bool)
            or not isinstance(self.max_write_chars, int)
            or self.max_write_chars <= 0
        ):
            raise ConfigError(
                "Agent Home max_write_chars must be positive",
                key="home.max_write_chars",
                value=self.max_write_chars,
                expected="positive int",
            )
        if (
            isinstance(self.max_skill_catalog_tokens, bool)
            or not isinstance(self.max_skill_catalog_tokens, int)
            or self.max_skill_catalog_tokens <= 0
        ):
            raise ConfigError(
                "Agent Home max_skill_catalog_tokens must be positive",
                key="home.max_skill_catalog_tokens",
                value=self.max_skill_catalog_tokens,
                expected="positive int",
            )


def parse_agent_home_settings(
    tree: Mapping[str, object],
    *,
    project_root: Path,
) -> AgentHomeSettings:
    reject_unknown_keys(
        tree,
        {
            "root",
            "runtime_root",
            "max_read_chars",
            "max_write_chars",
            "max_skill_catalog_tokens",
            "context",
            "search",
        },
        key="home",
    )
    original_root = _optional_path(
        tree,
        "root",
        default=project_root / "home",
        project_root=project_root,
    )
    return AgentHomeSettings(
        context=parse_segment_budget(
            config_table(tree.get("context", {}), key="home.context"),
            DEFAULT_CONTEXT_BUDGET,
            key="home.context",
        ),
        original_root=original_root,
        runtime_root=_optional_path(
            tree,
            "runtime_root",
            default=project_root / "runtime" / "home",
            project_root=project_root,
        ),
        max_read_chars=_optional_int(
            tree,
            "max_read_chars",
            default=DEFAULT_MAX_READ_CHARS,
        ),
        max_write_chars=_optional_int(
            tree,
            "max_write_chars",
            default=DEFAULT_MAX_WRITE_CHARS,
        ),
        max_skill_catalog_tokens=_optional_int(
            tree,
            "max_skill_catalog_tokens",
            default=DEFAULT_MAX_SKILL_CATALOG_TOKENS,
        ),
        search=_parse_search_settings(tree.get("search")),
    )


def _parse_search_settings(value: object) -> HomeSearchSettings:
    if value is None:
        return HomeSearchSettings()
    if not isinstance(value, Mapping):
        raise ConfigError("Home search settings must be a table", key="home.search")
    tree = cast(Mapping[str, object], value)
    reject_unknown_keys(
        tree,
        {
            "scan_limit",
            "max_resource_chars",
            "embedding_use",
            "max_embedding_cache_chars",
        },
        key="home.search",
    )
    use = tree.get("embedding_use")
    if use is not None and not isinstance(use, str):
        raise ConfigError(
            "Home embedding_use must be text", key="home.search.embedding_use"
        )
    return HomeSearchSettings(
        scan_limit=_optional_int(tree, "scan_limit", default=1_000),
        max_resource_chars=_optional_int(tree, "max_resource_chars", default=131072),
        embedding_use=use,
        max_embedding_cache_chars=_optional_int(
            tree, "max_embedding_cache_chars", default=16777216
        ),
    )


def _optional_path(
    tree: Mapping[str, object],
    name: str,
    *,
    default: Path,
    project_root: Path,
) -> Path:
    value = tree.get(name)
    if value is None:
        return default
    if not isinstance(value, str) or not value:
        raise ConfigError(
            "Agent Home configuration value must be a non-empty path string",
            key=f"home.{name}",
            value=value,
            expected="str",
        )
    path = Path(value)
    if path.is_absolute():
        return path
    return project_root / path


def _optional_int(
    tree: Mapping[str, object],
    name: str,
    *,
    default: int,
) -> int:
    value = tree.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(
            "Agent Home configuration value must be an integer",
            key=f"home.{name}",
            value=value,
            expected="int",
        )
    return value


def _search_int(
    tree: Mapping[str, object],
    name: str,
    default: int,
) -> int:
    value = tree.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(
            "Agent Home search configuration value must be an integer",
            key=f"home.search.{name}",
            value=value,
            expected="int",
        )
    return value
