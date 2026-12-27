"""Workspace actions use the same scoped service as SDK and Gateway."""

from __future__ import annotations


from urllib.parse import unquote
from tinysoul.infra.continuation import (
    ContinuationError,
    ContinuationFailureReason,
    OpaqueContinuationCodec,
)
from tinysoul.infra.json import JsonObject, dumps_json
from tinysoul.kernel.action import (
    ActionExecution,
    ActionExecutionContext,
    ActionExecutor,
    ActionResult,
    ActionTraceProjection,
)
from tinysoul.kernel.action.tasks import ActionTaskFactory, ActionTaskOutput
from tinysoul.kernel.context import PromptBlock, TaskPrompt
from tinysoul.kernel.retrieval.disclosure import InspectPage, coverage_text, fragment_range
from tinysoul.llm.protocol.responses import AnswerFormat
from tinysoul.kernel.loop.phases import LLMRunner
from tinysoul.kernel.retrieval.contracts import (
    search_memory,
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
from ..events import WORKSPACE_ACTION
from ..refs import WorkspaceRef
from ..inspection.reader import WorkspaceReader
from ..runtime_bridge import RuntimeWorkspaceBridge
from ..services import WorkspaceService
from ..storage.manifest import WorkspaceResourceKind, WorkspaceResourceRecord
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
                else str(exc),
                {"reason": exc.reason.value, **exc.constraint},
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
            read = context.bookmarks.open(action, params)
            params = read.selection.params
            ref = _text(params, "ref")
            page = await workspace.inspect(
                ref,
                continuation=read,
                max_chars=_integer(params, "max_chars", workspace.max_inspect_chars),
            )
            visuals = (ref,) if page.view == "image" else ()
            recall = page.canonical_payload
            if visuals:
                recall.update(
                    {
                        k: page.metadata[k]
                        for k in ("width", "height", "size", "media_type")
                    }
                )
            return _success(
                execution,
                page.to_json(),
                model_text=page.model_text,
                visual_refs=visuals,
                trace_projection=ActionTraceProjection(
                    origin_refs=(ref,),
                    canonical_payload=recall,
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
                model_text=page.narrative(action),
                trace_projection=ActionTraceProjection(
                    origin_refs=tuple(item.ref for item in page.items),
                    canonical_payload=page.recollection(),
                    model_text=search_memory(page.recollection()),
                ),
            )
        if action == "workspace.pin":
            refs = params.get("refs")
            pinned = params.get("pinned", True)
            if (
                type(pinned) is not bool
                or not isinstance(refs, list)
                or not all(isinstance(r, str) for r in refs)
            ):
                return _failed(
                    execution, prompt_text.INVALID_PIN, {"reason": "invalid_request"}
                )
            try:
                result = await workspace.pin(
                    tuple(r for r in refs if isinstance(r, str)),
                    pinned=pinned,
                    event_source=WORKSPACE_ACTION,
                )
            except WorkspaceContractError as exc:
                return _failed(
                    execution,
                    exc.feedback or prompt_text.INVALID_PIN,
                    {"reason": "invalid_request"},
                )
            return _success(
                execution,
                {
                    "pinned": pinned,
                    "records": [
                        {
                            "ref": r.ref,
                            "pinned": r.pinned,
                            "pin_sources": list(r.pin_sources),
                        }
                        for r in result.records
                    ],
                },
                model_text=prompt_text.pin_result(
                    pinned, tuple((r.ref, r.pinned) for r in result.records)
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
                event_source=WORKSPACE_ACTION,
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
            record = await workspace.edit_text(target, edits, event_source=WORKSPACE_ACTION)
        elif action == "workspace.append":
            record = await workspace.append_text(
                target, _text(params, "text", allow_empty=True), event_source=WORKSPACE_ACTION
            )
        elif action in {"workspace.copy", "workspace.move"}:
            transfer = workspace.copy if action == "workspace.copy" else workspace.move
            record = await transfer(
                _text(params, "source_ref"), target, event_source=WORKSPACE_ACTION
            )
        elif action == "workspace.mkdir":
            record = await workspace.mkdir(target, event_source=WORKSPACE_ACTION)
        elif action == "workspace.restore":
            if ("ref" in params) == ("trash_ref" in params):
                raise WorkspaceContractError("Provide exactly one restore selector")
            key = "ref" if "ref" in params else "trash_ref"
            value = _text(params, key)
            if not value.startswith(
                "workspace:" if key == "ref" else "trash:workspace/"
            ):
                raise WorkspaceContractError("Invalid restore selector")
            record = await workspace.restore_resource(value, event_source=WORKSPACE_ACTION)
        elif action == "workspace.delete":
            item = await workspace.trash_resource(target, event_source=WORKSPACE_ACTION)
            return _success(
                execution, {"trash_ref": item.ref, "ref": item.original.ref}
            )
        else:
            raise WorkspaceContractError("Unknown Workspace action")
        facts = _record_payload(record)
        if action == "workspace.create" and _flag(params, "pin"):
            await _pin_written(workspace, record.ref, facts)
        return _success(execution, facts)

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
        await workspace.check_write_target(
            resource, overwrite=bool(marker) or overwrite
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
            if not self._tasks.images_fit(tuple(blocks)):
                return _failed(
                    execution, prompt_text.IMAGE_BUDGET, {"reason": "input_capacity"}
                )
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
        leading_separator = ""
        text = value
        if marker:
            if (
                prefix
                and not prefix.endswith(("\n", "\r"))
                and not text.startswith(("\n", "\r"))
            ):
                leading_separator = "\n"
                text = leading_separator + text
            if suffix and not text.endswith(("\n", "\r")) and not suffix.startswith(("\n", "\r")):
                text += "\n"
            details["generated_chars"] = len(value)
        if len(text) > budget:
            return _failed(
                execution,
                prompt_text.TARGET_TRUNCATED,
                {"reason": "artifact_too_large"},
            )
        context.control.check_cancelled()
        final = prefix + text + suffix
        record = await workspace.write_text(
            resource, final, overwrite=bool(marker) or overwrite, event_source=WORKSPACE_ACTION
        )
        # Locate generated lines, excluding a newline that merely terminates the old last line.
        start = len(prefix) + len(leading_separator)
        stop = start + len(value)
        if (
            start
            and final[start - 1] not in "\r\n"
            and final[start:stop].startswith(("\n", "\r"))
        ):
            start += 2 if final[start:stop].startswith("\r\n") else 1
        first = len(final[:start].splitlines()) + 1
        last = max(first, len(final[:stop].splitlines()))
        written = record.ref + (
            f"#L{first}" + (f"-L{last}" if first != last else "") if marker else ""
        )
        facts: JsonObject = {
            **_record_payload(record),
            **details,
            "written_ref": written,
            "generated_chars": len(value),
            "written_range": {"start_line": first, "end_line": last},
        }
        title = prompt_text.compose_receipt(written, len(value), record.size)
        if _flag(params, "pin"):
            await _pin_written(workspace, resource, facts)
            if not facts["pin_applied"]:
                title += " " + str(facts["pin_feedback"])
        limit = workspace.max_inspect_chars
        preview: JsonObject = {}
        coverage = ""
        if record.kind is WorkspaceResourceKind.TEXT:
            try:
                read = context.bookmarks.open("workspace.inspect", {"ref": written})
                document = WorkspaceReader.text_selection(
                    record,
                    written,
                    final.replace("\r\n", "\n").replace("\r", "\n"),
                    metadata={
                        "ref": written,
                        "title": record.relative_path,
                        "kind": record.kind.value,
                        "media_type": record.media_type,
                    },
                )

                def fits_receipt(p: InspectPage) -> bool:
                    envelope: JsonObject = {
                        **facts,
                        "preview_complete": p.next_continuation is None,
                        "preview_coverage": [i.coverage for i in p.items],
                        "preview": p.to_json(),
                    }
                    return (
                        len(dumps_json(envelope)) <= limit
                        and len(title) + 1 + len(p.model_text) <= limit
                    )

                page = document.render(
                    codec=OpaqueContinuationCodec(
                        owner="workspace", operation="inspect"
                    ),
                    max_chars=limit,
                    continuation=read,
                    fits_envelope=fits_receipt,
                )
                facts.update(
                    preview_complete=page.next_continuation is None,
                    preview_coverage=[i.coverage for i in page.items],
                )
                preview["preview"] = page.to_json()
                body = page.model_text
                coverage = "; ".join(coverage_text(i.coverage) for i in page.items)
            except (ContinuationError, SearchFailure):
                facts["preview_available"] = False
                body = prompt_text.COMPOSE_PREVIEW_UNAVAILABLE
        else:
            # A JSON-escaped control character can occupy six transport characters.
            available = max(0, limit - len(dumps_json(facts)) - len(title) - 120)
            excerpt = value[:available]
            while (
                len(dumps_json({"generated_excerpt": excerpt})) > available and excerpt
            ):
                excerpt = excerpt[: len(excerpt) // 2]
            facts.update(preview_complete=excerpt == value, preview_chars=len(excerpt))
            preview["generated_excerpt"] = excerpt
            body = prompt_text.compose_metadata_excerpt(excerpt)
        return _success(
            execution,
            {**facts, **preview},
            model_text=title + "\n" + body,
            trace_projection=ActionTraceProjection(
                origin_refs=tuple(dict.fromkeys((written, *references))),
                canonical_payload=facts,
                model_text=prompt_text.compose_memory(
                    title, facts.get("preview_complete") is True, coverage
                ),
            ),
        )


async def _pin_written(
    workspace: WorkspaceService, ref: str, facts: JsonObject
) -> None:
    try:
        await workspace.pin((ref,), event_source=WORKSPACE_ACTION)
        facts["pin_applied"] = True
    except WorkspaceContractError as exc:
        facts.update(
            pin_applied=False, pin_feedback=exc.feedback or prompt_text.INVALID_PIN
        )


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
