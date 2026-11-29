"""Workspace refresh prepares the current owner view without mutating the segment."""

from pathlib import Path
from tinysoul.infra.time import CalendarDay

from tinysoul.llm.protocol.messages import TextPart
from tinysoul.plugins.workspace.projection import (
    WorkspaceRefresh,
    WorkspaceSegment,
)
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceSettings
from tinysoul.infra.tokens import estimate_text_tokens


async def test_projection_prepares_without_mutation_and_installs_latest_snapshot(
    tmp_path: Path,
) -> None:
    workspace = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    workspace.initialize_day(CalendarDay.parse("2026-09-20"))
    workspace.write_text("workspace:b.md", "body")
    segment = WorkspaceSegment(workspace)
    prepared = await segment.prepare((WorkspaceRefresh(), WorkspaceRefresh()))
    assert segment.seal()["resources"] == []
    segment.install(prepared)
    part = segment.render()[0].parts[0]
    assert isinstance(part, TextPart)
    assert "workspace:b.md" in part.text
    assert workspace.stat("workspace:b.md").summary in part.text
    assert segment.seal() == {
        "resources": [
            {
                "ref": "workspace:b.md",
                "summary": workspace.stat("workspace:b.md").summary,
            }
        ]
    }
    await segment.close()


async def test_tree_is_bounded_but_folded_files_remain_browsable(
    tmp_path: Path,
) -> None:
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=tmp_path, max_context_tokens=128)
    ).build()
    workspace.write_text("workspace:jobs/log.txt", "not visible inline")
    segment = WorkspaceSegment(workspace)
    segment.install(await segment.prepare((WorkspaceRefresh(),)))
    body = segment.render()[0].parts[0]
    assert (
        isinstance(body, TextPart)
        and "collapsed" in body.text
        and "log.txt" not in body.text
    )
    for n in range(35):
        (tmp_path / f"page-{n:02}.txt").write_text("data")
    workspace.reconcile()
    segment.install(await segment.prepare((WorkspaceRefresh(),)))
    body = segment.render()[0].parts[0]
    assert isinstance(body, TextPart) and estimate_text_tokens(body.text) <= 128
    assert "inspect workspace:" in body.text
    root = workspace.inspect("workspace:", max_chars=1200)
    assert root.next_continuation and workspace.inspect(
        "workspace:", continuation=root.next_continuation
    )
    assert "log.txt" in workspace.inspect("workspace:jobs").model_text
