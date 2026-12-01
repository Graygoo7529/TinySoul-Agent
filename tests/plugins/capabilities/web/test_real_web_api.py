from __future__ import annotations

import os
from pathlib import Path
from time import monotonic
from typing import cast

import pytest

from tinysoul.kernel.action import ActionExecutionControl
from tinysoul.plugins.capabilities.web.config import parse_web_settings
from tinysoul.plugins.capabilities.web.dependencies import kimi_web_api_key
from tinysoul.plugins.capabilities.web.service import WebCapabilityService
from tinysoul.infra import JsonValue, StagingDirectoryManager
from tinysoul.infra.config import ConfigEnvironment
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceSettings

pytestmark = [
    pytest.mark.external,
    pytest.mark.skipif(
        os.environ.get("TINYSOUL_RUN_REAL_WEB_API_TESTS") != "1",
        reason="real Web API integration test is disabled",
    ),
]


async def test_real_kimi_search_returns_structured_evidence(
    tmp_path: Path,
) -> None:
    configured_root = os.environ.get("TINYSOUL_REAL_PROJECT_ROOT", "")
    if not configured_root:
        pytest.fail(
            "TINYSOUL_REAL_PROJECT_ROOT must name an initialized, configured project"
        )
    environment = ConfigEnvironment.from_project_root(
        Path(configured_root).expanduser().resolve()
    )
    settings = environment.parse_section("capabilities.web", parse_web_settings)
    assert settings.search_by_kimi.enabled is True
    staging = StagingDirectoryManager(tmp_path.resolve())
    staging.prepare()
    workspace = WorkspaceEngineBuilder(
        WorkspaceSettings(root=(tmp_path / "workspace").resolve(), max_files=20)
    ).build()
    service = WebCapabilityService(
        workspace=WorkspaceService(workspace),
        settings=settings,
        runtime_env=environment.runtime_env,
        staging=staging,
        kimi_api_key=kimi_web_api_key(settings, environment.runtime_env),
    )

    result = await service.search_by_kimi(
        query=(
            "What is the official homepage URL for the Python programming "
            "language? Answer in one sentence and include the most relevant source."
        ),
        invoke_id="real_kimi_search",
        call_id="real_kimi_search_call",
        control=ActionExecutionControl(deadline=monotonic() + 120),
    )

    results = cast(list[JsonValue], result.payload["results"])
    assert "answer" not in result.payload
    assert results
    for raw in results:
        item = cast(dict[str, JsonValue], raw)
        assert isinstance(item.get("title"), str)
        assert isinstance(item.get("url"), str) and item["url"]
        assert isinstance(item.get("snippet"), str)
    assert result.payload["mode"] == settings.search_by_kimi.default_mode.value
    if settings.fetch_with_kimi.enabled:
        from tinysoul.plugins.capabilities.web.models import WebExtractor

        page = await service.fetch(
            extractor=WebExtractor.KIMI,
            url="https://www.python.org/",
            target_ref="workspace:web/real-python.md",
            overwrite=False,
            control=ActionExecutionControl(deadline=monotonic() + 120),
        )
        assert page.content_chars and workspace.read_text(page.markdown_ref).text
