"""Kimi Tools HTTP contracts and the worker-to-Workspace delivery boundary."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread
from time import monotonic

import httpx
import pytest

from tinysoul.kernel.action import ActionExecutionControl
from tinysoul.plugins.capabilities.web.backends import kimi
from tinysoul.plugins.capabilities.web.config import (
    KimiSearchSettings,
    KimiWebSettings,
    WebFetchSettings,
    WebSettings,
)
from tinysoul.plugins.capabilities.web.dependencies import kimi_web_api_key
from tinysoul.plugins.capabilities.web.errors import (
    WebProcessingError,
    web_failure_disposition,
)
from tinysoul.plugins.capabilities.web.models import WebExtractor
from tinysoul.plugins.capabilities.web.operations.search import search_selection
from tinysoul.plugins.capabilities.web.service import WebCapabilityService
from tinysoul.plugins.workspace.services import WorkspaceService
from tests.plugins.capabilities.web.test_web import _staging, _workspace


@pytest.mark.parametrize(
    ("status", "kind", "reason", "disposition"),
    [
        (400, "invalid_url", "provider_request_rejected", "change_request"),
        (401, "", "provider_auth_failed", "stop"),
        (403, "", "provider_auth_failed", "stop"),
        (403, "security_risk", "url_rejected_by_provider", "change_request"),
        (404, "markdown_not_found", "no_usable_output", "use_fallback"),
        (404, "", "provider_request_failed", "stop"),
        (429, "rate_limited", "provider_request_failed", "retry_same"),
        (504, "timeout", "provider_request_failed", "retry_same"),
    ],
)
def test_kimi_rest_failure_facts(monkeypatch, status, kind, reason, disposition):
    def respond(request):
        return (
            httpx.Response(
                status, json={"error": {"type": kind, "message": "private detail"}}
            )
            if kind
            else httpx.Response(status)
        )

    monkeypatch.setenv("TINYSOUL_KIMI_WEB_API_KEY", "fixture")
    monkeypatch.setattr(
        kimi, "httpx_sync_mounts", lambda _: {"all://": httpx.MockTransport(respond)}
    )
    with pytest.raises(WebProcessingError) as failure:
        kimi.post_tool(
            "https://example.test/v1", "fetch", {}, timeout=1, max_bytes=1000
        )
    error = failure.value
    assert error.reason == reason and error.payload["status_code"] == status
    assert web_failure_disposition(reason, error.payload).value == disposition
    assert str(status) in error.feedback and "private detail" not in str(error.payload)
    assert "private detail" not in error.feedback


@pytest.mark.parametrize(
    ("options", "reason"),
    [
        ({"mode": "basic", "sites": ["example.org"]}, "invalid_search_filter"),
        ({"sites": ["example.org/docs (draft)"]}, "invalid_search_filter"),
        ({"sites": ["example.org /docs"]}, "invalid_search_filter"),
        ({"mode": "other"}, "invalid_search_mode"),
        ({"limit": True}, "invalid_search_limit"),
        ({"limit": 7}, "invalid_search_limit"),
        ({"time_window": {"end": "2025-02-29"}}, "invalid_search_filter"),
        ({"time_window": {"start": "2026-03", "end": "2026"}}, "invalid_search_filter"),
    ],
)
def test_search_owner_constraints(options, reason):
    args = {"mode": None, "limit": None, "sites": None, "time_window": None, **options}
    with pytest.raises(WebProcessingError) as failure:
        search_selection(KimiSearchSettings(max_results=6), "query", **args)
    assert failure.value.reason == reason
    if reason == "invalid_search_limit":
        assert failure.value.constraint == {"max_results": 6}


def test_search_pro_allows_site_scheme_and_path_prefixes() -> None:
    selected, body = search_selection(
        KimiSearchSettings(),
        "query",
        mode="pro",
        limit=None,
        sites=["https://platform.kimi.com/docs", "github.com/moonshotai"],
        time_window=None,
    )
    assert selected.value == "pro"
    assert body["sites"] == [
        "https://platform.kimi.com/docs",
        "github.com/moonshotai",
    ]


@pytest.mark.integration
async def test_rest_worker_delivers_evidence_and_staged_cloud_page(tmp_path: Path):
    requests = []
    passage = "Evidence. " * 180

    class Tools(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append((self.path, body, self.headers.get("Authorization")))
            if self.path.endswith("search_pro"):
                value = {
                    "search_results": [
                        {
                            "title": "",
                            "url": "https://example.org/p",
                            "snippet": "",
                            "site_name": "",
                            "date": "",
                            "authority": "",
                            "chunks": [{"text": passage, "score": 0.75}],
                        }
                    ]
                }
            elif self.path.endswith("search"):
                value = {"search_results": []}
            else:
                value = {
                    "url": body["url"],
                    "title": "",
                    "markdown": "# Received\n\nCloud body",
                }
            data = json.dumps(value).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    workspace = _workspace(tmp_path)
    with ThreadingHTTPServer(("127.0.0.1", 0), Tools) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:

            def service(*, search: bool):
                settings = WebSettings(
                    kimi=KimiWebSettings(
                        base_url=f"http://127.0.0.1:{server.server_port}/v1"
                    ),
                    search_by_kimi=KimiSearchSettings(
                        enabled=search, max_inline_chars=1000
                    ),
                    fetch_with_kimi=WebFetchSettings(enabled=not search),
                    fetch_with_trafilatura=WebFetchSettings(enabled=False),
                )
                return WebCapabilityService(
                    workspace=WorkspaceService(workspace),
                    settings=settings,
                    staging=_staging(tmp_path),
                    runtime_env=os.environ,
                    kimi_api_key=kimi_web_api_key(
                        settings, {"KIMI_WEB_API_KEY": "fixture"}
                    ),
                )

            control = ActionExecutionControl(deadline=monotonic() + 60)
            search = service(search=True)
            basic = await search.search_by_kimi(
                query="topic", invoke_id="i", call_id="b", mode="basic", control=control
            )
            assert basic.payload["results"] == [] and basic.payload["result_count"] == 0
            pro = await search.search_by_kimi(
                query="topic",
                invoke_id="i",
                call_id="p",
                sites=["example.org"],
                time_window={"start": "2026-01"},
                control=control,
            )
            assert pro.payload["truncated"] and pro.payload["result_count"] == 1
            assert (
                "answer" not in pro.payload
                and pro.payload["untrusted_external_content"]
            )
            full = workspace.read_text(
                str(pro.payload["see_more_at"]), max_chars=8000
            ).text
            assert passage.strip() in full and "0.75" in full and "2026-01" in full
            fetch = service(search=False)
            for url in ("https://localhost/page", "https://127.0.0.1/page"):
                with pytest.raises(WebProcessingError) as failure:
                    await fetch.fetch(
                        extractor=WebExtractor.KIMI,
                        url=url,
                        target_ref="workspace:page.md",
                        overwrite=False,
                        control=control,
                    )
                assert failure.value.reason == "private_network_target"
            page = await fetch.fetch(
                extractor=WebExtractor.KIMI,
                url="https://remote.invalid/page",
                target_ref="workspace:page.md",
                overwrite=False,
                control=control,
            )
            assert (
                page.extractor is WebExtractor.KIMI
                and "Cloud body" in workspace.read_text(page.markdown_ref).text
            )
            assert requests == [
                (
                    "/v1/tools/search",
                    {
                        "text_query": "topic",
                        "limit": 5,
                        "timeout_seconds": 30,
                        "include_content": False,
                    },
                    "Bearer fixture",
                ),
                (
                    "/v1/tools/search_pro",
                    {
                        "text_query": "topic",
                        "limit": 5,
                        "timeout_seconds": 30,
                        "sites": ["example.org"],
                        "time_window": {"start": "2026-01"},
                    },
                    "Bearer fixture",
                ),
                (
                    "/v1/tools/fetch",
                    {"url": "https://remote.invalid/page"},
                    "Bearer fixture",
                ),
            ]
        finally:
            server.shutdown()
            thread.join()
