"""Archive date index; the day coordinator owns serialization."""

from __future__ import annotations
from dataclasses import dataclass, replace
from enum import StrEnum
import json
from pathlib import Path
from tinysoul.infra.filesystem import read_text_prefix, atomic_write_text
from tinysoul.infra.json import JsonObject, to_json_object
from tinysoul.infra.time import CalendarDay, CalendarDayError
from .errors import ArchiveInvariantError

_CATALOG_SCHEMA_VERSION = 2
_CATALOG_FIELDS = {"schema_version", "entries"}
_CATALOG_ENTRY_FIELDS = {"day", "archive_name"}
_MAX_CATALOG_CHARS = 4 * 1024 * 1024


class Retention(StrEnum):
    KEPT = "kept"
    RETIRING = "retiring"
    REMOVED = "removed"

    def at(self, age: int, days: int) -> Retention:
        if self is Retention.KEPT and 0 < days <= age:
            return Retention.RETIRING
        return self


@dataclass(frozen=True)
class ArchiveEntry:
    name: str
    retained_from: CalendarDay | None
    workspace: Retention = Retention.KEPT
    trash: Retention = Retention.KEPT

    def expire(
        self, active: CalendarDay, workspace_days: int, trash_days: int
    ) -> ArchiveEntry:
        if self.retained_from is None:
            return self
        age = (active.value - self.retained_from.value).days
        return replace(
            self,
            workspace=self.workspace.at(age, workspace_days),
            trash=self.trash.at(age, trash_days),
        )


class ArchiveCatalog:
    def __init__(self, archive_root: Path) -> None:
        self._archive_root = archive_root

    def load(self) -> dict[CalendarDay, ArchiveEntry]:
        path = self._archive_root / "catalog.json"
        if path.is_symlink() or path.is_junction():
            raise ArchiveInvariantError("Daily archive catalog cannot be redirected")
        if not path.exists():
            return {}
        try:
            read = read_text_prefix(path, max_chars=_MAX_CATALOG_CHARS)
        except (OSError, UnicodeError) as exc:
            raise ArchiveInvariantError(
                f"Failed to read Daily archive catalog: {type(exc).__name__}"
            ) from exc
        if read.truncated:
            raise ArchiveInvariantError("Daily archive catalog is too large")
        try:
            raw = json.loads(read.text)
            value = to_json_object(raw)
        except (json.JSONDecodeError, TypeError) as exc:
            raise ArchiveInvariantError(
                "Daily archive catalog is not valid JSON"
            ) from exc
        if set(value) != _CATALOG_FIELDS:
            raise ArchiveInvariantError("Daily archive catalog fields are invalid")
        version = value.get("schema_version")
        if type(version) is not int or version not in (1, _CATALOG_SCHEMA_VERSION):
            raise ArchiveInvariantError("Daily archive catalog schema is unsupported")
        entries = value.get("entries")
        if not isinstance(entries, list):
            raise ArchiveInvariantError("Daily archive catalog entries are invalid")
        fields = _CATALOG_ENTRY_FIELDS
        if version == 2:
            fields = fields | {"retained_from", "workspace", "trash"}
        result: dict[CalendarDay, ArchiveEntry] = {}
        for entry in entries:
            if not isinstance(entry, dict) or set(entry) != fields:
                raise ArchiveInvariantError("Daily archive catalog entry is invalid")
            day_value = entry.get("day")
            archive_name = entry.get("archive_name")
            if not isinstance(day_value, str):
                raise ArchiveInvariantError(
                    "Daily archive catalog entry day is invalid"
                )
            if (
                not isinstance(archive_name, str)
                or not archive_name
                or Path(archive_name).name != archive_name
                or archive_name.startswith(".")
            ):
                raise ArchiveInvariantError(
                    "Daily archive catalog entry archive_name is invalid"
                )
            try:
                day = CalendarDay.parse(day_value)
            except (CalendarDayError, TypeError) as exc:
                raise ArchiveInvariantError(
                    "Daily archive catalog entry day is invalid"
                ) from exc
            if day in result:
                raise ArchiveInvariantError(
                    f"Multiple archives claim one Business Day: {day}"
                )
            if version == 1:
                result[day] = ArchiveEntry(archive_name, None)
                continue
            start = entry["retained_from"]
            if not isinstance(start, str):
                raise ArchiveInvariantError("Invalid archive retention day")
            try:
                retained_from = CalendarDay.parse(start)
                workspace = Retention(entry["workspace"])
                trash = Retention(entry["trash"])
            except (CalendarDayError, TypeError, ValueError) as exc:
                raise ArchiveInvariantError("Invalid archive retention fields") from exc
            if retained_from <= day:
                raise ArchiveInvariantError("Retention must begin after the source day")
            result[day] = ArchiveEntry(archive_name, retained_from, workspace, trash)
        return result

    def record(
        self,
        day: CalendarDay,
        archive_name: str,
        published: CalendarDay,
    ) -> None:
        entries = self.load()
        previous = entries.get(day)
        if previous is not None and (
            previous.name != archive_name
            or previous.workspace is not Retention.KEPT
            or previous.trash is not Retention.KEPT
        ):
            raise ArchiveInvariantError(
                f"Multiple archives claim one Business Day: {day}"
            )
        # V1 has no publication day. Grant a full window once, not on every
        # restart. A pending final rename may itself be resumed on a later day.
        for key, entry in entries.items():
            if entry.retained_from is None:
                entries[key] = replace(entry, retained_from=published)
        entries[day] = ArchiveEntry(archive_name, published)
        self.save(entries)

    def save(self, entries: dict[CalendarDay, ArchiveEntry]) -> None:
        if any(e.retained_from is None or e.retained_from <= day for day, e in entries.items()):
            raise ArchiveInvariantError("Invalid retention start in archive catalog")
        value: JsonObject = {
            "schema_version": _CATALOG_SCHEMA_VERSION,
            "entries": [
                {
                    "day": str(day),
                    "archive_name": entry.name,
                    "retained_from": str(entry.retained_from),
                    "workspace": entry.workspace.value,
                    "trash": entry.trash.value,
                }
                for day, entry in sorted(entries.items())
            ],
        }
        text = json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
        if len(text) > _MAX_CATALOG_CHARS:
            raise ArchiveInvariantError("Daily archive catalog is too large")
        try:
            atomic_write_text(self._archive_root / "catalog.json", text)
        except OSError as exc:
            raise ArchiveInvariantError(
                f"Failed to write Daily archive catalog: {type(exc).__name__}"
            ) from exc
