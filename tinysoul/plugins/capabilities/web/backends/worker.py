"""Fixed subprocess worker for Web search and page extraction."""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import cast
from urllib.parse import urlsplit

from lxml import etree, html

from tinysoul.infra import JsonObject, dumps_json, to_json_object
from tinysoul.infra.network import network_from_environment
from tinysoul.infra.process import cmd_script
from tinysoul.prompts.plugins.capabilities import web as prompt_text

from ..config import KimiSearchMode
from ..errors import WebProcessingError, WebWorkerProtocolError
from ..operations.search import search_results
from .kimi import post_tool
from .network import (
    FetchedPage,
    fetch_public_page,
    fetch_public_image,
    public_https_target,
)


def main() -> int:
    response: JsonObject
    try:
        request = _request()
        operation = _required_string(request, "operation")
        if operation == "search_by_kimi":
            response = _search_by_kimi(request)
        elif operation == "fetch_with_kimi":
            response = _fetch_kimi(request)
        elif operation == "discover_pages":
            response = _discover_pages(request)
        elif operation == "download":
            data = fetch_public_image(
                _required_string(request, "url"),
                network=network_from_environment(os.environ),
                max_bytes=_required_positive_int(request, "max_source_bytes"),
                timeout_seconds=_required_positive_int(
                    request, "request_timeout_seconds"
                ),
                max_redirects=_required_non_negative_int(request, "max_redirects"),
                user_agent=_required_string(request, "user_agent"),
            )
            (Path(_required_string(request, "output_path")) / "download").write_bytes(
                data
            )
            response = {"ok": True, "size": len(data)}
        elif operation in {"fetch_with_defuddle", "fetch_with_trafilatura"}:
            response = _fetch(request, operation=operation)
        else:
            response = _failure(
                "unsupported_operation", prompt_text.WEB_OPERATION_IS_UNSUPPORTED
            )
    except WebProcessingError as exc:
        response = _failure(exc.reason, str(exc), payload=exc.payload)
    except (ImportError, ModuleNotFoundError):
        response = _failure(
            "dependency_unavailable",
            prompt_text.WEB_WORKER_DEPENDENCY_IS_UNAVAILABLE,
        )
    except Exception as exc:
        # The fixed worker boundary reports unexpected implementation failures
        # without presenting them as invalid page content or leaking raw errors.
        response = _failure(
            "worker_failed",
            prompt_text.WEB_WORKER_COULD_NOT_COMPLETE_THE_REQUEST,
            payload={"error_type": type(exc).__name__},
        )
    sys.stdout.write(dumps_json(response))
    return 0 if response.get("ok") is True else 1


def _kimi_request(request: JsonObject, tool: str, body: JsonObject) -> JsonObject:
    return post_tool(
        _required_string(request, "base_url"),
        tool,
        body,
        timeout=_required_positive_int(request, "timeout_seconds"),
        max_bytes=_required_positive_int(request, "max_source_bytes"),
    )


def _search_by_kimi(request: JsonObject) -> JsonObject:
    selected = KimiSearchMode(_required_string(request, "mode"))
    body = to_json_object(request["selection"])
    limit = _required_positive_int(body, "limit")
    body["timeout_seconds"] = _required_positive_int(request, "timeout_seconds")
    raw = _kimi_request(
        request, "search_pro" if selected is KimiSearchMode.PRO else "search", body
    )
    try:
        results = search_results(raw.get("search_results"), selected, limit)
    except WebWorkerProtocolError as exc:
        raise WebProcessingError(
            prompt_text.KIMI_INVALID_RESPONSE, reason="provider_protocol_invalid"
        ) from exc
    response = to_json_object({"ok": True, "results": results})
    maximum = _required_positive_int(request, "max_result_chars")
    if len(dumps_json(response)) > maximum:
        raise WebProcessingError(
            prompt_text.search_result_too_large(limit=maximum),
            reason="result_chars_limit_exceeded",
        )
    return response


def _fetch_kimi(request: JsonObject) -> JsonObject:
    url = public_https_target(_required_string(request, "url"))
    raw = _kimi_request(request, "fetch", {"url": url})
    body, title, source = raw.get("markdown"), raw.get("title"), raw.get("url")
    if (
        not isinstance(body, str)
        or not isinstance(title, str)
        or not isinstance(source, str)
    ):
        raise WebProcessingError(
            prompt_text.KIMI_INVALID_RESPONSE, reason="provider_protocol_invalid"
        )
    return _stage_markdown(
        request,
        title=title or urlsplit(url).hostname or url,
        source=source,
        body=body,
        extractor="kimi",
    )


def _discover_pages(request: JsonObject) -> JsonObject:
    from .discovery import DiscoveryRequest, discover_pages

    network = network_from_environment(os.environ)

    max_result_chars = _required_positive_int(request, "max_result_chars")
    result = asyncio.run(
        discover_pages(
            DiscoveryRequest(
                start_url=_required_string(request, "start_url"),
                max_visit_depth=_required_non_negative_int(
                    request,
                    "max_visit_depth",
                ),
                include_globs=_required_string_tuple(request, "include_globs"),
                exclude_globs=_required_string_tuple(request, "exclude_globs"),
                max_pages=_required_positive_int(request, "max_pages"),
                max_candidates=_required_positive_int(request, "max_candidates"),
                max_links_per_page=_required_positive_int(
                    request,
                    "max_links_per_page",
                ),
                max_concurrency=_required_positive_int(
                    request,
                    "max_concurrency",
                ),
                max_tasks_per_minute=_required_positive_int(
                    request,
                    "max_tasks_per_minute",
                ),
                max_request_retries=_required_non_negative_int(
                    request,
                    "max_request_retries",
                ),
                max_crawl_seconds=_required_positive_int(
                    request,
                    "max_crawl_seconds",
                ),
                max_source_bytes=_required_positive_int(
                    request,
                    "max_source_bytes",
                ),
                request_timeout_seconds=_required_positive_int(
                    request,
                    "request_timeout_seconds",
                ),
                max_redirects=_required_positive_int(request, "max_redirects"),
                user_agent=_required_string(request, "user_agent"),
                allow_query_links=_required_bool(request, "allow_query_links"),
            ),
            network=network,
        )
    )
    if len(dumps_json(result)) > max_result_chars:
        raise WebProcessingError(
            prompt_text.discovery_result_too_large(limit=max_result_chars),
            reason="result_chars_limit_exceeded",
        )
    return {"ok": True, **result}


def _fetch(request: JsonObject, *, operation: str) -> JsonObject:
    output_path = Path(_required_string(request, "output_path"))
    output_path.mkdir(parents=True, exist_ok=True)
    page = fetch_public_page(
        _required_string(request, "url"),
        network=network_from_environment(os.environ),
        max_bytes=_required_positive_int(request, "max_source_bytes"),
        timeout_seconds=_required_positive_int(request, "request_timeout_seconds"),
        max_redirects=_required_positive_int(request, "max_redirects"),
        user_agent=_required_string(request, "user_agent"),
    )
    max_output_chars = _required_positive_int(request, "max_output_chars")
    if operation == "fetch_with_defuddle":
        title, body = _extract_with_defuddle(
            page,
            output_path=output_path,
            executable=_required_string(request, "defuddle_executable"),
            max_output_chars=max_output_chars,
        )
        extractor = "defuddle"
    else:
        title, body = _extract_with_trafilatura(page)
        extractor = "trafilatura"
    return _stage_markdown(
        request, title=title, source=page.final_url, body=body, extractor=extractor
    )


def _stage_markdown(
    request: JsonObject, *, title: str, source: str, body: str, extractor: str
) -> JsonObject:
    max_output_chars = _required_positive_int(request, "max_output_chars")
    if not body.strip():
        raise WebProcessingError(
            prompt_text.WEB_EXTRACTOR_DID_NOT_PRODUCE_READABLE_CONTENT,
            reason="no_usable_output",
        )
    markdown = _document_markdown(
        title=title,
        source_url=source,
        extractor=extractor,
        body=body,
    )
    if len(markdown) > max_output_chars:
        raise WebProcessingError(
            prompt_text.markdown_too_large(
                actual=len(markdown), limit=max_output_chars
            ),
            reason="output_chars_limit_exceeded",
        )
    document = Path(_required_string(request, "output_path")) / "document.md"
    document.write_bytes(markdown.encode("utf-8"))
    excerpt = _excerpt(body, _required_positive_int(request, "max_excerpt_chars"))
    return {
        "ok": True,
        "markdown_file": document.name,
        "extractor": extractor,
        "title": title,
        "excerpt": excerpt,
        "content_chars": len(markdown),
        "remote_image_count": _remote_image_count(markdown),
        "warning_codes": [],
    }


def _extract_with_trafilatura(page: FetchedPage) -> tuple[str, str]:
    import trafilatura

    try:
        body = trafilatura.extract(
            page.html,
            url=page.final_url,
            output_format="markdown",
            include_links=True,
            include_images=True,
            include_tables=True,
        )
    # Third-party extractor exception types are not a stable public contract.
    except Exception as exc:
        raise WebProcessingError(
            prompt_text.TRAFILATURA_COULD_NOT_EXTRACT_THE_FETCHED_PAGE,
            reason="extractor_failed",
            payload={"error_type": type(exc).__name__},
        ) from exc
    return _html_title(page.html, page.final_url), body or ""


def _extract_with_defuddle(
    page: FetchedPage,
    *,
    output_path: Path,
    executable: str,
    max_output_chars: int,
) -> tuple[str, str]:
    source = output_path / "source.html"
    result = output_path / "defuddle.json"
    source.write_text(page.html, encoding="utf-8")
    argv = [
        executable,
        "parse",
        str(source),
        "--markdown",
        "--json",
        "--output",
        str(result),
    ]
    native = (
        cmd_script(os.environ.get("COMSPEC", "cmd.exe"), executable, tuple(argv[1:]))
        if os.name == "nt" and Path(executable).suffix.lower() in {".cmd", ".bat"}
        else None
    )
    completed = subprocess.run(
        native.text if native is not None else argv,
        executable=native.executable if native is not None else None,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
        shell=False,
    )
    if completed.returncode != 0 or not result.is_file():
        raise WebProcessingError(
            prompt_text.DEFUDDLE_COULD_NOT_EXTRACT_THE_FETCHED_PAGE,
            reason="extractor_failed",
        )
    value = _read_bounded_json_file(
        result,
        max_bytes=max_output_chars * 8 + 64 * 1024,
    )
    content = value.get("contentMarkdown", value.get("content", ""))
    if not isinstance(content, str):
        raise WebProcessingError(
            prompt_text.DEFUDDLE_RETURNED_AN_INVALID_RESULT,
            reason="extractor_protocol_invalid",
        )
    title = value.get("title", "")
    if not isinstance(title, str) or not title.strip():
        title = _html_title(page.html, page.final_url)
    return title.strip(), content


def _read_bounded_json_file(path: Path, *, max_bytes: int) -> JsonObject:
    try:
        with path.open("rb") as handle:
            data = handle.read(max_bytes + 1)
    except OSError as exc:
        raise WebProcessingError(
            prompt_text.DEFUDDLE_RESULT_COULD_NOT_BE_READ,
            reason="extractor_protocol_invalid",
        ) from exc
    if len(data) > max_bytes:
        raise WebProcessingError(
            prompt_text.staged_result_too_large(limit=max_bytes),
            reason="staged_result_bytes_limit_exceeded",
        )
    try:
        return _json_object(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, TypeError, ValueError) as exc:
        raise WebProcessingError(
            prompt_text.DEFUDDLE_RETURNED_AN_INVALID_RESULT,
            reason="extractor_protocol_invalid",
        ) from exc


def _document_markdown(
    *,
    title: str,
    source_url: str,
    extractor: str,
    body: str,
) -> str:
    safe_title = " ".join(title.split()) or "Fetched Web Page"
    retrieved = datetime.now(UTC).isoformat()
    return (
        f"# {safe_title}\n\n"
        f"> Source: {source_url}\n"
        f"> Retrieved: {retrieved}\n"
        f"> Extractor: {extractor}\n\n"
        f"{body.strip()}\n"
    )


def _html_title(value: str, url: str) -> str:
    try:
        document = html.fromstring(value)
        titles = document.xpath("//title/text()")
    except (etree.ParserError, etree.XMLSyntaxError, ValueError):
        titles = []
    if titles:
        normalized = " ".join(str(titles[0]).split())
        if normalized:
            return normalized
    return urlsplit(url).hostname or "Fetched Web Page"


def _remote_image_count(markdown: str) -> int:
    markdown_images = re.findall(r"!\[[^\]]*\]\((https?://[^)\s]+)", markdown)
    html_images = re.findall(
        r"<img\b[^>]*\bsrc=[\"'](https?://[^\"']+)",
        markdown,
        flags=re.IGNORECASE,
    )
    return len(set((*markdown_images, *html_images)))


def _excerpt(value: str, limit: int) -> str:
    normalized = " ".join(value.split())
    if len(normalized) <= limit:
        return normalized
    return (normalized[: max(0, limit - 3)].rstrip() + "...")[:limit]


def _request() -> JsonObject:
    return _json_object(sys.stdin.read())


def _json_object(value: str) -> JsonObject:
    parsed = json.loads(value)
    return to_json_object(parsed)


def _required_string(value: JsonObject, name: str) -> str:
    item = value.get(name)
    if not isinstance(item, str) or not item:
        raise WebProcessingError(
            prompt_text.WEB_WORKER_REQUEST_OR_RESPONSE_IS_INVALID,
            reason="worker_protocol_invalid",
        )
    return item


def _required_positive_int(value: JsonObject, name: str) -> int:
    item = value.get(name)
    if isinstance(item, bool) or not isinstance(item, int) or item <= 0:
        raise WebProcessingError(
            prompt_text.WEB_WORKER_NUMERIC_BOUNDARY_IS_INVALID,
            reason="worker_protocol_invalid",
        )
    return item


def _required_non_negative_int(value: JsonObject, name: str) -> int:
    item = value.get(name)
    if isinstance(item, bool) or not isinstance(item, int) or item < 0:
        raise WebProcessingError(
            prompt_text.WEB_WORKER_NUMERIC_BOUNDARY_IS_INVALID,
            reason="worker_protocol_invalid",
        )
    return item


def _required_bool(value: JsonObject, name: str) -> bool:
    item = value.get(name)
    if not isinstance(item, bool):
        raise WebProcessingError(
            prompt_text.WEB_WORKER_BOOLEAN_BOUNDARY_IS_INVALID,
            reason="worker_protocol_invalid",
        )
    return item


def _required_string_tuple(value: JsonObject, name: str) -> tuple[str, ...]:
    item = value.get(name)
    if not isinstance(item, list) or any(
        not isinstance(entry, str) or not entry for entry in item
    ):
        raise WebProcessingError(
            prompt_text.WEB_WORKER_STRING_LIST_IS_INVALID,
            reason="worker_protocol_invalid",
        )
    return tuple(cast(list[str], item))


def _failure(
    reason: str,
    message: str,
    *,
    payload: JsonObject | None = None,
) -> JsonObject:
    return {"ok": False, "reason": reason, "message": message, **(payload or {})}


if __name__ == "__main__":
    raise SystemExit(main())
