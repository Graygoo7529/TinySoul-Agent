"""Independent character positions for non-consuming Job output reads."""

from __future__ import annotations

from tinysoul.infra.json import JsonValue
from tinysoul.prompts.kernel import jobs as prompt_text
from .failures import JobRequestError


class JobCursorError(JobRequestError):
    """The Job exists but the requested output position is invalid."""


def channel_positions(cursor: JsonValue, channels: tuple[str, ...]) -> tuple[int, ...]:
    if cursor is None:
        return (0,) * len(channels)
    if isinstance(cursor, dict) and cursor.keys() == set(channels):
        offsets = tuple(cursor[channel] for channel in channels)
        if all(type(n) is int and n >= 0 for n in offsets):
            return tuple(n for n in offsets if isinstance(n, int))
    raise JobCursorError("Invalid channel cursor", feedback=prompt_text.INVALID_CHANNEL_CURSOR)
