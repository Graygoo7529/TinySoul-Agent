"""Four finite actions over the MCP owner and the existing LLM task path."""

from enum import StrEnum

from tinysoul.prompts.plugins.capabilities import expand as prompt_text
from tinysoul.infra.json import JsonObject, dumps_json
from tinysoul.infra.continuation import ContinuationError, ContinuationFailureReason
from tinysoul.infra.process import ManagedProcessCloseError
from tinysoul.kernel.action import (
    ActionEngineBuilder,
    ActionExecution,
    ActionExecutionContext,
    ActionResult,
    ActionTraceProjection,
    ActionLocalFailure,
    ActionFailureDisposition,
    ActionResultStage,
)
from tinysoul.kernel.action.tasks import ActionTaskFactory
from tinysoul.kernel.retrieval.operations import SearchSession
from tinysoul.kernel.retrieval.contracts import (
    SearchFailure,
    SearchContext,
    SearchFailureKind,
    ModelStep,
    SearchPage, search_memory,
)
from tinysoul.kernel.retrieval.disclosure import InspectPage
from tinysoul.kernel.retrieval.requests import parse_retrieval_request
from tinysoul.plugins.workspace import WorkspaceError
from tinysoul.plugins.workspace.runtime_bridge import RuntimeWorkspaceBridge
from .engine import ExpandEngine, directory_identity
from .failures import ExpandFailure, ExpandRequestError
from .runtime_bridge import RuntimeExpandBridge


class ExpandOperation(StrEnum):
    INSPECT = "inspect"
    SEARCH = "search"
    CALL = "call"


class ExpandAction:
    def __init__(
        self,
        engine: ExpandEngine,
        operation: ExpandOperation,
        tasks: ActionTaskFactory,
        queries: SearchSession | None = None,
    ) -> None:
        self._engine, self._operation, self._queries = engine, operation, queries
        self._tasks = tasks

    async def execute(
        self, execution: ActionExecution, context: ActionExecutionContext
    ) -> ActionResult:
        try:
            result = await self._execute(execution, context)
        except ContinuationError as exc:
            reason = (
                ExpandFailure.CAPACITY
                if exc.reason is ContinuationFailureReason.BUDGET_TOO_SMALL
                else ExpandFailure.INVALID_REQUEST
            )
            return _failure(execution, ExpandRequestError(reason, str(exc)))
        except SearchFailure as exc:
            return _failure(
                execution,
                ExpandRequestError(
                    ExpandFailure.SELECTION
                    if exc.kind is SearchFailureKind.OPERATION_FAILED
                    else ExpandFailure.INVALID_REQUEST,
                    str(exc),
                ),
                payload={
                    "reason": exc.kind.value,
                    "scope_required": exc.kind is SearchFailureKind.SCOPE_REQUIRED,
                },
            )
        except ExpandRequestError as exc:
            return _failure(execution, exc)
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
        except ManagedProcessCloseError as exc:
            raise RuntimeExpandBridge().close_failed(exc) from exc
        if isinstance(result, dict) and result.get("is_error"):
            return _failure(
                execution,
                ExpandRequestError(
                    ExpandFailure.REMOTE, prompt_text.REMOTE_TOOL_REPORTED_A_FAILURE
                ),
                payload=result,
            )
        if isinstance(result, SearchPage):
            payload = result.to_json()
            memory = result.recollection()
            projection = ActionTraceProjection((), memory, search_memory(memory))
            narrative = result.narrative(execution.call.action_name)
        elif isinstance(result, InspectPage):
            payload = result.to_json()
            projection = ActionTraceProjection(
                (), result.canonical_payload, result.recollection_text
            )
            narrative = result.model_text
        else:
            payload = result
            content = result.get("content", [])
            blocks = (
                [b for b in content if isinstance(b, dict)]
                if isinstance(content, list)
                else []
            )
            refs = tuple(
                dict.fromkeys(
                    ref
                    for ref in (
                        result.get("result_ref"),
                        *(b.get("ref") for b in blocks),
                    )
                    if isinstance(ref, str) and ref.startswith("workspace:")
                )
            )
            pieces: list[str] = []
            if "structured" in result:
                pieces.append(dumps_json(result["structured"]))
            for block in blocks:
                if isinstance(block.get("text"), str):
                    pieces.append(str(block["text"]))
                elif isinstance(block.get("ref"), str):
                    ref = str(block["ref"])
                    if "summary" in block:
                        pieces.append(
                            prompt_text.spilled_text_block(
                                ref=ref, summary=str(block.get("summary") or "")
                            )
                        )
                    else:
                        pieces.append(
                            prompt_text.spilled_resource_block(
                                ref=ref,
                                media_type=str(block.get("media_type") or ""),
                            )
                        )
                elif isinstance(block.get("uri"), str):
                    pieces.append(
                        prompt_text.external_resource_block(
                            name=str(block.get("name") or ""),
                            uri=str(block["uri"]),
                        )
                    )
            server_id = str(result["server_id"])
            tool_name = str(result["tool_name"])
            top_result_ref = (
                str(result["result_ref"])
                if isinstance(result.get("result_ref"), str)
                else ""
            )
            narrative = prompt_text.call_narrative(
                server_id=server_id,
                tool_name=tool_name,
                pieces=tuple(pieces),
                result_ref=top_result_ref,
            )
            memory = {
                key: result[key]
                for key in ("server_id", "tool_name", "is_error", "result_ref")
                if key in result
            }
            excerpt = "\n".join(piece for piece in pieces if piece)[:600]
            memory["content"] = [{"type": "text", "text": excerpt}] if excerpt else []
            memory["result_refs"] = list(refs)
            projection = ActionTraceProjection(
                refs,
                memory,
                prompt_text.call_memory(
                    server_id=server_id,
                    tool_name=tool_name,
                    excerpt=excerpt,
                    refs=refs,
                ),
            )
        return ActionResult.success(
            call_id=execution.call.call_id,
            invoke_id=execution.framework.invoke_id,
            batch_id=execution.framework.batch_id,
            action_name=execution.call.action_name,
            sequence=execution.call.sequence,
            domain=execution.framework.domain,
            payload=payload, model_text=narrative, trace_projection=projection,
        )

    async def _execute(
        self, execution: ActionExecution, context: ActionExecutionContext
    ) -> JsonObject | SearchPage | InspectPage:
        params, engine = execution.call.params, self._engine
        if self._operation is ExpandOperation.CALL:
            ref, arguments = params.get("ref"), params.get("arguments")
            if not isinstance(ref, str) or not isinstance(arguments, dict):
                raise ExpandRequestError(
                    ExpandFailure.INVALID_REQUEST,
                    prompt_text.INVALID_DIRECTORY_REF,
                )
            server, name = directory_identity(ref)
            if not name:
                raise ExpandRequestError(ExpandFailure.INVALID_REQUEST, prompt_text.INVALID_DIRECTORY_REF)
            return await engine.call(
                server, name, arguments, operations=context.owner_operations
            )
        if self._operation is ExpandOperation.SEARCH:
            if self._queries is None:
                raise ExpandRequestError(
                    ExpandFailure.INVALID_REQUEST,
                    prompt_text.TOOL_SEARCH_IS_NOT_CONFIGURED,
                )
            request = parse_retrieval_request(params, self._queries.retrieval_policies[0])
            if isinstance(request, str):
                return await self._queries.search(request)
            use_context = any(isinstance(step, ModelStep) and step.context is SearchContext.CURRENT for step in request.steps)
            inputs = await self._tasks.selection_input(
                execution,
                include_context=use_context,
                control=context.control,
            )
            return await self._queries.search(request, inputs=inputs)
        return await engine.inspect(context.bookmarks.open(execution.call.action_name, params))


def register_expand_actions(
    builder: ActionEngineBuilder,
    *,
    engine: ExpandEngine,
    tasks: ActionTaskFactory,
    queries: SearchSession | None = None,
) -> ActionEngineBuilder:
    for operation in ExpandOperation:
        identity = f"expand.{operation.value}"
        if engine.available:
            builder.register_executor(
                identity, ExpandAction(engine, operation, tasks, queries)
            )
        else:
            builder.mark_actions_unsupported(identity)
    return builder


def _failure(
    execution: ActionExecution,
    error: ExpandRequestError,
    *,
    payload: JsonObject | None = None,
) -> ActionResult:
    return ActionResult.failed(
        call_id=execution.call.call_id,
        invoke_id=execution.framework.invoke_id,
        batch_id=execution.framework.batch_id,
        action_name=execution.call.action_name,
        sequence=execution.call.sequence,
        domain=execution.framework.domain,
        stage=ActionResultStage.EXECUTE,
        payload=payload,
        failure=ActionLocalFailure(
            reason=error.reason.value,
            scope="expand.action",
            disposition=ActionFailureDisposition.CHANGE_REQUEST,
            feedback=str(error),
        ),
    )
