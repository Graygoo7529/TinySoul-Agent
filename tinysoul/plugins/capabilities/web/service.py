"""Web capability orchestration across worker and Workspace boundaries."""

from __future__ import annotations

import json
import shutil
import sys
from collections.abc import Mapping
from pathlib import Path

from tinysoul.infra import (
    JsonObject,
    StagingDirectoryManager,
    dumps_json,
    to_json_object,
)
from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.infra.json import JsonValue
from tinysoul.infra.network import ResolvedNetwork
from tinysoul.kernel.action import ActionExecutionControl
from tinysoul.kernel.action.backends import (
    ControlledProcessRunner,
    ProcessRequest,
    ProcessStatus,
)
from tinysoul.kernel.action.execution.executor import ActionExecutionCancelled
from tinysoul.plugins.workspace import (
    WorkspaceBundleWrite,
    WorkspaceRef,
)
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.plugins.workspace.inspection.classification import (
    image_info,
    IMAGE_MEDIA_TYPES,
)
from tinysoul.plugins.workspace.errors import (
    WorkspaceContractError,
    WorkspaceImageValidationError,
)
from tinysoul.plugins.workspace.events import WORKSPACE_ACTION
from tinysoul.prompts.plugins.capabilities import web as prompt_text

from .config import WebSettings
from .errors import (
    WebContractError,
    WebProcessingError,
    WebProcessTimeout,
    WebWorkerProtocolError,
)
from .models import (
    WebDiscoveryResult,
    WebExtractor,
    WebFetchResult,
    WebSearchResult,
)

_MAX_WORKER_STDERR = 8_000
_SAFE_WORKER_ENV = (
    "COMSPEC",
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "WINDIR",
)


from .operations.discovery import (
    _discovery_payload,
    _discovery_preview_payload,
    _discovery_workspace_ref,
    _validate_discovery_globs,
)
from .operations.protocol import (
    _optional_string,
    _require_active,
    _required_non_negative_int,
    _required_string,
    _warning_codes,
    _worker_failure_facts,
    _worker_response,
)
from .operations.search import (
    _search_markdown,
    _search_preview_payload,
    search_results,
    search_selection,
    _search_workspace_ref,
)


class WebCapabilityService:
    """Run Web operations in a fixed worker and commit bounded artifacts."""

    def __init__(
        self,
        *,
        workspace: WorkspaceService,
        settings: WebSettings,
        runtime_env: Mapping[str, str],
        staging: StagingDirectoryManager,
        kimi_api_key: str = "",
        network: ResolvedNetwork = ResolvedNetwork(),
        process_runner: ControlledProcessRunner | None = None,
    ) -> None:
        self._workspace = workspace
        self._settings = settings
        self._network = settings.network.resolve(network)
        self._kimi_network = settings.kimi.network.resolve(self._network)
        self._runtime_env = dict(runtime_env)
        self._staging = staging
        self._kimi_api_key = kimi_api_key
        self._process_runner = process_runner or ControlledProcessRunner()
        self._defuddle_executable = (
            shutil.which("defuddle", path=self._runtime_env.get("PATH")) or "defuddle"
        )

    @property
    def download_enabled(self) -> bool:
        return self._settings.download.enabled

    async def search_by_kimi(
        self,
        *,
        query: str,
        mode: JsonValue = None,
        limit: JsonValue = None,
        sites: JsonValue = None,
        time_window: JsonValue = None,
        invoke_id: str,
        call_id: str,
        control: ActionExecutionControl,
        operations: JoinedOperations | None = None,
    ) -> WebSearchResult:
        """Return sources and passages inline, spilling only oversized evidence."""

        operations = operations or JoinedOperations()
        workspace = self._workspace.using(operations)

        search = self._settings.search_by_kimi
        if not isinstance(query, str) or not query.strip():
            raise WebContractError("Kimi search query must be non-empty")
        if len(query) > search.max_query_chars:
            raise WebProcessingError(
                prompt_text.query_too_long(
                    actual=len(query), limit=search.max_query_chars
                ),
                reason="query_chars_limit_exceeded",
            )
        if not isinstance(invoke_id, str) or not invoke_id:
            raise WebContractError("Kimi search invoke id must be non-empty")
        if not isinstance(call_id, str) or not call_id:
            raise WebContractError("Kimi search call id must be non-empty")
        if not self._kimi_api_key:
            raise WebProcessingError(
                prompt_text.KIMI_WEB_CREDENTIAL_IS_UNAVAILABLE,
                reason="credential_unavailable",
            )
        selected, selection = search_selection(
            search,
            query.strip(),
            mode=mode,
            limit=limit,
            sites=sites,
            time_window=time_window,
        )
        _require_active(control)
        response = await operations.run(
            lambda: self._run_worker(
                {
                    "operation": "search_by_kimi",
                    "mode": selected.value,
                    "selection": selection,
                    "max_result_chars": search.max_result_chars,
                },
                control=control,
                stdout_limit=search.max_result_chars + 16_000,
                include_kimi_key=True,
            )
        )
        count = selection["limit"]
        assert type(count) is int
        results = search_results(response.get("results"), selected, count)
        full_payload = to_json_object(
            {
                "mode": selected.value,
                "results": results,
                "result_count": len(results),
                "truncated": False,
                "untrusted_external_content": True,
            }
        )
        chars = len(dumps_json(full_payload))
        if chars > search.max_result_chars:
            raise WebProcessingError(
                prompt_text.search_result_too_large(limit=search.max_result_chars),
                reason="result_chars_limit_exceeded",
            )
        if chars <= search.max_inline_chars:
            return WebSearchResult(payload=full_payload)

        target_ref = _search_workspace_ref(invoke_id, call_id)
        markdown = _search_markdown(selected.value, selection, results)
        _require_active(control)
        committed = await workspace.write_bundle(
            (
                WorkspaceBundleWrite(
                    ref=target_ref,
                    data=markdown.encode("utf-8"),
                ),
            ),
            event_source=WORKSPACE_ACTION,
        )
        payload = _search_preview_payload(
            mode=selected.value,
            results=results,
            target_ref=target_ref,
            limit=search.max_inline_chars,
        )
        return WebSearchResult(
            payload=payload,
            manifest=committed.manifest,
            record=committed.records[0],
        )

    async def download(
        self,
        *,
        url: str,
        target_ref: str,
        overwrite: bool,
        control: ActionExecutionControl,
        operations: JoinedOperations,
    ) -> JsonObject:
        if not self.download_enabled:
            raise WebContractError("Web image downloads are disabled")
        if not isinstance(url, str) or not url:
            raise WebContractError("Web download URL must be non-empty")
        if not isinstance(overwrite, bool):
            raise WebContractError("Web download overwrite must be boolean")
        if not isinstance(target_ref, str) or not target_ref or "#" in target_ref:
            raise WebProcessingError(
                prompt_text.IMAGE_TARGET, reason="invalid_target_ref"
            )
        try:
            target = WorkspaceRef.parse(target_ref)
        except WorkspaceContractError as exc:
            raise WebProcessingError(
                prompt_text.IMAGE_TARGET, reason="invalid_target_ref"
            ) from exc
        suffix = target.path.suffix.lower()
        if suffix not in IMAGE_MEDIA_TYPES:
            raise WebProcessingError(
                prompt_text.IMAGE_TARGET, reason="invalid_target_ref"
            )
        workspace = self._workspace.using(operations)
        await workspace.check_write_target(str(target), overwrite=overwrite)
        limit = min(self._settings.download.max_bytes, workspace.max_image_bytes)
        _require_active(control)
        async with self._staging.allocate_async("web", operations) as stage:
            request: JsonObject = {
                "operation": "download",
                "url": url,
                "output_path": str(stage),
                "max_source_bytes": limit,
                "request_timeout_seconds": self._settings.request_timeout_seconds,
                "max_redirects": self._settings.max_redirects,
                "user_agent": self._settings.user_agent,
            }
            response = await operations.run(
                lambda: self._run_worker(request, control=control, stdout_limit=4096)
            )

            def read() -> tuple[bytes, str, int, int]:
                try:
                    with (stage / "download").open("rb") as stream:
                        data = stream.read(limit + 1)
                except OSError as exc:
                    raise WebWorkerProtocolError("Unreadable image") from exc
                if len(data) > limit or len(data) != _required_non_negative_int(
                    response, "size"
                ):
                    raise WebWorkerProtocolError("Image length mismatch")
                try:
                    return data, *image_info(data)
                except WorkspaceImageValidationError as exc:
                    raise WebProcessingError(
                        prompt_text.INVALID_IMAGE, reason="unsupported_content_type"
                    ) from exc

            data, media, width, height = await operations.run(read)
            if IMAGE_MEDIA_TYPES[suffix] != media:
                ext = next(s for s, mime in IMAGE_MEDIA_TYPES.items() if mime == media)
                raise WebProcessingError(
                    prompt_text.image_mismatch(media, ext),
                    reason="extension_mismatch",
                    constraint={"detected_media_type": media, "suffix": ext},
                )
            _require_active(control)
            await workspace.write_bundle(
                (WorkspaceBundleWrite(target_ref, data, overwrite),),
                event_source=WORKSPACE_ACTION,
            )
            return {
                "target_ref": target_ref,
                "kind": "image",
                "media_type": media,
                "width": width,
                "height": height,
                "size": len(data),
            }

    async def fetch(
        self,
        *,
        extractor: WebExtractor,
        url: str,
        target_ref: str,
        overwrite: bool,
        control: ActionExecutionControl,
        operations: JoinedOperations | None = None,
    ) -> WebFetchResult:
        """Fetch and extract one public page into Workspace Markdown."""

        operations = operations or JoinedOperations()
        workspace = self._workspace.using(operations)

        if not isinstance(extractor, WebExtractor):
            raise WebContractError("Web extractor is invalid")
        if not isinstance(url, str) or not url:
            raise WebContractError("Web fetch URL must be non-empty")
        if not isinstance(overwrite, bool):
            raise WebContractError("Web fetch overwrite must be boolean")
        if not isinstance(target_ref, str) or not target_ref or "#" in target_ref:
            raise WebProcessingError(
                prompt_text.MARKDOWN_TARGET, reason="invalid_target_ref"
            )
        try:
            target = WorkspaceRef.parse(target_ref)
        except WorkspaceContractError as exc:
            raise WebProcessingError(
                prompt_text.MARKDOWN_TARGET, reason="invalid_target_ref"
            ) from exc
        if target.path.suffix.lower() != ".md":
            raise WebProcessingError(
                prompt_text.MARKDOWN_TARGET, reason="invalid_target_ref"
            )
        await workspace.check_write_target(str(target), overwrite=overwrite)
        _require_active(control)
        async with self._staging.allocate_async("web", operations) as output_path:
            operation = f"fetch_with_{extractor.value}"
            worker_request: JsonObject = {
                "operation": operation,
                "url": url,
                "output_path": str(output_path),
                "max_source_bytes": self._settings.max_source_bytes,
                "max_output_chars": self._settings.max_output_chars,
                "max_excerpt_chars": self._settings.max_excerpt_chars,
                "request_timeout_seconds": self._settings.request_timeout_seconds,
                "max_redirects": self._settings.max_redirects,
                "user_agent": self._settings.user_agent,
            }
            if extractor is WebExtractor.DEFUDDLE:
                worker_request["defuddle_executable"] = self._defuddle_executable
            response = await operations.run(
                lambda: self._run_worker(
                    worker_request,
                    control=control,
                    stdout_limit=32_000,
                    include_kimi_key=extractor is WebExtractor.KIMI,
                )
            )
            markdown_file = _required_string(response, "markdown_file")
            if Path(markdown_file).name != markdown_file:
                raise WebWorkerProtocolError("Web worker Markdown path is invalid")
            markdown_path = output_path / markdown_file
            try:
                data = await operations.run(markdown_path.read_bytes)
                text = data.decode("utf-8")
            except (OSError, UnicodeDecodeError) as exc:
                raise WebWorkerProtocolError(
                    "Web worker Markdown output is unreadable"
                ) from exc
            if not text.strip() or len(text) > self._settings.max_output_chars:
                raise WebWorkerProtocolError(
                    "Web worker Markdown output violates limits"
                )
            if _required_string(response, "extractor") != extractor.value:
                raise WebWorkerProtocolError("Web worker extractor identity is invalid")
            title = _required_string(response, "title")
            excerpt = _required_string(response, "excerpt")
            if len(excerpt) > self._settings.max_excerpt_chars:
                raise WebWorkerProtocolError("Web worker excerpt exceeds its limit")
            content_chars = _required_non_negative_int(
                response, "content_chars", positive=True
            )
            if content_chars != len(text):
                raise WebWorkerProtocolError("Web worker Markdown length mismatch")
            images = _required_non_negative_int(response, "remote_image_count")
            warnings = _warning_codes(response)
            _require_active(control)
            committed = await workspace.write_bundle(
                (
                    WorkspaceBundleWrite(
                        ref=str(target),
                        data=data,
                        overwrite=overwrite,
                    ),
                ),
                event_source=WORKSPACE_ACTION,
            )
        return WebFetchResult(
            markdown_ref=str(target),
            extractor=extractor,
            title=title,
            excerpt=excerpt,
            content_chars=content_chars,
            remote_image_count=images,
            manifest=committed.manifest,
            record=committed.records[0],
            warning_codes=warnings,
        )

    async def discover_pages(
        self,
        *,
        start_url: str,
        max_visit_depth: int,
        include_globs: tuple[str, ...],
        exclude_globs: tuple[str, ...],
        invoke_id: str,
        call_id: str,
        control: ActionExecutionControl,
        operations: JoinedOperations | None = None,
    ) -> WebDiscoveryResult:
        """Discover bounded same-origin page candidates without saving bodies."""

        operations = operations or JoinedOperations()
        workspace = self._workspace.using(operations)

        discovery = self._settings.discover_pages
        if not isinstance(start_url, str) or not start_url.strip():
            raise WebContractError("Web discovery seed URL must be non-empty")
        if len(start_url) > 4_000:
            raise WebProcessingError(
                prompt_text.seed_url_too_long(limit=4_000),
                reason="url_chars_limit_exceeded",
            )
        if (
            isinstance(max_visit_depth, bool)
            or not isinstance(max_visit_depth, int)
            or max_visit_depth < 0
            or max_visit_depth > discovery.max_visit_depth
        ):
            raise WebProcessingError(
                prompt_text.visit_depth_out_of_range(limit=discovery.max_visit_depth),
                reason="visit_depth_limit_exceeded",
            )
        _validate_discovery_globs(include_globs)
        _validate_discovery_globs(exclude_globs)
        for value, name in (
            (invoke_id, "invoke id"),
            (call_id, "call id"),
        ):
            if not isinstance(value, str) or not value:
                raise WebContractError(f"Web discovery {name} must be non-empty")
        _require_active(control)
        response = await operations.run(
            lambda: self._run_worker(
                {
                    "operation": "discover_pages",
                    "start_url": start_url.strip(),
                    "max_visit_depth": max_visit_depth,
                    "include_globs": list(include_globs),
                    "exclude_globs": list(exclude_globs),
                    "max_pages": discovery.max_pages,
                    "max_candidates": discovery.max_candidates,
                    "max_links_per_page": discovery.max_links_per_page,
                    "max_result_chars": discovery.max_result_chars,
                    "max_concurrency": discovery.max_concurrency,
                    "max_tasks_per_minute": discovery.max_tasks_per_minute,
                    "max_request_retries": discovery.max_request_retries,
                    "max_crawl_seconds": discovery.max_crawl_seconds,
                    "allow_query_links": discovery.allow_query_links,
                    "max_source_bytes": self._settings.max_source_bytes,
                    "request_timeout_seconds": self._settings.request_timeout_seconds,
                    "max_redirects": self._settings.max_redirects,
                    "user_agent": self._settings.user_agent,
                },
                control=control,
                stdout_limit=discovery.max_result_chars + 16_000,
            )
        )
        full_payload = _discovery_payload(response, start_url=start_url.strip())
        if len(dumps_json(full_payload)) > discovery.max_result_chars:
            raise WebWorkerProtocolError("Web discovery result violates result limits")
        if len(dumps_json(full_payload)) <= discovery.max_inline_chars:
            return WebDiscoveryResult(payload=full_payload)

        target_ref = _discovery_workspace_ref(invoke_id, call_id)
        document = (
            json.dumps(
                full_payload,
                ensure_ascii=False,
                indent=2,
                sort_keys=True,
            )
            + "\n"
        )
        _require_active(control)
        committed = await workspace.write_bundle(
            (
                WorkspaceBundleWrite(
                    ref=target_ref,
                    data=document.encode("utf-8"),
                ),
            ),
            event_source=WORKSPACE_ACTION,
        )
        preview = _discovery_preview_payload(
            full_payload,
            target_ref=target_ref,
            limit=discovery.max_inline_chars,
        )
        return WebDiscoveryResult(
            payload=preview,
            manifest=committed.manifest,
            record=committed.records[0],
        )

    def _run_worker(
        self,
        request: JsonObject,
        *,
        control: ActionExecutionControl,
        stdout_limit: int,
        include_kimi_key: bool = False,
    ) -> JsonObject:
        env = {
            name: self._runtime_env[name]
            for name in _SAFE_WORKER_ENV
            if self._runtime_env.get(name)
        }
        env["PYTHONIOENCODING"] = "utf-8"
        if include_kimi_key:
            env["TINYSOUL_KIMI_WEB_API_KEY"] = self._kimi_api_key
            request = {
                **request,
                "base_url": self._settings.kimi.base_url,
                "timeout_seconds": self._settings.kimi.timeout_seconds,
                "max_source_bytes": self._settings.max_source_bytes,
            }
        network = self._kimi_network if include_kimi_key else self._network
        env = network.process_environment(env)
        outcome = self._process_runner.run(
            ProcessRequest(
                argv=(
                    sys.executable,
                    "-m",
                    "tinysoul.plugins.capabilities.web.backends.worker",
                ),
                env=env,
                inherit_env=False,
                stdin_text=dumps_json(request),
                stdout_limit=stdout_limit,
                stderr_limit=_MAX_WORKER_STDERR,
            ),
            control,
        )
        if outcome.status is ProcessStatus.TIMED_OUT:
            raise WebProcessTimeout(
                prompt_text.WEB_WORKER_TIMED_OUT, reason="process_timeout"
            )
        if outcome.status is ProcessStatus.CANCELLED:
            control.check_cancelled()
            raise ActionExecutionCancelled("cancelled")
        if outcome.status is ProcessStatus.START_FAILED:
            raise WebProcessingError(
                prompt_text.WEB_WORKER_FAILED_TO_START,
                reason="process_start_failed",
                payload={"error_type": outcome.error_type},
            )
        if outcome.status is ProcessStatus.OUTPUT_FAILED:
            raise WebProcessingError(
                prompt_text.WEB_WORKER_OUTPUT_COULD_NOT_BE_COLLECTED,
                reason="worker_failed",
                payload={"error_type": outcome.error_type},
            )
        _require_active(control)
        response = _worker_response(outcome.stdout)
        if outcome.exit_code != 0 or response.get("ok") is not True:
            reason = _optional_string(response, "reason") or "worker_failed"
            raise WebProcessingError(
                _optional_string(response, "message")
                or prompt_text.WEB_WORKER_COULD_NOT_COMPLETE_THE_REQUEST,
                reason=reason,
                payload=_worker_failure_facts(response),
            )
        return response
