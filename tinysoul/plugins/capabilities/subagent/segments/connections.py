"""Refresh a Working State projection only through a captured Context batch."""

from tinysoul.kernel.context.budget import SegmentBudgetSpec
from ..config import CONNECTIONS_BUDGET_CONFIG


from dataclasses import dataclass

from tinysoul.infra.json import JsonObject
from tinysoul.kernel.context.segments import (
    SegmentDescriptor,
    SegmentReclaim,
    SegmentRegistration,
    SegmentSlot,
    TurnInfo,
)
from tinysoul.llm.protocol.messages import Message, UserMessage
from tinysoul.llm.protocol.tokens import estimate_messages_tokens
from tinysoul.runtime import RunScope, Signal
from tinysoul.runtime.events import EnvironmentEvent
from ..engine import SubagentEngine


@dataclass(frozen=True)
class ConnectionsRefresh:
    pass


class ConnectionsSegment:
    def __init__(self, engine: SubagentEngine, turn_id: str) -> None:
        self._engine, self._turn_id = engine, turn_id
        self._snapshot: JsonObject = engine.connections(turn_id)
        self._folded = False

    async def prepare(self, updates: tuple[ConnectionsRefresh, ...]) -> JsonObject:
        return self._engine.connections(self._turn_id) if updates else self._snapshot

    def install(self, prepared: JsonObject) -> None:
        self._snapshot = prepared

    def seal(self) -> JsonObject:
        return self._snapshot

    def render(self) -> tuple[Message, ...]:
        projection = self._snapshot
        rows = projection.get("connections")
        if self._folded and isinstance(rows, list):
            projection = {
                "connections": [
                    {
                        k: v
                        for k, v in row.items()
                        if k in ("connection_id", "state", "agent_id")
                    }
                    if isinstance(row, dict) and not row.get("active_job_id")
                    else row
                    for row in rows
                ]
            }
        return (
            (UserMessage.from_json(projection, label="connections"),)
            if self._snapshot.get("connections")
            else ()
        )

    def countable_tokens(self) -> int:
        return estimate_messages_tokens(self.render())

    def compaction_summary(self) -> str:
        return "Compact inactive connections" if self._folded else ""

    def compress_to(self, target_tokens: int) -> SegmentReclaim:
        before = self.countable_tokens()
        if before > target_tokens:
            self._folded = True
        return SegmentReclaim(max(0, before - self.countable_tokens()))

    async def close(self) -> None:
        self._snapshot = {"connections": []}


class ConnectionsProvider:
    def __init__(self, engine: SubagentEngine) -> None:
        self._engine = engine

    async def open(self, info: TurnInfo) -> ConnectionsSegment:
        return ConnectionsSegment(self._engine, info.turn_id)


def connection_refresh(event: EnvironmentEvent, scope: RunScope) -> tuple[Signal, ...]:
    return (Signal("context.connections", source="subagent", scope=scope, payload={}),)


def connections_registration(
    engine: SubagentEngine,
) -> SegmentRegistration[ConnectionsRefresh, JsonObject]:
    return SegmentRegistration(
        descriptor=SegmentDescriptor(
            "connections",
            "subagent",
            SegmentSlot.WORKING,
            40,
            budget=SegmentBudgetSpec.fixed(
                engine.settings.max_connections_tokens,
                engine.settings.connections_target_ratio,
                CONNECTIONS_BUDGET_CONFIG,
            ),
        ),
        provider=ConnectionsProvider(engine),
        signal_name="context.connections",
        update_type=ConnectionsRefresh,
        decode=lambda signal: ConnectionsRefresh(),
    )
