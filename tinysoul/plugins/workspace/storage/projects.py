"""Project Markdown describes a working directory; it never mounts a tree."""

from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path
import re

import yaml

from tinysoul.infra.json import JsonObject
from tinysoul.infra.references import (
    ReferenceError,
    markdown_references,
    relative_reference,
)
from tinysoul.prompts.plugins import workspace as prompts
from ..errors import WorkspaceContractError
from ..refs import WorkspaceRef


def pinnable(ref: str) -> bool:
    if "#" in ref:
        return False
    try:
        parts = WorkspaceRef.parse(ref).path.parts
    except WorkspaceContractError:
        return False
    return parts[0].lower() not in {"jobs", "connections"} and all(
        part.lower() != ".tinysoul" for part in parts
    )


@dataclass(frozen=True)
class WorkspaceExternalRoot:
    key: str
    path: str
    exists: bool

    def __post_init__(self) -> None:
        if (
            not re.fullmatch(r"[a-zA-Z0-9_-]{1,32}", self.key)
            or "\0" in self.path
            or not Path(self.path).is_absolute()
        ):
            raise WorkspaceContractError("Invalid project root")

    def refresh(self) -> WorkspaceExternalRoot:
        try:
            return replace(self, exists=Path(self.path).is_dir())
        except OSError:
            return replace(self, exists=False)


@dataclass(frozen=True)
class WorkspaceProjectMetadata:
    title: str
    roots: tuple[WorkspaceExternalRoot, ...]
    linked_refs: tuple[str, ...]
    diagnostic: str = ""

    @property
    def status(self) -> str:
        return "invalid_frontmatter" if self.diagnostic else "valid"

    def to_json(self) -> JsonObject:
        return {
            "title": self.title,
            "status": self.status,
            "diagnostic": self.diagnostic,
            "roots": [
                {"key": root.key, "path": root.path, "exists": root.exists}
                for root in self.roots
            ],
            "linked_refs": list(self.linked_refs),
        }

    @classmethod
    def from_json(cls, value: JsonObject) -> WorkspaceProjectMetadata:
        title, diagnostic = value.get("title"), value.get("diagnostic")
        raw, refs = value.get("roots"), value.get("linked_refs")
        if (
            not isinstance(title, str)
            or not title
            or not isinstance(diagnostic, str)
            or not isinstance(raw, list)
            or len(raw) > 16
            or not isinstance(refs, list)
            or len(refs) > 64
        ):
            raise WorkspaceContractError("Invalid project metadata")
        roots = []
        for item in raw:
            if not isinstance(item, dict):
                raise WorkspaceContractError("Invalid project root")
            key, path, exists = item.get("key"), item.get("path"), item.get("exists")
            if (
                not isinstance(key, str)
                or not isinstance(path, str)
                or type(exists) is not bool
            ):
                raise WorkspaceContractError("Invalid project root fields")
            roots.append(WorkspaceExternalRoot(key, path, exists))
        links = tuple(ref for ref in refs if isinstance(ref, str) and pinnable(ref))
        project = cls(title, tuple(roots), links, diagnostic)
        if (
            len(links) != len(refs)
            or project.status != value.get("status")
            or len(set(links)) != len(links)
            or len({root.key for root in roots}) != len(roots)
        ):
            raise WorkspaceContractError("Invalid project links or status")
        return project


def read_project(path: Path, ref: str, limit: int) -> WorkspaceProjectMetadata:
    fallback = path.name[: -len(".project.md")] or path.name
    try:
        with path.open(encoding="utf-8-sig") as stream:
            text = stream.read(limit + 1)
    except UnicodeError:
        return WorkspaceProjectMetadata(fallback, (), (), prompts.PROJECT_INVALID)
    if len(text) > limit:
        return WorkspaceProjectMetadata(fallback, (), (), prompts.PROJECT_TOO_LONG)
    header = ""
    body = text
    diagnostic = ""
    if text.startswith("---\n"):
        end = re.search(r"(?m)^---[ \t]*$", text[4:])
        if end is None:
            diagnostic = prompts.PROJECT_INVALID
        else:
            header, body = text[4 : 4 + end.start()], text[4 + end.end() :]
    heading = re.search(r"(?m)^#[ \t]+(.+)$", body)
    title = (heading.group(1).strip() if heading else "") or fallback
    roots: list[WorkspaceExternalRoot] = []
    links: list[str] = []
    try:
        fields = yaml.safe_load(header)
        if fields is None:
            fields = {}
        if not isinstance(fields, dict) or set(fields) - {"title", "roots", "pins"}:
            raise WorkspaceContractError("Invalid project fields")
        name, paths, pins = (
            fields.get("title", title),
            fields.get("roots", {}),
            fields.get("pins", []),
        )
        if (
            not isinstance(name, str)
            or not name.strip()
            or not isinstance(paths, dict)
            or len(paths) > 16
            or not isinstance(pins, list)
        ):
            raise WorkspaceContractError("Invalid project field types")
        for key, value in paths.items():
            if not isinstance(key, str) or not isinstance(value, str):
                raise WorkspaceContractError("Invalid project root")
            roots.append(
                WorkspaceExternalRoot(key, Path(value).as_posix(), False).refresh()
            )
        for pin in pins:
            if not isinstance(pin, str) or not pinnable(pin):
                raise WorkspaceContractError("Invalid project pin")
            links.append(pin)
        title = name.strip()
    except (WorkspaceContractError, yaml.YAMLError, ValueError, RecursionError):
        diagnostic = prompts.PROJECT_INVALID
        roots.clear()
        links.clear()
    source = WorkspaceRef.parse(ref).relative_path
    for reference in markdown_references(body, images=True):
        try:
            target = relative_reference(
                reference.target, source_path=source, prefix="workspace:"
            )
        except ReferenceError:
            continue
        resource = target.partition("#")[0]
        if pinnable(resource):
            links.append(resource)
    return WorkspaceProjectMetadata(
        title,
        tuple(roots),
        tuple(dict.fromkeys(r for r in links if r != ref))[:64],
        diagnostic,
    )
