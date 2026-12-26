"""Two bounded projections of the same Session, under one display budget."""

from __future__ import annotations

from tinysoul.infra.tokens import excerpt_text_tokens
from tinysoul.llm.protocol.tokens import estimate_message_tokens
from tinysoul.llm.protocol.messages import UserMessage

from dataclasses import dataclass, replace
from collections import Counter

from tinysoul.infra.json import JsonObject, JsonValue, dumps_json, to_json_object
from tinysoul.kernel.interaction import QuestionContent
from tinysoul.kernel.retrieval.contracts import search_memory
from tinysoul.kernel.retrieval.disclosure import (
    compact_recollection,
    render_recollection,
)
from tinysoul.prompts.plugins import session as prompt_text

from ..errors import SessionContractError


@dataclass(frozen=True)
class SessionBackgroundItem:
    item_id: str
    content: JsonObject

    def __post_init__(self) -> None:
        if not self.item_id:
            raise SessionContractError("Background item requires an identity")
        object.__setattr__(self, "content", to_json_object(self.content))

    def render(self) -> str:
        return render_background(self.content)


@dataclass(frozen=True)
class SessionBackgroundSnapshot:
    revision: int
    items: tuple[SessionBackgroundItem, ...] = ()
    refs: tuple[str, ...] = ()
    max_tokens: int | None = None
    unclassified_count: int = 0
    day: str = ""
    navigation: tuple[JsonObject, ...] = ()
    candidates: tuple[SessionBackgroundItem, ...] = ()
    priority: tuple[str, ...] = ()
    budget_tokens: int | None = None

    def __post_init__(self) -> None:
        if type(self.revision) is not int or self.revision < 0:
            raise SessionContractError("Invalid Session projection capacity or source")
        if len(set(self.refs)) != len(self.refs):
            raise SessionContractError("Session projection has repeated history")

    def levels(self) -> tuple[int, ...]:
        visible = {
            item.item_id: int(str(item.content.get("level", 0))) for item in self.items
        }
        return tuple(visible.get(ref, 3) for ref in self.refs)

    def tokens(self) -> int:
        return sum(_cost(item.content) for item in self.items)

    def fit(
        self, budget: int | None, *, previous: SessionBackgroundSnapshot | None = None
    ) -> SessionBackgroundSnapshot:
        """Map and chronological dialogue share one token budget. Never split a Q&A."""
        if self.max_tokens is not None:
            budget = (
                min(budget, self.max_tokens) if budget is not None else self.max_tokens
            )
        head: JsonObject = {
            "kind": "session_map",
            "ref": "session:map",
            "day": self.day,
            "total_turns": len(self.refs),
            "unclassified_count": self.unclassified_count,
            "history": "session:history",
            "topics": "session:topics",
            "annotations": "session:annotations",
            "unclassified": "session:unclassified",
        }
        details: list[JsonObject] = []
        for item in self.navigation:
            candidate = to_json_object({**head, "navigation": [*details, item]})
            if budget is not None and _cost(candidate) > int(budget * 0.30):
                item = {
                    key: value
                    for key, value in item.items()
                    if key
                    in {
                        "ref",
                        "kind",
                        "title",
                        "basis",
                        "source",
                        "target",
                        "relation",
                        "turn_refs",
                    }
                }
                item["folded"] = True
                candidate = to_json_object({**head, "navigation": [*details, item]})
                if _cost(candidate) > int(budget * 0.30):
                    continue
            details.append(item)
        if details:
            head["navigation"] = [item for item in details]
        used = _cost(head)
        by_ref = {item.item_id: item for item in self.candidates}
        floors = dict(zip(previous.refs, previous.levels())) if previous else {}
        selected = {}
        for ref in self.priority:
            for level in range(floors.get(ref, 0), 3):
                content = _turn_level(by_ref[ref].content, level)
                size = _cost(content)
                if budget is None or used + size <= budget:
                    selected[ref] = SessionBackgroundItem(ref, content)
                    used += size
                    break
        items = (
            SessionBackgroundItem("session_map", head),
            *(selected[ref] for ref in self.refs if ref in selected),
        )
        return replace(self, items=items, budget_tokens=budget)


def _cost(content: JsonObject) -> int:
    return estimate_message_tokens(UserMessage.from_text(render_background(content)))


def background_action(item: JsonObject) -> JsonObject:
    """Only the Background copy is narrowed. Inspect and Search use original facts."""
    if item.get("role") not in ("agent.reason", "agent.action"):
        return item
    value = dict(item)
    params = item.get("request")
    if isinstance(params, dict):
        value["request"] = {
            k: v[:240] if isinstance(v, str) else v
            for k, v in params.items()
            if k
            in {
                "ref",
                "target_ref",
                "source_ref",
                "mode",
                "instruction",
                "view",
                "command",
                "job_id",
            }
            and isinstance(v, (str, int, bool))
        }
    result = item.get("result")
    if isinstance(result, dict) and _is_inspect(item):
        value["result"] = compact_recollection(result, max_chars=400)
    elif isinstance(result, dict) and (
        result.get("searched") is True
        or (
            str(item.get("action", "")).endswith(".search")
            and isinstance(result.get("selected"), list)
        )
    ):
        value["result_excerpt"] = search_memory(result)
        selected = result.get("selected")
        value["result"] = {"shown": result.get("shown", len(selected) if isinstance(selected, list) else 0)}
    elif isinstance(result, dict) and item.get("role") != "agent.reason":
        value["result"] = {
            k: v[:240] if isinstance(v, str) else v
            for k, v in result.items()
            if k not in {"text", "body", "source", "content", "stdout", "stderr"}
            and isinstance(v, (str, int, bool))
        }
        hits = result.get("items")
        if isinstance(hits, list):
            value["result"]["item_count"] = len(hits)
    return value


def _turn_level(content: JsonObject, level: int) -> JsonObject:
    if not level:
        return content
    raw = content.get("interactions", [])
    assert isinstance(raw, list)
    items = [i for i in raw if isinstance(i, dict)]
    actions = [i for i in items if i.get("role") in ("agent.reason", "agent.action")]
    if level == 1:
        kept = []
        for item in items:
            if item.get("role") == "agent.action":
                continue
            value = dict(item)
            if item.get("role") in ("user.input", "user.append", "agent.output"):
                text, shortened = excerpt_text_tokens(str(value.get("text", "")), 600)
                if shortened:
                    value.update(text=text, excerpted=True)
            kept.append(value)
        counts = Counter((str(a.get("action")), str(a.get("outcome"))) for a in actions)
        outcomes = ", ".join(
            f"{name} ×{count} ({outcome})" for (name, outcome), count in counts.items()
        )
        outcomes, _ = excerpt_text_tokens(outcomes, 120, head_ratio=1.0, ellipsis="...")
        return to_json_object(
            {
                **content,
                "level": 1,
                "folded": True,
                "interactions": kept,
                "action_summary": (outcomes + " · " + str(content["ref"]) + "#actions")
                if actions
                else "",
            }
        )
    inputs = " / ".join(
        str(i.get("text", ""))
        for i in items
        if i.get("role") in ("user.input", "user.append")
    )
    output = next(
        (str(i.get("text", "")) for i in items if i.get("role") == "agent.output"),
        str(content.get("status", "")),
    )
    milestones = content.get("milestones", [])
    refs = content.get("resource_refs", [])
    return to_json_object(
        {
            "kind": "session_turn",
            "ref": content["ref"],
            "day": content.get("day"),
            "local_time": content.get("local_time", ""),
            "status": content.get("status"),
            "level": 2,
            "folded": True,
            "clue": prompt_text.digest(
                excerpt_text_tokens(inputs, 80, ellipsis=" ... ")[0],
                excerpt_text_tokens(output, 120, head_ratio=0.55, ellipsis=" ... ")[0],
                sum(i.get("role") == "user.reply" for i in items),
            ),
            "milestones": [
                {
                    k: excerpt_text_tokens(str(v), 50, head_ratio=1.0, ellipsis="...")[
                        0
                    ]
                    for k, v in m.items()
                }
                for m in milestones[:3]
                if isinstance(m, dict)
            ]
            if isinstance(milestones, list)
            else [],
            "resource_refs": refs[:3] if isinstance(refs, list) else [],
        }
    )


def render_background(content: JsonObject) -> str:
    """Model narrative from owner facts; never a source for persistence."""
    if content.get("kind") == "session_map":
        count = content.get("total_turns", 0)
        lines = [
            prompt_text.map_header(
                day=str(content.get("day", "")),
                count=count if isinstance(count, int) else 0,
            )
        ]
        lines.append(
            prompt_text.unclassified_count(str(content.get("unclassified_count", 0)))
        )
        navigation = content.get("navigation", [])
        if isinstance(navigation, list):
            group = ""
            for item in navigation:
                if isinstance(item, dict):
                    label = (
                        prompt_text.RELATIONS
                        if "relation" in item
                        else prompt_text.TOPICS_NOTES
                    )
                    if label != group:
                        group = label
                        lines.append(label)
                    lines.append(
                        " · ".join(
                            str(item[key])
                            for key in (
                                "title",
                                "kind",
                                "body",
                                "basis",
                                "relation",
                                "source",
                                "target",
                                "ref",
                            )
                            if item.get(key)
                        )
                    )
                    members = item.get("turn_refs", [])
                    if item.get("folded"):
                        lines.append(prompt_text.FOLDED_NOTICE)
                    if isinstance(members, list) and members:
                        lines.append(
                            prompt_text.members(tuple(str(ref) for ref in members))
                        )
                    sources = item.get("source_refs", [])
                    if isinstance(sources, list) and sources:
                        lines.append(
                            prompt_text.referenced_content(
                                text="",
                                refs=tuple(
                                    ref for ref in sources if isinstance(ref, str)
                                ),
                            )
                        )
        return "\n".join(lines)
    lines = [
        prompt_text.turn_header(
            day=" ".join(
                str(content[key]) for key in ("day", "local_time") if content.get(key)
            ),
            status=str(content.get("status", "")),
            ref=str(content["ref"]),
        )
    ]
    failures = content.get("failures", [])
    if isinstance(failures, list):
        lines.extend(
            str(failure.get("message", ""))
            for failure in failures
            if isinstance(failure, dict)
        )
    interactions = content.get("interactions", [])
    shown_refs: set[str] = set()
    if not isinstance(interactions, list) or not interactions:
        lines.extend((str(content.get("clue", "")), prompt_text.FOLDED_NOTICE))
    else:
        labels = dict(prompt_text.INTERACTION_LABELS)
        for item in interactions:
            if not isinstance(item, dict):
                continue
            role = str(item.get("role", ""))
            if role == "agent.question":
                body = QuestionContent.from_json(item).narrative()
            elif role in {"agent.action", "agent.reason"}:
                body = prompt_text.action_result(
                    action=str(item.get("action", "")),
                    outcome=str(item.get("outcome", "")),
                    request=str(item["request_excerpt"])
                    if "request_excerpt" in item
                    else _action_fields(
                        item.get("request", {}), omit_ephemeral=True
                    ),
                    result=str(item["result_excerpt"])
                    if "result_excerpt" in item
                    else _action_fields(item.get("result", {})),
                )
            else:
                body = str(item.get("narrative", item.get("text", "")))
            failure = item.get("failure")
            if isinstance(failure, dict):
                body += "\n" + str(failure.get("feedback", failure.get("reason", "")))
            refs = item.get("attachments", item.get("references", []))
            targets: list[str] = []
            if isinstance(refs, list):
                for ref in refs:
                    if isinstance(ref, str):
                        targets.append(ref)
                    elif isinstance(ref, dict):
                        target = ref.get("target_ref", ref.get("ref"))
                        if isinstance(target, str):
                            targets.append(target)
            body = prompt_text.referenced_content(text=body, refs=tuple(targets))
            shown_refs.update(targets)
            if item.get("excerpted"):
                body += "\n" + prompt_text.EXCERPT_NOTICE
            lines.append(
                prompt_text.interaction(
                    label=labels.get(role, role),
                    ref=str(item.get("ref", "")),
                    body=body,
                )
            )
    for key in ("milestones", "resource_refs", "action_summary"):
        body = content.get(key)
        if key == "resource_refs" and isinstance(body, list):
            body = [ref for ref in body if not isinstance(ref, str) or ref not in shown_refs]
        if body:
            lines.append(f"{key}: {_action_fields(body)}")
    return "\n\n".join(lines)


def _is_inspect(value: JsonObject) -> bool:
    result = value.get("result")
    return isinstance(result, dict) and result.get("inspected") is True


def _action_fields(value: JsonValue, *, omit_ephemeral: bool = False) -> str:
    """Expose natural-language values directly while retaining named result fields."""
    if not isinstance(value, dict):
        return dumps_json(value)
    if value.get("inspected") is True:
        return render_recollection(value)
    return "\n".join(
        f"{key}:\n{body}" if isinstance(body, str) else f"{key}: {dumps_json(body)}"
        for key, body in value.items()
        if not (omit_ephemeral and key in {"continuation", "cursor"})
    )
