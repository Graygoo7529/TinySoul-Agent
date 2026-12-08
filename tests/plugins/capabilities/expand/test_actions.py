import sys
from datetime import date
from pathlib import Path

import pytest

pytestmark = pytest.mark.integration

from tests.support.model_uses import action_tasks
from tests.support.actions import packaged_catalog
from tinysoul.kernel.action.execution.executor import ExecutorRegistry
from tinysoul.kernel.action.execution.runner import ActionBatchRunner
from tinysoul.infra.json import JsonObject, dumps_json
from tinysoul.infra.model_services import ModelServices
from tinysoul.infra.model_services.config import ModelServicesSettings
from tinysoul.kernel.action.call import ActionCall
from tinysoul.kernel.action.execution.executor import ActionExecutionContext
from tinysoul.kernel.action.execution.preparation import ActionExecutionBuilder
from tinysoul.kernel.action.models import (
    ModelImplementation,
    ModelOperation,
    ModelUseBinding,
    ModelUseDescriptor,
    ModelUseRegistry,
)
from tinysoul.kernel.action.result import ActionResultStatus
from tinysoul.kernel.context import ContextEngineBuilder
from tinysoul.kernel.retrieval.contracts import (
    DirectorySource,
    OperationKind,
    RetrievalRequest,
    SourceKind,
)
from tinysoul.kernel.retrieval.operations import SearchSession
from tinysoul.kernel.retrieval.policy import RetrievalPolicy
from tinysoul.kernel.retrieval.selection import CandidateSelector
from tinysoul.llm.protocol.requests import ModelContextOverflowPolicy, TaskCall
from tinysoul.llm.protocol.responses import (
    JsonAnswer,
    RawResponse,
    TaskFailure,
    TaskFailureReason,
    TaskResult,
    TaskResultStatus,
)
from tinysoul.plugins.capabilities.expand.actions import ExpandAction, ExpandOperation
from tinysoul.plugins.capabilities.expand.config import (
    ExpandSettings,
    MCPServerSettings,
)
from tinysoul.plugins.capabilities.expand.engine import ExpandEngine
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceSettings
from tinysoul.runtime import RunLevel, RunScope


class Selector:
    def __init__(self) -> None:
        self.calls: list[TaskCall] = []
        self.answer: JsonObject = {"items": [{"id": "c0", "basis_ids": ["u0"]}]}
        self.overflow = False

    async def run(self, call: TaskCall) -> TaskResult:
        self.calls.append(call)
        if self.overflow:
            return TaskResult(
                status=TaskResultStatus.FAILURE,
                raw_response=None,
                answer=None,
                failure=TaskFailure(reason=TaskFailureReason.INPUT_CAPACITY),
            )
        return TaskResult.success(
            raw_response=RawResponse("{}", "selector", "test"),
            answer=JsonAnswer(self.answer),
            tool_calls=(),
        )


@pytest.mark.parametrize("inline_limit", [16000, 1400])
async def test_catalog_inspect_search_call_share_definitions_and_bounded_selection(
    tmp_path: Path,
    inline_limit: int,
) -> None:
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path / "workspace")
    ).build()
    engine = ExpandEngine(
        ExpandSettings(
            page_size=1,
            max_inline_chars=inline_limit,
            servers=(
                MCPServerSettings(
                    "local",
                    enabled=True,
                    command=sys.executable,
                    args=(str(Path(__file__).with_name("fixture_server.py")),),
                ),
            ),
        ),
        root=tmp_path,
        workspace=workspace,
        environment={},
    )
    context = ContextEngineBuilder(system_text="Identity").build()
    context.begin_turn("Find arithmetic tools", turn_id="2026-10-06/109")
    await context.open_segments(date(2026, 9, 21))
    selector = Selector()
    runner = action_tasks(context)
    services = ModelServices(ModelServicesSettings(), env={})
    models = ModelUseRegistry(
        (
            ModelUseDescriptor(
                "expand.search.select", "expand.search", ModelOperation.SELECT
            ),
        ),
        (
            ModelUseBinding(
                "expand.search.select",
                ModelImplementation.LLM_TASK,
                task_profile="llm-action",
            ),
        ),
    )
    page_budget = max(2048, inline_limit)
    queries = SearchSession(
        action_id="expand.search",
        retrieval_policies=(
            RetrievalPolicy(
                "expand.search",
                tuple(SourceKind),
                tuple(OperationKind),
                page_max_chars=page_budget,
            ),
        ),
        source=engine.search_corpus,
        selector=CandidateSelector(
            models=models, invoke=selector.run, services=services
        ),
    )

    action_context = ActionExecutionContext()
    async def invoke(operation: ExpandOperation, params: JsonObject):
        name = "expand." + operation.value
        if operation is ExpandOperation.SEARCH and "continuation" not in params:
            params = {
                "source": (
                    {
                        "kind": "directory",
                        "scope": "all",
                    }
                    if params.get("query") in {"both tools", "sum"}
                    else {
                        "kind": "query",
                        "scope": "all",
                        "query": params.get("query", ""),
                    }
                ),
                "steps": [
                    {
                        "op": "select",
                        "criterion": "add two integers",
                    }
                ],
            }
        batch = (
            ActionExecutionBuilder()
            .prepare_batch(
                (ActionCall("call", name, params, 1),),
                catalog=packaged_catalog(),
                scope=RunScope().push(RunLevel.PHASE, "phase3"),
                batch_id="batch",
            )
            .batch
        )
        registry = ExecutorRegistry()
        registry.register(name, ExpandAction(engine, operation, runner, queries))
        (result,) = await ActionBatchRunner(executors=registry).run(
            batch, action_context
        )
        return result

    try:
        root = await invoke(ExpandOperation.INSPECT, {"ref": "mcp:"})
        assert root.status is ActionResultStatus.SUCCESS and root.trace_projection
        listed = await invoke(ExpandOperation.INSPECT, {"ref": "mcp:local"})
        assert listed.status is ActionResultStatus.SUCCESS and not selector.calls
        assert "inputSchema" not in str(listed.payload)
        assert listed.payload is not None
        assert isinstance(listed.payload["next_continuation"], str)
        second = await invoke(
            ExpandOperation.INSPECT, {"continuation": listed.payload["next_continuation"]}
        )
        assert second.payload and not second.payload["next_continuation"]
        stale = await invoke(
            ExpandOperation.INSPECT, {"continuation": "unknown"}
        )
        assert stale.status is ActionResultStatus.FAILED
        described = await invoke(
            ExpandOperation.INSPECT,
            {"ref": "mcp:local/add"},
        )
        assert "inputSchema" in str(described.payload)
        bounded = await engine.search_corpus(
            RetrievalRequest(DirectorySource("all")),
        )
        assert all(
            "inputSchema" in item.content_units[0].text for item in bounded.candidates
        )
        assert {item.ref for item in bounded.candidates} == {
            "mcp:local/add",
            "mcp:local/long_text",
        }
        found = await invoke(
            ExpandOperation.SEARCH, {"query": "加法 / add two integers"}
        )
        assert found.status is ActionResultStatus.SUCCESS and "inputSchema" in str(
            found.payload
        )
        assert (
            len(selector.calls) == 1
            and selector.calls[0].context_overflow_policy
            is ModelContextOverflowPolicy.RETURN_FAILURE
        )
        assert any(
            message.label == "retrieval:selection"
            for message in selector.calls[0].messages.messages
        )
        result = await invoke(
            ExpandOperation.CALL,
            {"ref":"mcp:local/add", "arguments": {"a": 2, "b": 6}},
        )
        assert result.payload and result.payload["structured"] == {"value": 8}
        assert result.trace_projection and not str(result.trace_projection.model_text).endswith("\n")
        spilled = await invoke(
            ExpandOperation.CALL,
            {"ref": "mcp:local/long_text", "arguments": {}},
        )
        assert spilled.status is ActionResultStatus.SUCCESS and spilled.trace_projection
        assert "workspace:mcp/" in str(spilled.model_text)
        if spilled.payload and "content" in spilled.payload:
            assert "useful output" in str(spilled.model_text)
        selector.answer = {
            "items": [{"id": "c0", "basis_ids": []}, {"id": "c1", "basis_ids": []}]
        }
        multiple = await invoke(ExpandOperation.SEARCH, {"query": "both tools"})
        assert multiple.status is ActionResultStatus.SUCCESS and multiple.payload
        assert len(dumps_json(multiple.payload)) <= page_budget
        items = multiple.payload["items"]
        assert isinstance(items, list)
        continuation = multiple.payload["next_continuation"]
        if continuation:
            assert isinstance(continuation, str)
            before = len(selector.calls)
            page = await invoke(ExpandOperation.SEARCH, {"continuation": continuation})
            more = page.payload["items"]
            assert isinstance(more, list)
            items += more
            assert len(selector.calls) == before
        assert len(items) == 2
        selector.answer = {"items": [{"id": "invented", "basis_ids": []}]}
        assert (
            await invoke(ExpandOperation.SEARCH, {"query": "sum"})
        ).status is ActionResultStatus.FAILED
        selector.overflow = True
        limited = await invoke(ExpandOperation.SEARCH, {"query": "sum"})
        assert limited.payload and limited.payload["scope_required"] is True
        filtered = await invoke(
            ExpandOperation.INSPECT, {"ref": "mcp:disabled"}
        )
        assert filtered.status is ActionResultStatus.FAILED
    finally:
        await engine.close()
        await services.close()
