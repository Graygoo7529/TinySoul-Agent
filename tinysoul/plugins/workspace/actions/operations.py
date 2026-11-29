"""Workspace actions use the same scoped service as SDK and Gateway."""

from __future__ import annotations

from urllib.parse import unquote
from tinysoul.infra.continuation import ContinuationError, ContinuationFailureReason
from tinysoul.infra.json import JsonObject
from tinysoul.kernel.action import (
    ActionExecution,
    ActionExecutionContext,
    ActionExecutor,
    ActionResult,
    ActionTraceProjection,
)
from tinysoul.kernel.action.tasks import ActionTaskFactory, ActionTaskOutput
from tinysoul.kernel.context import PromptBlock, TaskPrompt
from tinysoul.kernel.retrieval.disclosure import fragment_range
from tinysoul.llm.protocol.responses import AnswerFormat
from tinysoul.kernel.loop.phases import LLMRunner
from tinysoul.kernel.retrieval.contracts import (
    ModelStep,
    SearchContext,
    SearchFailure,
)
from tinysoul.kernel.retrieval.requests import parse_retrieval_request
from tinysoul.prompts.plugins import workspace as prompt_text

from ..errors import (
    WorkspaceContractError,
    WorkspaceError,
    WorkspacePromptReferenceError,
)
from ..prompts import WorkspacePromptReferenceResolver
from ..refs import WorkspaceRef
from ..runtime_bridge import RuntimeWorkspaceBridge
from ..services import WorkspaceService
from ..storage.manifest import WorkspaceResourceRecord
from ..storage.mutations import WorkspaceEditPosition, WorkspaceTextEdit
from .results import _failed, _success


class WorkspaceExecutor(ActionExecutor):
    """Validate intent, perform bounded work, and publish committed metadata."""

    def __init__(
        self,
        workspace: WorkspaceService,
        tasks: ActionTaskFactory,
        llm: LLMRunner,
        bridge: RuntimeWorkspaceBridge,
    ) -> None:
        self._workspace = workspace
        self._tasks, self._llm, self._bridge = tasks, llm, bridge

    async def execute(
        self, execution: ActionExecution, context: ActionExecutionContext
    ) -> ActionResult:
        workspace = self._workspace.using(context.owner_operations)
        try:
            return await self._execute(workspace, execution, context)
        except SearchFailure as exc:
            return _failed(execution, str(exc), {"reason": exc.kind.value})
        except ContinuationError as exc:
            return _failed(
                execution,
                prompt_text.inspect_page_budget(workspace.max_inspect_chars)
                if exc.reason is ContinuationFailureReason.BUDGET_TOO_SMALL
                else prompt_text.INSPECT_CONTINUATION_INVALID,
                {"reason": exc.reason.value, "ref": execution.call.params.get("ref")},
            )
        except WorkspacePromptReferenceError as exc:
            return _failed(
                execution,
                exc.feedback,
                {"reason": exc.reason, **exc.payload},
            )
        except WorkspaceContractError as exc:
            return _failed(
                execution,
                exc.feedback or prompt_text.INVALID_WORKSPACE_REQUEST,
                {"reason": "request_conflict"},
            )
        except WorkspaceError as exc:
            raise self._bridge.from_workspace_error(exc) from exc

    async def _execute(
        self,
        workspace: WorkspaceService,
        execution: ActionExecution,
        context: ActionExecutionContext,
    ) -> ActionResult:
        params, action = execution.call.params, execution.call.action_name
        if action == "workspace.inspect":
            ref = _text(params, "ref")
            continuation = params.get("continuation")
            if continuation is not None and not isinstance(continuation, str):
                raise WorkspaceContractError("Continuation must be text")
            page = await workspace.inspect(
                ref,
                continuation=continuation,
                max_chars=_integer(params, "max_chars", workspace.max_inspect_chars),
            )
            return _success(
                execution,
                page.to_json(),
                model_text=page.model_text,
                trace_projection=ActionTraceProjection(
                    origin_refs=(ref,),
                    canonical_payload=page.canonical_payload,
                    model_text=page.recollection_text,
                ),
            )
        if action == "workspace.search":
            if not workspace.retrieval_policies:
                raise WorkspaceContractError("Workspace Search is not configured")
            request = parse_retrieval_request(params, workspace.retrieval_policies[0])
            if isinstance(request, str):
                page = await workspace.search(request)
            else:
                use_context = any(
                    isinstance(step, ModelStep)
                    and step.context is SearchContext.CURRENT
                    for step in request.steps
                )
                inputs = await self._tasks.selection_input(
                    execution,
                    include_context=use_context,
                    control=context.control,
                )
                page = await workspace.search(request, inputs=inputs)
            return _success(
                execution,
                page.to_json(),
                trace_projection=ActionTraceProjection(
                    origin_refs=tuple(item.ref for item in page.items),
                    canonical_payload=page.recollection(),
                ),
            )
        target = _text(params, "target_ref") if action != "workspace.restore" else ""
        if action == "workspace.compose":
            return await self._generate(workspace, execution, context, target)
        context.control.check_cancelled()
        if action == "workspace.create":
            text = _text(params, "text", allow_empty=True)
            if len(text) > workspace.max_create_chars:
                return _failed(
                    execution,
                    prompt_text.create_limit(workspace.max_create_chars),
                    {
                        "reason": "create_chars_exceeded",
                        "limit": workspace.max_create_chars,
                    },
                )
            record = await workspace.write_text(
                target,
                text,
                overwrite=_flag(params, "overwrite"),
            )
        elif action == "workspace.edit":
            values = params.get("edits")
            if not isinstance(values, list) or not values or len(values) > 64:
                raise WorkspaceContractError(
                    "Workspace edit requires a bounded edit list"
                )
            edits: list[WorkspaceTextEdit] = []
            for item in values:
                if not isinstance(item, dict) or set(item) - {
                    "old_text",
                    "new_text",
                    "position",
                }:
                    raise WorkspaceContractError("Workspace edit fields are invalid")
                edits.append(
                    WorkspaceTextEdit(
                        _text(item, "old_text"),
                        _text(item, "new_text", allow_empty=True),
                        WorkspaceEditPosition.parse(item.get("position", "replace")),
                    )
                )
            record = await workspace.edit_text(target, edits)
        elif action == "workspace.append":
            record = await workspace.append_text(
                target, _text(params, "text", allow_empty=True)
            )
        elif action == "workspace.move":
            record = await workspace.move(_text(params, "source_ref"), target)
        elif action == "workspace.mkdir":
            record = await workspace.mkdir(target)
        elif action == "workspace.restore":
            if ("ref" in params) == ("trash_ref" in params):
                raise WorkspaceContractError("Provide exactly one restore selector")
            key = "ref" if "ref" in params else "trash_ref"
            value = _text(params, key)
            if not value.startswith(
                "workspace:" if key == "ref" else "trash:workspace/"
            ):
                raise WorkspaceContractError("Invalid restore selector")
            record = await workspace.restore_resource(value)
        elif action == "workspace.delete":
            item = await workspace.trash_resource(target)
            return _success(
                execution, {"trash_ref": item.ref, "ref": item.original.ref}
            )
        else:
            raise WorkspaceContractError("Unknown Workspace action")
        return _success(execution, _record_payload(record))

    async def _generate(
        self,
        workspace: WorkspaceService,
        execution: ActionExecution,
        context: ActionExecutionContext,
        target: str,
    ) -> ActionResult:
        params = execution.call.params
        instruction = _text(params, "instruction")
        if len(instruction) > workspace.compose_settings.max_instruction_chars:
            raise WorkspaceContractError("Composition instruction exceeds its limit")
        resource, marker, fragment = target.partition("#")
        WorkspaceRef.parse(resource)
        fragment = unquote(fragment)
        mode = WorkspaceEditPosition.parse(params.get("mode", "replace"))
        if (marker and not fragment) or (
            not marker and mode is not WorkspaceEditPosition.REPLACE
        ):
            raise WorkspaceContractError(
                "Invalid compose fragment/mode", feedback=prompt_text.COMPOSE_MODE
            )
        refs = params.get("references", [])
        if (
            not isinstance(refs, list)
            or len(refs) > workspace.compose_settings.max_reference_refs
        ):
            raise WorkspaceContractError("Invalid reference list")
        references: list[str] = []
        identities: set[tuple[str, str]] = set()
        for ref in refs:
            if not isinstance(ref, str):
                raise WorkspaceContractError("Expected a reference")
            path, sep, part = ref.partition("#")
            identity = path, unquote(part)
            if (
                identity in identities
                or (sep and not part)
                or (
                    path == resource
                    and (not fragment or not part or identity[1] == fragment)
                )
            ):
                raise WorkspaceContractError(
                    "Duplicate or self-referential compose input"
                )
            identities.add(identity)
            references.append(ref)

        exists = await workspace.write_target_exists(resource)
        overwrite = _flag(params, "overwrite")
        if (marker and not exists) or (not marker and exists and not overwrite):
            raise WorkspaceContractError(
                "Invalid compose target", feedback=prompt_text.COMPOSE_TARGET
            )
        blocks = [
            PromptBlock.from_text(
                "task_prompt:input:workspace:instruction",
                prompt_text.task_input(target=target, instruction=instruction),
            )
        ]
        prefix = suffix = ""
        details: JsonObject = {}
        if exists:
            read = await workspace.read_text(
                resource, max_chars=workspace.max_write_chars
            )
            if read.truncated:
                return _failed(
                    execution,
                    prompt_text.TARGET_TRUNCATED,
                    {"reason": "target_truncated", "ref": target},
                )
            span = read.text
            if marker:
                first, last = fragment_range(read.text, fragment)
                lines = read.text.splitlines(keepends=True)
                prefix, span, suffix = (
                    "".join(lines[: first - 1]),
                    "".join(lines[first - 1 : last]),
                    "".join(lines[last:]),
                )
                blocks.append(
                    PromptBlock.from_text(
                        "task_prompt:input:workspace:preceding",
                        prompt_text.PRECEDING + prefix[-1200:],
                    )
                )
                blocks.append(
                    PromptBlock.from_text(
                        "task_prompt:input:workspace:following",
                        prompt_text.FOLLOWING + suffix[:1200],
                    )
                )
                details = {
                    "fragment": fragment,
                    "mode": mode.value,
                    "target_range": {"start_line": first, "end_line": last},
                }
                if mode is WorkspaceEditPosition.BEFORE:
                    suffix = span + suffix
                elif mode is WorkspaceEditPosition.AFTER:
                    prefix += span
            blocks.append(
                PromptBlock.from_text("task_prompt:input:workspace:target", span)
            )
        budget = workspace.max_write_chars - len(prefix) - len(suffix)
        if budget <= 0:
            return _failed(
                execution, prompt_text.TARGET_TRUNCATED, {"reason": "target_full"}
            )
        resolver = WorkspacePromptReferenceResolver(
            workspace, runtime_bridge=self._bridge
        )
        for ref in references:
            blocks.extend(await resolver.resolve_reference(ref))
        prompt = TaskPrompt(
            guide_blocks=(
                PromptBlock.from_text(
                    "task_prompt:guide:workspace",
                    prompt_text.RESOURCE_DATA_GUIDE
                    + (
                        prompt_text.COMPOSE_FRAGMENT
                        if marker
                        else prompt_text.COMPOSE_GUIDE
                    ),
                ),
            ),
            input_blocks=tuple(blocks),
            output_blocks=(
                PromptBlock.from_text(
                    "task_prompt:output:workspace",
                    prompt_text.compose_expected_output(
                        max_write_chars=budget, fragment=bool(marker)
                    ),
                ),
            ),
        )
        context.owner_operations.check_cancelled()
        context.control.check_cancelled()
        task = await self._tasks.create(
            execution=execution,
            prompt=prompt,
            control=context.control,
            consumer="workspace.compose.generate",
            answer_format=AnswerFormat.TEXT,
        )
        value = ActionTaskOutput.text(
            await self._llm.run(task),
            execution,
            subject="Workspace composition",
            max_chars=budget,
        )
        if isinstance(value, ActionResult):
            return value
        text = value
        if marker:
            if prefix and not prefix.endswith("\n") and not text.startswith("\n"):
                text = "\n" + text
            if suffix and not text.endswith("\n") and not suffix.startswith("\n"):
                text += "\n"
            details["generated_chars"] = len(value)
        if len(text) > budget:
            return _failed(
                execution,
                prompt_text.TARGET_TRUNCATED,
                {"reason": "artifact_too_large"},
            )
        context.control.check_cancelled()
        record = await workspace.write_text(
            resource, prefix + text + suffix, overwrite=bool(marker) or overwrite
        )
        return _success(execution, {**_record_payload(record), **details})


def _text(
    params: JsonObject,
    name: str,
    *,
    default: str | None = None,
    allow_empty: bool = False,
) -> str:
    value = params.get(name, default)
    if not isinstance(value, str) or (
        not allow_empty and default is None and not value
    ):
        raise WorkspaceContractError("Workspace text parameter is invalid")
    return value


def _integer(params: JsonObject, name: str, default: int) -> int:
    value = params.get(name, default)
    if type(value) is not int:
        raise WorkspaceContractError("Workspace numeric parameter is invalid")
    return value


def _flag(params: JsonObject, name: str) -> bool:
    value = params.get(name, False)
    if not isinstance(value, bool):
        raise WorkspaceContractError("Workspace flag is invalid")
    return value


def _record_payload(record: WorkspaceResourceRecord) -> JsonObject:
    return {
        "ref": record.ref,
        "summary": record.summary,
        "kind": record.kind.value,
        "media_type": record.media_type,
        "size": record.size,
        "mtime_ns": record.mtime_ns,
    }
