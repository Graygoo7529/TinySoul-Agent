"""Workspace resource metadata. File bodies remain the content authority."""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import json
from pathlib import Path

from tinysoul.infra.filesystem import atomic_write_text
from tinysoul.infra.json import JsonObject, JsonTypeError, to_json_object
from tinysoul.infra.time import CalendarDay, CalendarDayError
from ..errors import WorkspaceContractError, WorkspaceIOError, WorkspaceInvariantError
from ..refs import WorkspaceRef
from .projects import WorkspaceProjectMetadata, pinnable


def pin_refs(raw: object) -> tuple[str, ...]:
    if not isinstance(raw, list) or any(
        not isinstance(r, str) or not pinnable(r) for r in raw
    ):
        raise WorkspaceContractError("Invalid explicit pins")
    return tuple(sorted(set(raw)))


class WorkspaceResourceKind(StrEnum):
    TEXT = "text"
    IMAGE = "image"
    DOCUMENT = "document"
    BINARY = "binary"
    DIRECTORY = "directory"


@dataclass(frozen=True)
class WorkspaceResourceRecord:
    ref: str
    relative_path: str
    kind: WorkspaceResourceKind
    media_type: str
    suffix: str
    summary: str
    size: int
    mtime_ns: int
    pin_sources: tuple[str, ...] = ()
    project: WorkspaceProjectMetadata | None = None

    @property
    def pinned(self) -> bool:
        return bool(self.pin_sources)

    def __post_init__(self) -> None:
        if WorkspaceRef.parse(self.ref).relative_path != self.relative_path:
            raise WorkspaceContractError(
                "Workspace record identity disagrees with its path"
            )
        if not isinstance(self.kind, WorkspaceResourceKind):
            raise WorkspaceContractError("Workspace record kind is invalid")
        if self.project is not None and (
            self.kind is not WorkspaceResourceKind.TEXT
            or not self.ref.lower().endswith(".project.md")
            or not isinstance(self.project, WorkspaceProjectMetadata)
        ):
            raise WorkspaceContractError("Project metadata requires project Markdown")
        if not isinstance(self.pin_sources, tuple) or (
            self.pinned and not pinnable(self.ref)
        ):
            raise WorkspaceContractError("Invalid Workspace pin sources")
        for name in ("media_type", "summary"):
            if not isinstance(getattr(self, name), str) or not getattr(self, name):
                raise WorkspaceContractError("Workspace record text is invalid")
        if not isinstance(self.suffix, str):
            raise WorkspaceContractError("Workspace record metadata is invalid")
        for value in (self.size, self.mtime_ns):
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise WorkspaceContractError(
                    "Workspace file metadata must be non-negative integers"
                )

    def to_json(self) -> JsonObject:
        return {
            "ref": self.ref,
            "relative_path": self.relative_path,
            "kind": self.kind.value,
            "media_type": self.media_type,
            "suffix": self.suffix,
            "summary": self.summary,
            "size": self.size,
            "mtime_ns": self.mtime_ns,
            "pinned": self.pinned,
            "pin_sources": list(self.pin_sources),
            "project": self.project.to_json() if self.project else None,
        }

    @classmethod
    def from_json(cls, value: JsonObject) -> WorkspaceResourceRecord:
        expected = {
            "ref",
            "relative_path",
            "kind",
            "media_type",
            "suffix",
            "summary",
            "size",
            "mtime_ns",
        }
        raw = value.get("project")
        sources = value.get("pin_sources", [])
        if (
            set(value)
            not in (expected, expected | {"pinned", "pin_sources", "project"})
            or (raw is not None and not isinstance(raw, dict))
            or not isinstance(sources, list)
            or any(
                not isinstance(s, str)
                or (
                    s not in {"explicit", "inherited", "project"}
                    and not (pinnable(s) and s.lower().endswith(".project.md"))
                )
                for s in sources
            )
            or value.get("pinned", False) is not bool(sources)
        ):
            raise WorkspaceContractError(
                "Workspace resource fields do not match the storage schema"
            )
        try:
            kind = WorkspaceResourceKind(_text(value, "kind"))
        except ValueError as exc:
            raise WorkspaceContractError("Workspace resource kind is unknown") from exc
        return cls(
            ref=_text(value, "ref"),
            relative_path=_text(value, "relative_path"),
            kind=kind,
            media_type=_text(value, "media_type"),
            suffix=_text(value, "suffix"),
            summary=_text(value, "summary"),
            size=_integer(value, "size"),
            mtime_ns=_integer(value, "mtime_ns"),
            pin_sources=tuple(s for s in sources if isinstance(s, str)),
            project=WorkspaceProjectMetadata.from_json(raw)
            if raw is not None
            else None,
        )


@dataclass(frozen=True)
class WorkspaceManifest:
    day: str = ""
    resources: tuple[WorkspaceResourceRecord, ...] = ()
    schema_version: int = 6
    explicit_pins: tuple[str, ...] = ()
    skipped_pins: tuple[str, ...] = ()
    carried_from: str = ""

    def __post_init__(self) -> None:
        if type(self.schema_version) is not int or self.schema_version not in (5, 6):
            raise WorkspaceContractError("Unsupported Workspace manifest version")
        if self.explicit_pins != pin_refs(list(self.explicit_pins)):
            raise WorkspaceContractError("Workspace pins must be ordered and unique")
        if self.carried_from:
            try:
                CalendarDay.parse(self.carried_from)
            except CalendarDayError as exc:
                raise WorkspaceContractError("Invalid carry source day") from exc
        if not isinstance(self.day, str):
            raise WorkspaceContractError("Workspace day must be text")
        if self.day:
            try:
                CalendarDay.parse(self.day)
            except CalendarDayError as exc:
                raise WorkspaceContractError("Workspace day is invalid") from exc
        if not isinstance(self.resources, tuple) or any(
            not isinstance(item, WorkspaceResourceRecord) for item in self.resources
        ):
            raise WorkspaceContractError("Workspace manifest requires resource records")
        refs = [item.ref for item in self.resources]
        if len(set(refs)) != len(refs):
            raise WorkspaceContractError(
                "Workspace manifest resource identities must be unique"
            )

    def to_json(self) -> JsonObject:
        if self.schema_version == 5:
            return {
                "schema_version": 5,
                "day": self.day,
                "resources": [
                    {
                        k: v
                        for k, v in item.to_json().items()
                        if k not in {"pinned", "pin_sources", "project"}
                    }
                    for item in self.resources
                ],
            }
        return {
            "schema_version": self.schema_version,
            "day": self.day,
            "explicit_pins": list(self.explicit_pins),
            "skipped_pins": list(self.skipped_pins),
            "carried_from": self.carried_from,
            "resources": [item.to_json() for item in self.resources],
        }

    @classmethod
    def from_json(cls, value: JsonObject) -> WorkspaceManifest:
        legacy = value.get("schema_version") == 5
        fields = {"schema_version", "day", "resources"}
        if not legacy:
            fields.update(("explicit_pins", "skipped_pins", "carried_from"))
        if set(value) != fields:
            raise WorkspaceContractError(
                "Workspace manifest fields do not match the storage schema"
            )
        resources = value["resources"]
        if not isinstance(resources, list) or any(
            not isinstance(item, dict) or ("pinned" in item) == legacy
            for item in resources
        ):
            raise WorkspaceContractError("Workspace manifest resources must be objects")
        return cls(
            day=_text(value, "day"),
            schema_version=_integer(value, "schema_version"),
            explicit_pins=pin_refs(value.get("explicit_pins", [])),
            skipped_pins=pin_refs(value.get("skipped_pins", [])),
            carried_from="" if legacy else _text(value, "carried_from"),
            resources=tuple(
                WorkspaceResourceRecord.from_json(item)
                for item in resources
                if isinstance(item, dict)
            ),
        )


class WorkspaceManifestStore:
    def __init__(self, path: Path) -> None:
        self.path = path

    def load(self) -> WorkspaceManifest:
        try:
            text = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return WorkspaceManifest()
        except UnicodeError as exc:
            raise WorkspaceInvariantError(
                "Workspace index encoding is invalid"
            ) from exc
        except OSError as exc:
            raise WorkspaceIOError("Workspace index cannot be read") from exc
        try:
            raw = json.loads(text)
            if not isinstance(raw, dict):
                raise WorkspaceContractError("Workspace index must be an object")
            return WorkspaceManifest.from_json(to_json_object(raw))
        except (
            json.JSONDecodeError,
            UnicodeError,
            WorkspaceContractError,
            JsonTypeError,
        ) as exc:
            raise WorkspaceInvariantError(
                "Workspace index schema or encoding is invalid"
            ) from exc

    def save(self, manifest: WorkspaceManifest) -> None:
        try:
            atomic_write_text(
                self.path,
                json.dumps(manifest.to_json(), ensure_ascii=False, indent=2) + "\n",
            )
        except OSError as exc:
            raise WorkspaceIOError("Workspace index cannot be written") from exc


def _text(value: JsonObject, name: str) -> str:
    item = value.get(name)
    if not isinstance(item, str):
        raise WorkspaceContractError("Workspace metadata field must be text")
    return item


def _integer(value: JsonObject, name: str) -> int:
    item = value.get(name)
    if isinstance(item, bool) or not isinstance(item, int):
        raise WorkspaceContractError("Workspace metadata field must be an integer")
    return item
