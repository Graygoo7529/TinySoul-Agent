"""Workspace refresh prepares the current owner view without mutating the segment."""

from pathlib import Path
from dataclasses import replace
import pytest
from tinysoul.kernel.context.errors import (
    ContextInspectFailureReason,
    ContextInspectRequestError,
)
from tinysoul.kernel.context.segments import CompactedSegment, CompressibleSegment
from tinysoul.infra.time import CalendarDay

from tinysoul.llm.protocol.messages import TextPart
from tinysoul.plugins.workspace.projection import (
    ArchivedWorkspaceSegment,
    WorkspaceRefresh,
    WorkspaceSegment,
    directory_projection,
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
    assert segment.compaction_summary() == ""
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
    prepared = await segment.prepare((WorkspaceRefresh(),))
    assert not segment.compaction_summary()
    segment.install(prepared)
    assert isinstance(segment, CompactedSegment) and not isinstance(
        segment, CompressibleSegment
    )
    assert segment.compaction_summary() == "1 dir collapsed"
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


async def test_retained_files_do_not_expand_the_archive_projection(tmp_path):
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    day = CalendarDay.parse("2026-12-25")
    owner.initialize_day(day)
    owner.write_text("workspace:assets/logo.png", "no snapshot")
    owner.pin(("workspace:assets",))
    owner.write_text("workspace:report.md", "stored")
    view = owner.archive_view(day, root=tmp_path)
    segment = ArchivedWorkspaceSegment(view)
    text = segment.render()[0].parts[0]
    assert (
        isinstance(text, TextPart)
        and "report.md" in text.text
        and "logo.png" not in text.text
    )
    root = f"workspace_archive:{day}"
    assert "logo.png" in (await segment.inspect(root + "/assets")).model_text
    page = await segment.inspect(root + "/assets/logo.png")
    assert page.view == "metadata" and page.metadata["body_status"] == "not_archived"
    assert page.next_continuation is None
    assert page.canonical_payload["title"] == page.title
    assert page.ref in page.recollection_text


@pytest.fixture
def archive(tmp_path):
    owner = WorkspaceEngineBuilder(WorkspaceSettings(root=tmp_path)).build()
    day = CalendarDay.parse("2026-11-27")
    owner.initialize_day(day)
    text = "# Intro\n" + "early\n" * 3500 + "# 重复\nfirst\n# 重复\nlast line\n"
    owner.write_text("workspace:docs/report.md", text)
    owner.write_text("workspace:jobs/nested/job.txt", "cold")
    owner.mkdir("workspace:empty")
    for name in ("report.pdf", "picture.png", "data.bin"):
        (tmp_path / name).write_bytes(b"\x00\xff")
    owner.reconcile()
    return owner, owner.archive_view(day, root=tmp_path), text


async def test_archive_pages_preserve_identity_coverage_and_eof(archive):
    owner, view, text = archive
    segment = ArchivedWorkspaceSegment(view)
    root = f"workspace_archive:{view.day}"
    ref = root + "/docs/report.md"
    page = await segment.inspect(ref)
    first_token = page.next_continuation
    assert first_token and page.metadata["source_day"] == view.day
    collected = ""
    while True:
        (item,) = page.items
        assert page.ref == item.unit.ref == ref
        assert page.canonical_payload["ref"] == ref and ref in page.recollection_text
        assert item.start == len(collected)
        collected += item.unit.text[item.start : item.end]
        if not page.next_continuation:
            break
        page = await segment.inspect(ref, continuation=page.next_continuation)
    assert collected == text and collected.endswith("last line\n")
    for fragment, first, last in (
        ("L10-L20", 10, 20),
        ("%E9%87%8D%E5%A4%8D-1", 3504, 3505),
    ):
        page = await segment.inspect(ref + "#" + fragment)
        (item,) = page.items
        assert item.unit.ref == page.ref == ref + "#" + fragment
        assert item.unit.text == "".join(
            text.splitlines(keepends=True)[first - 1 : last]
        )
        assert (item.coverage["start_line"], item.coverage["end_line"]) == (first, last)

    other = ArchivedWorkspaceSegment(
        replace(view, manifest=replace(view.manifest, day="2026-11-26"))
    )
    for target, path, token in (
        (segment, ref + "#intro", first_token),
        (segment, ref, owner.inspect("workspace:docs/report.md").next_continuation),
        (other, ref.replace(view.day, "2026-11-26"), first_token),
    ):
        assert token
        with pytest.raises(ContextInspectRequestError) as failure:
            await target.inspect(path, continuation=token)
        assert failure.value.reason is ContextInspectFailureReason.INVALID_CONTINUATION

    # A changed page invalidates its bookmark. A missing historical file
    # remains a local read failure, not a failure of the current Turn.
    (view.root / "docs" / "report.md").write_text("changed", encoding="utf-8")
    with pytest.raises(ContextInspectRequestError) as changed:
        await segment.inspect(ref, continuation=first_token)
    assert changed.value.reason is ContextInspectFailureReason.INVALID_CONTINUATION
    (view.root / "docs" / "report.md").unlink()
    with pytest.raises(ContextInspectRequestError) as missing:
        await segment.inspect(ref)
    assert missing.value.reason is ContextInspectFailureReason.UNKNOWN_REF


async def test_archive_directories_metadata_and_local_failures(archive):
    _, view, _ = archive
    segment = ArchivedWorkspaceSegment(view)
    root = f"workspace_archive:{view.day}"
    # A file on disk but not in this manifest is not an archived resource.
    (view.root / "extra.md").write_text("not indexed")
    page = await segment.inspect(root)
    children = {item.unit.ref: item.unit for item in page.items}
    assert children[root + "/docs"].text == "Directory: 0 dirs, 1 files"
    assert children[root + "/empty"].text == "Directory, empty"
    assert root + "/docs/report.md" not in children
    assert (await segment.inspect(root + "/jobs")).items[
        0
    ].unit.ref == root + "/jobs/nested"
    for name, kind in (
        ("report.pdf", "document"),
        ("data.bin", "binary"),
        ("picture.png", "image"),
    ):
        page = await segment.inspect(f"{root}/{name}")
        assert (
            page.view == "metadata"
            and page.metadata["kind"] == kind
            and page.metadata["size"] == 2
        )
    for suffix, reason in (
        ("/missing", "unknown_ref"),
        ("/extra.md", "unknown_ref"),
        ("/../file", "invalid_ref"),
        ("#", "invalid_ref"),
        ("/docs#L1", "invalid_ref"),
        ("/docs/report.md#L9999", "invalid_ref"),
        ("/docs/report.md#missing", "invalid_ref"),
        ("/report.pdf#L1", "invalid_ref"),
    ):
        with pytest.raises(ContextInspectRequestError) as failure:
            await segment.inspect(root + suffix)
        assert failure.value.reason.value == reason
    for target, ref, kwargs, reason in (
        (segment, "workspace_archive:2026-11-26/docs/report.md", {}, "unknown_ref"),
        (ArchivedWorkspaceSegment(None), root, {}, "unknown_ref"),
        (segment, root, {"query": "report"}, "query_unsupported"),
        (
            segment,
            root + "/report.pdf",
            {"continuation": "unused"},
            "invalid_continuation",
        ),
    ):
        with pytest.raises(ContextInspectRequestError) as failure:
            await target.inspect(ref, **kwargs)
        assert failure.value.reason.value == reason

    # A valid long path still needs room for its ref and the continuation envelope.
    item = next(r for r in view.manifest.resources if r.relative_path == "docs")
    path = "a" * 230
    records = (
        replace(item, relative_path=path, ref="workspace:" + path),
        replace(item, relative_path=path + "/x", ref="workspace:" + path + "/x"),
    )
    bounded = ArchivedWorkspaceSegment(
        replace(
            view,
            manifest=replace(view.manifest, resources=records),
            max_inspect_chars=1024,
        )
    )
    with pytest.raises(ContextInspectRequestError) as small:
        await bounded.inspect(root + "/" + path)
    assert small.value.reason is ContextInspectFailureReason.PAGE_BUDGET_TOO_SMALL


def test_summary_counts_only_rendered_collapsed_dirs_and_omitted_roots(archive):
    _, view, _ = archive
    # jobs hides nested too; its hidden child is not another visible collapsed dir.
    segment = ArchivedWorkspaceSegment(view)
    assert segment.compaction_summary() == "1 dir collapsed" and not isinstance(
        segment, CompressibleSegment
    )
    assert ArchivedWorkspaceSegment(None).compaction_summary() == ""
    assert (
        directory_projection(view.manifest, 3000, 1).compaction_summary
        == "2 dirs collapsed"
    )
    records = view.manifest.resources
    sample = next(r for r in records if r.relative_path == "data.bin")
    extra = tuple(
        replace(
            sample, ref=f"workspace:extra-{n}", relative_path=f"extra-{n}", mtime_ns=0
        )
        for n in range(40)
    )
    for top, hidden_dirs in ((extra, 0), ((*records, *extra), 2)):
        tree = directory_projection(
            replace(view.manifest, resources=tuple(top)), 256, 1
        )
        roots = [r for r in top if "/" not in r.relative_path]
        omitted = sum(f"- {r.ref} (" not in tree.text for r in roots)
        assert omitted > 1 and estimate_text_tokens(tree.text) <= 256
        assert (
            tree.compaction_summary
            == (f"{hidden_dirs} dirs collapsed, " if hidden_dirs else "")
            + f"{omitted} root items folded"
        )
