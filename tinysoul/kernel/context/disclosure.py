"""Bounded navigation shared by Trace and Session, without owning their facts."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date

from tinysoul.infra.json import JsonObject, JsonValue, dumps_json, to_json_object
from tinysoul.kernel.interaction import InteractionNarrative, QuestionContent
from tinysoul.kernel.retrieval.contracts import render_search_recollection
from tinysoul.kernel.retrieval.disclosure import (
    DisclosureHint,
    DisclosureUnit,
    render_recollection,
)

from .errors import ContextContractError


def _is_search_recollection(action: object, value: object) -> bool:
    return isinstance(value, dict) and (
        value.get("searched") is True
        or (
            isinstance(action, str)
            and action.endswith(".search")
            and isinstance(value.get("selected"), list)
        )
    )


def fact_unit(
    content: Mapping[str, JsonValue],
    ref: str,
    title: str = "",
    *,
    interaction: InteractionNarrative | None = None,
) -> DisclosureUnit:
    """Project Context-owned input, Trace and Action facts before pagination."""
    title = title or str(
        content.get("role") or content.get("action") or content.get("kind") or "Context"
    )
    narrative = content.get("narrative")
    result = content.get("result", {})
    payload = result.get("payload", result) if isinstance(result, dict) else {}
    payload = payload if isinstance(payload, dict) else {}
    question = (
        QuestionContent.from_json(payload)
        if content.get("action") == "core.ask"
        and isinstance(payload, dict)
        and "question" in payload
        else None
    )
    sections: list[tuple[int, str]] = []
    if question is not None:
        interaction = InteractionNarrative(question.title, question.narrative_parts())
    if interaction is not None:
        title = interaction.title
        bodies = []
        offset = 0
        for heading, body in interaction.parts:
            sections.append((offset, heading))
            bodies.append(body)
            offset += len(body) + 1
        text = "\n".join(bodies)
    elif isinstance(narrative, str):
        header = "\n".join(
            f"{key}: {dumps_json(content[key])}"
            for key in ("action", "state", "outcome", "request")
            if key in content
        )
        text = f"{header}\n\n{narrative}" if header else narrative
    else:
        parts = []
        for key, value in content.items():
            if key in {
                "ref",
                "kind",
                "role",
                "turn_ref",
                "id",
                "reply_to",
                "answer",
                "source_state",
                "delivery",
            }:
                continue
            if (
                key == "result"
                and isinstance(value, dict)
                and value.get("inspected") is True
            ):
                body = render_recollection(value)
            elif key == "result" and _is_search_recollection(
                content.get("action"), value
            ):
                assert isinstance(value, dict)
                body = render_search_recollection(value)
            elif key == "request" and isinstance(value, dict) and (
                "continuation" in value or "cursor" in value
            ):
                filtered = {
                    name: item
                    for name, item in value.items()
                    if name not in {"continuation", "cursor"}
                }
                if not filtered:
                    continue
                body = dumps_json(filtered)
            else:
                body = value if isinstance(value, str) else dumps_json(value)
            parts.append(body if key in {"text", "content"} else f"{key}: {body}")
        text = "\n\n".join(parts)
    return DisclosureUnit(
        str(content.get("ref") or ref),
        str(content.get("title") or title),
        text,
        to_json_object(content),
        sections=tuple(sections),
    )


@dataclass(frozen=True)
class DisclosureReference:
    target: str
    relation: str = "references"
    source_day: date | None = None


@dataclass(frozen=True)
class DisclosureSearchEntry:
    ref: str
    title: str
    content: JsonObject
    source: str
    basis: str = "fact"
    references: tuple[DisclosureReference, ...] = ()
    day: date | None = None
    interaction: InteractionNarrative | None = None

    def unit(self) -> DisclosureUnit:
        return fact_unit(
            self.content, self.ref, self.title, interaction=self.interaction
        )

    def __post_init__(self) -> None:
        if (
            not self.ref
            or self.source not in {"trace", "session"}
            or self.basis not in {"fact", "interpretation"}
        ):
            raise ContextContractError(
                "Search entry requires an owned source identity and basis"
            )


def query_hint(
    ref: str,
    title: str,
    content: JsonObject,
    query: str,
) -> DisclosureHint | None:
    """Deterministic local lookup over owner-supplied semantic content."""
    unit = fact_unit(content, ref, title)
    text = " ".join(unit.text.split())
    query = " ".join(query.split())
    position = text.casefold().find(query.casefold())
    if position < 0:
        return None
    start = max(0, position - 80)
    return DisclosureHint(ref, unit.title, text[start : position + len(query) + 160])
