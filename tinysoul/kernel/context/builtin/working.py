"""Working context state."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum

from tinysoul.prompts.kernel import context as prompt_text
from tinysoul.infra.json import JsonObject
from tinysoul.llm.protocol.messages import Message, UserMessage
from tinysoul.llm.protocol.tokens import estimate_message_tokens

from ..errors import ContextInvariantError


class TodoStatus(StrEnum):
    """Todo item lifecycle status."""

    PENDING = "pending"
    IN_PROGRESS = "in_progress"
    DONE = "done"
    CANCELLED = "cancelled"


@dataclass(frozen=True)
class Milestone:
    """A named register storing an important state or conclusion."""

    key: str
    content: str

    def __post_init__(self) -> None:
        if not self.key:
            raise ContextInvariantError("Milestone.key must be non-empty")
        if not self.content:
            raise ContextInvariantError("Milestone.content must be non-empty")


@dataclass(frozen=True)
class TodoItem:
    """A todo item tracked in the working context."""

    key: str
    content: str
    status: TodoStatus = TodoStatus.PENDING

    def __post_init__(self) -> None:
        if not self.key:
            raise ContextInvariantError("TodoItem.key must be non-empty")
        if not self.content:
            raise ContextInvariantError("TodoItem.content must be non-empty")
        if not isinstance(self.status, TodoStatus):
            raise ContextInvariantError("TodoItem.status must be a TodoStatus")


@dataclass(frozen=True)
class WorkingPatch:
    """An explicit working-context change set parsed from a signal payload."""

    set_milestones: tuple[Milestone, ...] = field(default_factory=tuple)
    remove_milestones: tuple[str, ...] = field(default_factory=tuple)
    set_todos: tuple[TodoItem, ...] = field(default_factory=tuple)
    remove_todos: tuple[str, ...] = field(default_factory=tuple)

    def is_empty(self) -> bool:
        return not (
            self.set_milestones
            or self.remove_milestones
            or self.set_todos
            or self.remove_todos
        )


class WorkingContext:
    """Milestones and todos for the current Turn plan."""

    def __init__(self) -> None:
        self._milestones: dict[str, Milestone] = {}
        self._todos: dict[str, TodoItem] = {}

    def milestones(self) -> tuple[Milestone, ...]:
        return tuple(self._milestones.values())

    def todos(self) -> tuple[TodoItem, ...]:
        return tuple(self._todos.values())

    def check_patch(self, patch: WorkingPatch) -> str:
        """Return a model-facing problem description, or empty when applicable."""

        milestones = dict(self._milestones)
        todos = dict(self._todos)
        return _apply_patch_to_projection(
            patch,
            milestones=milestones,
            todos=todos,
        )

    def check_patch_sequence(
        self, patches: tuple[WorkingPatch, ...], max_tokens: int | None = None
    ) -> tuple[str, ...]:
        """Validate patches against a projected working state."""

        milestones = dict(self._milestones)
        todos = dict(self._todos)
        problems: list[str] = []
        for patch in patches:
            next_milestones = dict(milestones)
            next_todos = dict(todos)
            problem = _apply_patch_to_projection(
                patch,
                milestones=next_milestones,
                todos=next_todos,
            )
            if not problem and max_tokens is not None:
                active = tuple(
                    t
                    for t in next_todos.values()
                    if t.status in (TodoStatus.PENDING, TodoStatus.IN_PROGRESS)
                )
                candidate = self._payload(tuple(next_milestones.values()), active)
                if (
                    estimate_message_tokens(UserMessage.from_json(candidate))
                    > max_tokens
                ):
                    problem = prompt_text.PLAN_LIMIT
            problems.append(problem)
            if not problem:
                milestones = next_milestones
                todos = next_todos
        return tuple(problems)

    def apply_patch(self, patch: WorkingPatch) -> None:
        problem = self.check_patch(patch)
        if problem:
            raise ContextInvariantError(f"Working patch is not applicable: {problem}")
        for milestone in patch.set_milestones:
            self._milestones[milestone.key] = milestone
        for key in patch.remove_milestones:
            del self._milestones[key]
        for todo in patch.set_todos:
            if (
                todo.status in (TodoStatus.DONE, TodoStatus.CANCELLED)
                and self._todos.get(todo.key) != todo
            ):
                self._todos.pop(todo.key, None)
            self._todos[todo.key] = todo
        for key in patch.remove_todos:
            del self._todos[key]

    def change_note(self, accepted: list[WorkingPatch]) -> str:
        """Describe the net effect of a validated batch without copying plan content."""
        before_m = self._milestones
        before_t = self._todos
        milestones: dict[str, Milestone | None] = {}
        todos: dict[str, TodoItem | None] = {}
        for patch in accepted:
            milestones.update((m.key, m) for m in patch.set_milestones)
            milestones.update((key, None) for key in patch.remove_milestones)
            todos.update((t.key, t) for t in patch.set_todos)
            todos.update((key, None) for key in patch.remove_todos)
        return prompt_text.plan_updated_note(
            tuple(
                k
                for k, m in milestones.items()
                if m is not None and before_m.get(k) != m
            ),
            tuple(k for k, m in milestones.items() if m is None and k in before_m),
            tuple(
                (k, t.status.value)
                for k, t in todos.items()
                if t is not None and before_t.get(k) != t
            ),
            tuple(k for k, t in todos.items() if t is None and k in before_t),
        )

    def to_json(self) -> JsonObject:
        return self._payload(self.milestones(), self.todos())

    @staticmethod
    def _payload(
        milestones: tuple[Milestone, ...], todos: tuple[TodoItem, ...]
    ) -> JsonObject:
        return {
            "milestones": [
                {"key": item.key, "content": item.content} for item in milestones
            ],
            "todos": [
                {"key": item.key, "content": item.content, "status": item.status.value}
                for item in todos
            ],
        }

    def render_messages(self) -> tuple[Message, ...]:
        return (
            UserMessage.from_json(
                self.to_json(),
                label="plan",
            ),
        )


def _apply_patch_to_projection(
    patch: WorkingPatch,
    *,
    milestones: dict[str, Milestone],
    todos: dict[str, TodoItem],
) -> str:
    if patch.is_empty():
        return prompt_text.EMPTY_WORKING_PATCH
    problem = _operation_problem(
        set_keys=tuple(item.key for item in patch.set_milestones),
        remove_keys=patch.remove_milestones,
        label="milestone",
    )
    if problem:
        return problem
    problem = _operation_problem(
        set_keys=tuple(item.key for item in patch.set_todos),
        remove_keys=patch.remove_todos,
        label="todo",
    )
    if problem:
        return problem
    for key in patch.remove_milestones:
        if key not in milestones:
            return prompt_text.unknown_milestone(key=key)
        del milestones[key]
    for key in patch.remove_todos:
        if key not in todos:
            return prompt_text.unknown_todo(key=key)
        del todos[key]
    for milestone in patch.set_milestones:
        milestones[milestone.key] = milestone
    for todo in patch.set_todos:
        if (
            todo.status in (TodoStatus.DONE, TodoStatus.CANCELLED)
            and todos.get(todo.key) != todo
        ):
            todos.pop(todo.key, None)
        todos[todo.key] = todo
    return ""


def _operation_problem(
    *,
    set_keys: tuple[str, ...],
    remove_keys: tuple[str, ...],
    label: str,
) -> str:
    duplicate = _first_duplicate(set_keys)
    if duplicate:
        return prompt_text.duplicate_set_key(label=label, duplicate=duplicate)
    duplicate = _first_duplicate(remove_keys)
    if duplicate:
        return prompt_text.duplicate_remove_key(label=label, duplicate=duplicate)
    conflict = sorted(set(set_keys) & set(remove_keys))
    if conflict:
        return prompt_text.conflicting_patch_key(label=label, key=conflict[0])
    return ""


def _first_duplicate(values: tuple[str, ...]) -> str:
    seen: set[str] = set()
    for value in values:
        if value in seen:
            return value
        seen.add(value)
    return ""
