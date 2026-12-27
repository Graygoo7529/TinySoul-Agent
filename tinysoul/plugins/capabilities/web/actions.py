"""ActionEngine integration for Web search and page extraction."""

from __future__ import annotations

from dataclasses import dataclass
from typing import cast

from tinysoul.infra import (
    JsonObject,
    dumps_json,
    StagingError,
)
from tinysoul.kernel.action import (
    ActionContractError,
    ActionEngineBuilder,
    ActionExecution,
    ActionExecutionContext,
    ActionExecutor,
    ActionLocalFailure,
    ActionResult,
    ActionResultStage,
    ActionTraceProjection,
)
from tinysoul.plugins.workspace import (
    WorkspaceContractError,
    WorkspaceError,
)
from tinysoul.plugins.workspace.runtime_bridge import RuntimeWorkspaceBridge
from tinysoul.prompts.plugins.capabilities import web as prompt_text

from .config import WebSettings
from .errors import (
    WebContractError,
    WebProcessingError,
    WebProcessTimeout,
    WebWorkerProtocolError,
    web_failure_disposition,
)
from .models import (
    WebExtractor,
    WebFetchResult,
)
from .service import WebCapabilityService

WEB_SEARCH_KIMI_ACTION = "web.search_by_kimi"
WEB_DISCOVER_PAGES_ACTION = "web.discover_pages"
WEB_FETCH_DEFUDDLE_ACTION = "web.fetch_with_defuddle"
WEB_FETCH_TRAFILATURA_ACTION = "web.fetch_with_trafilatura"
WEB_FETCH_KIMI_ACTION = "web.fetch_with_kimi"
WEB_DOWNLOAD_ACTION = "web.download"


@dataclass(frozen=True)
class _FetchParams:
    url: str
    target_ref: str
    overwrite: bool


@dataclass(frozen=True)
class _DiscoveryParams:
    start_url: str
    max_visit_depth: int
    include_globs: tuple[str, ...]
    exclude_globs: tuple[str, ...]


class KimiSearchExecutor(ActionExecutor):
    """Request sources and passages from the independent Kimi Web service."""

    def __init__(
        self,
        *,
        service: WebCapabilityService,
    ) -> None:
        self._service = service

    async def execute(
        self,
        execution: ActionExecution,
        context: ActionExecutionContext,
    ) -> ActionResult:
        query = execution.call.params.get("query")
        if not isinstance(query, str) or not query.strip():
            return _failed(
                execution,
                prompt_text.KIMI_WEB_SEARCH_REQUIRES_A_NON_EMPTY_QUERY,
                reason="invalid_query",
            )
        try:
            result = await self._service.search_by_kimi(
                query=query,
                mode=execution.call.params.get("mode"),
                limit=execution.call.params.get("limit"),
                sites=execution.call.params.get("sites"),
                time_window=execution.call.params.get("time_window"),
                invoke_id=execution.framework.invoke_id,
                call_id=execution.call.call_id,
                control=context.control,
                operations=context.owner_operations,
            )
        except WebProcessTimeout as exc:
            return _timeout(execution, exc.feedback, reason=exc.reason)
        except WebProcessingError as exc:
            return _failed(
                execution,
                exc.feedback,
                reason=exc.reason,
                frame_data=exc.payload,
                constraint=exc.constraint,
            )
        except WebWorkerProtocolError:
            return _failed(
                execution,
                prompt_text.KIMI_WEB_SEARCH_RETURNED_AN_INVALID_BOUNDED_RESULT,
                reason="worker_protocol_invalid",
            )
        except StagingError:
            return _failed(
                execution,
                prompt_text.KIMI_WEB_SEARCH_STAGING_COULD_NOT_BE_COMPLETED,
                reason="staging_failed",
            )
        except (WebContractError, WorkspaceContractError) as exc:
            return _failed(
                execution,
                prompt_text.KIMI_WEB_SEARCH_COULD_NOT_BE_COMPLETED,
                reason="web_search_failed",
                frame_data={"error_type": type(exc).__name__},
            )
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
        payload = result.payload
        rows = payload.get("results")
        assert isinstance(rows, list)
        memory = {k: v for k, v in payload.items() if k not in {"results", "hint"}}
        sources: list[JsonObject] = []
        heading = prompt_text.search_heading(
            str(payload["mode"]), str(payload["result_count"])
        )
        lines = [heading]
        for row in rows:
            assert isinstance(row, dict)
            meta = tuple(
                str(row[k]) for k in ("site_name", "date", "authority") if row.get(k)
            )
            snippet = str(row["snippet"])
            chunks = row.get("chunks")
            passages = (
                [c for c in chunks if isinstance(c, dict)]
                if isinstance(chunks, list)
                else []
            )
            lines.append(
                prompt_text.search_source_entry(
                    title=str(row["title"]),
                    url=str(row["url"]),
                    meta=meta,
                    snippet=snippet,
                    passages=tuple(
                        (str(c["score"]), str(c["text"])) for c in passages
                    ),
                )
            )
            short: JsonObject = {
                k: row[k] for k in ("title", "url", "site_name", "date", "authority")
            }
            short["snippet"] = snippet[:200]
            if not snippet and passages:
                short["chunks"] = [
                    {**passages[0], "text": str(passages[0]["text"])[:200]}
                ]
            if (
                len(sources) < 8
                and len(dumps_json({"sources": [*sources, short]})) <= 2400
            ):
                sources.append(short)
        memory["results"] = [row for row in sources]
        ref = payload.get("see_more_at")
        if isinstance(ref, str):
            lines.append(prompt_text.search_overflow(ref))
        recall = prompt_text.search_recall(
            heading=heading,
            sources=tuple((str(r["title"]), str(r["url"])) for r in sources),
            see_more_at=ref if isinstance(ref, str) else "",
        )
        return _success(
            execution,
            payload,
            model_text="\n".join(lines),
            projection=ActionTraceProjection(
                (ref,) if isinstance(ref, str) else (), memory, recall
            ),
        )


class WebFetchExecutor(ActionExecutor):
    """Fetch one page with the explicitly selected extractor."""

    def __init__(
        self,
        *,
        extractor: WebExtractor | None,
        service: WebCapabilityService,
    ) -> None:
        self._extractor = extractor
        self._service = service

    async def execute(
        self,
        execution: ActionExecution,
        context: ActionExecutionContext,
    ) -> ActionResult:
        params = _fetch_params(execution)
        if isinstance(params, ActionResult):
            return params
        try:
            if self._extractor is None:
                payload = await self._service.download(
                    url=params.url,
                    target_ref=params.target_ref,
                    overwrite=params.overwrite,
                    control=context.control,
                    operations=context.owner_operations,
                )
                return _success(
                    execution,
                    payload,
                    model_text=prompt_text.image_saved(
                        params.target_ref, str(payload["width"]), str(payload["height"])
                    ),
                )
            result = await self._service.fetch(
                extractor=self._extractor,
                url=params.url,
                target_ref=params.target_ref,
                overwrite=params.overwrite,
                control=context.control,
                operations=context.owner_operations,
            )
        except WebProcessTimeout as exc:
            return _timeout(execution, exc.feedback, reason=exc.reason)
        except WebProcessingError as exc:
            return _failed(
                execution,
                exc.feedback,
                reason=exc.reason,
                frame_data=exc.payload,
                constraint=exc.constraint,
            )
        except WebWorkerProtocolError:
            return _failed(
                execution,
                prompt_text.WEB_FETCH_RETURNED_AN_INVALID_STAGED_RESULT,
                reason="worker_protocol_invalid",
            )
        except StagingError:
            return _failed(
                execution,
                prompt_text.WEB_FETCH_STAGING_COULD_NOT_BE_COMPLETED,
                reason="staging_failed",
            )
        except WorkspaceContractError as exc:
            if exc.feedback:
                return _failed(
                    execution,
                    exc.feedback,
                    reason="invalid_target_ref",
                    frame_data={"error_type": type(exc).__name__},
                )
            return _failed(
                execution,
                (
                    prompt_text.WEB_DOWNLOAD_COULD_NOT_BE_COMPLETED
                    if self._extractor is None
                    else prompt_text.WEB_FETCH_COULD_NOT_BE_COMPLETED
                ),
                reason=(
                    "web_download_failed"
                    if self._extractor is None
                    else "web_fetch_failed"
                ),
                frame_data={"error_type": type(exc).__name__},
            )
        except WebContractError as exc:
            return _failed(
                execution,
                (
                    prompt_text.WEB_DOWNLOAD_COULD_NOT_BE_COMPLETED
                    if self._extractor is None
                    else prompt_text.WEB_FETCH_COULD_NOT_BE_COMPLETED
                ),
                reason=(
                    "web_download_failed"
                    if self._extractor is None
                    else "web_fetch_failed"
                ),
                frame_data={"error_type": type(exc).__name__},
            )
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
        payload = _fetch_payload(result)
        if result.remote_image_count and self._service.download_enabled:
            payload["hint"] = prompt_text.DOWNLOAD_HINT
        return _success(execution, payload)


class WebDiscoveryExecutor(ActionExecutor):
    """Discover same-origin page candidates through the bounded Web service."""

    def __init__(
        self,
        *,
        service: WebCapabilityService,
    ) -> None:
        self._service = service

    async def execute(
        self,
        execution: ActionExecution,
        context: ActionExecutionContext,
    ) -> ActionResult:
        params = _discovery_params(execution)
        if isinstance(params, ActionResult):
            return params
        try:
            result = await self._service.discover_pages(
                start_url=params.start_url,
                max_visit_depth=params.max_visit_depth,
                include_globs=params.include_globs,
                exclude_globs=params.exclude_globs,
                invoke_id=execution.framework.invoke_id,
                call_id=execution.call.call_id,
                control=context.control,
                operations=context.owner_operations,
            )
        except WebProcessTimeout as exc:
            return _timeout(execution, exc.feedback, reason=exc.reason)
        except WebProcessingError as exc:
            return _failed(
                execution,
                exc.feedback,
                reason=exc.reason,
                frame_data=exc.payload,
            )
        except WebWorkerProtocolError:
            return _failed(
                execution,
                prompt_text.WEB_PAGE_DISCOVERY_RETURNED_AN_INVALID_BOUNDED_RESULT,
                reason="worker_protocol_invalid",
            )
        except StagingError:
            return _failed(
                execution,
                prompt_text.WEB_PAGE_DISCOVERY_STAGING_COULD_NOT_BE_COMPLETED,
                reason="staging_failed",
            )
        except (WebContractError, WorkspaceContractError) as exc:
            return _failed(
                execution,
                prompt_text.WEB_PAGE_DISCOVERY_COULD_NOT_BE_COMPLETED,
                reason="web_discovery_failed",
                frame_data={"error_type": type(exc).__name__},
            )
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
        return _success(execution, result.payload)


def register_web_actions(
    builder: ActionEngineBuilder,
    *,
    settings: WebSettings,
    service: WebCapabilityService | None,
) -> ActionEngineBuilder:
    """Bind the generation's prepared service and declare runtime support."""

    search_enabled = settings.search_by_kimi.enabled
    discovery_enabled = settings.discover_pages.enabled
    defuddle_enabled = settings.fetch_with_defuddle.enabled
    trafilatura_enabled = settings.fetch_with_trafilatura.enabled
    kimi_fetch_enabled = settings.fetch_with_kimi.enabled
    if not settings.download.enabled:
        builder.mark_actions_unsupported(WEB_DOWNLOAD_ACTION)
    if not kimi_fetch_enabled:
        builder.mark_actions_unsupported(WEB_FETCH_KIMI_ACTION)
    if not search_enabled:
        builder.mark_actions_unsupported(WEB_SEARCH_KIMI_ACTION)
    if not discovery_enabled:
        builder.mark_actions_unsupported(WEB_DISCOVER_PAGES_ACTION)
    if not defuddle_enabled:
        builder.mark_actions_unsupported(WEB_FETCH_DEFUDDLE_ACTION)
    if not trafilatura_enabled:
        builder.mark_actions_unsupported(WEB_FETCH_TRAFILATURA_ACTION)
    if (
        not search_enabled
        and not discovery_enabled
        and not defuddle_enabled
        and not trafilatura_enabled
        and not kimi_fetch_enabled
        and not settings.download.enabled
    ):
        return builder
    if service is None:
        raise ActionContractError("Enabled Web actions require a prepared service")
    if settings.download.enabled:
        builder.register_executor(
            WEB_DOWNLOAD_ACTION, WebFetchExecutor(extractor=None, service=service)
        )
    if search_enabled:
        builder.register_executor(
            WEB_SEARCH_KIMI_ACTION,
            KimiSearchExecutor(service=service),
        )
    if discovery_enabled:
        builder.register_executor(
            WEB_DISCOVER_PAGES_ACTION,
            WebDiscoveryExecutor(service=service),
        )
    if defuddle_enabled:
        builder.register_executor(
            WEB_FETCH_DEFUDDLE_ACTION,
            WebFetchExecutor(
                extractor=WebExtractor.DEFUDDLE,
                service=service,
            ),
        )
    if trafilatura_enabled:
        builder.register_executor(
            WEB_FETCH_TRAFILATURA_ACTION,
            WebFetchExecutor(
                extractor=WebExtractor.TRAFILATURA,
                service=service,
            ),
        )
    if kimi_fetch_enabled:
        builder.register_executor(
            WEB_FETCH_KIMI_ACTION,
            WebFetchExecutor(extractor=WebExtractor.KIMI, service=service),
        )
    return builder


def _fetch_params(execution: ActionExecution) -> _FetchParams | ActionResult:
    url = execution.call.params.get("url")
    if not isinstance(url, str) or not url:
        return _failed(
            execution,
            prompt_text.url_required(action_name=execution.call.action_name),
            reason="invalid_url",
        )
    target_ref = execution.call.params.get("target_ref")
    if not isinstance(target_ref, str) or not target_ref:
        return _failed(
            execution,
            prompt_text.target_ref_required(action_name=execution.call.action_name),
            reason="invalid_target_ref",
        )
    overwrite = execution.call.params.get("overwrite", False)
    if not isinstance(overwrite, bool):
        return _failed(
            execution,
            prompt_text.WEB_FETCH_OVERWRITE_MUST_BE_BOOLEAN,
            reason="invalid_overwrite",
        )
    return _FetchParams(
        url=url,
        target_ref=target_ref,
        overwrite=overwrite,
    )


def _discovery_params(
    execution: ActionExecution,
) -> _DiscoveryParams | ActionResult:
    start_url = execution.call.params.get("start_url")
    if not isinstance(start_url, str) or not start_url.strip():
        return _failed(
            execution,
            prompt_text.WEB_PAGE_DISCOVERY_REQUIRES_A_NON_EMPTY_START_URL,
            reason="invalid_start_url",
        )
    max_visit_depth = execution.call.params.get("max_visit_depth", 0)
    if (
        isinstance(max_visit_depth, bool)
        or not isinstance(max_visit_depth, int)
        or max_visit_depth < 0
    ):
        return _failed(
            execution,
            prompt_text.INVALID_DISCOVERY_DEPTH,
            reason="invalid_visit_depth",
        )
    include_globs = _string_tuple_param(execution, "include_globs")
    if isinstance(include_globs, ActionResult):
        return include_globs
    exclude_globs = _string_tuple_param(execution, "exclude_globs")
    if isinstance(exclude_globs, ActionResult):
        return exclude_globs
    return _DiscoveryParams(
        start_url=start_url.strip(),
        max_visit_depth=max_visit_depth,
        include_globs=include_globs,
        exclude_globs=exclude_globs,
    )


def _string_tuple_param(
    execution: ActionExecution,
    name: str,
) -> tuple[str, ...] | ActionResult:
    value = execution.call.params.get(name, [])
    if not isinstance(value, list) or any(
        not isinstance(item, str) or not item for item in value
    ):
        return _failed(
            execution,
            prompt_text.discovery_patterns_required(name=name),
            reason="invalid_path_globs",
        )
    return tuple(cast(list[str], value))


def _fetch_payload(result: WebFetchResult) -> JsonObject:
    return {
        "markdown_ref": result.markdown_ref,
        "extractor": result.extractor.value,
        "title": result.title,
        "excerpt": result.excerpt,
        "content_chars": result.content_chars,
        "remote_image_count": result.remote_image_count,
        "untrusted_external_content": True,
        "warning_codes": list(result.warning_codes),
    }


def _success(execution: ActionExecution, payload: JsonObject, *, model_text: str | None = None, projection: ActionTraceProjection | None = None) -> ActionResult:
    return ActionResult.success(
        call_id=execution.call.call_id,
        invoke_id=execution.framework.invoke_id,
        batch_id=execution.framework.batch_id,
        action_name=execution.call.action_name,
        sequence=execution.call.sequence,
        domain=execution.framework.domain,
        payload=payload,
        model_text=model_text, trace_projection=projection,
    )


def _failed(
    execution: ActionExecution,
    model_feedback: str,
    *,
    reason: str,
    frame_data: JsonObject | None = None,
    constraint: JsonObject | None = None,
) -> ActionResult:
    diagnostics = frame_data or {}
    return ActionResult.failed(
        call_id=execution.call.call_id,
        invoke_id=execution.framework.invoke_id,
        batch_id=execution.framework.batch_id,
        action_name=execution.call.action_name,
        stage=ActionResultStage.EXECUTE,
        sequence=execution.call.sequence,
        domain=execution.framework.domain,
        failure=ActionLocalFailure(
            reason=reason,
            scope="web.execution",
            disposition=web_failure_disposition(reason, diagnostics),
            constraint=constraint or {},
            feedback=model_feedback,
        ),
        frame_data=diagnostics,
    )


def _timeout(
    execution: ActionExecution,
    model_feedback: str,
    *,
    reason: str,
) -> ActionResult:
    frame_data: JsonObject = {"executor_leaked": False}
    constraint: JsonObject = {}
    if execution.framework.timeout_seconds is not None:
        constraint["timeout_seconds"] = execution.framework.timeout_seconds
    return ActionResult.timeout(
        call_id=execution.call.call_id,
        invoke_id=execution.framework.invoke_id,
        batch_id=execution.framework.batch_id,
        action_name=execution.call.action_name,
        sequence=execution.call.sequence,
        domain=execution.framework.domain,
        failure=ActionLocalFailure(
            reason=reason,
            scope="web.execution",
            disposition=web_failure_disposition(reason, frame_data),
            feedback=model_feedback,
            constraint=constraint,
        ),
        frame_data=frame_data,
    )
