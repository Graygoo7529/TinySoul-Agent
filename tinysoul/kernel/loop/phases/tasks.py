"""Loop phase execution units."""

from __future__ import annotations
from dataclasses import replace
from typing import cast

from tinysoul.prompts.kernel import loop as prompt_text
from tinysoul.kernel.context import ContextEngine, ControlResult
from tinysoul.kernel.action import ActionPhaseResult, ActionPhaseResultStage
from tinysoul.infra.json import JsonObject
from tinysoul.llm.protocol.requests import (
    CallSettings,
    ResponseReceipt,
    TaskCall,
    TaskCancellation,
)
from tinysoul.llm.protocol.responses import AnswerFormat, TaskResult
from tinysoul.llm.protocol.tools import ToolScope, ToolSelection, ToolSpec, ToolUse

from ..interaction.cancellation import TurnCancellation
from ..errors import LoopContractError
from .contracts import LLMRunner


async def _run_visible_task(
    llm: LLMRunner, context: ContextEngine, call: TaskCall
) -> TaskResult:
    receipt = ResponseReceipt()
    try:
        result = await llm.run(replace(call, receipt=receipt))
        if result.raw_response is not None:
            receipt.received = True
        return result
    finally:
        if receipt.received:
            context.mark_model_consumed(call.messages)


def _merge_tool_scopes(
    *scopes: ToolScope,
    forced_name: str | None = None,
) -> ToolScope:
    tools: list[ToolSpec] = []
    names: set[str] = set()
    for scope in scopes:
        for tool in scope.visible_tools():
            if tool.name in names:
                raise LoopContractError(f"Duplicate tool in merged scope: {tool.name}")
            tools.append(tool)
            names.add(tool.name)
    allowed_names = tuple(tool.name for tool in tools)
    return ToolScope(
        tools=tuple(tools),
        selection=ToolSelection(
            allowed_names=allowed_names,
            forced_name=forced_name,
        ),
    )


def _required_tool_settings() -> CallSettings:
    return CallSettings(answer_format=AnswerFormat.NONE, tool_use=ToolUse.REQUIRED)


def _turn_task_cancellation(
    cancellation: TurnCancellation | None,
) -> TaskCancellation | None:
    if cancellation is None:
        return None
    return TaskCancellation(
        cancelled=cancellation.requested,
        remaining_seconds=lambda: None,
        reason=lambda: "turn_cancelled",
    )


def _task_result_feedback(result: TaskResult) -> str:
    if result.failure is None or not result.failure.model_feedback:
        return prompt_text.INVALID_PHASE_OUTPUT
    return result.failure.model_feedback


def _control_result_payload(result: ControlResult) -> JsonObject:
    return {
        "call_id": result.call_id,
        "tool_name": result.tool_name,
        "status": result.status.value,
        "stage": result.stage.value,
        "feedback": result.model_feedback,
        "frame_data": result.frame_data,
    }


def _action_phase_note(result: ActionPhaseResult) -> str:
    # frame_data is diagnostic. Only a SCOPE failure's selected domains
    # belong in model context; neither error_type nor arbitrary metadata do.
    domains = (
        result.frame_data.get("selected_domains")
        if result.stage is ActionPhaseResultStage.SCOPE
        else None
    )
    selected = (
        tuple(cast(list[str], domains))
        if isinstance(domains, list) and all(isinstance(d, str) for d in domains)
        else ()
    )
    return prompt_text.action_phase_note(
        result.stage.value,
        selected,
        result.failure.feedback,
        result.failure.disposition.value,
    )
