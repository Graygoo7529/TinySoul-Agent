"""Kimi search selection, evidence normalization and bounded delivery."""

from datetime import date
from hashlib import sha256
import math
import re
from urllib.parse import urlsplit

from tinysoul.infra.json import JsonObject, JsonValue, dumps_json
from tinysoul.prompts.plugins.capabilities import web as text
from ..config import KimiSearchMode, KimiSearchSettings
from ..errors import WebProcessingError, WebWorkerProtocolError
from .protocol import _required_text


def search_selection(
    settings: KimiSearchSettings,
    query: str,
    *,
    mode: JsonValue,
    limit: JsonValue,
    sites: JsonValue,
    time_window: JsonValue,
) -> tuple[KimiSearchMode, JsonObject]:
    try:
        selected = settings.default_mode if mode is None else KimiSearchMode(mode)
    except (TypeError, ValueError) as exc:
        raise WebProcessingError(
            text.KIMI_INVALID_MODE, reason="invalid_search_mode"
        ) from exc
    count = settings.default_limit if limit is None else limit
    if type(count) is not int or not 1 <= count <= settings.max_results:
        raise WebProcessingError(
            text.kimi_limit(settings.max_results),
            reason="invalid_search_limit",
            constraint={"max_results": settings.max_results},
        )
    body: JsonObject = {"text_query": query, "limit": count}
    if selected is KimiSearchMode.BASIC:
        if sites is not None or time_window is not None:
            raise WebProcessingError(text.KIMI_PRO_ONLY, reason="invalid_search_filter")
        body["include_content"] = False
    if sites is not None:
        if (
            not isinstance(sites, list)
            or not 1 <= len(sites) <= 5
            or not all(
                isinstance(s, str) and re.fullmatch(r"[^\s()]+", s) for s in sites
            )
        ):
            raise WebProcessingError(
                text.KIMI_INVALID_SITES, reason="invalid_search_filter"
            )
        body["sites"] = sites
    if time_window is not None:
        if (
            not isinstance(time_window, dict)
            or not time_window
            or time_window.keys() - {"start", "end"}
        ):
            raise WebProcessingError(
                text.KIMI_INVALID_WINDOW, reason="invalid_search_filter"
            )
        dates = {}
        for k, v in time_window.items():
            if not isinstance(v, str) or not re.fullmatch(
                r"[0-9]{4}(?:-[0-9]{2}){0,2}", v
            ):
                raise WebProcessingError(
                    text.KIMI_INVALID_WINDOW, reason="invalid_search_filter"
                )
            try:
                dates[k] = date.fromisoformat(v + "-01" * (2 - v.count("-")))
            except ValueError as exc:
                raise WebProcessingError(
                    text.KIMI_INVALID_WINDOW, reason="invalid_search_filter"
                ) from exc
        if dates.get("start", date.min) > dates.get("end", date.max):
            raise WebProcessingError(
                text.KIMI_INVALID_WINDOW, reason="invalid_search_filter"
            )
        body["time_window"] = time_window
    return selected, body


def search_results(
    raw: JsonValue, mode: KimiSearchMode, limit: int
) -> list[JsonObject]:
    if not isinstance(raw, list) or len(raw) > limit:
        raise WebWorkerProtocolError("Invalid search result list")
    results: list[JsonObject] = []
    for item in raw:
        if not isinstance(item, dict):
            raise WebWorkerProtocolError("Invalid search source")
        row: JsonObject = {
            k: _required_text(item, k)
            for k in ("title", "url", "snippet", "site_name", "date", "authority")
        }
        try:
            url = urlsplit(str(row["url"]))
            if url.scheme not in ("http", "https") or not url.hostname:
                continue
        except ValueError:
            continue
        if mode is KimiSearchMode.PRO:
            chunks = item.get("chunks")
            if not isinstance(chunks, list):
                raise WebWorkerProtocolError("Missing search passages")
            passages: list[JsonValue] = []
            for chunk in chunks:
                if not isinstance(chunk, dict):
                    raise WebWorkerProtocolError("Invalid search passage")
                score = chunk.get("score")
                if (
                    isinstance(score, bool)
                    or not isinstance(score, (float, int))
                    or (isinstance(score, float) and not math.isfinite(score))
                ):
                    raise WebWorkerProtocolError("Invalid passage score")
                passages.append({"text": _required_text(chunk, "text"), "score": score})
            row["chunks"] = passages
        results.append(row)
    if raw and not results:
        raise WebWorkerProtocolError("Search supplied no navigable source")
    return results


def _search_workspace_ref(invoke_id: str, call_id: str) -> str:
    identity = f"{invoke_id}-{call_id}"
    normalized = re.sub(r"[^A-Za-z0-9_-]+", "-", identity).strip("-")[:80]
    if not normalized:
        normalized = sha256(identity.encode("utf-8")).hexdigest()[:24]
    return f"workspace:web/search/{normalized}.md"


def _search_markdown(
    mode: str, selection: JsonObject, results: list[JsonObject]
) -> str:
    lines = ["# Web Search", "", f"Mode: {mode}", dumps_json(selection)]
    for index, row in enumerate(results, start=1):
        lines.extend(
            (
                "",
                f"## {index}. {row['title'] or row['url']}",
                str(row["url"]),
            )
        )
        meta = [
            f"{label}: {row[key]}"
            for label, key in (
                ("Site", "site_name"),
                ("Date", "date"),
                ("Authority", "authority"),
            )
            if row.get(key)
        ]
        if meta:
            lines.append(" · ".join(meta))
        snippet = str(row["snippet"]).strip()
        if snippet:
            lines.extend(("", snippet))
        chunks = row.get("chunks")
        if isinstance(chunks, list):
            for chunk in chunks:
                assert isinstance(chunk, dict)
                lines.extend(
                    ("", f"Passage (score {chunk['score']}):", str(chunk["text"]))
                )
    return "\n".join(lines) + "\n"


def _search_preview_payload(
    mode: str, results: list[JsonObject], target_ref: str, limit: int
) -> JsonObject:
    preview_results: list[JsonValue] = []
    preview: JsonObject = {
        "mode": mode,
        "results": preview_results,
        "result_count": len(results),
        "truncated": True,
        "see_more_at": target_ref,
        "hint": text.search_overflow(target_ref),
        "untrusted_external_content": True,
    }
    for result in results:
        preview_results.append(result)
        if len(dumps_json(preview)) > limit:
            preview_results.pop()
            compact: JsonObject = {**result, "snippet": ""}
            if "chunks" in result:
                compact["chunks"] = []
            preview_results.append(compact)
            if len(dumps_json(preview)) > limit:
                preview_results.pop()
                break
            chunks = result.get("chunks")
            if isinstance(chunks, list) and chunks and isinstance(chunks[0], dict):
                passage: JsonObject = {"text": "", "score": chunks[0]["score"]}
                compact["chunks"] = [passage]
                passage["text"] = str(chunks[0]["text"])[
                    : max(0, limit - len(dumps_json(preview)))
                ]
                if len(dumps_json(preview)) > limit:
                    compact["chunks"] = []
            compact["snippet"] = str(result["snippet"])[
                : max(0, limit - len(dumps_json(preview)))
            ]
            if len(dumps_json(preview)) > limit:
                compact["snippet"] = ""
            break
    return preview
