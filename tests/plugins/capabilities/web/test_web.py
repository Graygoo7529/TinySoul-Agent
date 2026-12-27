from __future__ import annotations

import os

import json
import shutil
from dataclasses import replace
from pathlib import Path
from time import monotonic
from typing import cast

import httpx
from io import BytesIO
from PIL import Image
import pytest

from tests.support.catalog import builtin_action_catalog_root
from tinysoul.infra import (
    DependencyCheck,
    DependencyChecker,
    DependencyRequirement,
    JsonValue,
    StagingDirectoryManager,
    dumps_json,
    to_json_object,
)
from tinysoul.infra.config import ConfigError
from tinysoul.infra.network import NetworkMode, NetworkPolicy, ResolvedNetwork
from tinysoul.kernel.action import (
    ActionCall,
    ActionContractError,
    ActionEngineBuilder,
    ActionExecution,
    ActionExecutionContext,
    ActionExecutionControl,
    ActionFailureDisposition,
    ActionFramework,
    ActionResultStatus,
)
from tinysoul.kernel.action.backends import (
    ControlledProcessRunner,
    ProcessOutcome,
    ProcessRequest,
    ProcessStatus,
)
from tinysoul.kernel.action.catalog.loader import ActionCatalogLoader
from tinysoul.kernel.action.execution.executor import ActionExecutionCancelled
from tinysoul.kernel.action.planning.rendering import ActionResultRenderer
from tinysoul.plugins.capabilities.web.actions import (
    WEB_FETCH_TRAFILATURA_ACTION,
    WEB_SEARCH_KIMI_ACTION,
    KimiSearchExecutor,
    WebFetchExecutor,
    register_web_actions,
)
from tinysoul.plugins.capabilities.web.backends import network
from tinysoul.plugins.capabilities.web.backends.network import (
    FetchedPage,
    fetch_public_page,
    validate_public_https_url,
)
from tinysoul.plugins.capabilities.web.backends.worker import (
    _extract_with_defuddle,
    _failure,
    _read_bounded_json_file,
)
from tinysoul.plugins.capabilities.web.config import (
    KimiSearchSettings,
    KimiWebSettings,
    WebDownloadSettings,
    WebFetchSettings,
    WebSettings,
    parse_web_settings,
)
from tinysoul.plugins.capabilities.web.dependencies import (
    kimi_web_api_key,
    require_web_dependencies,
)
from tinysoul.plugins.capabilities.web.errors import (
    WebProcessingError,
    web_failure_disposition,
)
from tinysoul.plugins.capabilities.web.models import WebExtractor
from tinysoul.plugins.capabilities.web.service import (
    WebCapabilityService,
    _worker_failure_facts,
)
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceSettings
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.runtime import RUNTIME_STARTUP_FAILED, RunScope
from tinysoul.plugins.capabilities.web.runtime_bridge import RuntimeWebBridge
from tinysoul.kernel.action.catalog.catalog import ActionCatalog


def test_web_config_parses_independent_kimi_search_and_fetch_actions() -> None:
    settings = parse_web_settings(
        {
            "search_by_kimi": {
                "enabled": True,
                "default_limit": 4,
            },
            "fetch_with_defuddle": {"enabled": True},
            "fetch_with_trafilatura": {"enabled": False},
        }
    )

    assert settings.search_by_kimi.enabled is True
    assert settings.kimi.api_key_env == "KIMI_WEB_API_KEY"
    assert settings.search_by_kimi.default_limit == 4
    assert settings.fetch_with_defuddle.enabled is True
    assert settings.fetch_with_trafilatura.enabled is False


def test_enabled_kimi_search_requires_independent_credential() -> None:
    settings = WebSettings(search_by_kimi=KimiSearchSettings(enabled=True))

    with pytest.raises(ConfigError) as error:
        kimi_web_api_key(settings, {})

    assert error.value.key == "capabilities.web.kimi.api_key_env"


@pytest.mark.parametrize(
    ("reason", "facts", "expected"),
    [
        (
            "network_request_failed",
            {},
            ActionFailureDisposition.RETRY_SAME,
        ),
        (
            "http_status_error",
            {"status_code": 503},
            ActionFailureDisposition.RETRY_SAME,
        ),
        (
            "http_status_error",
            {"status_code": 404},
            ActionFailureDisposition.CHANGE_REQUEST,
        ),
        (
            "invalid_url",
            {},
            ActionFailureDisposition.CHANGE_REQUEST,
        ),
        (
            "provider_protocol_invalid",
            {},
            ActionFailureDisposition.USE_FALLBACK,
        ),
        (
            "provider_request_failed",
            {"status_code": 429},
            ActionFailureDisposition.RETRY_SAME,
        ),
        (
            "provider_auth_failed",
            {"status_code": 401},
            ActionFailureDisposition.STOP,
        ),
        (
            "provider_request_failed",
            {"status_code": 404},
            ActionFailureDisposition.STOP,
        ),
        (
            "credential_unavailable",
            {},
            ActionFailureDisposition.STOP,
        ),
        (
            "unknown_web_failure",
            {},
            ActionFailureDisposition.STOP,
        ),
    ],
)
def test_web_failure_disposition_is_conservative_and_fact_aware(
    reason: str,
    facts: dict[str, JsonValue],
    expected: ActionFailureDisposition,
) -> None:
    assert web_failure_disposition(reason, facts) is expected


def test_worker_failure_facts_keep_only_bounded_classification_data() -> None:
    assert _worker_failure_facts(
        to_json_object(
            {
                "error_type": "HTTPStatusError",
                "status_code": 503,
                "content_type": "application/json",
                "provider_error_type": "security_risk",
                "provider_response": "must not cross the worker boundary",
                "oversized_status": 10_000,
            }
        )
    ) == {
        "error_type": "HTTPStatusError",
        "content_type": "application/json",
        "provider_error_type": "security_risk",
        "status_code": 503,
    }


@pytest.mark.parametrize("policy", [
    ResolvedNetwork(),
    ResolvedNetwork(https_proxy="http://proxy.test:8000", no_proxy="example.test:443"),
])
def test_public_https_validation_rejects_private_targets(policy) -> None:
    def private_resolver(*args, **kwargs):
        del args, kwargs
        return [(None, None, None, "", ("127.0.0.1", 443))]

    with pytest.raises(WebProcessingError) as error:
        validate_public_https_url(
            "https://example.test/page",
            network=policy,
            resolver=private_resolver,
        )

    assert error.value.reason == "private_network_target"


def test_public_https_validation_canonicalizes_public_target() -> None:
    def public_resolver(*args, **kwargs):
        del args, kwargs
        return [(None, None, None, "", ("8.8.8.8", 443))]

    result = validate_public_https_url(
        "https://Example.COM/docs?q=1#fragment",
        resolver=public_resolver,
    )

    assert result == "https://example.com/docs?q=1"


def test_proxy_resolves_domains_and_public_ip_literals_need_no_dns() -> None:
    def unexpected_dns(*args, **kwargs):
        raise AssertionError("This target must not use local DNS")

    policy = ResolvedNetwork(https_proxy="http://proxy.test:8000")
    assert validate_public_https_url(
        "https://Example.TEST:443/page#section", network=policy, resolver=unexpected_dns
    ) == "https://example.test/page"
    assert validate_public_https_url(
        "https://8.8.8.8/", resolver=unexpected_dns
    ) == "https://8.8.8.8/"


@pytest.mark.parametrize("url,reason", [
    ("http://example.test/", "unsupported_url_scheme"),
    ("https://user:password@example.test/", "invalid_url"),
    ("https://example.test:invalid/", "invalid_url"),
    ("https://localhost/", "private_network_target"),
    ("https://127.0.0.1/", "private_network_target"),
    ("https://[::1]/", "private_network_target"),
])
def test_proxy_preserves_url_and_explicit_target_restrictions(url, reason) -> None:
    def unexpected_dns(*args, **kwargs):
        raise AssertionError("Invalid and literal targets need no DNS")

    with pytest.raises(WebProcessingError) as failure:
        validate_public_https_url(
            url, network=ResolvedNetwork(https_proxy="http://proxy.test:8000"),
            resolver=unexpected_dns,
        )
    assert failure.value.reason == reason


@pytest.mark.parametrize("address", ["8.8.8.8", "127.0.0.1"])
def test_fetch_redirect_rechecks_route_and_resolves_only_direct_target(monkeypatch, address):
    policy = ResolvedNetwork(https_proxy="http://proxy.test:8000", no_proxy="direct.test:443")
    requests, resolutions = [], []

    def resolve(host, port, **kwargs):
        resolutions.append((host, port))
        return [(None, None, None, "", (address, port))]

    def respond(request):
        requests.append(str(request.url))
        if request.url.host == "proxied.test":
            return httpx.Response(302, headers={"location": "https://direct.test/page"})
        return httpx.Response(200, headers={"content-type": "text/html"}, text="<title>Page</title>")

    def mounts(actual):
        assert actual is policy
        return {"all://": httpx.MockTransport(respond)}

    monkeypatch.setattr(network, "httpx_sync_mounts", mounts)

    def fetch():
        return fetch_public_page(
            "https://proxied.test/start", network=policy, resolver=resolve,
            max_bytes=4096, timeout_seconds=7, max_redirects=2, user_agent="test",
        )

    if address == "127.0.0.1":
        with pytest.raises(WebProcessingError) as failure:
            fetch()
        assert failure.value.reason == "private_network_target"
        assert requests == ["https://proxied.test/start"]
    else:
        assert fetch().final_url == "https://direct.test/page"
        assert requests == ["https://proxied.test/start", "https://direct.test/page"]
    assert resolutions == [("direct.test", 443)]


def test_missing_robots_validates_once_and_returns_empty_text(monkeypatch):
    resolutions = []

    def resolve(host, port, **kwargs):
        resolutions.append((host, port))
        return [(None, None, None, "", ("8.8.8.8", port))]

    def respond(request):
        assert request.url.path == "/robots.txt"
        return httpx.Response(404)

    monkeypatch.setattr(
        network, "httpx_sync_mounts", lambda policy: {"all://": httpx.MockTransport(respond)}
    )
    assert network.fetch_public_robots(
        "https://example.test/page", resolver=resolve,
        max_bytes=4096, timeout_seconds=7, max_redirects=2, user_agent="test",
    ) == ""
    assert resolutions == [("example.test", 443)]


async def test_kimi_search_returns_passages_with_mode(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    service = WebCapabilityService(
        workspace=WorkspaceService(workspace),
        settings=WebSettings(
            network=NetworkPolicy(
                NetworkMode.OVERRIDE, http_proxy="http://parent:8000"
            ),
            search_by_kimi=KimiSearchSettings(
                enabled=True,
            ),
            kimi=KimiWebSettings(
                network=NetworkPolicy(
                    NetworkMode.OVERRIDE, https_proxy="http://search:9000"
                ),
            ),
        ),
        runtime_env={"PATH": "test-path", "ALL_PROXY": "http://host:8000"},
        staging=_staging(tmp_path),
        kimi_api_key="search-secret",
        process_runner=_SearchRunner(result_count=2, proxy="http://search:9000"),
    )
    executor = KimiSearchExecutor(service=service)

    result = await executor.execute(
        _search_execution(),
        ActionExecutionContext(
            control=ActionExecutionControl(deadline=monotonic() + 30),
        ),
    )

    assert result.status is ActionResultStatus.SUCCESS
    assert "answer" not in result.payload
    assert result.trace_projection and result.trace_projection.origin_refs == ()
    assert result.model_text and "untrusted" in result.model_text.lower()
    assert result.trace_projection.canonical_payload["result_count"] == 2
    assert "Evidence 0" in str(result.trace_projection.canonical_payload["results"])
    assert len(cast(list[JsonValue], result.payload["results"])) == 2
    assert result.payload["truncated"] is False
    assert result.payload["mode"] == "pro"
    assert workspace.snapshot().resources == ()
    assert (
        ActionResultRenderer().render_model_payload(result)["payload"] == result.payload
    )


@pytest.mark.parametrize("limit", [101, 203])
async def test_query_failure_preserves_current_limit_and_actual_length(
    tmp_path: Path,
    limit: int,
) -> None:
    service = WebCapabilityService(
        workspace=WorkspaceService(_workspace(tmp_path)),
        settings=WebSettings(search_by_kimi=KimiSearchSettings(max_query_chars=limit)),
        runtime_env={},
        staging=_staging(tmp_path),
    )
    execution = _search_execution()
    execution = replace(
        execution,
        call=replace(execution.call, params={"query": "x" * (limit + 9)}),
    )
    result = await KimiSearchExecutor(service=service).execute(
        execution,
        ActionExecutionContext(),
    )
    assert result.failure is not None
    assert result.failure.reason == "query_chars_limit_exceeded"
    assert str(limit) in result.failure.feedback
    assert str(limit + 9) in result.failure.feedback
    assert (
        ActionResultRenderer().render_model_payload(result)["failure"]
        == result.failure.to_json()
    )


async def test_worker_output_failure_becomes_local_web_failure(tmp_path):
    class FailedOutput(ControlledProcessRunner):
        def run(self, request, control):
            return ProcessOutcome(
                ProcessStatus.OUTPUT_FAILED, error_type="ProcessOutputError",
                error_message="Output collection failed",
            )

    service = WebCapabilityService(
        workspace=WorkspaceService(_workspace(tmp_path)), settings=WebSettings(),
        runtime_env={}, staging=_staging(tmp_path), process_runner=FailedOutput(),
    )
    result = await WebFetchExecutor(service=service, extractor=WebExtractor.TRAFILATURA).execute(
        _fetch_execution(), ActionExecutionContext()
    )
    assert result.failure is not None
    assert result.failure.reason == "worker_failed"
    assert result.failure.disposition is ActionFailureDisposition.STOP


async def test_search_schema_and_owner_reject_at_their_own_boundaries(tmp_path):
    from tinysoul.kernel.action.planning.normalization import ActionCallNormalizer
    from tinysoul.llm.protocol.tools import ToolCallRecord, ToolKind
    from tinysoul.plugins.capabilities.web.config import KimiSearchMode

    with builtin_action_catalog_root() as root:
        catalog = ActionCatalogLoader().load(root)
    invalid = ToolCallRecord("c", WEB_SEARCH_KIMI_ACTION, {"query": "topic", "mode": "unknown"}, ToolKind.ACTION)
    rejected = ActionCallNormalizer().normalize((invalid,), catalog=catalog).results[0]
    assert rejected.failure and rejected.failure.reason == "invalid_action_params"
    service = WebCapabilityService(
        workspace=WorkspaceService(_workspace(tmp_path)), settings=WebSettings(
            search_by_kimi=KimiSearchSettings(default_mode=KimiSearchMode.BASIC, max_results=6)),
        runtime_env={}, staging=_staging(tmp_path), kimi_api_key="fixture",
    )
    executor = KimiSearchExecutor(service=service)
    execution = _search_execution()
    for extra, reason, constraint in [
        ({"limit": 7}, "invalid_search_limit", {"max_results": 6}),
        ({"sites": ["example.org"]}, "invalid_search_filter", {}),
    ]:
        params = to_json_object({"query": "topic", **extra})
        result = await executor.execute(replace(execution, call=replace(execution.call, params=params)), ActionExecutionContext())
        assert result.failure and result.failure.reason == reason
        assert result.failure.constraint == constraint
        assert result.failure.disposition is ActionFailureDisposition.CHANGE_REQUEST


@pytest.mark.parametrize("status_code", [429, None])
async def test_network_feedback_preserves_status_without_raw_error(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    status_code: int | None,
) -> None:
    raw_detail = "private credential and local path must not reach the model"

    def respond(request: httpx.Request) -> httpx.Response:
        if status_code is None:
            raise httpx.ConnectError(raw_detail, request=request)
        return httpx.Response(status_code, text=raw_detail)

    client = httpx.Client
    monkeypatch.setattr(network, "validate_public_https_url", lambda value, **kwargs: value)
    monkeypatch.setattr(network, "httpx_sync_mounts", lambda policy: {})
    monkeypatch.setattr(
        network.httpx,
        "Client",
        lambda **kwargs: client(transport=httpx.MockTransport(respond), **kwargs),
    )

    class NetworkRunner(ControlledProcessRunner):
        def run(
            self, request: ProcessRequest, control: ActionExecutionControl
        ) -> ProcessOutcome:
            with pytest.raises(WebProcessingError) as failure:
                fetch_public_page(
                    "https://example.com/page",
                    max_bytes=4096,
                    timeout_seconds=7,
                    max_redirects=2,
                    user_agent="test",
                )
            exc = failure.value
            return ProcessOutcome(
                status=ProcessStatus.COMPLETED,
                exit_code=1,
                stdout=dumps_json(_failure(exc.reason, str(exc), payload=exc.payload)),
            )

    service = WebCapabilityService(
        workspace=WorkspaceService(_workspace(tmp_path)),
        settings=WebSettings(),
        runtime_env={},
        staging=_staging(tmp_path),
        process_runner=NetworkRunner(),
    )
    result = await WebFetchExecutor(
        service=service,
        extractor=WebExtractor.TRAFILATURA,
    ).execute(_fetch_execution(), ActionExecutionContext())
    assert result.failure is not None
    assert result.failure.disposition is ActionFailureDisposition.RETRY_SAME
    if status_code is not None:
        assert result.failure.reason == "http_status_error"
        assert str(status_code) in result.failure.feedback
    else:
        assert result.failure.reason == "network_request_failed"
    visible = ActionResultRenderer().render_model_payload(result)
    assert visible["failure"] == result.failure.to_json()
    assert raw_detail not in dumps_json(visible)


@pytest.mark.parametrize("timeout_seconds", [17.0, 43.0])
async def test_kimi_timeout_returns_model_visible_fallback_disposition(
    tmp_path: Path,
    timeout_seconds: float,
) -> None:
    service = WebCapabilityService(
        workspace=WorkspaceService(_workspace(tmp_path)),
        settings=WebSettings(search_by_kimi=KimiSearchSettings(enabled=True)),
        runtime_env={},
        staging=_staging(tmp_path),
        kimi_api_key="search-secret",
        process_runner=_SearchTimeoutRunner(),
    )

    execution = _search_execution()
    execution = replace(
        execution,
        framework=replace(execution.framework, timeout_seconds=timeout_seconds),
    )
    result = await KimiSearchExecutor(service=service).execute(
        execution,
        ActionExecutionContext(
            control=ActionExecutionControl(deadline=monotonic() + 30),
        ),
    )

    assert result.status is ActionResultStatus.TIMEOUT
    assert result.payload == {}
    assert result.failure is not None
    assert result.failure.reason == "process_timeout"
    assert result.failure.disposition is ActionFailureDisposition.USE_FALLBACK
    assert "timed out" in result.failure.feedback
    assert result.failure.constraint == {"timeout_seconds": timeout_seconds}
    assert ActionResultRenderer().render_model_payload(result)["failure"] == (
        result.failure.to_json()
    )
    assert result.frame_data == {"executor_leaked": False}


async def test_oversized_kimi_search_spills_complete_passages(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    settings = WebSettings(
        search_by_kimi=KimiSearchSettings(
            enabled=True,
            max_inline_chars=1_000,
            max_result_chars=100_000,
        )
    )
    service = WebCapabilityService(
        workspace=WorkspaceService(workspace),
        settings=settings,
        runtime_env={},
        staging=_staging(tmp_path),
        kimi_api_key="search-secret",
        process_runner=_SearchRunner(
            result_count=12,
            snippet_chars=1_200,
        ),
    )

    result = await service.search_by_kimi(
        query="current topic",
        limit=12,
        invoke_id="invoke/1",
        call_id="call/1",
        control=ActionExecutionControl(deadline=monotonic() + 30),
    )

    assert result.payload["truncated"] is True
    assert result.payload["result_count"] == 12
    assert result.payload["mode"] == "pro"
    assert isinstance(result.payload["results"], list)
    assert len(dumps_json(result.payload)) <= 1_000
    assert result.payload["see_more_at"] == "workspace:web/search/invoke-1-call-1.md"
    markdown = workspace.read_text(
        "workspace:web/search/invoke-1-call-1.md",
        max_chars=100_000,
    ).text
    assert "Passage (score 1.25)" in markdown
    assert "Source 11" in markdown
    assert "S" * 1_200 in markdown
    assert result.manifest is not None


def test_defuddle_staged_json_read_is_bounded(tmp_path: Path) -> None:
    result = tmp_path / "defuddle.json"
    result.write_bytes(b"x" * 101)

    with pytest.raises(WebProcessingError) as error:
        _read_bounded_json_file(result, max_bytes=100)

    assert error.value.reason == "staged_result_bytes_limit_exceeded"


@pytest.mark.external
@pytest.mark.skipif(
    os.environ.get("TINYSOUL_RUN_EXTERNAL_TOOLS") != "1",
    reason="Set TINYSOUL_RUN_EXTERNAL_TOOLS=1 to exercise installed tools",
)
def test_local_defuddle_cli_extracts_only_staged_html(tmp_path: Path) -> None:
    executable = shutil.which("defuddle")
    if executable is None:
        pytest.skip("Defuddle CLI is not installed")
    assert executable is not None
    manager = _staging(tmp_path)
    with manager.allocate("defuddle-test") as output_path:
        title, body = _extract_with_defuddle(
            FetchedPage(
                final_url="https://example.com/article",
                html=(
                    "<html><head><title>Local</title></head><body><main>"
                    "<h1>Heading</h1><p>Staged extraction content.</p>"
                    "</main></body></html>"
                ),
                content_type="text/html",
            ),
            output_path=output_path,
            executable=executable,
            max_output_chars=10_000,
        )

    assert title == "Local"
    assert "Staged extraction content" in body


async def test_trafilatura_fetch_commits_only_workspace_markdown_and_metadata(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    service = WebCapabilityService(
        workspace=WorkspaceService(workspace),
        settings=WebSettings(),
        runtime_env={},
        staging=_staging(tmp_path),
        process_runner=_FetchRunner(),
    )

    result = await service.fetch(
        extractor=WebExtractor.TRAFILATURA,
        url="https://example.com/article",
        target_ref="workspace:web/pages/article.md",
        overwrite=False,
        control=ActionExecutionControl(deadline=monotonic() + 30),
    )

    assert result.markdown_ref == "workspace:web/pages/article.md"
    assert result.extractor is WebExtractor.TRAFILATURA
    assert result.excerpt == "Readable page excerpt"
    assert (
        "Readable page"
        in workspace.read_text(
            result.markdown_ref,
            max_chars=1000,
        ).text
    )


async def test_fetch_action_result_omits_source_url_and_emits_workspace_signal(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    executor = WebFetchExecutor(
        extractor=WebExtractor.TRAFILATURA,
        service=WebCapabilityService(
            workspace=WorkspaceService(workspace),
            settings=WebSettings(),
            runtime_env={},
            staging=_staging(tmp_path),
            process_runner=_FetchRunner(),
        ),
    )

    result = await executor.execute(
        _fetch_execution(),
        ActionExecutionContext(
            control=ActionExecutionControl(deadline=monotonic() + 30),
        ),
    )

    assert result.status is ActionResultStatus.SUCCESS
    assert result.payload["markdown_ref"] == "workspace:web/pages/article.md"
    assert result.payload["excerpt"] == "Readable page excerpt"
    assert "url" not in result.payload
    assert (
        workspace.stat("workspace:web/pages/article.md").ref
        == result.payload["markdown_ref"]
    )


async def test_invalid_fetch_worker_metadata_prevents_workspace_commit(tmp_path):
    class WrongExtractor(ControlledProcessRunner):
        def run(self, request, control):
            response = _stage_fetch(request)
            response["extractor"] = "kimi"
            return ProcessOutcome(
                status=ProcessStatus.COMPLETED, exit_code=0, stdout=json.dumps(response)
            )

    workspace = _workspace(tmp_path)
    executor = WebFetchExecutor(
        extractor=WebExtractor.TRAFILATURA,
        service=WebCapabilityService(
            workspace=WorkspaceService(workspace),
            settings=WebSettings(),
            runtime_env={},
            staging=_staging(tmp_path),
            process_runner=WrongExtractor(),
        ),
    )
    result = await executor.execute(_fetch_execution(), ActionExecutionContext())
    assert result.failure and result.failure.reason == "worker_protocol_invalid"
    assert not workspace.snapshot().resources


async def test_fetch_cancellation_after_worker_prevents_workspace_commit(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    service = WebCapabilityService(
        workspace=WorkspaceService(workspace),
        settings=WebSettings(),
        runtime_env={},
        staging=_staging(tmp_path),
        process_runner=_FetchCancellingRunner(),
    )

    with pytest.raises(ActionExecutionCancelled, match="runtime_transfer"):
        await WebFetchExecutor(
            service=service,
            extractor=WebExtractor.TRAFILATURA,
        ).execute(
            _fetch_execution(),
            ActionExecutionContext(
                control=ActionExecutionControl(deadline=monotonic() + 30),
            ),
        )

    assert workspace.snapshot().resources == ()


async def test_download_validates_container_and_commits_only_matching_image(
    tmp_path: Path,
) -> None:
    buf = BytesIO()
    Image.new("RGB", (4, 3)).save(buf, format="PNG")
    data = buf.getvalue()

    class Download(ControlledProcessRunner):
        def run(
            self, request: ProcessRequest, control: ActionExecutionControl
        ) -> ProcessOutcome:
            assert request.stdin_text is not None
            spec = json.loads(request.stdin_text)
            assert spec["operation"] == "download"
            (Path(spec["output_path"]) / "download").write_bytes(data)
            return ProcessOutcome(
                status=ProcessStatus.COMPLETED,
                exit_code=0,
                stdout=json.dumps({"ok": True, "size": len(data)}),
            )

    workspace = _workspace(tmp_path)
    service = WebCapabilityService(
        workspace=WorkspaceService(workspace),
        settings=WebSettings(),
        runtime_env={},
        staging=_staging(tmp_path),
        process_runner=Download(),
    )
    from tinysoul.infra.concurrency import JoinedOperations

    async def download(suffix: str):
        return await service.download(
            url="https://example.com/file",
            target_ref="workspace:x." + suffix,
            overwrite=False,
            control=ActionExecutionControl(deadline=monotonic() + 30),
            operations=JoinedOperations(),
        )

    with pytest.raises(WebProcessingError) as conflict:
        await download("webp")
    assert conflict.value.reason == "extension_mismatch"
    assert not workspace.snapshot().resources
    assert (await download("png"))["width"] == 4
    assert workspace.read_image("workspace:x.png").data == data
    data = b"<html>denied</html>"
    with pytest.raises(WebProcessingError) as invalid:
        await download("jpg")
    assert invalid.value.reason == "unsupported_content_type"


async def test_web_download_and_fetch_precheck_target_without_spawning_worker(
    tmp_path: Path,
) -> None:
    from tinysoul.infra.concurrency import JoinedOperations
    from tinysoul.kernel.action import ActionExecutionContext, ActionFailureDisposition
    from tinysoul.plugins.capabilities.web.actions import (
        WEB_DOWNLOAD_ACTION,
        WebFetchExecutor,
    )
    from tinysoul.plugins.capabilities.web.errors import (
        WebContractError,
        web_failure_disposition,
    )
    from tinysoul.plugins.capabilities.web.models import WebExtractor
    from tinysoul.plugins.workspace.inspection.models import WorkspaceBundleWrite

    class NeverSpawnRunner(ControlledProcessRunner):
        def run(
            self, request: ProcessRequest, control: ActionExecutionControl
        ) -> ProcessOutcome:
            pytest.fail(f"Worker must not spawn on target precheck failure: {request}")

    workspace = _workspace(tmp_path)
    workspace.write_text("workspace:existing.md", "existing")
    workspace.write_bundle((WorkspaceBundleWrite("workspace:existing.png", b"png"),))
    workspace.write_text("workspace:occupied", "file-not-dir")
    service = WebCapabilityService(
        workspace=WorkspaceService(workspace),
        settings=WebSettings(),
        runtime_env={},
        staging=_staging(tmp_path),
        process_runner=NeverSpawnRunner(),
    )
    download_exec = WebFetchExecutor(extractor=None, service=service)
    fetch_exec = WebFetchExecutor(extractor=WebExtractor.TRAFILATURA, service=service)
    with builtin_action_catalog_root() as catalog_root:
        catalog = ActionCatalogLoader().load(catalog_root)
        download_spec = catalog.get_action(WEB_DOWNLOAD_ACTION)
        fetch_spec = catalog.get_action(WEB_FETCH_TRAFILATURA_ACTION)

    async def invoke(is_download: bool, target_ref: str, *, overwrite: bool = False):
        spec = download_spec if is_download else fetch_spec
        executor = download_exec if is_download else fetch_exec
        execution = ActionExecution(
            action=spec,
            call=ActionCall(
                call_id="call_precheck",
                action_name=spec.name,
                params={
                    "url": "https://example.com/resource",
                    "target_ref": target_ref,
                    "overwrite": overwrite,
                },
                sequence=1,
            ),
            framework=ActionFramework(
                invoke_id="invoke_precheck",
                batch_id="batch_1",
                scope=RunScope(),
                domain="web",
                turn_id="2026-12-26/1",
            ),
        )
        return await executor.execute(execution, ActionExecutionContext())

    for is_download, bad_targets in (
        (
            True,
            (
                "workspace:inputs/out.png",
                "workspace:existing.png",
                "workspace:occupied/child.png",
                "missing_prefix.png",
                "workspace:out.png#frag",
                "workspace:out.txt",
            ),
        ),
        (
            False,
            (
                "workspace:inputs/out.md",
                "workspace:existing.md",
                "workspace:occupied/child.md",
                "missing_prefix.md",
                "workspace:out.md#frag",
                "workspace:out.txt",
            ),
        ),
    ):
        for target_ref in bad_targets:
            result = await invoke(is_download, target_ref)
            assert result.status.value == "failed", (is_download, target_ref)
            assert result.failure is not None
            assert result.failure.reason == "invalid_target_ref"
            assert (
                web_failure_disposition(result.failure.reason)
                is ActionFailureDisposition.CHANGE_REQUEST
            )

    with pytest.raises(WebContractError):
        await service.download(
            url="",
            target_ref="workspace:out.png",
            overwrite=False,
            control=ActionExecutionControl(),
            operations=JoinedOperations(),
        )
    for call in (
        lambda: service.download(
            url="https://example.com/a.png",
            target_ref=cast(str, None),
            overwrite=False,
            control=ActionExecutionControl(),
            operations=JoinedOperations(),
        ),
        lambda: service.fetch(
            extractor=WebExtractor.TRAFILATURA,
            url="https://example.com",
            target_ref=cast(str, None),
            overwrite=False,
            control=ActionExecutionControl(),
            operations=JoinedOperations(),
        ),
    ):
        with pytest.raises(WebProcessingError) as bad_ref:
            await call()
        assert bad_ref.value.reason == "invalid_target_ref"


def test_image_network_uses_public_redirect_policy_and_bounded_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = httpx.Client

    def respond(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/redirect":
            return httpx.Response(302, headers={"location": "https://127.0.0.1/x"})
        return httpx.Response(
            200,
            headers={"content-type": "application/octet-stream"},
            stream=httpx.ByteStream(b"png"),
        )

    monkeypatch.setattr(network, "httpx_sync_mounts", lambda policy: {})
    monkeypatch.setattr(
        network.httpx,
        "Client",
        lambda **kw: client(transport=httpx.MockTransport(respond), **kw),
    )

    def fetch(path: str, limit: int):
        return network.fetch_public_image(
            "https://example.org/" + path,
            max_bytes=limit,
            max_redirects=2,
            timeout_seconds=5,
            user_agent="test",
            resolver=lambda *a, **kw: [(0, 0, 0, "", ("8.8.8.8", 443))],
        )

    assert fetch("direct", 3) == b"png"
    with pytest.raises(WebProcessingError) as limit:
        fetch("direct", 2)
    assert limit.value.reason == "source_bytes_limit_exceeded"
    with pytest.raises(WebProcessingError) as private:
        fetch("redirect", 4)
    assert private.value.reason == "private_network_target"


def test_disabled_web_actions_are_absent_from_effective_catalog(
    tmp_path: Path,
) -> None:
    catalog_root = tmp_path / "catalog"
    with builtin_action_catalog_root() as package_catalog:
        shutil.copytree(package_catalog / "web", catalog_root / "web")
    settings = WebSettings(
        search_by_kimi=KimiSearchSettings(enabled=False),
        download=WebDownloadSettings(enabled=False),
        fetch_with_defuddle=WebFetchSettings(enabled=False),
        fetch_with_trafilatura=WebFetchSettings(enabled=False),
    )
    engine = register_web_actions(
        ActionEngineBuilder(ActionCatalogLoader().load(catalog_root)),
        settings=settings,
        service=None,
    ).build()

    assert "web" not in engine.domain_names()
    assert engine.action_identifiers() == ()


def test_enabled_web_registration_requires_prepared_service() -> None:
    with pytest.raises(ActionContractError):
        register_web_actions(
            ActionEngineBuilder(ActionCatalog()),
            settings=WebSettings(search_by_kimi=KimiSearchSettings(enabled=True)),
            service=None,
        )


def test_download_can_be_the_only_web_action(tmp_path: Path) -> None:
    settings = parse_web_settings(
        {
            "fetch_with_trafilatura": {"enabled": False},
            "download": {"enabled": True, "max_bytes": 12345},
        }
    )
    assert settings.download.max_bytes == 12345
    service = WebCapabilityService(
        workspace=WorkspaceService(_workspace(tmp_path)),
        settings=settings,
        runtime_env={},
        staging=_staging(tmp_path),
    )
    with builtin_action_catalog_root() as root:
        shutil.copytree(root / "web", tmp_path / "catalog/web")
    engine = register_web_actions(
        ActionEngineBuilder(ActionCatalogLoader().load(tmp_path / "catalog")),
        settings=settings,
        service=service,
    ).build()
    assert {name for _, name in engine.action_identifiers()} == {"web.download"}


def test_web_configuration_bridge_projects_bounded_schema_diagnostics() -> None:
    error = RuntimeWebBridge().from_config_error(
        ConfigError("private", key="k" * 300, expected="e" * 300, value="secret")
    )
    assert error.reason == RUNTIME_STARTUP_FAILED
    assert error.payload == {
        "module": "web", "kind": "web.configuration_failed",
        "key": "k" * 256, "expected": "e" * 256,
    }


def test_web_dependency_failure_uses_owner_key() -> None:
    class MissingDependencyChecker(DependencyChecker):
        def check_all(
            self, requirements: tuple[DependencyRequirement, ...]
        ) -> tuple[DependencyCheck, ...]:
            assert requirements[0].id == "web.kimi"
            return (
                DependencyCheck(
                    requirement_id=requirements[0].id,
                    available=False,
                    missing_distributions=("openai",),
                ),
            )

    with pytest.raises(ConfigError) as error:
        require_web_dependencies(
            WebSettings(search_by_kimi=KimiSearchSettings(enabled=True)),
            checker=MissingDependencyChecker(),
        )
    assert error.value.key == "capabilities.web.dependencies.kimi"


class _SearchRunner(ControlledProcessRunner):
    def __init__(
        self,
        *,
        result_count: int,
        snippet_chars: int = 0,
        proxy: str | None = None,
    ) -> None:
        self._result_count = result_count
        self._snippet_chars = snippet_chars
        self._proxy = proxy

    def run(
        self,
        request: ProcessRequest,
        control: ActionExecutionControl,
    ) -> ProcessOutcome:
        del control
        assert request.inherit_env is False
        assert request.env is not None
        assert request.env["TINYSOUL_KIMI_WEB_API_KEY"] == "search-secret"
        assert request.env["PYTHONIOENCODING"] == "utf-8"
        assert "KIMI_API_KEY" not in request.env
        env = {name.lower(): value for name, value in request.env.items()}
        assert env.get("https_proxy") == self._proxy
        assert "all_proxy" not in env and "http_proxy" not in env
        results = [
            {
                "title": f"Source {index}",
                "url": f"https://example.com/{index}",
                "snippet": "",
                "site_name": "",
                "date": "",
                "authority": "",
                "chunks": [
                    {
                        "text": "S" * self._snippet_chars or f"Evidence {index}",
                        "score": 1.25,
                    }
                ],
            }
            for index in range(self._result_count)
        ]
        return ProcessOutcome(
            status=ProcessStatus.COMPLETED,
            exit_code=0,
            stdout=json.dumps(
                {
                    "ok": True,
                    "results": results,
                }
            ),
        )


class _SearchTimeoutRunner(ControlledProcessRunner):
    def run(
        self,
        request: ProcessRequest,
        control: ActionExecutionControl,
    ) -> ProcessOutcome:
        del request, control
        return ProcessOutcome(status=ProcessStatus.TIMED_OUT)


class _FetchRunner(ControlledProcessRunner):
    def run(
        self,
        request: ProcessRequest,
        control: ActionExecutionControl,
    ) -> ProcessOutcome:
        del control
        response = _stage_fetch(request)
        return ProcessOutcome(
            status=ProcessStatus.COMPLETED,
            exit_code=0,
            stdout=json.dumps(response),
        )


class _FetchCancellingRunner(ControlledProcessRunner):
    def run(
        self,
        request: ProcessRequest,
        control: ActionExecutionControl,
    ) -> ProcessOutcome:
        response = _stage_fetch(request)
        control.request_cancel("runtime_transfer")
        return ProcessOutcome(
            status=ProcessStatus.COMPLETED,
            exit_code=0,
            stdout=json.dumps(response),
        )


def _stage_fetch(request: ProcessRequest) -> dict[str, object]:
    assert request.stdin_text is not None
    payload = json.loads(request.stdin_text)
    output = Path(payload["output_path"])
    output.mkdir(parents=True, exist_ok=True)
    markdown = "# Example\n\nReadable page\n"
    (output / "document.md").write_bytes(markdown.encode("utf-8"))
    return {
        "ok": True,
        "markdown_file": "document.md",
        "extractor": "trafilatura",
        "title": "Example",
        "excerpt": "Readable page excerpt",
        "content_chars": len(markdown),
        "remote_image_count": 0,
        "warning_codes": [],
    }


def _search_execution() -> ActionExecution:
    with builtin_action_catalog_root() as root:
        action = ActionCatalogLoader().load(root).get_action(WEB_SEARCH_KIMI_ACTION)
    return ActionExecution(
        action=action,
        call=ActionCall(
            call_id="call_1",
            action_name=WEB_SEARCH_KIMI_ACTION,
            params={"query": "current topic"},
            sequence=1,
        ),
        framework=ActionFramework(
            invoke_id="invoke_1",
            batch_id="batch_1",
            scope=RunScope(),
            domain="web",
            turn_id="2026-10-06/1000",
        ),
    )


def _fetch_execution() -> ActionExecution:
    with builtin_action_catalog_root() as root:
        action = (
            ActionCatalogLoader().load(root).get_action(WEB_FETCH_TRAFILATURA_ACTION)
        )
    return ActionExecution(
        action=action,
        call=ActionCall(
            call_id="call_fetch",
            action_name=WEB_FETCH_TRAFILATURA_ACTION,
            params={
                "url": "https://example.com/article",
                "target_ref": "workspace:web/pages/article.md",
            },
            sequence=1,
        ),
        framework=ActionFramework(
            invoke_id="invoke_fetch",
            batch_id="batch_1",
            scope=RunScope(),
            domain="web",
            turn_id="2026-10-06/1000",
        ),
    )


def _workspace(root: Path):
    return WorkspaceEngineBuilder(
        WorkspaceSettings(root=(root / "workspace").resolve(), max_files=100)
    ).build()


def _staging(root: Path) -> StagingDirectoryManager:
    staging = StagingDirectoryManager(root.resolve())
    staging.prepare()
    return staging
