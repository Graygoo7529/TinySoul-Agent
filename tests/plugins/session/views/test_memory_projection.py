from __future__ import annotations

from tinysoul.kernel.context.budget import SegmentBudgetSpec

from tinysoul.kernel.loop.outcomes import TurnOutcomeStatus

from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from tinysoul.infra.time import CalendarDay
from tinysoul.plugins.session import SessionEngine, SessionSettings
from tinysoul.plugins.session.records.models import SessionOutputRecord

from tests.plugins.session.synthetic import SyntheticAction, completion

DAY = CalendarDay.parse("2026-07-12")
ZONE = ZoneInfo("Asia/Shanghai")


def test_memory_projection_uses_chronological_turn_facts(
    tmp_path: Path,
) -> None:
    session = _session(tmp_path, max_background_tokens=512)
    starts = (
        datetime(2026, 7, 12, 20, 0, tzinfo=ZONE),
        datetime(2026, 7, 12, 9, 0, tzinfo=ZONE),
        datetime(2026, 7, 12, 14, 0, tzinfo=ZONE),
    )
    for index, started_at in enumerate(starts):
        session.record_turn(
            completion(
                f"2026-07-12/{index + 1}",
                ask=f"question {index}",
                received_at=started_at.timestamp(),
                working={"milestone": f"milestone {index}"},
                background_refs=("home:top/agent/AGENT",),
                actions=(SyntheticAction("workspace.inspect"),),
            ),
            output=SessionOutputRecord(
                text=f"answer {index} " + "x" * 700,
                references=("workspace:source.md",),
            ),
            status=TurnOutcomeStatus.ANSWERED,
            exhausted=False,
            day=DAY,
        )

    archive = tmp_path / "archive" / "session"
    session.archive_day(DAY, target=archive)
    projection = session.memory_facts(DAY, root=archive)

    assert tuple(fact.ref for fact in projection.facts) == (
        "session:turn/2026-07-12/2",
        "session:turn/2026-07-12/3",
        "session:turn/2026-07-12/1",
    )
    first = projection.facts[0]
    assert first.user_inputs == ("question 1",)
    assert first.working == {"milestone": "milestone 1"}
    assert first.actions[0]["action"] == "workspace.inspect"
    assert "trace" not in first.to_json()
    assert "trace_digest" not in first.to_json()


def test_memory_projection_for_empty_archive_has_no_facts(tmp_path: Path) -> None:
    session = _session(tmp_path)
    archive = tmp_path / "archive" / "session"
    session.archive_day(DAY, target=archive)
    projection = session.memory_facts(DAY, root=archive)
    assert not projection.has_facts
    assert projection.facts == ()


def _session(tmp_path: Path, *, max_background_tokens: int = 24000) -> SessionEngine:
    session = SessionEngine(
        SessionSettings(
            root=tmp_path / "runtime" / "session",
            context=SegmentBudgetSpec.fixed(
                max_background_tokens, 0.65, "session.context.mode"
            ),
        )
    )
    session.initialize_day(DAY)
    return session
