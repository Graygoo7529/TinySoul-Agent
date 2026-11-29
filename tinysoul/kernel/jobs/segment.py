"""Per-Turn Working projection of the Job owner's latest published snapshot."""

from __future__ import annotations

from tinysoul.kernel.context.budget import SegmentBudgetSpec
from .config import JOBS_BUDGET_CONFIG, JobSettings

from dataclasses import dataclass
from tinysoul.infra.json import JsonObject
from tinysoul.kernel.context.errors import ContextContractError
from tinysoul.kernel.context.segments import (
    SegmentDescriptor,
    SegmentReclaim,
    SegmentRegistration,
    SegmentSlot,
    TurnInfo,
)
from tinysoul.llm.protocol.messages import Message, UserMessage
from tinysoul.llm.protocol.tokens import estimate_messages_tokens
from tinysoul.runtime import Signal
from .models import JobSnapshot, JobState, JobInputRequest
from .failures import JobError


@dataclass(frozen=True)
class JobsUpdate:
    jobs: tuple[JobSnapshot, ...]

    def to_json(self) -> JsonObject:
        return {"jobs": [job.to_json() for job in self.jobs]}


class JobsSegment:
    def __init__(self) -> None:
        self._snapshot = JobsUpdate(())
        self._folded: set[str] = set()

    async def prepare(self, updates: tuple[JobsUpdate, ...]) -> JobsUpdate:
        return updates[-1] if updates else self._snapshot

    def install(self, prepared: JobsUpdate) -> None:
        self._snapshot = prepared
        self._folded.intersection_update(
            j.job_id for j in prepared.jobs if j.state.terminal
        )

    def render(self) -> tuple[Message, ...]:
        return (
            (
                UserMessage.from_json(
                    {
                        "jobs": [
                            {
                                "job_id": j.job_id,
                                "state": j.state.value,
                                "result_refs": list(j.result_refs),
                            }
                            if j.job_id in self._folded
                            else j.to_json()
                            for j in self._snapshot.jobs
                        ]
                    },
                    label="jobs",
                ),
            )
            if self._snapshot.jobs
            else ()
        )

    def seal(self) -> JsonObject:
        return self._snapshot.to_json()

    def countable_tokens(self) -> int:
        return estimate_messages_tokens(self.render())

    def compaction_summary(self) -> str:
        return f"{len(self._folded)} terminal jobs folded" if self._folded else ""

    def compress_to(self, target_tokens: int) -> SegmentReclaim:
        before = self.countable_tokens()
        for job in self._snapshot.jobs:
            if self.countable_tokens() <= target_tokens:
                break
            if job.state.terminal and not job.pending_inputs:
                self._folded.add(job.job_id)
        return SegmentReclaim(max(0, before - self.countable_tokens()))

    async def close(self) -> None:
        self._snapshot = JobsUpdate(())


class JobsProvider:
    async def open(self, info: TurnInfo) -> JobsSegment:
        return JobsSegment()


def _decode(signal: Signal) -> JobsUpdate:
    jobs = signal.payload.get("jobs")
    if not isinstance(jobs, list):
        raise ContextContractError("Job snapshot requires a list")
    parsed: list[JobSnapshot] = []
    for job in jobs:
        if not isinstance(job, dict) or any(
            not isinstance(job.get(key), str)
            for key in ("job_id", "kind", "state", "summary")
        ):
            raise ContextContractError("Job snapshot contains invalid summary fields")
        job_id, kind, state, summary = (
            job["job_id"],
            job["kind"],
            job["state"],
            job["summary"],
        )
        assert (
            isinstance(job_id, str)
            and isinstance(kind, str)
            and isinstance(state, str)
            and isinstance(summary, str)
        )
        try:
            reason = job.get("reason", "")
            if not isinstance(reason, str):
                raise ContextContractError("Job reason must be text")
            pending = job.get("pending_inputs", [])
            if not isinstance(pending, list):
                raise ContextContractError("Job inputs must be a list")
            refs = job.get("result_refs", [])
            if not isinstance(refs, list) or any(
                not isinstance(ref, str) for ref in refs
            ):
                raise ContextContractError("Job result refs must be a list of strings")
            parsed.append(
                JobSnapshot(
                    job_id,
                    kind,
                    JobState(state),
                    summary,
                    reason,
                    tuple(JobInputRequest.from_json(item) for item in pending),
                    tuple(ref for ref in refs if isinstance(ref, str)),
                )
            )
        except (ValueError, JobError) as exc:
            raise ContextContractError(
                "Job snapshot contains an invalid state"
            ) from exc
    return JobsUpdate(tuple(parsed))


def jobs_segment_registration(
    settings: JobSettings = JobSettings(),
) -> SegmentRegistration[JobsUpdate, JobsUpdate]:
    return SegmentRegistration(
        descriptor=SegmentDescriptor(
            "jobs",
            "jobs",
            SegmentSlot.WORKING,
            30,
            budget=SegmentBudgetSpec.fixed(
                settings.max_context_tokens,
                settings.context_target_ratio,
                JOBS_BUDGET_CONFIG,
            ),
        ),
        provider=JobsProvider(),
        signal_name="context.jobs",
        update_type=JobsUpdate,
        decode=_decode,
    )
