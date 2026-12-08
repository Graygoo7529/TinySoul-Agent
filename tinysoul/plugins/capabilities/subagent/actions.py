"""Explicit ACP connection and delegation actions; Job controls remain in core."""

from enum import StrEnum

from tinysoul.prompts.plugins.capabilities import subagent as prompt_text
from tinysoul.infra.json import JsonObject, dumps_json
from tinysoul.infra.continuation import ContinuationError, OpaqueContinuationCodec
from tinysoul.kernel.jobs.output import channel_positions
from tinysoul.kernel.retrieval.contracts import SearchFailure
from tinysoul.kernel.retrieval.disclosure import DisclosureUnit, DisclosurePage
from tinysoul.infra.process import ManagedProcessCloseError
from tinysoul.kernel.action import (
    ActionEngineBuilder,
    ActionExecution,
    ActionExecutionContext,
    ActionResult,
    ActionLocalFailure,
    ActionFailureDisposition,
    ActionResultStage,
    ActionTraceProjection,
)
from tinysoul.kernel.jobs import JobError, JobRequestError
from tinysoul.kernel.jobs.runtime_bridge import RuntimeJobsBridge
from tinysoul.plugins.workspace import WorkspaceError, WorkspaceContractError
from tinysoul.plugins.workspace.runtime_bridge import RuntimeWorkspaceBridge
from .engine import SubagentEngine
from .failures import SubagentFailure, SubagentRequestError
from .runtime_bridge import RuntimeSubagentBridge


class SubagentOperation(StrEnum):
    AGENTS = "agents"
    CONNECT = "connect"
    DELEGATE = "delegate"
    RESPOND = "respond"
    COLLECT = "collect"
    DISCONNECT = "disconnect"


class SubagentAction:
    def __init__(
        self, engine: SubagentEngine, operation: SubagentOperation, scenario: str
    ) -> None:
        self._engine, self._operation, self._scenario = engine, operation, scenario

    async def execute(
        self, execution: ActionExecution, context: ActionExecutionContext
    ) -> ActionResult:
        try:
            payload: JsonObject = await self._execute(execution, context)
            projection = None
            narrative = None
            if self._operation is SubagentOperation.COLLECT:
                body, ref = str(payload["text"]), str(payload["result_ref"])
                summary = prompt_text.collected(str(payload["job_id"]), len(body), ref)
                cursor = payload["next_cursor"]
                assert isinstance(cursor, dict)
                narrative = (
                    summary
                    + "\n"
                    + body
                    + "\n"
                    + prompt_text.next_cursor(str(cursor["text"]))
                )
                projection = ActionTraceProjection(
                    (ref,),
                    {**payload, "text": body[:600], "excerpted": len(body) > 600},
                    summary,
                )
            elif self._operation is SubagentOperation.AGENTS:
                read = context.bookmarks.open(
                    execution.call.action_name, execution.call.params
                )
                rows = payload["agents"]
                assert isinstance(rows, list)
                units = tuple(
                    DisclosureUnit(
                        str(a["agent_id"]), str(a["agent_id"]), str(a["description"]), a
                    )
                    for a in rows
                    if isinstance(a, dict)
                )
                page = DisclosurePage(
                    "subagent:agents", "directory", content=units
                ).render(
                    codec=OpaqueContinuationCodec(owner="subagent", operation="agents"),
                    max_chars=8192,
                    continuation=read,
                )
                payload = {
                    "agents": [
                        {
                            "agent_id": i.unit.ref,
                            "description": i.unit.text[i.start : i.end],
                        }
                        for i in page.items
                    ],
                    "next_continuation": page.next_continuation,
                }
                narrative = page.model_text
                selected = []
                for item in page.items:
                    agent: JsonObject = {
                        "agent_id": item.unit.ref,
                        "description": item.unit.text[item.start : item.end][:160],
                    }
                    if len(dumps_json({"agents": [*selected, agent]})) > 1200:
                        break
                    selected.append(agent)
                memory: JsonObject = {
                    "shown": len(page.items),
                    "has_more": page.next_continuation is not None,
                    "agents": [a for a in selected],
                }
                projection = ActionTraceProjection(
                    (),
                    memory,
                    prompt_text.listed_agents(
                        len(page.items), tuple(str(a["agent_id"]) for a in selected)
                    ),
                )
        except (SearchFailure, ContinuationError) as exc:
            return ActionResult.failed(
                call_id=execution.call.call_id,
                invoke_id=execution.framework.invoke_id,
                batch_id=execution.framework.batch_id,
                action_name=execution.call.action_name,
                sequence=execution.call.sequence,
                domain=execution.framework.domain,
                stage=ActionResultStage.EXECUTE,
                failure=ActionLocalFailure(
                    reason=exc.kind.value
                    if isinstance(exc, SearchFailure)
                    else exc.reason.value,
                    scope="subagent.action",
                    disposition=ActionFailureDisposition.CHANGE_REQUEST,
                    feedback=str(exc),
                ),
            )
        except (SubagentRequestError, JobRequestError, WorkspaceContractError) as exc:
            return ActionResult.failed(
                call_id=execution.call.call_id,
                invoke_id=execution.framework.invoke_id,
                batch_id=execution.framework.batch_id,
                action_name=execution.call.action_name,
                sequence=execution.call.sequence,
                domain=execution.framework.domain,
                stage=ActionResultStage.EXECUTE,
                failure=ActionLocalFailure(
                    reason=exc.reason.value
                    if isinstance(exc, SubagentRequestError)
                    else "invalid_request",
                    scope="subagent.action",
                    disposition=ActionFailureDisposition.CHANGE_REQUEST,
                    feedback=str(exc)
                    if isinstance(exc, SubagentRequestError)
                    else exc.feedback or prompt_text.RESOURCE_UNAVAILABLE,
                ),
            )
        except JobError as exc:
            raise RuntimeJobsBridge().from_error(exc) from exc
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
        except ManagedProcessCloseError as exc:
            raise RuntimeSubagentBridge().close_failed(exc) from exc
        return ActionResult.success(
            call_id=execution.call.call_id,
            invoke_id=execution.framework.invoke_id,
            batch_id=execution.framework.batch_id,
            action_name=execution.call.action_name,
            sequence=execution.call.sequence,
            domain=execution.framework.domain,
            payload=payload,
            model_text=narrative, trace_projection=projection,
        )

    async def _execute(
        self, execution: ActionExecution, context: ActionExecutionContext
    ) -> JsonObject:
        params, turn_id, engine = (
            execution.call.params,
            execution.framework.turn_id,
            self._engine,
        )

        def text(key: str, default: str | None = None) -> str:
            value = params.get(key, default)
            if not isinstance(value, str):
                raise SubagentRequestError(
                    SubagentFailure.INVALID_REQUEST,
                    prompt_text.REQUIRED_ACTION_TEXT_OR_IDENTITY_IS_ABSENT,
                )
            return value

        match self._operation:
            case SubagentOperation.AGENTS:
                return engine.agents()
            case SubagentOperation.CONNECT:
                return await engine.connect(
                    turn_id, self._scenario, text("agent_id"), text("cwd_ref", "")
                )
            case SubagentOperation.DELEGATE:
                refs = params.get("references", [])
                if (
                    not isinstance(refs, list)
                    or len(refs) > 8
                    or any(not isinstance(ref, str) for ref in refs)
                ):
                    raise SubagentRequestError(
                        SubagentFailure.INVALID_REQUEST,
                        prompt_text.REFERENCE_REFS_MUST_BE_A_BOUNDED_LIST,
                    )
                brief = await engine.prepare_brief(
                    text("brief"),
                    tuple(ref for ref in refs if isinstance(ref, str)),
                    context.owner_operations,
                )
                job_id = await engine.delegate(turn_id, text("connection_id"), brief)
                return {"job_id": job_id, "connection_id": text("connection_id")}
            case SubagentOperation.RESPOND:
                engine.backend(turn_id, text("job_id")).respond(
                    text("request_id"), text("option_id")
                )
                return {
                    "job_id": text("job_id"),
                    "request_id": text("request_id"),
                    "accepted": True,
                }
            case SubagentOperation.COLLECT:
                (start,) = channel_positions(params.get("cursor"), ("text",))
                return await engine.backend(turn_id, text("job_id")).collect(start)
            case SubagentOperation.DISCONNECT:
                await engine.disconnect(turn_id, text("connection_id"))
                return {"connection_id": text("connection_id"), "disconnected": True}


def register_subagent_actions(
    builder: ActionEngineBuilder, *, engine: SubagentEngine, scenario: str
) -> ActionEngineBuilder:
    for operation in SubagentOperation:
        identity = f"subagent.{operation.value}"
        if engine.available:
            builder.register_executor(
                identity, SubagentAction(engine, operation, scenario)
            )
        else:
            builder.mark_actions_unsupported(identity)
    return builder
