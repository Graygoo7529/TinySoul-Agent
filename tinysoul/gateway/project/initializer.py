"""Initialize or reset an editable TinySoul project from package resources."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from importlib.resources import files
from importlib.resources.abc import Traversable
from pathlib import Path, PurePosixPath
import shutil
import tempfile
import os
from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from tinysoul.infra.config.sources.toml_file import ConfigFileToml
from tinysoul.agent.config import AgentSettings

from ..errors import ProjectInitializationError
from ..endpoint.auth import generated_auth_text

_INITIAL_PROJECT_DIRECTORIES = ("memory",)


def detect_local_iana_timezone() -> str:
    local = Path("/etc/localtime")
    candidates = [os.environ.get("TZ", "")]
    if local.is_symlink():
        candidates.append(local.resolve().as_posix().partition("/zoneinfo/")[2])
    zone = datetime.now().astimezone().tzinfo
    if isinstance(zone, ZoneInfo) and zone.key:
        candidates.append(zone.key)
    for candidate in candidates:
        if candidate:
            try:
                ZoneInfo(candidate)
                return candidate
            except (ZoneInfoNotFoundError, ValueError):
                continue
    return AgentSettings.timezone


class ProjectConfigProfile(StrEnum):
    """Packaged configuration sets available during project initialization."""

    STANDARD = "standard"
    DEVELOPMENT = "development"


@dataclass(frozen=True)
class ProjectInitializationOutcome:
    """Result of one successful project template installation."""

    root: Path
    file_count: int
    config_profile: ProjectConfigProfile

    def __post_init__(self) -> None:
        if not isinstance(self.root, Path) or not self.root.is_absolute():
            raise ProjectInitializationError(
                "Initialized project root must be absolute"
            )
        if (
            isinstance(self.file_count, bool)
            or not isinstance(self.file_count, int)
            or self.file_count <= 0
        ):
            raise ProjectInitializationError("Initialized project must contain files")
        if not isinstance(self.config_profile, ProjectConfigProfile):
            raise ProjectInitializationError(
                "Initialized project config profile is invalid"
            )


@dataclass(frozen=True)
class ProjectResetOutcome:
    """Result of one successful project template reset."""

    root: Path
    file_count: int
    config_profile: ProjectConfigProfile
    env_preserved: bool
    auth_preserved: bool

    def __post_init__(self) -> None:
        if not isinstance(self.root, Path) or not self.root.is_absolute():
            raise ProjectInitializationError("Reset project root must be absolute")
        if (
            isinstance(self.file_count, bool)
            or not isinstance(self.file_count, int)
            or self.file_count <= 0
        ):
            raise ProjectInitializationError("Reset project must contain files")
        if not isinstance(self.config_profile, ProjectConfigProfile):
            raise ProjectInitializationError("Reset project config profile is invalid")
        if not isinstance(self.env_preserved, bool):
            raise ProjectInitializationError(
                "Reset project env preservation state is invalid"
            )
        if not isinstance(self.auth_preserved, bool):
            raise ProjectInitializationError(
                "Reset project auth preservation state is invalid"
            )


class ProjectInitializer:
    """Copy the package-owned project template into one empty target."""

    def initialize(
        self,
        target: Path,
        *,
        config_profile: ProjectConfigProfile = ProjectConfigProfile.STANDARD,
    ) -> ProjectInitializationOutcome:
        if not isinstance(target, Path):
            raise ProjectInitializationError(
                "Project initialization target must be a path"
            )
        if not isinstance(config_profile, ProjectConfigProfile):
            raise ProjectInitializationError("Project config profile is invalid")
        expanded = target.expanduser()
        if expanded.is_symlink():
            raise ProjectInitializationError(
                f"Project initialization target cannot be a symlink: {expanded}"
            )
        root = expanded.resolve()
        existed = root.exists()
        if existed:
            if root.is_symlink() or not root.is_dir():
                raise ProjectInitializationError(
                    f"Project initialization target must be a directory: {root}"
                )
            try:
                if next(root.iterdir(), None) is not None:
                    raise ProjectInitializationError(
                        f"Project initialization target must be empty: {root}"
                    )
            except OSError as exc:
                raise ProjectInitializationError(
                    f"Failed to inspect project initialization target: {exc}"
                ) from exc

        resources = _packaged_project_files(config_profile)
        staging = _stage_project(
            root,
            resources,
            operation="initialization",
            prefix="init",
        )
        try:
            config = ConfigFileToml(staging / "configs" / "agent.toml")
            zone = detect_local_iana_timezone()
            if zone != AgentSettings.timezone:
                config.set_value("agent.timezone", zone)
                config.save()
            (staging / ".auth").write_text(
                generated_auth_text(), encoding="utf-8", newline="\n"
            )
        except OSError as exc:
            shutil.rmtree(staging, ignore_errors=True)
            raise ProjectInitializationError(
                f"Failed to create project auth file: {exc}"
            ) from exc

        try:
            if existed:
                root.rmdir()
            staging.replace(root)
        except OSError as exc:
            if existed and not root.exists():
                try:
                    root.mkdir(parents=True, exist_ok=True)
                except OSError:
                    pass
            raise ProjectInitializationError(
                f"Failed to initialize TinySoul project: {exc}"
            ) from exc
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)

        return ProjectInitializationOutcome(
            root=root,
            file_count=len(resources),
            config_profile=config_profile,
        )


class ProjectResetter:
    """Replace one existing TinySoul project while retaining local credentials."""

    def reset(
        self,
        target: Path,
        *,
        config_profile: ProjectConfigProfile = ProjectConfigProfile.STANDARD,
    ) -> ProjectResetOutcome:
        if not isinstance(target, Path):
            raise ProjectInitializationError("Project reset target must be a path")
        if not isinstance(config_profile, ProjectConfigProfile):
            raise ProjectInitializationError("Project config profile is invalid")
        expanded = target.expanduser()
        if expanded.is_symlink():
            raise ProjectInitializationError(
                f"Project reset target cannot be a symlink: {expanded}"
            )
        root = expanded.resolve()
        if not root.exists() or not root.is_dir():
            raise ProjectInitializationError(
                f"Project reset target must be an existing directory: {root}"
            )
        project_file = root / "tinysoul.toml"
        if project_file.is_symlink() or not project_file.is_file():
            raise ProjectInitializationError(
                f"Project reset target is not a TinySoul project: {root}"
            )
        try:
            cwd = Path.cwd().resolve()
        except OSError as exc:
            raise ProjectInitializationError(
                f"Failed to inspect the current directory before project reset: {exc}"
            ) from exc
        if cwd == root or root in cwd.parents:
            raise ProjectInitializationError(
                "Project reset must be run from outside the target directory"
            )

        env_path = root / ".env"
        env_bytes: bytes | None = None
        if env_path.is_symlink():
            raise ProjectInitializationError(
                f"Project env file cannot be a symlink during reset: {env_path}"
            )
        if env_path.exists():
            if not env_path.is_file():
                raise ProjectInitializationError(
                    f"Project env path must be a file during reset: {env_path}"
                )
            try:
                env_bytes = env_path.read_bytes()
            except OSError as exc:
                raise ProjectInitializationError(
                    f"Failed to preserve project env file: {exc}"
                ) from exc

        auth_path = root / ".auth"
        auth_bytes: bytes | None = None
        if auth_path.is_symlink():
            raise ProjectInitializationError(
                f"Project auth file cannot be a symlink during reset: {auth_path}"
            )
        if auth_path.exists():
            if not auth_path.is_file():
                raise ProjectInitializationError(
                    f"Project auth path must be a file during reset: {auth_path}"
                )
            try:
                auth_bytes = auth_path.read_bytes()
            except OSError as exc:
                raise ProjectInitializationError(
                    f"Failed to preserve project auth file: {exc}"
                ) from exc

        resources = _packaged_project_files(config_profile)
        staging = _stage_project(
            root,
            resources,
            operation="reset",
            prefix="reset-new",
        )
        backup: Path | None = None
        backup_has_previous_project = False
        installed = False
        try:
            if env_bytes is not None:
                (staging / ".env").write_bytes(env_bytes)
            if auth_bytes is not None:
                (staging / ".auth").write_bytes(auth_bytes)
            backup = Path(
                tempfile.mkdtemp(
                    prefix=f".{root.name}.tinysoul-reset-old-",
                    dir=root.parent,
                )
            )
            backup.rmdir()
            root.replace(backup)
            backup_has_previous_project = True
            try:
                staging.replace(root)
                installed = True
            except OSError as install_exc:
                try:
                    backup.replace(root)
                    backup_has_previous_project = False
                except OSError as rollback_exc:
                    raise ProjectInitializationError(
                        "Failed to install reset TinySoul project and restore the "
                        f"previous project at {root}; previous data remains at "
                        f"{backup}: {rollback_exc}"
                    ) from install_exc
                raise ProjectInitializationError(
                    f"Failed to install reset TinySoul project: {install_exc}"
                ) from install_exc
            try:
                shutil.rmtree(backup)
                backup = None
                backup_has_previous_project = False
            except OSError as exc:
                raise ProjectInitializationError(
                    "TinySoul project was reset, but the previous project could not "
                    f"be removed from {backup}: {exc}"
                ) from exc
        except ProjectInitializationError:
            raise
        except OSError as exc:
            raise ProjectInitializationError(
                f"Failed to reset TinySoul project: {exc}"
            ) from exc
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)
            if (
                backup is not None
                and not installed
                and not backup_has_previous_project
                and backup.exists()
            ):
                shutil.rmtree(backup, ignore_errors=True)

        return ProjectResetOutcome(
            root=root,
            file_count=len(resources),
            config_profile=config_profile,
            env_preserved=env_bytes is not None,
            auth_preserved=auth_bytes is not None,
        )


def _packaged_project_files(
    config_profile: ProjectConfigProfile,
) -> tuple[tuple[PurePosixPath, Traversable], ...]:
    assets = files("tinysoul.assets")
    common = assets.joinpath("common")
    profile = assets.joinpath(config_profile.value)
    if not common.is_dir() or not profile.is_dir():
        raise ProjectInitializationError(
            "Packaged TinySoul common or profile assets are missing"
        )
    resources = (*_template_files(common), *_template_files(profile))
    if not resources:
        raise ProjectInitializationError("Packaged TinySoul project template is empty")
    by_path: dict[PurePosixPath, Traversable] = {}
    for relative, resource in resources:
        if relative in by_path:
            raise ProjectInitializationError(
                f"Packaged project asset path is duplicated: {relative}"
            )
        by_path[relative] = resource
    required = {
        PurePosixPath(path)
        for path in ("tinysoul.toml", "README.md", ".gitignore", ".env.example")
    }
    if not required.issubset(by_path) or any(
        not any(path.parts[0] == directory for path in by_path)
        for directory in ("configs", "home")
    ):
        raise ProjectInitializationError(
            "Packaged TinySoul project template is incomplete"
        )
    return tuple(sorted(by_path.items(), key=lambda item: item[0].as_posix()))


def _stage_project(
    root: Path,
    resources: tuple[tuple[PurePosixPath, Traversable], ...],
    *,
    operation: str,
    prefix: str,
) -> Path:
    staging: Path | None = None
    try:
        root.parent.mkdir(parents=True, exist_ok=True)
        staging = Path(
            tempfile.mkdtemp(
                prefix=f".{root.name}.tinysoul-{prefix}-",
                dir=root.parent,
            )
        )
        for relative in _INITIAL_PROJECT_DIRECTORIES:
            (staging / relative).mkdir(parents=True, exist_ok=True)
        for relative, resource in resources:
            destination = staging.joinpath(*relative.parts)
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(resource.read_bytes())
    except OSError as exc:
        if staging is not None and staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        raise ProjectInitializationError(
            f"Failed to prepare project {operation} directory: {exc}"
        ) from exc
    if staging is None:
        raise ProjectInitializationError("Project staging directory was not created")
    return staging


def _template_files(
    root: Traversable,
    prefix: PurePosixPath = PurePosixPath(),
) -> tuple[tuple[PurePosixPath, Traversable], ...]:
    result: list[tuple[PurePosixPath, Traversable]] = []
    try:
        children = sorted(root.iterdir(), key=lambda item: item.name)
    except OSError as exc:
        raise ProjectInitializationError(
            f"Failed to inspect packaged TinySoul project template: {exc}"
        ) from exc
    for child in children:
        relative = prefix / child.name
        if child.is_dir():
            result.extend(_template_files(child, relative))
        elif child.is_file():
            result.append((relative, child))
        else:
            raise ProjectInitializationError(
                f"Unsupported packaged project template entry: {relative}"
            )
    return tuple(result)
