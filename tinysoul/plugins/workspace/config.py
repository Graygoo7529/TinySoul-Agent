"""Workspace configuration parsing."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

from tinysoul.infra.continuation import MIN_CONTINUATION_PAGE_CHARS
from tinysoul.infra.config import ConfigError, reject_unknown_keys

DEFAULT_IGNORE_DIRS = (
    ".agents",
    ".codex",
    ".git",
    ".pytest-local-tmp",
    ".pytest_cache",
    ".test-tmp",
    ".tinysoul",
    "__pycache__",
    ".venv",
    "node_modules",
)
DEFAULT_MAX_FILES = 5000
DEFAULT_MAX_INSPECT_CHARS = 8192
DEFAULT_MAX_WRITE_CHARS = 65536
DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024
DEFAULT_SEARCH_MAX_QUERY_CHARS = 256
DEFAULT_SEARCH_MAX_SCAN_CHARS = 1048576
DEFAULT_MAX_CONTEXT_TOKENS = 3000
DEFAULT_EXPAND_DEPTH = 3
DEFAULT_MAX_CREATE_CHARS = 12288


@dataclass(frozen=True)
class WorkspaceSearchSettings:
    """Bounded deterministic Workspace text search settings."""

    max_query_chars: int = DEFAULT_SEARCH_MAX_QUERY_CHARS
    max_scan_chars: int = DEFAULT_SEARCH_MAX_SCAN_CHARS

    def __post_init__(self) -> None:
        for name in ("max_query_chars", "max_scan_chars"):
            _require_positive(getattr(self, name), key=f"workspace.search.{name}")


@dataclass(frozen=True)
class WorkspaceComposeSettings:
    max_instruction_chars: int = 4096
    max_reference_refs: int = 8
    max_reference_chars: int = 32768

    def __post_init__(self) -> None:
        for key in (
            "max_instruction_chars",
            "max_reference_refs",
            "max_reference_chars",
        ):
            _require_positive(getattr(self, key), key=f"workspace.compose.{key}")


@dataclass(frozen=True)
class WorkspaceWatchSettings:
    enabled: bool = True
    debounce_ms: int = 200

    def __post_init__(self) -> None:
        if type(self.enabled) is not bool:
            raise ConfigError(
                "Workspace watch enabled must be boolean", key="workspace.watch.enabled"
            )
        _require_positive(self.debounce_ms, key="workspace.watch.debounce_ms")


@dataclass(frozen=True)
class WorkspaceSettings:
    """Workspace module settings."""

    root: Path
    manifest_path: Path = Path()
    trash_root: Path = Path()
    max_context_tokens: int = DEFAULT_MAX_CONTEXT_TOKENS
    default_expand_depth: int = DEFAULT_EXPAND_DEPTH
    max_create_chars: int = DEFAULT_MAX_CREATE_CHARS
    max_files: int = DEFAULT_MAX_FILES
    max_inspect_chars: int = DEFAULT_MAX_INSPECT_CHARS
    max_write_chars: int = DEFAULT_MAX_WRITE_CHARS
    max_image_bytes: int = DEFAULT_MAX_IMAGE_BYTES
    max_pinned_bytes: int = 100 * 1024 * 1024
    ignore_dirs: tuple[str, ...] = DEFAULT_IGNORE_DIRS
    watch: WorkspaceWatchSettings = field(default_factory=WorkspaceWatchSettings)
    search: WorkspaceSearchSettings = field(default_factory=WorkspaceSearchSettings)
    compose: WorkspaceComposeSettings = field(default_factory=WorkspaceComposeSettings)

    def __post_init__(self) -> None:
        if not isinstance(self.root, Path):
            raise ConfigError(
                "Workspace root must be a path",
                key="workspace.root",
                value=self.root,
                expected="path",
            )
        if not isinstance(self.manifest_path, Path):
            raise ConfigError(
                "Workspace manifest_path must be a path",
                key="workspace.manifest_path",
                value=self.manifest_path,
                expected="path",
            )
        if not isinstance(self.trash_root, Path):
            raise ConfigError(
                "Workspace trash_root must be a path",
                key="workspace.trash_root",
                value=self.trash_root,
                expected="path",
            )
        if self.manifest_path == Path():
            object.__setattr__(
                self,
                "manifest_path",
                self.root / ".tinysoul" / "workspace_manifest.json",
            )
        if self.trash_root == Path():
            object.__setattr__(
                self,
                "trash_root",
                self.root / ".tinysoul" / "trash",
            )
        root = self.root.resolve()
        trash_root = self.trash_root.resolve()
        if root == trash_root or root not in trash_root.parents:
            raise ConfigError(
                "Workspace trash_root must be inside the active workspace root",
                key="workspace.trash_root",
                value=str(self.trash_root),
                expected="path under workspace.root",
            )
        manifest_path = self.manifest_path.resolve()
        if root == manifest_path or root not in manifest_path.parents:
            raise ConfigError(
                "Workspace manifest_path must be inside the active workspace root",
                key="workspace.manifest_path",
                value=str(self.manifest_path),
                expected="path under workspace.root",
            )
        for key in (
            "max_files",
            "max_inspect_chars",
            "max_write_chars",
            "max_create_chars",
            "max_context_tokens",
            "default_expand_depth",
            "max_image_bytes",
            "max_pinned_bytes",
        ):
            _require_positive(getattr(self, key), key=f"workspace.{key}")
        if self.max_create_chars > self.max_write_chars:
            raise ConfigError(
                "Create limit exceeds write limit", key="workspace.max_create_chars"
            )
        if self.max_inspect_chars < MIN_CONTINUATION_PAGE_CHARS:
            raise ConfigError(
                "Inspect limit cannot hold a page",
                key="workspace.max_inspect_chars",
                expected=f">= {MIN_CONTINUATION_PAGE_CHARS}",
            )
        if self.max_context_tokens < 128:
            raise ConfigError(
                "Workspace projection requires at least 128 tokens",
                key="workspace.max_context_tokens",
            )
        if not isinstance(self.ignore_dirs, tuple):
            raise ConfigError(
                "Workspace ignore_dirs must be a tuple",
                key="workspace.ignore_dirs",
                value=self.ignore_dirs,
                expected="tuple[str, ...]",
            )
        for name in self.ignore_dirs:
            if not isinstance(name, str) or not name:
                raise ConfigError(
                    "Workspace ignore_dirs must contain non-empty strings",
                    key="workspace.ignore_dirs",
                    value=list(self.ignore_dirs),
                    expected="list[str]",
                )
        if not isinstance(self.watch, WorkspaceWatchSettings):
            raise ConfigError(
                "Workspace watch settings are invalid", key="workspace.watch"
            )
        if not isinstance(self.search, WorkspaceSearchSettings):
            raise ConfigError(
                "Workspace search settings are invalid",
                key="workspace.search",
                value=type(self.search).__name__,
                expected="WorkspaceSearchSettings",
            )
        if not isinstance(self.compose, WorkspaceComposeSettings):
            raise ConfigError(
                "Workspace compose settings are invalid",
                key="workspace.compose",
                value=type(self.compose).__name__,
                expected="WorkspaceComposeSettings",
            )


def parse_workspace_settings(
    tree: Mapping[str, object],
    *,
    project_root: Path,
) -> WorkspaceSettings:
    reject_unknown_keys(
        tree,
        {
            "root",
            "max_files",
            "max_context_tokens",
            "default_expand_depth",
            "max_create_chars",
            "max_inspect_chars",
            "max_write_chars",
            "max_image_bytes",
            "max_pinned_bytes",
            "ignore_dirs",
            "search",
            "compose",
            "watch",
        },
        key="workspace",
    )
    root = _optional_path(
        tree,
        "root",
        default=project_root / "runtime" / "workspace",
        project_root=project_root,
    )
    return WorkspaceSettings(
        root=root,
        max_pinned_bytes=_optional_int(
            tree, "max_pinned_bytes", default=WorkspaceSettings.max_pinned_bytes
        ),
        max_context_tokens=_optional_int(
            tree, "max_context_tokens", default=DEFAULT_MAX_CONTEXT_TOKENS
        ),
        default_expand_depth=_optional_int(
            tree, "default_expand_depth", default=DEFAULT_EXPAND_DEPTH
        ),
        max_create_chars=_optional_int(
            tree, "max_create_chars", default=DEFAULT_MAX_CREATE_CHARS
        ),
        max_files=_optional_int(tree, "max_files", default=DEFAULT_MAX_FILES),
        max_inspect_chars=_optional_int(
            tree,
            "max_inspect_chars",
            default=DEFAULT_MAX_INSPECT_CHARS,
        ),
        max_write_chars=_optional_int(
            tree,
            "max_write_chars",
            default=DEFAULT_MAX_WRITE_CHARS,
        ),
        max_image_bytes=_optional_int(
            tree,
            "max_image_bytes",
            default=DEFAULT_MAX_IMAGE_BYTES,
        ),
        ignore_dirs=_optional_str_tuple(
            tree,
            "ignore_dirs",
            default=DEFAULT_IGNORE_DIRS,
        ),
        search=_parse_search(_optional_table(tree, "search", key="workspace")),
        compose=_parse_compose(_optional_table(tree, "compose", key="workspace")),
        watch=_parse_watch(_optional_table(tree, "watch", key="workspace")),
    )


def _parse_watch(tree: Mapping[str, object]) -> WorkspaceWatchSettings:
    reject_unknown_keys(tree, {"enabled", "debounce_ms"}, key="workspace.watch")
    enabled = tree.get("enabled", True)
    if not isinstance(enabled, bool):
        raise ConfigError(
            "Workspace watch enabled must be boolean", key="workspace.watch.enabled"
        )
    return WorkspaceWatchSettings(
        enabled, _optional_int(tree, "debounce_ms", default=200, key="workspace.watch")
    )


def _parse_search(tree: Mapping[str, object]) -> WorkspaceSearchSettings:
    reject_unknown_keys(
        tree, {"max_query_chars", "max_scan_chars"}, key="workspace.search"
    )
    defaults = WorkspaceSearchSettings()
    return WorkspaceSearchSettings(
        max_query_chars=_optional_int(
            tree,
            "max_query_chars",
            default=defaults.max_query_chars,
            key="workspace.search",
        ),
        max_scan_chars=_optional_int(
            tree,
            "max_scan_chars",
            default=defaults.max_scan_chars,
            key="workspace.search",
        ),
    )


def _parse_compose(tree: Mapping[str, object]) -> WorkspaceComposeSettings:
    names = ("max_instruction_chars", "max_reference_refs", "max_reference_chars")
    reject_unknown_keys(tree, names, key="workspace.compose")
    defaults = WorkspaceComposeSettings()
    return WorkspaceComposeSettings(
        **{
            name: _optional_int(
                tree, name, default=getattr(defaults, name), key="workspace.compose"
            )
            for name in names
        }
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
            "Workspace configuration value must be a non-empty path string",
            key=f"workspace.{name}",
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
    key: str = "workspace",
) -> int:
    value = tree.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ConfigError(
            "Workspace configuration value must be an integer",
            key=f"{key}.{name}",
            value=value,
            expected="int",
        )
    return value


def _optional_table(
    tree: Mapping[str, object],
    name: str,
    *,
    key: str,
) -> Mapping[str, object]:
    value = tree.get(name)
    if value is None:
        return {}
    if not isinstance(value, Mapping):
        raise ConfigError(
            "Workspace configuration value must be a table",
            key=f"{key}.{name}",
            value=value,
            expected="table",
        )
    normalized: dict[str, object] = {}
    for item_key, item_value in value.items():
        if not isinstance(item_key, str):
            raise ConfigError(
                "Workspace configuration table keys must be strings",
                key=f"{key}.{name}",
                value=item_key,
                expected="str",
            )
        normalized[item_key] = item_value
    return normalized


def _require_positive(value: object, *, key: str) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ConfigError(
            "Workspace setting must be positive",
            key=key,
            value=value,
            expected="positive int",
        )


def _optional_str_tuple(
    tree: Mapping[str, object],
    name: str,
    *,
    default: tuple[str, ...],
) -> tuple[str, ...]:
    value = tree.get(name)
    if value is None:
        return default
    if not isinstance(value, list):
        raise ConfigError(
            "Workspace configuration value must be a list of strings",
            key=f"workspace.{name}",
            value=value,
            expected="list[str]",
        )
    result: list[str] = []
    for item in value:
        if not isinstance(item, str) or not item:
            raise ConfigError(
                "Workspace configuration value must contain non-empty strings",
                key=f"workspace.{name}",
                value=value,
                expected="list[str]",
            )
        result.append(item)
    return tuple(result)
