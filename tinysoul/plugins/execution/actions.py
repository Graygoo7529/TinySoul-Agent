"""Convergent execution Actions over one process-backed Job protocol."""

from enum import StrEnum

from tinysoul.prompts.plugins import execution as prompt_text
from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.infra.json import JsonObject, dumps_json
from tinysoul.kernel.action import (
    ActionEngineBuilder,
    ActionExecution,
    ActionExecutionContext,
    ActionFailureDisposition,
    ActionLocalFailure,
    ActionResult,
    ActionResultStage,
    ActionTraceProjection,
)
from tinysoul.kernel.jobs.output import channel_positions
from tinysoul.kernel.jobs import JobError, JobRequestError, JobState
from tinysoul.kernel.jobs.runtime_bridge import RuntimeJobsBridge
from tinysoul.plugins.home import AgentHomeContractError, AgentHomeError
from tinysoul.plugins.home.errors import AgentHomeRuntimeCopyRequired
from tinysoul.plugins.home.runtime_bridge import RuntimeAgentHomeBridge
from tinysoul.plugins.home.services import HomeService
from tinysoul.plugins.workspace import WorkspaceContractError, WorkspaceError
from tinysoul.plugins.workspace.errors import WorkspaceReconciliationError
from tinysoul.plugins.workspace.runtime_bridge import RuntimeWorkspaceBridge
from tinysoul.plugins.workspace.services import WorkspaceService

from .engine import ExecutionEngine
from .backend import ProcessJobBackend
from .failures import ExecutionRequestError, ExecutionStartError


class ExecutionOperation(StrEnum):
    RUN = "run"
    START = "start"
    STDIN = "stdin"
    COLLECT = "collect"


EXECUTION_ACTIONS = tuple(f"execution.{item.value}" for item in ExecutionOperation)


class ExecutionActionExecutor:
    def __init__(
        self,
        engine: ExecutionEngine,
        operation: ExecutionOperation,
        *,
        home: HomeService,
        workspace: WorkspaceService,
    ) -> None:
        self._engine, self._operation = engine, operation
        self._home, self._workspace = home, workspace

    async def execute(
        self, execution: ActionExecution, context: ActionExecutionContext
    ) -> ActionResult:
        try:
            result = await self._execute(execution, context)
        except ExecutionRequestError as exc:
            return _failed(
                execution,
                exc.feedback,
                "invalid_request",
            )
        except (
            JobRequestError,
            WorkspaceContractError,
            AgentHomeContractError,
        ) as exc:
            return _failed(
                execution,
                exc.feedback
                or prompt_text.THE_EXECUTION_REQUEST_IS_UNAVAILABLE_OR_INVALID,
                "invalid_request",
            )
        except ExecutionStartError:
            return _failed(
                execution,
                prompt_text.THE_REQUESTED_PROCESS_COULD_NOT_START,
                "start_failed",
            )
        except JobError as exc:
            raise RuntimeJobsBridge().from_error(exc) from exc
        except AgentHomeRuntimeCopyRequired as exc:
            raise RuntimeAgentHomeBridge().runtime_copy_required(
                ref=exc.ref, payload=exc.to_payload()
            ) from exc
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
        except AgentHomeError as exc:
            raise RuntimeAgentHomeBridge().from_home_error(exc) from exc
        return result

    async def _execute(
        self, execution: ActionExecution, context: ActionExecutionContext
    ) -> ActionResult:
        params = execution.call.params
        turn_id = execution.framework.turn_id
        jobs = self._engine.jobs
        operation = self._operation
        if operation in {ExecutionOperation.STDIN, ExecutionOperation.COLLECT}:
            job_id = params.get("job_id")
            if not isinstance(job_id, str) or not job_id:
                raise ExecutionRequestError("Provide the target Job's job_id.")
            backend = jobs.backend(turn_id, job_id, ProcessJobBackend)
            if operation is ExecutionOperation.STDIN:
                text, close = params.get("text", ""), params.get("close", False)
                if not isinstance(text, str) or not isinstance(close, bool):
                    raise ExecutionRequestError(
                        "Provide stdin text as a string and close as a boolean."
                    )
                accepted = await context.owner_operations.run(
                    lambda: backend.write_stdin(text, close=close)
                )
                payload: JsonObject = {
                    "job_id": job_id,
                    "accepted_bytes": accepted,
                    "stdin_closed": close and accepted == len(text.encode("utf-8")),
                }
            else:
                stdout, stderr = channel_positions(
                    params.get("cursor"), ("stdout", "stderr")
                )
                limit = params.get("max_chars")
                if limit is not None and type(limit) is not int:
                    raise ExecutionRequestError(
                        "Provide integer output cursors and an integer max_chars value."
                    )
                payload = await context.owner_operations.run(
                    lambda: backend.collect(
                        stdout_cursor=stdout, stderr_cursor=stderr, max_chars=limit
                    )
                )
                payload = {**jobs.snapshot(turn_id, job_id).to_json(), **payload}
        else:
            interpreter, command, source = (
                params.get("interpreter"),
                params.get("command"),
                params.get("source_ref"),
            )
            args, cwd, interactive = (
                params.get("args", []),
                params.get("cwd_ref", ""),
                params.get("interactive", False),
            )
            output_encoding = params.get("output_encoding")
            if (
                not isinstance(interpreter, str)
                or (command is not None and not isinstance(command, str))
                or (source is not None and not isinstance(source, str))
                or not isinstance(cwd, str)
                or not isinstance(interactive, bool)
                or (output_encoding is not None and not isinstance(output_encoding, str))
                or not isinstance(args, list)
                or any(not isinstance(item, str) for item in args)
            ):
                raise ExecutionRequestError(
                    "Provide a declared interpreter, string command/source_ref and args, a string cwd_ref, and a boolean interactive value."
                )
            arguments = tuple(item for item in args if isinstance(item, str))
            if (
                (command is None) == (source is None)
                or (operation is not ExecutionOperation.START and interactive)
            ):
                raise ExecutionRequestError(
                    "Provide exactly one of command or source_ref; interactive is only supported by execution.start."
                )
            backend = await self._engine.start(
                turn_id=turn_id,
                interpreter=interpreter,
                command=command,
                source_ref=source,
                args=arguments,
                cwd_ref=cwd,
                interactive=interactive,
                home=self._home,
                operations=context.owner_operations,
                output_encoding=output_encoding,
            )
            if operation is not ExecutionOperation.START:
                await self._engine.wait(turn_id, backend.job_id)
            payload = {
                **jobs.snapshot(turn_id, backend.job_id).to_json(),
                **(await context.owner_operations.run(backend.collect) if operation is ExecutionOperation.RUN else await backend.describe()),
            }

        # Files already exist in the real Workspace. Reconciliation publishes
        # metadata; cancellation never rolls those filesystem effects back.
        async def sync() -> None:
            result = await self._workspace.using(JoinedOperations()).reconcile()
            # Live Jobs may be changing the directory during discovery. The
            # owner retains its previous index; final Turn cleanup requires a
            # complete scan after all execution has stopped.
            if not result.complete and not jobs.has_unresolved(turn_id):
                raise WorkspaceReconciliationError(
                    "Execution Workspace reconciliation is incomplete"
                )

        await context.owner_operations.finish(sync)
        projection = None
        narrative = None
        if operation in {ExecutionOperation.RUN, ExecutionOperation.COLLECT}:
            cursor = payload["next_cursor"]
            compact = {
                key: value
                for key, value in payload.items()
                if key != "next_cursor"
            }
            for stream in ("stdout", "stderr"):
                value = str(payload[stream])
                compact[stream] = value[:600]
                if len(value) > 600:
                    compact[stream + "_excerpted"] = True
            refs = tuple(
                dict.fromkeys(
                    ref
                    for key in ("result_refs", "workspace_refs")
                    for values in (payload.get(key),)
                    if isinstance(values, list)
                    for ref in values
                    if isinstance(ref, str) and ref.startswith("workspace:")
                )
            )
            summary = prompt_text.output_summary(
                str(payload["job_id"]),
                str(payload.get("state")),
                str(payload["exit_code"]) if payload.get("exit_code") is not None else "",
                str(payload["stdout_bytes"]), str(payload["stderr_bytes"]),
                refs,
            )
            narrative = prompt_text.output_report(
                summary,
                str(payload["stdout"]),
                str(payload["stderr"]),
                dumps_json(cursor),
                str(payload["job_id"]),
                str(payload["state"]) not in {s.value for s in JobState if s.terminal}
                or bool(payload["stdout_truncated"] or payload["stderr_truncated"]),
            )
            projection = ActionTraceProjection(refs, compact, summary)
        if (
            operation is ExecutionOperation.RUN
            and payload.get("state") == JobState.FAILED.value
        ):
            return _failed(
                execution,
                prompt_text.PROCESS_EXECUTION_FAILED,
                "process_failed",
                payload=compact,
            )
        return ActionResult.success(
            call_id=execution.call.call_id,
            invoke_id=execution.framework.invoke_id,
            batch_id=execution.framework.batch_id,
            action_name=execution.call.action_name,
            sequence=execution.call.sequence,
            domain=execution.framework.domain,
            payload=payload,
            trace_projection=projection,
            model_text=narrative,
        )


def register_execution_actions(
    builder: ActionEngineBuilder,
    *,
    engine: ExecutionEngine,
    home: HomeService,
    workspace: WorkspaceService,
) -> ActionEngineBuilder:
    for operation in ExecutionOperation:
        supported = engine.script_available or engine.shell_available
        identity = f"execution.{operation}"
        if not supported:
            builder.mark_actions_unsupported(identity)
        else:
            builder.register_executor(
                identity,
                ExecutionActionExecutor(
                    engine, operation, home=home, workspace=workspace
                ),
            )
            if operation in {ExecutionOperation.RUN, ExecutionOperation.START}:
                builder.with_action_hint(
                    identity,
                    prompt_text.available_interpreters_hint(
                        names=tuple(item.value for item in engine.available_interpreters)
                    ),
                )
    return builder


def _failed(
    execution: ActionExecution,
    feedback: str,
    reason: str,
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
        failure=ActionLocalFailure(
            reason=reason,
            scope="execution.action",
            disposition=ActionFailureDisposition.CHANGE_REQUEST,
            feedback=feedback,
        ),
        payload=payload,
    )
