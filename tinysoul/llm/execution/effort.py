"""Generation-local reasoning effort controls; routing order is never edited here."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from enum import StrEnum

from ..adapter.catalog import selectable_reasoning_efforts
from ..errors import LLMContractError
from ..protocol.models import ModelSpec
from ..protocol.routing import TaskSpec
from .model_chain import TaskSpecTable
from .registry import ModelRegistry


class EffortRejection(StrEnum):
    EMPTY_UPDATE = "empty_update"
    DUPLICATE_ENTRY = "duplicate_entry"
    UNKNOWN_PROFILE = "unknown_profile"
    NOT_ALLOWED = "override_not_allowed"
    OUTSIDE_CHAIN = "model_not_in_chain"
    INVALID_EFFORT = "invalid_effort"


class EffortOverrideError(LLMContractError):
    def __init__(self, reason: EffortRejection, profile: str = "", model_id: str | None = None) -> None:
        super().__init__(reason.value)
        self.reason = reason
        self.profile = profile
        self.model_id = model_id


@dataclass(frozen=True)
class EffortUpdate:
    profile: str
    model_id: str
    effort: str | None

    def __post_init__(self) -> None:
        if not isinstance(self.profile, str) or not self.profile:
            raise EffortOverrideError(EffortRejection.UNKNOWN_PROFILE)
        if not isinstance(self.model_id, str) or not self.model_id:
            raise EffortOverrideError(EffortRejection.OUTSIDE_CHAIN, self.profile)
        if self.effort is not None and not isinstance(self.effort, str):
            raise EffortOverrideError(EffortRejection.INVALID_EFFORT, self.profile, self.model_id)


class EffortSource(StrEnum):
    MODEL = "model"
    TASK = "task"
    LIVE = "runtime_override"


@dataclass(frozen=True)
class TaskModel:
    model: ModelSpec
    source: EffortSource


class ReasoningEffortControl:
    """One standard runner's control state. Access is synchronous on the Agent loop."""
    def __init__(self, tasks: TaskSpecTable, models: ModelRegistry) -> None:
        self._tasks = tasks
        self._models = models
        self._choices = {
            model_id: selectable_reasoning_efforts(models.get(model_id))
            for model_id in models.ids()
        }
        self._overrides: dict[tuple[str, str], str] = {}

    def choices(self) -> dict[str, list[str]]:
        return {key: list(values) for key, values in self._choices.items() if values}

    def overrides(self) -> dict[str, dict[str, str]]:
        result: dict[str, dict[str, str]] = {}
        for (profile, model_id), value in self._overrides.items():
            result.setdefault(profile, {})[model_id] = value
        return result

    def for_profile(self, profile: str) -> dict[str, str]:
        """Capture live values before the logical task's first suspension."""
        return {m: v for (p, m), v in self._overrides.items() if p == profile}

    def task_models(self, task: TaskSpec, live: Mapping[str, str]) -> dict[str, TaskModel]:
        result: dict[str, TaskModel] = {}
        for model_id in task.chain.model_ids:
            model = self._models.get(model_id)
            if model_id in live:
                effort, source = live[model_id], EffortSource.LIVE
            elif model_id in task.reasoning_efforts:
                effort, source = task.reasoning_efforts[model_id], EffortSource.TASK
            else:
                effort, source = model.reasoning_effort, EffortSource.MODEL
            if source is not EffortSource.MODEL and effort not in self._choices[model_id]:
                raise LLMContractError("Task effort is not selectable for this model")
            if effort != model.reasoning_effort:
                model = replace(model, reasoning_effort=effort)
            result[model_id] = TaskModel(model, source)
        return result

    def update(self, updates: Sequence[EffortUpdate]) -> None:
        if not updates:
            raise EffortOverrideError(EffortRejection.EMPTY_UPDATE)
        candidate = self._overrides.copy()
        seen: set[tuple[str, str]] = set()
        for item in updates:
            key = item.profile, item.model_id
            if key in seen:
                raise EffortOverrideError(EffortRejection.DUPLICATE_ENTRY, *key)
            seen.add(key)
            if not self._tasks.has(item.profile):
                raise EffortOverrideError(EffortRejection.UNKNOWN_PROFILE, *key)
            task = self._tasks.get(item.profile)
            if not task.allow_effort_override:
                raise EffortOverrideError(EffortRejection.NOT_ALLOWED, *key)
            if item.model_id not in task.chain.model_ids:
                raise EffortOverrideError(EffortRejection.OUTSIDE_CHAIN, *key)
            if item.effort is not None and item.effort not in self._choices[item.model_id]:
                raise EffortOverrideError(EffortRejection.INVALID_EFFORT, *key)
            baseline = task.reasoning_efforts.get(
                item.model_id, self._models.get(item.model_id).reasoning_effort
            )
            if item.effort is None or item.effort == baseline:
                candidate.pop(key, None)
            else:
                candidate[key] = item.effort
        self._overrides = candidate

    def clear(self, profile: str | None) -> None:
        if profile is None:
            self._overrides.clear()
        elif not self._tasks.has(profile):
            raise EffortOverrideError(EffortRejection.UNKNOWN_PROFILE, profile)
        else:
            self._overrides = {k: v for k, v in self._overrides.items() if k[0] != profile}
