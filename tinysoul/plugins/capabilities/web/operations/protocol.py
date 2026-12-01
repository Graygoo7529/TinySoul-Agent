"""Web capability orchestration across worker and Workspace boundaries."""

from __future__ import annotations

import json
import re

from tinysoul.kernel.action import ActionExecutionControl
from tinysoul.infra import JsonObject, to_json_object

from ..errors import WebWorkerProtocolError

_MAX_WARNING_CODES = 20
_WORKER_FAILURE_STRING_FACTS = frozenset({"error_type", "content_type"})
_WORKER_FAILURE_TEXT_LIMIT = 128


def _require_active(control: ActionExecutionControl) -> None:
    # The Action runner owns deadline and lifecycle cancellation classification.
    control.check_cancelled()


def _worker_failure_facts(response: JsonObject) -> JsonObject:
    facts: JsonObject = {}
    for name in ("provider_error_type", "provider_error_code"):
        value = response.get(name)
        if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", value):
            facts[name] = value
    for name in _WORKER_FAILURE_STRING_FACTS:
        value = response.get(name)
        if isinstance(value, str) and 0 < len(value) <= _WORKER_FAILURE_TEXT_LIMIT:
            facts[name] = value
    status = response.get("status_code")
    if type(status) is int and 100 <= status <= 599:
        facts["status_code"] = status
    return facts


def _worker_response(value: str) -> JsonObject:
    try:
        return to_json_object(json.loads(value))
    except (json.JSONDecodeError, TypeError, ValueError) as exc:
        raise WebWorkerProtocolError("Web worker returned invalid JSON") from exc


def _truncate(value: str, limit: int) -> str:
    if len(value) <= limit:
        return value
    return value[: max(0, limit - 3)].rstrip() + "..."


def _required_string(value: JsonObject, name: str) -> str:
    item = value.get(name)
    if not isinstance(item, str) or not item:
        raise WebWorkerProtocolError(f"Web worker field is invalid: {name}")
    return item


def _required_text(
    value: JsonObject,
    name: str,
    *,
    non_empty: bool = False,
) -> str:
    item = value.get(name)
    if not isinstance(item, str) or (non_empty and not item):
        raise WebWorkerProtocolError(f"Web worker field is invalid: {name}")
    return item


def _optional_string(value: JsonObject, name: str) -> str:
    item = value.get(name, "")
    return item if isinstance(item, str) else ""


def _optional_object(value: JsonObject, name: str) -> JsonObject:
    item = value.get(name, {})
    if not isinstance(item, dict):
        raise WebWorkerProtocolError(f"Web worker field is invalid: {name}")
    return to_json_object(item)


def _required_non_negative_int(
    value: JsonObject,
    name: str,
    *,
    positive: bool = False,
) -> int:
    item = value.get(name)
    minimum = 1 if positive else 0
    if isinstance(item, bool) or not isinstance(item, int) or item < minimum:
        raise WebWorkerProtocolError(f"Web worker field is invalid: {name}")
    return item


def _warning_codes(value: JsonObject) -> tuple[str, ...]:
    raw = value.get("warning_codes", [])
    if not isinstance(raw, list) or len(raw) > _MAX_WARNING_CODES:
        raise WebWorkerProtocolError("Web worker warning codes are invalid")
    result: list[str] = []
    for item in raw:
        if not isinstance(item, str) or not item:
            raise WebWorkerProtocolError("Web worker warning code is invalid")
        result.append(item)
    return tuple(result)
