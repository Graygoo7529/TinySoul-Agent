from __future__ import annotations

from collections.abc import Callable
from datetime import date as CalendarDate
from pathlib import Path
from PIL import Image

import pytest

from tests.support.model_uses import action_tasks
from tinysoul.infra.config import ConfigError
from tinysoul.infra.json import JsonObject, dumps_json
from tinysoul.infra.references import ReferenceResolver
from tinysoul.infra.time import CalendarDay
from tinysoul.kernel.identity import TurnIdentity
from tinysoul.kernel.action.call import ActionCall, ActionExecution
from tinysoul.kernel.action.catalog.catalog import ActionCatalog
from tinysoul.kernel.action.catalog.specs import (
    ActionDomainSpec,
    ActionExecutionSpec,
    ActionRuntimeSpec,
    ActionSemanticSpec,
    ActionSpec,
    ActionToolSpec,
)
from tinysoul.kernel.action.execution.executor import ActionExecutionContext
from tinysoul.kernel.action.execution.preparation import ActionExecutionBuilder
from tinysoul.kernel.context import (
    ContextEngineBuilder,
)
from tinysoul.kernel.loop import TurnPreparationRequest
from tinysoul.kernel.retrieval.contracts import (
    OperationKind,
    QuerySource,
    ResourceScope,
    ResourceScopeKind,
    RetrievalRequest,
    SearchFailure,
    SearchFailureKind,
    SourceKind,
    TextQuery,
)
from tinysoul.kernel.retrieval.operations import SearchSession
from tinysoul.kernel.retrieval.policy import RetrievalPolicy
from tinysoul.llm.protocol.messages import ImagePart, TextPart, UserMessage
from tinysoul.llm.protocol.requests import TaskCall
from tinysoul.llm.protocol.responses import (
    AnswerFormat,
    JsonAnswer,
    RawResponse,
    TaskFailure,
    TaskResult,
    TextAnswer,
)
from tinysoul.plugins.workspace import (
    WorkspaceBundleWrite,
    WorkspaceComposeSettings,
    WorkspaceContractError,
    WorkspaceEngineBuilder,
    WorkspaceManifest,
    WorkspacePromptInput,
    WorkspaceReconcileStatus,
    WorkspaceRef,
    WorkspaceResourceKind,
    WorkspaceSearchSettings,
    WorkspaceSettings,
    WorkspaceTextSlice,
    parse_workspace_settings,
)
from tinysoul.plugins.workspace.actions import (
    WorkspaceExecutor,
)
from tinysoul.plugins.workspace.errors import WorkspacePromptReferenceError
from tinysoul.plugins.workspace.prompts import WorkspacePromptReferenceResolver
from tinysoul.plugins.workspace.engine import WORKSPACE_SEARCH_FILTERS, WorkspaceEngine
from tinysoul.plugins.workspace.inspection.search import WorkspaceTextMatcher
from tinysoul.plugins.workspace.projection import (
    WorkspaceTurnPreparationHandler,
    workspace_segment_registration,
)
from tinysoul.plugins.workspace.runtime_bridge import RuntimeWorkspaceBridge
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.plugins.workspace.storage.manifest import WorkspaceManifestStore
from tinysoul.runtime import RunLevel, RunScope, SignalBus

DAY = CalendarDay.parse("2026-07-12")


@pytest.mark.parametrize(
    ("case", "hint"),
    [
        ("missing", "ref"),
        ("directory", "text"),
        ("encoding", "UTF-8"),
        ("cwd_missing", "cwd_ref"),
        ("cwd_file", "cwd_ref"),
    ],
)
def test_workspace_read_and_execution_feedback(
    tmp_path: Path, case: str, hint: str,
) -> None:
    root = tmp_path / "workspace"
    root.mkdir()
    workspace = WorkspaceEngineBuilder(WorkspaceSettings(root=root)).build()
    ref = "workspace:source.py"
    if case == "directory":
        (root / "source.py").mkdir()
    elif case == "encoding":
        (root / "source.py").write_bytes(b"\xff")
    elif case == "cwd_file":
        workspace.write_text(ref, "print('ok')")

    with pytest.raises(WorkspaceContractError) as raised:
        if case.startswith("cwd_"):
            workspace.prepare_execution("test-job", cwd_ref=ref)
        else:
            workspace.read_text(ref)
    feedback = raised.value.feedback
    assert hint in feedback and len(feedback) <= 240
    assert str(root) not in feedback
    assert not (root / "jobs" / "test-job").exists()


class FakeLLMRunner:
    def __init__(
        self,
        answer: JsonObject | None = None,
        on_run: Callable[[], None] | None = None,
        failure: TaskFailure | None = None,
    ) -> None:
        self.calls: list[TaskCall] = []
        self.answer = answer or {"text": "new text"}
        self.on_run = on_run
        self.failure = failure

    async def invoke(self, call: TaskCall) -> TaskResult:
        return await self.run(call)

    async def run(self, call: TaskCall) -> TaskResult:
        self.calls.append(call)
        if self.on_run is not None:
            self.on_run()
        raw_response = RawResponse(
            answer_text="{}",
            model_id="fake",
            provider_id="fake",
        )
        if self.failure is not None:
            return TaskResult.failure_result(
                raw_response=raw_response,
                failure=self.failure,
            )
        if call.settings.answer_format is AnswerFormat.TEXT:
            text = self.answer.get("text")
            assert isinstance(text, str)
            answer = TextAnswer(text)
        else:
            answer = JsonAnswer(self.answer)
        return TaskResult.success(
            raw_response=raw_response,
            answer=answer,
            tool_calls=(),
        )


def test_workspace_settings_parse_search_and_compose_tables(tmp_path: Path) -> None:
    settings = parse_workspace_settings(
        {
            "search": {
                "max_scan_chars": 1234,
                "max_query_chars": 321,
            },
            "compose": {
                "max_reference_refs": 3,
                "max_instruction_chars": 6000,
                "max_reference_chars": 2000,
            },
        },
        project_root=tmp_path,
    )

    assert settings.search.max_scan_chars == 1234
    assert settings.search.max_query_chars == 321
    assert settings.compose.max_reference_refs == 3
    assert settings.compose.max_instruction_chars == 6000
    assert settings.compose.max_reference_chars == 2000


def test_workspace_settings_reject_unknown_nested_key(tmp_path: Path) -> None:
    with pytest.raises(ConfigError) as exc_info:
        parse_workspace_settings(
            {"search": {"semantic_provider": "implicit"}},
            project_root=tmp_path,
        )

    assert exc_info.value.key == "workspace.search.semantic_provider"


def test_workspace_document_read_is_bounded(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=(tmp_path / "workspace").resolve())
    ).build()
    source = engine.root / "report.pdf"
    source.parent.mkdir(parents=True, exist_ok=True)
    source.write_bytes(b"%PDF-test")
    engine.reconcile()

    document = engine.read_document("workspace:report.pdf", max_bytes=100)

    assert document.data == b"%PDF-test"
    assert document.suffix == ".pdf"
    with pytest.raises(WorkspaceContractError, match="exceeds the read limit"):
        engine.read_document("workspace:report.pdf", max_bytes=2)


def test_workspace_link_rejects_unsafe_paths() -> None:
    assert str(WorkspaceRef.parse("workspace:docs/a.md")) == "workspace:docs/a.md"
    with pytest.raises(WorkspaceContractError):
        WorkspaceRef.parse("file:docs/a.md")
    with pytest.raises(WorkspaceContractError):
        WorkspaceRef.parse("workspace:../secret.md")
    with pytest.raises(WorkspaceContractError):
        WorkspaceRef.parse("workspace:C:/secret.md")


def test_workspace_scan_manifest_file_does_not_hide_root(tmp_path: Path) -> None:
    (tmp_path / "a.md").write_text("hello", encoding="utf-8")
    manifest_path = tmp_path / "workspace_manifest.json"
    WorkspaceManifestStore(manifest_path).save(WorkspaceManifest())
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, manifest_path=manifest_path)
    ).build()

    result = engine.reconcile()

    assert [resource.ref for resource in result.resources] == ["workspace:a.md"]
    assert all(
        item.ref != "workspace:workspace_manifest.json" for item in result.resources
    )


def test_workspace_scan_reports_limit_reached(tmp_path: Path) -> None:
    (tmp_path / "a.md").write_text("a", encoding="utf-8")
    (tmp_path / "b.md").write_text("b", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
            max_files=1,
        )
    ).build()

    result = engine.reconcile()

    assert [resource.ref for resource in result.resources] == ["workspace:a.md"]
    assert result.limit_reached is True
    assert result.status is WorkspaceReconcileStatus.INCOMPLETE
    assert engine.load_manifest().resources == ()


def test_workspace_classifies_prompt_access_kinds(tmp_path: Path) -> None:
    (tmp_path / "a.md").write_text("hello", encoding="utf-8")
    (tmp_path / "image.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (tmp_path / "report.pdf").write_bytes(b"%PDF")
    (tmp_path / "run.log").write_text("completed\n", encoding="utf-8")
    (tmp_path / "archive.bin").write_bytes(b"\x00\x01")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    records = {record.ref: record for record in engine.reconcile().manifest.resources}

    assert records["workspace:a.md"].kind is WorkspaceResourceKind.TEXT
    assert records["workspace:image.png"].kind is WorkspaceResourceKind.IMAGE
    assert records["workspace:report.pdf"].kind is WorkspaceResourceKind.DOCUMENT
    assert records["workspace:run.log"].kind is WorkspaceResourceKind.TEXT
    assert records["workspace:archive.bin"].kind is WorkspaceResourceKind.BINARY


async def test_workspace_prompt_resolver_loads_images_and_rejects_documents(
    tmp_path: Path,
) -> None:
    Image.new("RGB", (2, 3)).save(tmp_path / "image.png")
    (tmp_path / "report.pdf").write_bytes(b"%PDF")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()
    resolver = WorkspacePromptReferenceResolver(WorkspaceService(engine))

    blocks = await resolver.resolve_reference("workspace:image.png")

    assert any(isinstance(part, ImagePart) for part in blocks[0].message.parts)
    with pytest.raises(WorkspacePromptReferenceError) as raised:
        await resolver.resolve_reference("workspace:report.pdf")
    assert raised.value.reason == "conversion_required"


async def test_workspace_prompt_resolver_explains_directory_reference(
    tmp_path: Path,
) -> None:
    (tmp_path / "logs").mkdir()
    (tmp_path / "logs" / "run.log").write_text("completed\n", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()
    resolver = WorkspacePromptReferenceResolver(WorkspaceService(engine))

    with pytest.raises(WorkspacePromptReferenceError) as raised:
        await resolver.resolve_reference("workspace:logs")

    assert raised.value.reason == "directory_requires_inspection"
    assert "inspect" in str(raised.value).lower()

    result = await _executor(engine).execute(
        _execution(
            "workspace.compose",
            {
                "target_ref": "workspace:summary.md",
                "instruction": "Summarize the logs.",
                "references": ["workspace:logs"],
            },
        ),
        ActionExecutionContext(),
    )
    assert result.status.value == "failed"
    assert result.failure is not None
    assert result.failure.reason == raised.value.reason
    assert result.failure.feedback == raised.value.feedback
    assert not (tmp_path / "summary.md").exists()


async def test_workspace_prompt_resolver_rejects_image_with_invalid_signature(
    tmp_path: Path,
) -> None:
    (tmp_path / "image.png").write_bytes(b"not a png")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()
    resolver = WorkspacePromptReferenceResolver(WorkspaceService(engine))

    with pytest.raises(WorkspacePromptReferenceError) as raised:
        await resolver.resolve_reference("workspace:image.png")

    assert raised.value.reason == "invalid_image_resource"


async def test_workspace_turn_preparation_projects_manifest_into_context(
    tmp_path: Path,
) -> None:
    (tmp_path / "a.md").write_text("hello", encoding="utf-8")
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()
    workspace.initialize_day(DAY)
    context = ContextEngineBuilder(system_text="system").build()
    context.register_segment(workspace_segment_registration(workspace))
    turn_id = context.begin_turn("hello", turn_id="2026-07-12/297")
    await context.open_segments(DAY.value)
    scope = RunScope().push(RunLevel.AGENT, "program").push(RunLevel.TURN, turn_id)
    bus = SignalBus()
    handler = WorkspaceTurnPreparationHandler(
        workspace,
        runtime_bridge=RuntimeWorkspaceBridge(),
    )

    for signal in await handler.prepare(
        TurnPreparationRequest(
            turn_id=turn_id,
            turn_input="hello",
            active_day=DAY,
            scope=scope,
        )
    ):
        bus.emit(signal)
    assert await context.consume_signals(bus) == ()

    working = context.segment_snapshot("workspace")
    assert working["resources"] == [
        {"ref": "workspace:a.md", "summary": "Markdown text, 5 bytes"}
    ]


def test_workspace_read_text_returns_bounded_text(tmp_path: Path) -> None:
    (tmp_path / "a.md").write_text("abcdef", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    result = engine.read_text("workspace:a.md", max_chars=3)

    assert result.ref == "workspace:a.md"
    assert result.text == "abc"
    assert result.truncated is True
    assert engine.load_manifest().resources == ()


def test_workspace_read_text_rejects_non_positive_limit(tmp_path: Path) -> None:
    (tmp_path / "a.md").write_text("abcdef", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    with pytest.raises(WorkspaceContractError, match="positive"):
        engine.read_text("workspace:a.md", max_chars=0)


def test_workspace_prepare_task_input_renders_bounded_resources(tmp_path: Path) -> None:
    (tmp_path / "a.md").write_text("abcdef", encoding="utf-8")
    (tmp_path / "b.md").write_text("xyz", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    task_input = engine.prepare_task_input(
        ("workspace:a.md", "workspace:b.md"),
        max_chars_per_resource=3,
    )

    assert isinstance(task_input, WorkspacePromptInput)
    assert len(task_input.slices) == 2
    assert isinstance(task_input.slices[0], WorkspaceTextSlice)
    assert task_input.slices[0].range_label == "prefix:3"
    assert task_input.truncated is True
    rendered = task_input.render()
    assert "workspace:a.md" in rendered
    assert "abc" in rendered
    assert "workspace:b.md" in rendered


async def test_workspace_prompt_reference_resolver_returns_prefix_block(
    tmp_path: Path,
) -> None:
    (tmp_path / "a.md").write_text("abcdef", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
            compose=WorkspaceComposeSettings(max_reference_chars=3),
        )
    ).build()
    resolver = WorkspacePromptReferenceResolver(WorkspaceService(engine))

    blocks = await resolver.resolve_reference("workspace:a.md")

    assert len(blocks) == 1
    assert (
        blocks[0].label
        == "task_prompt:input:workspace:reference:workspace:a.md:prefix:3"
    )
    text = _message_text(blocks[0].message)
    assert "# Workspace Reference" in text
    assert "ref: workspace:a.md" in text
    assert "abc" in text
    assert "truncated: true" in text


def _search_service(engine: WorkspaceEngine) -> WorkspaceService:
    async def source(request):
        return engine.retrieval_corpus(request, references=ReferenceResolver())

    queries = SearchSession(
        action_id="workspace.search",
        retrieval_policies=(
            RetrievalPolicy(
                "workspace.search", tuple(SourceKind), tuple(OperationKind)
            ),
        ),
        source=source,
        filters=WORKSPACE_SEARCH_FILTERS,
        lexical=WorkspaceTextMatcher(engine.settings.search).match,
    )
    return WorkspaceService(engine, queries=queries)


async def test_workspace_search_scopes_and_preserves_all_members_for_paging(
    tmp_path: Path,
):
    (tmp_path / "src").mkdir()
    (tmp_path / "src2").mkdir()
    (tmp_path / "src/a.py").write_text("before\nneedle\nafter\n", encoding="utf-8")
    (tmp_path / "src/b.py").write_text("needle\n", encoding="utf-8")
    (tmp_path / "src2/c.py").write_text("needle\n", encoding="utf-8")
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    service = _search_service(engine)
    page = await service.search(
        RetrievalRequest(
            QuerySource(
                ResourceScope(ResourceScopeKind.DIRECTORY, "workspace:src/"),
                TextQuery("^needle$"),
                regex=True,
            ),
            page_limit=1,
        )
    )
    assert page.coverage.source_complete and page.coverage.final_count == 2
    assert page.items[0].ref == "workspace:src/a.py"
    assert "needle" in page.items[0].fragments[0].text
    assert page.next_continuation
    next_page = await service.search(page.next_continuation)
    assert [item.ref for item in next_page.items] == ["workspace:src/b.py"]


@pytest.mark.parametrize(
    ("prefix", "word", "query"),
    [
        ("x" * 1998, "needle", "needle"),
        ("ß" * 700, "Needle", "needle"),
        ("x" * 700, "Straße", "STRASSE"),
    ],
)
async def test_workspace_original_match_offsets_survive_content_partition(
    tmp_path: Path, prefix: str, word: str, query: str
):
    text = prefix + word + "z" * 700
    (tmp_path / "a.txt").write_text(text, encoding="utf-8")
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    page = await _search_service(engine).search(
        RetrievalRequest(
            QuerySource(
                ResourceScope(ResourceScopeKind.FILE, "workspace:a.txt"),
                TextQuery(query),
            )
        )
    )
    candidate = page.items[0].candidate
    units = {unit.id: unit for unit in candidate.content_units}
    hits = candidate.evidence
    assert "".join(units[hit.unit_id].text[hit.start : hit.end] for hit in hits) == word
    first = hits[0]
    offset = units[first.unit_id].location["offset"]
    assert isinstance(offset, int) and offset + first.start == len(prefix)
    assert page.to_json()["items"]


async def test_workspace_query_reports_read_budget_and_honors_exclusions_first(
    tmp_path: Path,
):
    (tmp_path / "a.md").write_text("x" * 20 + "needle", encoding="utf-8")
    (tmp_path / "b.md").write_text("needle", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path, search=WorkspaceSearchSettings(max_scan_chars=10)
        )
    ).build()
    service = _search_service(engine)
    source = QuerySource(
        ResourceScope(ResourceScopeKind.WORKSPACE), TextQuery("needle")
    )
    with pytest.raises(SearchFailure) as failure:
        await service.search(RetrievalRequest(source))
    assert failure.value.kind is SearchFailureKind.SCOPE_REQUIRED
    page = await service.search(
        RetrievalRequest(source, exclude_refs=("workspace:a.md",))
    )
    assert [item.ref for item in page.items] == ["workspace:b.md"]


async def test_workspace_unreadable_text_is_not_a_complete_empty_result(tmp_path: Path):
    from tinysoul.plugins.workspace.errors import WorkspaceIOError

    (tmp_path / "a.txt").write_bytes(bytes([255, 254]))
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    with pytest.raises(WorkspaceIOError):
        await _search_service(engine).search(
            RetrievalRequest(
                QuerySource(
                    ResourceScope(ResourceScopeKind.WORKSPACE), TextQuery("needle")
                )
            )
        )


async def test_workspace_search_action_returns_foldable_fragments(
    tmp_path: Path,
) -> None:
    (tmp_path / "a.md").write_text("needle\n", encoding="utf-8")
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.reconcile()

    result = await _executor(engine).execute(
        _execution(
            "workspace.search",
            {
                "source": {
                    "kind": "query",
                    "scope": {"kind": "file", "ref": "workspace:a.md"},
                    "query": "needle",
                },
            },
        ),
        ActionExecutionContext(),
    )

    assert result.status.value == "success"
    expected_scope = {"kind": "file", "ref": "workspace:a.md"}
    assert result.payload["scope"] == expected_scope
    items = result.payload["items"]
    assert isinstance(items, list)
    item = items[0]
    assert isinstance(item, dict)
    assert item["ref"] == "workspace:a.md"
    evidence = item.get("evidence")
    assert isinstance(evidence, list) and evidence
    first_evidence = evidence[0]
    assert isinstance(first_evidence, dict)
    assert first_evidence.get("text") == "needle\n"
    assert result.trace_projection is not None
    compact = result.trace_projection.canonical_payload
    assert compact["source"] == "query"
    assert compact["selected"] == [
        {"ref": "workspace:a.md", "title": "a.md", "excerpt": "needle\n"}
    ]


def test_workspace_write_text_creates_resource_and_manifest(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    record = engine.write_text("workspace:docs/a.md", "hello")

    assert (tmp_path / "docs" / "a.md").read_text(encoding="utf-8") == "hello"
    assert record.ref == "workspace:docs/a.md"
    assert record.size == 5
    assert {item.ref for item in engine.load_manifest().resources} == {
        "workspace:docs",
        "workspace:docs/a.md",
    }


def test_workspace_write_text_rejects_existing_without_overwrite(
    tmp_path: Path,
) -> None:
    (tmp_path / "a.md").write_text("old", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    with pytest.raises(WorkspaceContractError, match="already exists"):
        engine.write_text("workspace:a.md", "new")


def test_workspace_write_text_rejects_ignored_parent(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    with pytest.raises(WorkspaceContractError):
        engine.write_text("workspace:.git/config", "unsafe")


def test_workspace_prepare_task_input_rejects_empty_links(tmp_path: Path) -> None:
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(
            root=tmp_path,
            manifest_path=tmp_path / ".tinysoul" / "workspace_manifest.json",
        )
    ).build()

    with pytest.raises(WorkspaceContractError):
        engine.prepare_task_input(())


def test_workspace_describe_rejects_internal_manifest(tmp_path: Path) -> None:
    manifest_path = tmp_path / "workspace_manifest.json"
    WorkspaceManifestStore(manifest_path).save(WorkspaceManifest())
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, manifest_path=manifest_path)
    ).build()

    with pytest.raises(WorkspaceContractError, match="internal"):
        engine.stat("workspace:workspace_manifest.json")


def _message_text(message: UserMessage) -> str:
    return "\n".join(part.text for part in message.parts if isinstance(part, TextPart))


def _task_call_text_for_label(call: TaskCall, label: str) -> str:
    for message in call.messages.messages:
        if message.label != label:
            continue
        return "\n".join(
            part.text for part in message.parts if isinstance(part, TextPart)
        )
    raise AssertionError(f"Missing message label: {label}")


def _execution(action_name: str, params: JsonObject) -> ActionExecution:
    catalog = ActionCatalog(
        domains=(ActionDomainSpec(name="workspace", description="Workspace."),),
        actions=(
            ActionSpec(
                name=action_name,
                domain="workspace",
                tool=ActionToolSpec(
                    name=action_name,
                    description="Scan.",
                    schema={
                        "type": "object",
                        "properties": {},
                        "required": [],
                        "additionalProperties": False,
                    },
                ),
                semantic=ActionSemanticSpec(),
                runtime=ActionRuntimeSpec(),
                execution=ActionExecutionSpec(
                    executor=action_name,
                ),
            ),
        ),
    )
    preparation = ActionExecutionBuilder().prepare_batch(
        (ActionCall("call_1", action_name, params, 1),),
        catalog=catalog,
        scope=RunScope().push(RunLevel.PHASE, "phase3"),
        batch_id="batch_1",
    )
    return preparation.batch.executions[0]


def _executor(engine: WorkspaceEngine) -> WorkspaceExecutor:
    context = ContextEngineBuilder(system_text="sys").build()
    context.begin_turn("workspace operation", turn_id="2026-10-22/1")
    return WorkspaceExecutor(
        _search_service(engine),
        action_tasks(context),
        FakeLLMRunner(),
        RuntimeWorkspaceBridge(),
    )


async def test_pin_action_preserves_committed_create_for_daily_path(
    tmp_path: Path,
) -> None:
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    executor = _executor(owner)
    call = ActionExecutionContext()
    small = await executor.execute(
        _execution(
            "workspace.create",
            {
                "target_ref": "workspace:note.md",
                "text": "abc",
                "pin": True,
            },
        ),
        call,
    )
    assert small.payload["pin_applied"] is True
    large = await executor.execute(
        _execution(
            "workspace.create",
            {
                "target_ref": "workspace:jobs/large.md",
                "text": "12345",
                "pin": True,
            },
        ),
        call,
    )
    assert large.payload["pin_applied"] is False
    assert owner.read_text("workspace:jobs/large.md").text == "12345"
    error = await executor.execute(
        _execution(
            "workspace.pin", {"refs": ["workspace:note.md", "workspace:jobs/large.md"]}
        ),
        call,
    )
    assert error.failure and error.failure.reason == "invalid_request"
    assert owner.snapshot().explicit_pins == ("workspace:note.md",)


def test_attachment_admission_checks_whole_selection_before_saving(
    tmp_path: Path,
) -> None:
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    owner.initialize_day(CalendarDay.parse("2026-12-25"))
    for index in range(3):
        Image.new("RGB", (8, 8), (index, 0, 0)).save(tmp_path / f"{index}.png")
    refs = tuple(f"workspace:{n}.png" for n in range(3))
    limit = sum(owner.stat(r).size for r in refs[:2])
    with pytest.raises(WorkspaceContractError):
        owner.snapshot_images(refs, limit=limit)
    assert not (tmp_path / "inputs").exists()
    assert len(owner.snapshot_images(refs[:2], limit=limit)) == 2


@pytest.mark.parametrize(
    "settings", [{"max_pinned_bytes": 1}, {"ignore_dirs": ["inputs"]}]
)
def test_workspace_rejects_removed_budget_and_ignored_inputs(tmp_path, settings):
    with pytest.raises(ConfigError):
        parse_workspace_settings(settings, project_root=tmp_path)


def test_copy_is_exact_and_does_not_transfer_pin_or_authorize_protected_writes(tmp_path):
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    owner.initialize_day(DAY)
    data = b"\x00\xff\r\n" * 20000
    source = "workspace:reference.bin"
    owner.write_bundle((WorkspaceBundleWrite(source, data),))
    owner.pin((source,))
    result = owner.copy(source, "workspace:docs/another.bin")
    assert not result.pinned and owner.stat(source).pinned
    assert owner.path_for(result.ref).read_bytes() == data
    assert owner.path_for(source).read_bytes() == data
    for bad_source, target in (
        (source, result.ref),
        (source, "workspace:inputs/copy.bin"),
        (source, "workspace:docs/another.bin#L1"),
        (source + "#L1", "workspace:new"),
        ("workspace:docs", "workspace:new"),
        (source, "workspace_archive:2026-07-11/other.bin"),
        ("workspace_archive:2026-07-11/other.bin", "workspace:new"),
    ):
        with pytest.raises(WorkspaceContractError):
            owner.copy(bad_source, target)
    assert not (tmp_path / "new").exists()


def test_input_namespace_is_daily_and_read_only_for_public_mutations(
    tmp_path: Path,
) -> None:
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    owner.initialize_day(DAY)
    path = tmp_path / "ordinary.png"
    Image.new("RGB", (2, 2)).save(path)
    data = path.read_bytes()
    upload = owner.stage_input_image(data)
    refs = owner.snapshot_images(("workspace:ordinary.png", upload.ticket), limit=None)
    assert refs == (upload.ticket, upload.ticket)
    assert not (tmp_path / "inputs").exists()
    turn = TurnIdentity(DAY, 7)
    writes = owner.select_images(refs, limit=None, queued_day=DAY).writes(turn, "1432", 0)
    owner.commit_images(turn, writes)
    image = owner.stat("workspace:inputs/1432-T07-01.png")
    assert owner.read_image("workspace:inputs/1432-T07-02.png").data == data
    with pytest.raises(WorkspaceContractError):
        owner.commit_images(turn, writes)
    owner.write_text("workspace:app.project.md", f"![Input]({image.ref})")
    assert not owner.stat(image.ref).pinned
    for operation in (
        lambda: owner.pin((image.ref,)),
        lambda: owner.pin(("workspace:inputs",)),
        lambda: owner.mkdir("workspace:INPUTS/sub"),
        lambda: owner.write_text(image.ref, "replacement", overwrite=True),
        lambda: owner.write_bundle((WorkspaceBundleWrite("workspace:inputs/x", data),)),
        lambda: owner.write_bundle(
            (WorkspaceBundleWrite("workspace:x", data),), delete_refs=(image.ref,)
        ),
        lambda: owner.move(image.ref, "workspace:x"),
        lambda: owner.move("workspace:ordinary.png", "workspace:inputs/x"),
        lambda: owner.trash_resource("workspace:inputs"),
        lambda: owner.trash_resource(image.ref),
    ):
        with pytest.raises(WorkspaceContractError):
            operation()
    assert not (tmp_path / "x").exists()
    assert owner.read_image(image.ref).data == data
    owner.copy(image.ref, "workspace:example.png")
    assert owner.read_image("workspace:example.png").data == data
    assert not owner.write_text("workspace:inputs2/test.md", "ordinary").pinned
    Image.new("RGB", (3, 3)).save(path)
    assert owner.read_image(image.ref).data == data
    with pytest.raises(WorkspaceContractError):
        owner.snapshot_images((upload.ticket, upload.ticket), limit=len(data))


@pytest.mark.parametrize("overwrite", [False, True])
async def test_compose_uses_local_sources_and_commits_only_complete_text(
    tmp_path: Path, overwrite: bool
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    if overwrite:
        engine.write_text("workspace:target.md", "old target")
    engine.write_text("workspace:ref.md", "source evidence")
    context = ContextEngineBuilder(system_text="system").build()
    context.begin_turn("compose", turn_id="2026-07-12/959")
    await context.open_segments(CalendarDate(2026, 9, 19))
    llm = FakeLLMRunner({"text": "complete result"})
    bus = SignalBus()
    executor = WorkspaceExecutor(
        WorkspaceService(engine),
        action_tasks(context),
        llm,
        RuntimeWorkspaceBridge(),
    )
    result = await executor.execute(
        _execution(
            "workspace.compose",
            {
                "target_ref": "workspace:target.md",
                "instruction": "Use the evidence.",
                "references": ["workspace:ref.md"],
                "overwrite": overwrite,
            },
        ),
        ActionExecutionContext(),
    )
    assert result.status.value == "success"
    assert engine.read_text("workspace:target.md").text == "complete result"
    assert len(llm.calls) == 1
    assert "text" not in result.payload
    assert any(
        item.ref == "workspace:target.md" for item in engine.snapshot().resources
    )


async def test_compose_rejects_truncated_target_before_generating(
    tmp_path: Path,
) -> None:
    (tmp_path / "target.md").write_text("too much text", encoding="utf-8")
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, max_write_chars=4, max_create_chars=4)
    ).build()
    context = ContextEngineBuilder(system_text="system").build()
    context.begin_turn("compose", turn_id="2026-07-12/998")
    await context.open_segments(CalendarDate(2026, 9, 19))
    llm = FakeLLMRunner({"text": "new"})
    executor = WorkspaceExecutor(
        WorkspaceService(engine),
        action_tasks(context),
        llm,
        RuntimeWorkspaceBridge(),
    )
    result = await executor.execute(
        _execution(
            "workspace.compose",
            {
                "target_ref": "workspace:target.md",
                "instruction": "Change it.",
                "overwrite": True,
            },
        ),
        ActionExecutionContext(),
    )
    assert result.status.value == "failed"
    assert llm.calls == []
    assert (tmp_path / "target.md").read_text(encoding="utf-8") == "too much text"


@pytest.mark.parametrize(
    "bad_target",
    ("workspace:inputs/draft.md", "workspace:existing_dir", "workspace:occupied/child.md"),
)
async def test_compose_prechecks_unwritable_targets_before_llm_task(
    tmp_path: Path, bad_target: str
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.mkdir("workspace:existing_dir")
    engine.write_text("workspace:occupied", "file")
    context = ContextEngineBuilder(system_text="system").build()
    context.begin_turn("compose-precheck", turn_id="2026-07-12/999")
    await context.open_segments(CalendarDate(2026, 9, 19))
    llm = FakeLLMRunner({"text": "should not run"})
    executor = WorkspaceExecutor(
        WorkspaceService(engine),
        action_tasks(context),
        llm,
        RuntimeWorkspaceBridge(),
    )
    result = await executor.execute(
        _execution(
            "workspace.compose",
            {
                "target_ref": bad_target,
                "instruction": "Generate text.",
                "overwrite": True,
            },
        ),
        ActionExecutionContext(),
    )
    assert result.status.value == "failed"
    assert llm.calls == []


@pytest.mark.parametrize(
    ("position", "expected"),
    (
        ("before", "first\nnew text\nold\nlast\n"),
        ("after", "first\nold\nnew text\nlast\n"),
        ("replace", "first\nnew text\nlast\n"),
    ),
)
async def test_compose_commits_only_selected_lines(tmp_path, position, expected):
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    owner.write_text("workspace:note.md", "first\nold\nlast\n")
    context = ContextEngineBuilder(system_text="system").build()
    context.begin_turn("edit chapter", turn_id="2026-07-12/1")
    await context.open_segments(CalendarDate(2026, 7, 12))
    executor = WorkspaceExecutor(
        WorkspaceService(owner),
        action_tasks(context),
        FakeLLMRunner(),
        RuntimeWorkspaceBridge(),
    )
    result = await executor.execute(
        _execution(
            "workspace.compose",
            {
                "target_ref": "workspace:note.md#L2",
                "mode": position,
                "instruction": "Add the new text.",
                "references": ["workspace:note.md#L1"],
            },
        ),
        ActionExecutionContext(),
    )
    assert result.status.value == "success"
    assert result.payload["target_range"] == {"start_line": 2, "end_line": 2}
    line = {"before": 2, "replace": 2, "after": 3}[position]
    assert result.payload["written_ref"] == f"workspace:note.md#L{line}"
    assert (
        result.trace_projection
        and "preview" not in result.trace_projection.canonical_payload
    )
    assert result.trace_projection.origin_refs == (result.payload["written_ref"], "workspace:note.md#L1")
    assert owner.read_text("workspace:note.md").text == expected


async def test_compose_heading_and_invalid_fragment_never_retarget_other_text(tmp_path):
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    owner.write_text("workspace:n.md", "# First\nkeep\n# Next\nreplace\n# Last\nkeep\n")
    context = ContextEngineBuilder(system_text="system").build()
    context.begin_turn("revise", turn_id="2026-07-12/1")
    await context.open_segments(CalendarDate(2026, 7, 12))
    llm = FakeLLMRunner({"text": "# Next\nrevised"})
    executor = WorkspaceExecutor(WorkspaceService(owner), action_tasks(context), llm, RuntimeWorkspaceBridge())
    for fragment in ("missing", "L3-L99", "next"):
        result = await executor.execute(_execution("workspace.compose", {
            "target_ref": "workspace:n.md#" + fragment, "instruction": "revise chapter"
        }), ActionExecutionContext())
        if fragment != "next":
            assert result.failure and not llm.calls and "replace" in owner.read_text("workspace:n.md").text
        else:
            assert result.status.value == "success" and result.payload["target_range"] == {"start_line":3, "end_line":4}
    assert owner.read_text("workspace:n.md").text == "# First\nkeep\n# Next\nrevised\n# Last\nkeep\n"


async def test_create_limit_is_not_a_file_write_limit(tmp_path):
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, max_create_chars=4)
    ).build()
    executor = _executor(engine)
    params: JsonObject = {"target_ref": "workspace:a.md", "text": "12345"}
    result = await executor.execute(
        _execution("workspace.create", params), ActionExecutionContext()
    )
    assert result.failure and result.failure.reason == "create_chars_exceeded"
    assert not (tmp_path / "a.md").exists()
    engine.write_text("workspace:a.md", "12345")
    result = await executor.execute(
        _execution(
            "workspace.create",
            {
                "target_ref": "workspace:a.md",
                "text": "OK",
                "overwrite": True,
            },
        ),
        ActionExecutionContext(),
    )
    assert (
        result.status.value == "success"
        and engine.read_text("workspace:a.md").text == "OK"
    )


def test_root_directory_is_a_read_scope_not_a_file(tmp_path):
    from tinysoul.kernel.retrieval.contracts import (
        DirectorySource,
        ResourceScopeKind,
        ResourceScope,
        RetrievalRequest,
        SearchFailure,
    )

    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.write_text("workspace:src/a.md", "一")
    source = DirectorySource(ResourceScope(ResourceScopeKind.DIRECTORY, "workspace:"))
    corpus = engine.retrieval_corpus(
        RetrievalRequest(source), references=ReferenceResolver()
    )
    assert {c.ref for c in corpus.candidates} == {"workspace:src", "workspace:src/a.md"}
    assert engine.canonical_reference("workspace:").resource == "workspace:"
    with pytest.raises(SearchFailure):
        ResourceScope(ResourceScopeKind.FILE, "workspace:")
    with pytest.raises(WorkspaceContractError):
        engine.write_text("workspace:", "no")


async def test_workspace_owner_io_failure_crosses_bridge_without_raw_detail(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tinysoul.plugins.workspace import WorkspaceIOError
    from tinysoul.runtime import RuntimeException

    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()

    def fail_write(*args, **kwargs):
        raise WorkspaceIOError("private /local/path secret")

    monkeypatch.setattr(engine, "write_text", fail_write)
    with pytest.raises(RuntimeException) as raised:
        await _executor(engine).execute(
            _execution(
                "workspace.create",
                {
                    "target_ref": "workspace:a.md",
                    "text": "a",
                },
            ),
            ActionExecutionContext(),
        )
    assert raised.value.payload["module"] == "workspace"
    assert "private" not in str(raised.value.payload)


def test_workspace_backlinks_read_markdown_edges_without_similarity(
    tmp_path: Path,
) -> None:
    from tinysoul.infra.references import ReferenceResolver, ResourceTarget
    from tinysoul.kernel.retrieval.contracts import BacklinksSource, RetrievalRequest

    workspace = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    workspace.initialize_day(DAY)
    workspace.write_text("workspace:target.md", "# Storage\nDurability")
    workspace.write_text(
        "workspace:sub/source.md",
        "[local](../target.md#storage)\n[memory][m]\n\n[m]: <memory:concept/storage>",
    )
    workspace.write_text("workspace:similar.md", "Storage durability target, no ref.")
    refs = ReferenceResolver()
    refs.bind(
        {
            "workspace": workspace.canonical_reference,
            "memory": lambda resource, fragment, day: ResourceTarget(
                resource, fragment
            ),
        }
    )
    for target in (
        "workspace:target.md",
        "workspace:target.md#storage",
        "memory:concept/storage",
    ):
        corpus = workspace.retrieval_corpus(
            RetrievalRequest(
                BacklinksSource(ResourceScope(ResourceScopeKind.WORKSPACE), target)
            ),
            references=refs,
        )
        assert [item.ref for item in corpus.candidates] == ["workspace:sub/source.md"]
        assert corpus.candidates[0].attributes["day"] == str(DAY)


async def test_inspect_pages_selected_text_and_keeps_only_read_facts(
    tmp_path: Path,
) -> None:
    from tinysoul.infra.continuation import ContinuationError

    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.initialize_day(CalendarDay.parse("2026-10-06"))
    section = "# Selected\n" + "detail " * 1000 + "\n"
    engine.write_text(
        "workspace:notes.md", "# Intro\nintro\n" + section + "# Other\nother\n"
    )
    params: JsonObject = {"ref": "workspace:notes.md#selected", "max_chars": 2048}
    context = ActionExecutionContext()
    executor = _executor(engine)
    result = await executor.execute(_execution("workspace.inspect", params), context)
    assert result.status.value == "success"
    assert result.trace_projection is not None
    canonical = result.trace_projection.canonical_payload
    assert canonical["ref"] == params["ref"] and canonical["coverage"]
    assert "text" not in canonical and section not in str(canonical)
    first = engine.inspect(str(params["ref"]), max_chars=2048)
    token = result.payload["next_continuation"]
    assert isinstance(token, str) and len(token) <= 16
    assert result.model_text and result.model_text.count(token) == 1
    next_result = await executor.execute(
        _execution("workspace.inspect", {"continuation": token}), context
    )
    assert next_result.status.value == "success"
    assert next_result.trace_projection and next_result.trace_projection.origin_refs == (params["ref"],)
    texts = [item.unit.text[item.start : item.end] for item in first.items]
    continuation = first.next_continuation
    assert continuation is not None
    while continuation:
        page = engine.inspect(
            str(params["ref"]), continuation=continuation, max_chars=2048
        )
        assert len(dumps_json(page.to_json())) <= 2048
        assert len(page.model_text) <= 2048
        texts.extend(item.unit.text[item.start : item.end] for item in page.items)
        continuation = page.next_continuation
    assert "".join(texts) == section
    engine.write_text("workspace:notes.md", "# Selected\nUpdated.\n", overwrite=True)
    assert (
        engine.inspect(str(params["ref"])).items[0].unit.text
        == "# Selected\nUpdated.\n"
    )
    with pytest.raises(ContinuationError):
        engine.inspect(str(params["ref"]), continuation=first.next_continuation)


@pytest.mark.parametrize("target", ["workspace:note.md#L1", "workspace:new.unknown"])
async def test_committed_preview_uses_submitted_text_and_not_a_second_disk_read(
    tmp_path, target, monkeypatch
):
    engine = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, max_inspect_chars=2048)
    ).build()
    context = ContextEngineBuilder(system_text="system").build()
    context.begin_turn("compose", turn_id="2026-12-08/1")
    await context.open_segments(CalendarDate(2026, 12, 8))
    value = "\r\n" + "new detail " * 1100
    llm = FakeLLMRunner({"text": value})
    actions = ActionExecutionContext()
    engine.write_text("workspace:note.md", "old")
    executor = WorkspaceExecutor(
        WorkspaceService(engine), action_tasks(context), llm, RuntimeWorkspaceBridge()
    )
    params: JsonObject = {"target_ref": target, "instruction": "compose"}
    if "#" in target:
        params["mode"] = "after"
    with monkeypatch.context() as changed:

        def no_read(*args, **kwargs):
            pytest.fail("A write receipt must not reopen the file after commit")

        changed.setattr(engine, "inspect", no_read)
        result = await executor.execute(
            _execution("workspace.compose", params), actions
        )
    assert result.status.value == "success" and result.trace_projection
    assert (
        not result.payload["preview_complete"]
        and len(dumps_json(result.payload)) <= 2048
    )
    assert len(llm.calls) == 1
    if "#" not in target:
        assert result.payload["generated_excerpt"] and "preview" not in result.payload
        assert engine.inspect(target).view == "metadata"
        return
    assert result.payload["written_ref"] == "workspace:note.md#L2"
    page = result.payload["preview"]
    assert isinstance(page, dict)
    body = ""
    while True:
        items = page["items"]
        assert isinstance(items, list) and isinstance(items[0], dict)
        body += str(items[0].get("text", items[0].get("narrative")))
        if not (key := page["next_continuation"]):
            break
        result = await executor.execute(
            _execution("workspace.inspect", {"continuation": key}), actions
        )
        assert result.status.value == "success"
        page = result.payload
    assert body == value.lstrip("\r\n") and len(llm.calls) == 1


async def test_preview_failure_after_commit_does_not_retry_or_reclassify_the_write(tmp_path, monkeypatch):
    from tinysoul.kernel.retrieval.disclosure import DisclosurePage
    from tinysoul.infra.continuation import ContinuationError, ContinuationFailureReason

    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    context = ContextEngineBuilder(system_text="system").build()
    context.begin_turn("compose", turn_id="2026-12-08/2")
    await context.open_segments(CalendarDate(2026, 12, 8))
    runtime = ActionExecutionContext()
    llm = FakeLLMRunner({"text":"written once"})
    owner = WorkspaceExecutor(WorkspaceService(engine), action_tasks(context), llm, RuntimeWorkspaceBridge())
    def unavailable(*args, **kwargs):
        assert engine.read_text("workspace:recent.md").text == "written once"
        runtime.control.request_cancel("late")
        raise ContinuationError(ContinuationFailureReason.BUDGET_TOO_SMALL, "No room")
    monkeypatch.setattr(DisclosurePage, "render", unavailable)
    result = await owner.execute(_execution("workspace.compose", {"target_ref":"workspace:recent.md","instruction":"write"}), runtime)
    assert result.status.value == "success" and result.trace_projection
    assert result.payload["written_ref"] == "workspace:recent.md"
    assert result.payload["preview_available"] is False and "preview" not in result.payload
    assert len(llm.calls) == 1 and runtime.control.is_cancelled()


@pytest.mark.parametrize("suffix,lines", [("", 70), ("#L6-L65", 60)])
async def test_medium_workspace_document_fits_without_a_tail_bookmark(
    tmp_path, suffix, lines
):
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.initialize_day(CalendarDay.parse("2026-12-09"))
    line = "x" * 99 + "\n"
    engine.write_text("workspace:notes.md", line * 70)
    result = await _executor(engine).execute(
        _execution(
            "workspace.inspect",
            {"ref": "workspace:notes.md" + suffix, "max_chars": 8192},
        ),
        ActionExecutionContext(),
    )
    assert result.payload["next_continuation"] is None
    items = result.payload["items"]
    assert isinstance(items, list) and isinstance(items[0], dict)
    assert items[0]["text"] == line * lines and "narrative" not in items[0]
    assert result.model_text and "of 70;" in result.model_text


async def test_fragment_bookmark_ignores_unrelated_file_size_but_not_selection_changes(
    tmp_path,
):
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.initialize_day(CalendarDay.parse("2026-12-08"))
    executor, actions = _executor(engine), ActionExecutionContext()
    path = "workspace:notes.md"
    ref = path + "#L2"

    def write(letter: str, other: str):
        engine.write_text(
            path, "intro\n" + letter * 12000 + "\n" + other, overwrite=True
        )

    async def call(params):
        return await executor.execute(_execution("workspace.inspect", params), actions)

    write("x", "other")
    first = await call({"ref": ref, "max_chars": 2048})
    token = first.payload["next_continuation"]
    assert isinstance(token, str) and len(token) <= 16
    items = first.payload["items"]
    assert (
        isinstance(items, list)
        and isinstance(items[0], dict)
        and len(str(items[0]["text"])) >= 1174
    )
    before = await call({"continuation": token})
    write("x", "different length elsewhere")
    assert (await call({"continuation": token})).payload == before.payload
    write("x", "another\nline")
    resumed = await call({"continuation": token})
    assert resumed.model_text and "2–2 of 4" in resumed.model_text
    write("y", "changed here")
    stale = await call({"continuation": token})
    assert stale.failure and ref in stale.failure.feedback
    assert (await call({"ref": ref, "continuation": token})).failure
    actions.bookmarks.clear()
    expired = await call({"continuation": token})
    assert expired.failure and expired.failure.feedback != stale.failure.feedback


async def test_inspect_directory_and_nontext_describe_current_resources(
    tmp_path: Path,
) -> None:
    engine = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    engine.initialize_day(CalendarDay.parse("2026-10-06"))
    engine.write_text("workspace:docs/note.md", "hello")
    page = (engine.inspect("workspace:docs")).to_json()
    assert "workspace:docs/note.md" in str(page["items"])
    assert engine.stat("workspace:docs/note.md").summary in str(page["items"])
    Image.new("RGB", (2, 3)).save(tmp_path / "image.png")
    page = (engine.inspect("workspace:image.png")).to_json()
    assert page["view"] == "metadata" and "text" not in page
    executor = _executor(engine)
    metadata = await executor.execute(
        _execution("workspace.inspect", {"ref": "workspace:image.png"}),
        ActionExecutionContext(),
    )
    assert metadata.model_text is not None and "image/png" in metadata.model_text
    assert metadata.trace_projection is not None
    assert metadata.trace_projection.canonical_payload["view"] == "image"
    assert metadata.visual_refs == ("workspace:image.png",)
    assert metadata.payload["width"] == 2 and metadata.payload["height"] == 3
    directory = await executor.execute(
        _execution("workspace.inspect", {"ref": "workspace:docs"}),
        ActionExecutionContext(),
    )
    assert directory.trace_projection is not None
    coverage = directory.trace_projection.canonical_payload["coverage"]
    assert isinstance(coverage, list) and isinstance(coverage[0], dict)
    assert coverage[0]["ref"] == "workspace:docs/note.md"
    assert coverage[0]["title"] and coverage[0]["clue"]


def test_project_yaml_pins_resolve_relative_paths_and_reject_blank_or_protected_entries(
    tmp_path: Path,
) -> None:
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    owner.initialize_day(CalendarDay.parse("2026-12-26"))
    owner.write_text("workspace:notes/spec.md", "# Spec\n")
    owner.write_text("workspace:projects/captures/shot.md", "# Shot\n")
    project_record = owner.write_text(
        "workspace:projects/app.project.md",
        "---\ntitle: App\npins:\n  - captures/shot.md\n  - ../notes/spec.md\n---\n# App\n",
    )
    assert project_record.project is not None
    assert project_record.project.status == "valid"
    assert project_record.project.linked_refs == (
        "workspace:projects/captures/shot.md",
        "workspace:notes/spec.md",
    )
    assert owner.stat("workspace:notes/spec.md").pinned
    assert "workspace:projects/app.project.md" in owner.stat("workspace:notes/spec.md").pin_sources

    for bad_pin in (
        '"   "',
        "../notes/spec.md#intro",
        "../inputs/1432.png",
        "../../outside.md",
    ):
        updated = owner.write_text(
            "workspace:projects/app.project.md",
            f"---\ntitle: App\npins:\n  - {bad_pin}\n---\n# App\n",
            overwrite=True,
        )
        assert updated.project is not None
        assert updated.project.status == "invalid_frontmatter", bad_pin
        assert updated.project.linked_refs == ()
