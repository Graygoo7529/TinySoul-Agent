"""Home Reflection diff/review over the Home owner's effective copies."""

from __future__ import annotations

from dataclasses import dataclass, replace

from tinysoul.prompts.plugins import home as prompt_text
from tinysoul.infra.concurrency import JoinedOperations
from tinysoul.kernel.action import (
    ActionEngineBuilder,
    ActionExecution,
    ActionExecutionContext,
    ActionResult,
    ActionResultStage,
    ActionLocalFailure,
    ActionFailureDisposition,
    ActionExecutor,
    ActionTraceProjection,
)
from tinysoul.kernel.retrieval.disclosure import DisclosurePage, DisclosureUnit
from tinysoul.kernel.retrieval.contracts import SearchFailure
from tinysoul.infra.continuation import ContinuationError, OpaqueContinuationCodec
from ..review import HomeReviewChange, HomeReviewResolution
from tinysoul.plugins.home.services import HomeReviewService
from tinysoul.plugins.home.errors import AgentHomeContractError, AgentHomeError
from tinysoul.plugins.home.runtime_bridge import RuntimeAgentHomeBridge
from tinysoul.plugins.home.background import HOME_CONTEXT_UPDATE
from tinysoul.infra.json import JsonObject, dumps_json, to_json_object
from tinysoul.runtime import Signal

HOME_REVIEW_ACTIONS = ("home.diff", "home.review")


@dataclass(frozen=True)
class ReviewComparison(DisclosureUnit):
    """Keep source-side text ranges for the diff card, even on a partial page."""

    sides: tuple[tuple[str, int, str, bool], ...] = ()

    def slice_data(self, start: int, end: int) -> JsonObject:
        return {
            key: {
                "text": side[max(0, start - offset) : max(0, end - offset)],
                "truncated": partial or start > offset or end < offset + len(side),
            }
            for key, offset, side, partial in self.sides
        }


class HomeReviewExecutor(ActionExecutor):
    """Expose selected review operations without a separate task state machine."""

    def __init__(self, home: HomeReviewService) -> None:
        self._home = home

    async def execute(
        self,
        execution: ActionExecution,
        context: ActionExecutionContext,
    ) -> ActionResult:
        if execution.call.action_name not in HOME_REVIEW_ACTIONS:
            return _failed(execution, prompt_text.UNKNOWN_HOME_REVIEW_ACTION)
        # A bounded review finishes its selected owner commits and records them
        # before the Action runner propagates cancellation.
        return await context.owner_operations.run_async(
            lambda: self._review(
                execution,
                replace(context, owner_operations=JoinedOperations()),
            )
        )

    async def _review(
        self,
        execution: ActionExecution,
        context: ActionExecutionContext,
    ) -> ActionResult:
        home = self._home.using(context.owner_operations)
        params = execution.call.params
        read = None
        projection = None
        narrative = None
        if execution.call.action_name == "home.diff":
            try:
                read = context.bookmarks.open("home.diff", params)
            except SearchFailure as exc:
                return _failed(execution, str(exc))
            params = read.selection.params
        raw_paths = params.get("paths", [])
        if not isinstance(raw_paths, list) or any(
            not isinstance(path, str) or not path for path in raw_paths
        ):
            return _failed(execution, prompt_text.PATHS_MUST_CONTAIN_HOME_REFS)
        paths = tuple(dict.fromkeys(str(path) for path in raw_paths))
        try:
            snapshot = await home.review_snapshot()
            if read is not None:
                selected = tuple(
                    review
                    for review in snapshot.reviews
                    if not paths or review.ref in paths
                )
                units = []
                for review in selected:
                    change = isinstance(review, HomeReviewChange)
                    label = (
                        review.state.value
                        if isinstance(review, HomeReviewChange)
                        else "skill_review"
                    )
                    body = label
                    data: JsonObject = {"kind": "change" if change else "skill_review"}
                    if paths:
                        candidate, partial = (
                            (review.runtime_text, review.runtime_truncated)
                            if isinstance(review, HomeReviewChange)
                            else (
                                review.skill_memory.text,
                                review.skill_memory.truncated,
                            )
                        )
                        before_header, after_header = prompt_text.diff_headers(
                            review.actual_truncated, partial, change
                        )
                        before = before_header + review.actual_text
                        body = before + after_header + candidate
                        data["actual"] = {
                            "text": review.actual_text,
                            "truncated": review.actual_truncated,
                        }
                        if isinstance(review, HomeReviewChange):
                            data["state"] = review.state.value
                            data["changed_from_baseline"] = review.actual_changed_from_baseline
                            if review.actual_changed_from_baseline:
                                body += "\n" + prompt_text.DIFF_BASELINE_CHANGED
                        data["runtime" if change else "skill_memory"] = {
                            "text": candidate,
                            "truncated": partial,
                        }
                        units.append(
                            ReviewComparison(
                                review.ref,
                                label,
                                body,
                                data,
                                sides=(
                                    (
                                        "actual",
                                        len(before_header),
                                        review.actual_text,
                                        review.actual_truncated,
                                    ),
                                    (
                                        "runtime" if change else "skill_memory",
                                        len(before) + len(after_header),
                                        candidate,
                                        partial,
                                    ),
                                ),
                            )
                        )
                    else:
                        units.append(DisclosureUnit(review.ref, label, body, data))
                page = DisclosurePage(
                    "home:review", "diff", content=tuple(units)
                ).render(
                    codec=OpaqueContinuationCodec(owner="home", operation="diff"),
                    max_chars=8192,
                    continuation=read,
                )
                payload = page.to_json()
                narrative = page.model_text
                refs = tuple(dict.fromkeys(i.unit.ref for i in page.items))
                memory: JsonObject = {
                    "item_count": len(page.items),
                    "has_more": page.next_continuation is not None,
                    "items": [],
                }
                rows = memory["items"]
                assert isinstance(rows, list)
                for part in page.items:
                    row: JsonObject = {
                        "ref": part.unit.ref,
                        "kind": part.unit.data["kind"],
                    }
                    for key, side in part.unit.slice_data(part.start, part.end).items():
                        assert isinstance(side, dict)
                        row[key] = {"text": str(side["text"])[:200], "excerpted": True}
                    if len(dumps_json({"items": [*rows, row]})) > 1600:
                        break
                    rows.append(row)
                projection = ActionTraceProjection(refs, memory, prompt_text.diff_memory(len(page.items), refs[:4]))
            else:
                bus = context.require_signal_bus()
                decision = params.get("decision")
                if not paths or decision not in {"accept", "reject"}:
                    return _failed(
                        execution, prompt_text.SELECT_HOME_REFS_AND_ACCEPT_OR_REJECT
                    )
                resolution = HomeReviewResolution(str(decision))
                results: list[JsonObject] = []
                for path in paths:
                    reviews = tuple(
                        review for review in snapshot.reviews if review.ref == path
                    )
                    if not reviews:
                        results.append(
                            {
                                "ref": path,
                                "reviewed": False,
                                "reason": "no_pending_change",
                            }
                        )
                        continue
                    changes = tuple(
                        review
                        for review in reviews
                        if isinstance(review, HomeReviewChange)
                    )
                    if resolution is HomeReviewResolution.ACCEPT and not changes:
                        results.append(
                            {
                                "ref": path,
                                "reviewed": False,
                                "reason": "edit_effective_skill_before_accepting",
                            }
                        )
                        continue
                    for review in reviews:
                        if not isinstance(review, HomeReviewChange):
                            current = tuple(
                                item
                                for item in (await home.review_snapshot()).reviews
                                if item.ref == path
                                and not isinstance(item, HomeReviewChange)
                            )
                            if not current:
                                continue
                            review = current[0]
                        await home.resolve_review(
                            review.token,
                            (
                                resolution
                                if isinstance(review, HomeReviewChange)
                                else HomeReviewResolution.REJECT
                            ),
                        )
                    results.append(
                        {"ref": path, "reviewed": True, "decision": decision}
                    )
                payload = to_json_object({"items": results})
                bus.emit(
                    Signal(
                        name=HOME_CONTEXT_UPDATE,
                        source="home.review",
                        scope=execution.framework.scope,
                        payload={"refresh": True},
                    )
                )
        except (ContinuationError, SearchFailure) as exc:
            return _failed(execution, str(exc))
        except AgentHomeContractError:
            return _failed(
                execution,
                prompt_text.INVALID_REVIEW_REQUEST,
            )
        except AgentHomeError as exc:
            raise RuntimeAgentHomeBridge().from_home_error(exc) from exc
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


def register_home_review_actions(
    builder: ActionEngineBuilder,
    *,
    controller: HomeReviewExecutor,
) -> ActionEngineBuilder:
    for handler in HOME_REVIEW_ACTIONS:
        builder.register_executor(handler, controller)
    return builder


def _failed(execution: ActionExecution, feedback: str) -> ActionResult:
    return ActionResult.failed(
        call_id=execution.call.call_id,
        invoke_id=execution.framework.invoke_id,
        batch_id=execution.framework.batch_id,
        action_name=execution.call.action_name,
        stage=ActionResultStage.EXECUTE,
        sequence=execution.call.sequence,
        domain=execution.framework.domain,
        failure=ActionLocalFailure(
            reason="invalid_review",
            scope="home.reflection",
            disposition=ActionFailureDisposition.CHANGE_REQUEST,
            feedback=feedback,
        ),
    )
