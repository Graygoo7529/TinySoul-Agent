"""Moonshot Tools REST boundary. No conversation, tool execution loop or retries."""

import json
import os
import re

import httpx

from tinysoul.infra.http import client_headers, httpx_sync_mounts
from tinysoul.infra.json import JsonObject, JsonTypeError, to_json_object
from tinysoul.infra.network import network_from_environment
from tinysoul.prompts.plugins.capabilities import web as text

from ..errors import WebProcessingError


def post_tool(
    base_url: str, tool: str, body: JsonObject, *, timeout: int, max_bytes: int
) -> JsonObject:
    key = os.environ.get("TINYSOUL_KIMI_WEB_API_KEY", "").strip()
    if not key:
        raise WebProcessingError(
            text.KIMI_WEB_CREDENTIAL_IS_UNAVAILABLE, reason="credential_unavailable"
        )
    try:
        with (
            httpx.Client(
                headers=client_headers({"Authorization": f"Bearer {key}"}),
                mounts=httpx_sync_mounts(network_from_environment(os.environ)),
                trust_env=False,
                timeout=timeout + 5,
            ) as client,
            client.stream(
                "POST", f"{base_url.rstrip('/')}/tools/{tool}", json=body
            ) as response,
        ):
            status = response.status_code
            limit = max_bytes if status == 200 else 4096
            data = bytearray()
            for chunk in response.iter_bytes(chunk_size=8192):
                if len(data) + len(chunk) > limit:
                    if status != 200:
                        data.clear()
                        break
                    raise WebProcessingError(
                        text.page_too_large(limit=limit),
                        reason="source_bytes_limit_exceeded",
                    )
                data.extend(chunk)
            if status != 200:
                raise _request_error(tool, status, data)
            try:
                return to_json_object(json.loads(data))
            except (ValueError, UnicodeError, JsonTypeError) as exc:
                raise WebProcessingError(
                    text.KIMI_INVALID_RESPONSE, reason="provider_protocol_invalid"
                ) from exc
    except (
        httpx.TimeoutException,
        httpx.NetworkError,
        httpx.RemoteProtocolError,
    ) as exc:
        raise WebProcessingError(
            text.KIMI_NETWORK_FAILURE, reason="network_request_failed"
        ) from exc
    except (httpx.HTTPError, httpx.InvalidURL, OSError) as exc:
        raise WebProcessingError(
            text.KIMI_ENDPOINT_FAILURE, reason="provider_request_failed"
        ) from exc


def _request_error(tool: str, status: int, data: bytearray) -> WebProcessingError:
    facts: JsonObject = {"status_code": status}
    try:
        envelope = json.loads(data)
    except (ValueError, UnicodeError):
        envelope = None
    error = envelope.get("error") if isinstance(envelope, dict) else None
    if isinstance(error, dict):
        for field in ("type", "code"):
            value = error.get(field)
            if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", value):
                facts[f"provider_error_{field}"] = value
    kind = facts.get("provider_error_type")
    if tool == "fetch" and status == 403 and kind == "security_risk":
        reason = "url_rejected_by_provider"
    elif tool == "fetch" and status == 404 and kind == "markdown_not_found":
        reason = "no_usable_output"
    elif status in (401, 403):
        reason = "provider_auth_failed"
    elif status == 400 and kind in ("invalid_request", "invalid_url"):
        reason = "provider_request_rejected"
    else:
        reason = "provider_request_failed"
    return WebProcessingError(
        text.kimi_http_failure(status, reason), reason=reason, payload=facts
    )
