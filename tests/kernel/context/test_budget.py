from datetime import date

from tinysoul.kernel.context.budget import BudgetMode, SegmentBudgetSpec
from tinysoul.kernel.context.config import ContextSettings, parse_context_settings
from tinysoul.kernel.context.engine import ContextEngineBuilder
from tinysoul.kernel.context.segments.protocol import (
    SegmentDescriptor,
    SegmentSlot,
    TurnInfo,
)
from tinysoul.kernel.context.segments.registration import ReadOnlySegmentRegistration
from tinysoul.kernel.context.builtin.core import CoreSegmentProvider, FixedTextSegment
from tinysoul.llm.protocol.tokens import estimate_messages_tokens


def test_pool_bounds_and_fixed_mode():
    spec = SegmentBudgetSpec(BudgetMode.POOL_SHARE, 800, 2, 200, 0.5, True)
    assert spec.resolve(0, 2).effective_max_tokens == 200
    assert spec.resolve(700, 4).target_tokens == 175
    assert spec.resolve(2000, 2).target_tokens == 400
    fixed = parse_context_settings(
        {"trace": {"mode": "fixed", "max_tokens": 400, "target_ratio": 0.5}}
    )
    assert fixed.trace.resolve(0, 0).target_tokens == 200


async def test_installed_size_not_fixed_cap_is_charged_against_reference_window():
    usage = []
    for text in ("文" * 100, "文" * 1600):
        segment = FixedTextSegment(text)
        descriptor = SegmentDescriptor(
            "fixture",
            "fixture",
            SegmentSlot.BACKGROUND,
            22,
            budget=SegmentBudgetSpec.fixed(8000, 1, "fixture.limit"),
        )
        context = (
            ContextEngineBuilder.from_settings(
                ContextSettings(max_window_tokens=40000, reserved_overhead_tokens=1000),
                32000,
            )
            .with_segment(
                ReadOnlySegmentRegistration(descriptor, CoreSegmentProvider(segment))
            )
            .build()
        )
        context.begin_turn("first", turn_id="2026-10-06/1")
        await context.open_segments(date(2026, 10, 6))
        overview = context.installed_overview()
        assert overview == context.installed_overview()
        window = overview["window"]
        assert isinstance(window, dict) and window["reference_window_tokens"] == 32000
        rows = overview["segments"]
        assert isinstance(rows, list)
        row = next(r for r in rows if isinstance(r, dict) and r["id"] == "fixture")
        assert row["tokens"] == estimate_messages_tokens(segment.render())
        usage.append(int(str(window["elastic_pool_tokens"])))
        await context.close_segments()
    assert usage[0] - usage[1] == 1500


async def test_home_budget_protects_candidate_load_and_reclaims_least_recent(tmp_path):
    from tinysoul.kernel.context.background import (
        HeapSegmentProvider,
        HeapUpdate,
        BackgroundPatch,
    )
    from tinysoul.kernel.context.providers import BackgroundCatalog

    class Source:
        async def catalog(self, active_day):
            return BackgroundCatalog("home", ("default",), ("default", "a", "b", "c"))

        async def load(self, ref, active_day):
            return ref * 200

    heap = await HeapSegmentProvider(Source(), owner="home").open(
        TurnInfo("test", date.today())
    )
    heap.set_watermarks(100, 65)
    for key in ("a", "b", "a"):
        candidate = await heap.prepare((HeapUpdate(BackgroundPatch(load_refs=(key,))),))
        heap.install(candidate)
    heap.mark_consumed(heap.render())
    candidate = await heap.prepare((HeapUpdate(BackgroundPatch(load_refs=("c",))),))
    assert heap.installed_refs() == (
        "default",
        "b",
        "a",
    )  # Prepare didn't change the view.
    assert candidate.evictions == ("b", "a")
    heap.install(candidate)
    assert heap.installed_refs() == ("default", "c")
    assert heap.compress_to(0).evicted_refs == ()
    heap.mark_consumed(heap.render())
    assert heap.compress_to(0).evicted_refs == ("c",)
    assert heap.installed_refs() == ("default",)


async def test_plan_folds_display_only_and_rejects_excess_active_work():
    from tinysoul.kernel.context.builtin.core import PlanSegment
    from tinysoul.kernel.context.builtin.working import (
        WorkingPatch,
        TodoItem,
        TodoStatus,
        Milestone,
    )

    plan = PlanSegment()
    plan.install(
        await plan.prepare(
            (
                WorkingPatch(
                    set_milestones=(Milestone("outcome", "keep this"),),
                    set_todos=(
                        TodoItem("old", "done " * 100, TodoStatus.DONE),
                        TodoItem("active", "remain"),
                    ),
                ),
            )
        )
    )
    original = plan.seal()
    assert plan.compress_to(1).reclaimed_tokens > 0
    assert "completed_todos_folded" in str(plan.render())
    assert "active" in str(plan.render()) and plan.seal() == original
    problems = plan.state.check_patch_sequence(
        (WorkingPatch(set_milestones=(Milestone("big", "中" * 500),)),), max_tokens=200
    )
    assert problems[0] and plan.seal() == original


def test_job_folding_preserves_active_state_and_owner_results():
    from tinysoul.kernel.jobs.models import JobSnapshot, JobState
    from tinysoul.kernel.jobs.segment import JobsSegment, JobsUpdate

    jobs = JobsSegment()
    jobs.install(
        JobsUpdate(
            (
                JobSnapshot("job1", "process", JobState.RUNNING, "active detail"),
                JobSnapshot(
                    "job2",
                    "process",
                    JobState.SUCCEEDED,
                    "terminal detail " * 40,
                    result_refs=("workspace:output.log",),
                ),
            )
        )
    )
    original = jobs.seal()
    assert jobs.compress_to(1).reclaimed_tokens > 0
    text = str(jobs.render())
    assert "active detail" in text and "terminal detail" not in text
    assert "succeeded" in text and "workspace:output.log" in text
    assert jobs.seal() == original
