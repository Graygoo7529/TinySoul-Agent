from __future__ import annotations

import base64
import json
from pathlib import Path
import shutil
from time import monotonic
import zipfile

from pypdf import PdfWriter
from PIL import Image
import pytest

from tinysoul.kernel.action import (
    ActionCall,
    ActionContractError,
    ActionEngineBuilder,
    ActionExecution,
    ActionExecutionContext,
    ActionExecutionControl,
    ActionFramework,
    ActionResultStatus,
)
from tests.support.catalog import builtin_action_catalog_root
from tinysoul.kernel.action.catalog.loader import ActionCatalogLoader
from tinysoul.kernel.action.backends import (
    ControlledProcessRunner,
    ProcessOutcome,
    ProcessRequest,
    ProcessStatus,
)
from tinysoul.plugins.capabilities.resource.actions import (
    RESOURCE_PYPDF_ACTION,
    ResourceConversionExecutor,
    register_resource_actions,
)
from tinysoul.plugins.capabilities.resource.config import (
    MarkItDownConversionSettings,
    PdfConversionSettings,
    PdfPageRenderMode,
    ResourceSettings,
    parse_resource_settings,
)
from tinysoul.plugins.capabilities.resource.dependencies import (
    require_resource_dependencies,
)
from tinysoul.plugins.capabilities.resource.errors import (
    ResourceContractError,
    ResourceProcessingError,
)
from tinysoul.plugins.capabilities.resource.models import (
    ResourceContentStatus,
    ResourceConverter,
)
from tinysoul.plugins.capabilities.resource.service import ResourceConversionService
from tinysoul.infra import (
    DependencyCheck,
    DependencyChecker,
    DependencyRequirement,
    StagingDirectoryManager,
)
from tinysoul.infra.config import ConfigError
from tinysoul.runtime import RUNTIME_STARTUP_FAILED, RunScope
from tinysoul.plugins.capabilities.resource.runtime_bridge import RuntimeResourceBridge
from tinysoul.kernel.action.catalog.catalog import ActionCatalog
from tinysoul.plugins.workspace.services import WorkspaceService
from tinysoul.plugins.workspace import WorkspaceEngineBuilder, WorkspaceSettings

_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII="
)


async def test_worker_output_failure_becomes_local_resource_failure(tmp_path):
    class FailedOutput(ControlledProcessRunner):
        def run(self, request, control):
            return ProcessOutcome(
                ProcessStatus.OUTPUT_FAILED, error_type="ProcessOutputError",
                error_message="Output collection failed",
            )

    workspace = _workspace(tmp_path)
    _write_docx(workspace.root / "input.docx")
    workspace.reconcile()
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace), settings=ResourceSettings(),
        staging=_staging(tmp_path), process_runner=FailedOutput(),
    )
    with pytest.raises(ResourceProcessingError) as error:
        await service.convert(
            converter=ResourceConverter.MARKITDOWN, source_ref="workspace:input.docx",
            target_ref="workspace:result.md", overwrite=False,
            control=ActionExecutionControl(deadline=monotonic() + 5),
        )
    assert error.value.reason == "worker_failed"
    assert not (workspace.root / "result.md").exists()


def test_resource_config_parses_split_action_settings() -> None:
    settings = parse_resource_settings(
        {
            "max_pdf_pages": 12,
            "convert_with_markitdown": {
                "enabled": True,
                "formats": ["docx"],
                "extract_images": False,
            },
            "convert_with_pypdf": {"enabled": False},
        }
    )

    assert settings.max_pdf_pages == 12
    assert settings.convert_with_markitdown.formats == ("docx",)
    assert settings.convert_with_markitdown.extract_images is False
    assert settings.convert_with_pypdf.enabled is False


def test_resource_config_reports_exact_nested_key() -> None:
    with pytest.raises(ConfigError) as error:
        parse_resource_settings({"convert_with_pypdf": {"extract_images": "yes"}})

    assert error.value.key == "capabilities.resource.convert_with_pypdf.extract_images"


def test_resource_config_rejects_nested_unknown_key() -> None:
    with pytest.raises(ConfigError) as error:
        parse_resource_settings({"convert_with_markitdown": {"fallback": True}})

    assert error.value.key == "capabilities.resource.convert_with_markitdown.fallback"


@pytest.mark.integration
async def test_markitdown_conversion_commits_markdown_and_docx_image(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "incoming" / "report.docx"
    _write_docx(source)
    workspace.reconcile()
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace),
        settings=ResourceSettings(),
        staging=_staging(tmp_path),
    )

    result = await service.convert(
        converter=ResourceConverter.MARKITDOWN,
        source_ref="workspace:incoming/report.docx",
        target_ref="workspace:converted/report.md",
        overwrite=False,
        control=ActionExecutionControl(deadline=monotonic() + 30),
    )

    markdown = workspace.read_text(
        "workspace:converted/report.md",
        max_chars=10000,
    ).text
    assert "Hello TinySoul" in markdown
    assert (result.markdown_lines, result.markdown_chars) == (len(markdown.splitlines()), len(markdown))
    assert "workspace:converted/report.assets/image-001.png" in markdown
    assert (
        workspace.stat("workspace:converted/report.assets/image-001.png").media_type
        == "image/png"
    )
    assert result.content_status is ResourceContentStatus.PARTIAL


@pytest.mark.integration
async def test_pypdf_conversion_renders_blank_page_as_workspace_image(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "incoming" / "blank.pdf"
    source.parent.mkdir(parents=True)
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with source.open("wb") as handle:
        writer.write(handle)
    workspace.reconcile()
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace),
        settings=ResourceSettings(),
        staging=_staging(tmp_path),
    )

    result = await service.convert(
        converter=ResourceConverter.PYPDF,
        source_ref="workspace:incoming/blank.pdf",
        target_ref="workspace:converted/blank.md",
        overwrite=False,
        control=ActionExecutionControl(deadline=monotonic() + 30),
    )

    markdown = workspace.read_text(
        "workspace:converted/blank.md",
        max_chars=10000,
    ).text
    assert "No usable text was extracted" in markdown
    assert "workspace:converted/blank.assets/page-001.png" in markdown
    assert result.content_status is ResourceContentStatus.VISUAL_ONLY
    assert result.visual_refs == ("workspace:converted/blank.assets/page-001.png",)


@pytest.mark.integration
async def test_blank_pdf_without_page_rendering_does_not_commit_placeholder_only_output(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "incoming" / "blank.pdf"
    source.parent.mkdir(parents=True)
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with source.open("wb") as handle:
        writer.write(handle)
    workspace.reconcile()
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace),
        settings=ResourceSettings(render_pdf_pages=PdfPageRenderMode.DISABLED),
        staging=_staging(tmp_path),
    )

    with pytest.raises(ResourceProcessingError) as error:
        await service.convert(
            converter=ResourceConverter.PYPDF,
            source_ref="workspace:incoming/blank.pdf",
            target_ref="workspace:converted/blank.md",
            overwrite=False,
            control=ActionExecutionControl(deadline=monotonic() + 30),
        )

    assert error.value.reason == "no_usable_output"
    assert not (workspace.root / "converted" / "blank.md").exists()


async def test_conversion_target_cannot_claim_its_source_as_a_stale_asset(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "converted" / "report.assets" / "source.pdf"
    source.parent.mkdir(parents=True)
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with source.open("wb") as handle:
        writer.write(handle)
    workspace.reconcile()
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace),
        settings=ResourceSettings(),
        staging=_staging(tmp_path),
    )

    with pytest.raises(ResourceContractError, match="target asset bundle"):
        await service.convert(
            converter=ResourceConverter.PYPDF,
            source_ref="workspace:converted/report.assets/source.pdf",
            target_ref="workspace:converted/report.md",
            overwrite=True,
            control=ActionExecutionControl(deadline=monotonic() + 30),
        )

    assert source.is_file()


@pytest.mark.integration
@pytest.mark.parametrize(
    ("settings", "reason"),
    (
        (
            ResourceSettings(
                max_assets=1,
                render_pdf_pages=PdfPageRenderMode.DISABLED,
            ),
            "asset_count_limit_exceeded",
        ),
        (
            ResourceSettings(
                max_total_asset_bytes=1,
                render_pdf_pages=PdfPageRenderMode.DISABLED,
            ),
            "asset_bytes_limit_exceeded",
        ),
    ),
)
async def test_pypdf_asset_limits_fail_without_committing_partial_output(
    tmp_path: Path,
    settings: ResourceSettings,
    reason: str,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "incoming" / "images.pdf"
    _write_image_pdf(source)
    before = workspace.reconcile().manifest
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace),
        settings=settings,
        staging=_staging(tmp_path),
    )

    with pytest.raises(ResourceProcessingError) as error:
        await service.convert(
            converter=ResourceConverter.PYPDF,
            source_ref="workspace:incoming/images.pdf",
            target_ref="workspace:converted/images.md",
            overwrite=False,
            control=ActionExecutionControl(deadline=monotonic() + 30),
        )

    assert error.value.reason == reason
    assert workspace.snapshot() == before
    assert not (workspace.root / "converted" / "images.md").exists()


def test_enabled_resource_dependency_must_be_available() -> None:
    class MissingDependencyChecker(DependencyChecker):
        def check_all(
            self,
            requirements: tuple[DependencyRequirement, ...],
        ) -> tuple[DependencyCheck, ...]:
            requirement = requirements[0]
            return (
                DependencyCheck(
                    requirement_id=requirement.id,
                    available=False,
                    missing_distributions=(requirement.distributions[0],),
                ),
            )

    with pytest.raises(ConfigError) as error:
        require_resource_dependencies(
            ResourceSettings(),
            checker=MissingDependencyChecker(),
        )

    assert error.value.key == "capabilities.resource.dependencies.markitdown"


def test_resource_configuration_bridge_projects_bounded_schema_diagnostics() -> None:
    error = RuntimeResourceBridge().from_config_error(
        ConfigError("private", key="k" * 300, expected="e" * 300, value="secret")
    )
    assert error.reason == RUNTIME_STARTUP_FAILED
    assert error.payload == {
        "module": "resource", "kind": "resource.configuration_failed",
        "key": "k" * 256, "expected": "e" * 256,
    }


def test_enabled_resource_registration_requires_prepared_service() -> None:
    with pytest.raises(ActionContractError):
        register_resource_actions(
            ActionEngineBuilder(ActionCatalog()),
            settings=ResourceSettings(),
            service=None,
        )


def test_disabled_resource_actions_are_absent_from_effective_catalog(
    tmp_path: Path,
) -> None:
    catalog_root = tmp_path / "catalog"
    with builtin_action_catalog_root() as package_catalog:
        workspace_catalog = catalog_root / "workspace"
        (workspace_catalog / "actions").mkdir(parents=True)
        shutil.copy2(
            package_catalog / "workspace" / "domain.toml",
            workspace_catalog / "domain.toml",
        )
        for action_file in (
            "convert_with_markitdown.toml",
            "convert_with_pypdf.toml",
        ):
            shutil.copy2(
                package_catalog / "workspace" / "actions" / action_file,
                workspace_catalog / "actions" / action_file,
            )
    settings = ResourceSettings(
        convert_with_markitdown=MarkItDownConversionSettings(enabled=False),
        convert_with_pypdf=PdfConversionSettings(enabled=False),
    )
    engine = register_resource_actions(
        ActionEngineBuilder(ActionCatalogLoader().load(catalog_root)),
        settings=settings,
        service=None,
    ).build()

    assert "workspace" not in engine.domain_names()
    assert engine.action_identifiers() == ()


@pytest.mark.integration
async def test_resource_executor_returns_metadata_and_emits_one_workspace_signal(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "incoming" / "blank.pdf"
    source.parent.mkdir(parents=True)
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with source.open("wb") as handle:
        writer.write(handle)
    workspace.reconcile()
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace),
        settings=ResourceSettings(),
        staging=_staging(tmp_path),
    )
    executor = ResourceConversionExecutor(
        converter=ResourceConverter.PYPDF,
        service=service,
    )
    with builtin_action_catalog_root() as root:
        action = ActionCatalogLoader().load(root).get_action(RESOURCE_PYPDF_ACTION)
    execution = ActionExecution(
        action=action,
        call=ActionCall(
            call_id="call_1",
            action_name=RESOURCE_PYPDF_ACTION,
            params={
                "source_ref": "workspace:incoming/blank.pdf",
                "target_ref": "workspace:converted/blank.md",
            },
            sequence=1,
        ),
        framework=ActionFramework(
            invoke_id="invoke_1",
            batch_id="batch_1",
            scope=RunScope(),
            domain="workspace",
            turn_id="2026-10-06/1000",
        ),
    )

    result = await executor.execute(
        execution,
        ActionExecutionContext(
            control=ActionExecutionControl(deadline=monotonic() + 30),
        ),
    )

    assert result.status is ActionResultStatus.SUCCESS
    assert result.payload["markdown_ref"] == "workspace:converted/blank.md"
    assert result.payload["content_status"] == "visual_only"
    markdown = (workspace.root / "converted" / "blank.md").read_text(encoding="utf-8")
    assert result.payload["markdown_lines"] == len(markdown.splitlines())
    assert result.payload["markdown_chars"] == len(markdown)
    assert result.model_text and "workspace:converted/blank.md" in result.model_text
    assert "markdown" not in result.payload
    assert (
        workspace.stat("workspace:converted/blank.md").ref
        == result.payload["markdown_ref"]
    )


async def test_resource_executor_cancellation_after_worker_prevents_commit_and_signal(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "incoming" / "blank.pdf"
    source.parent.mkdir(parents=True)
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with source.open("wb") as handle:
        writer.write(handle)
    before = workspace.reconcile().manifest
    control = ActionExecutionControl(deadline=monotonic() + 30)
    service = ResourceConversionService(
        workspace=WorkspaceService(workspace),
        settings=ResourceSettings(),
        staging=_staging(tmp_path),
        process_runner=_CompletedCancellingRunner(),
    )
    executor = ResourceConversionExecutor(
        converter=ResourceConverter.PYPDF,
        service=service,
    )

    result = await executor.execute(
        _resource_execution(),
        ActionExecutionContext(control=control),
    )

    assert result.status is ActionResultStatus.TIMEOUT
    assert result.failure is not None
    assert result.failure.reason == "runtime_transfer"
    assert workspace.snapshot() == before
    assert not (workspace.root / "converted" / "blank.md").exists()


async def test_resource_executor_maps_invalid_worker_manifest_to_local_failure(
    tmp_path: Path,
) -> None:
    workspace = _workspace(tmp_path)
    source = workspace.root / "incoming" / "blank.pdf"
    source.parent.mkdir(parents=True)
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with source.open("wb") as handle:
        writer.write(handle)
    before = workspace.reconcile().manifest
    executor = ResourceConversionExecutor(
        converter=ResourceConverter.PYPDF,
        service=ResourceConversionService(
            workspace=WorkspaceService(workspace),
            settings=ResourceSettings(),
            staging=_staging(tmp_path),
            process_runner=_InvalidManifestRunner(),
        ),
    )

    result = await executor.execute(
        _resource_execution(),
        ActionExecutionContext(
            control=ActionExecutionControl(deadline=monotonic() + 30),
        ),
    )

    assert result.status is ActionResultStatus.FAILED
    assert result.failure is not None
    assert result.failure.reason == "worker_protocol_invalid"
    assert workspace.snapshot() == before


class _CompletedCancellingRunner(ControlledProcessRunner):
    def run(
        self,
        request: ProcessRequest,
        control: ActionExecutionControl,
    ) -> ProcessOutcome:
        response = _stage_worker_markdown(request)
        control.request_cancel("runtime_transfer")
        return ProcessOutcome(
            status=ProcessStatus.COMPLETED,
            exit_code=0,
            stdout=json.dumps(response),
        )


class _InvalidManifestRunner(ControlledProcessRunner):
    def run(
        self,
        request: ProcessRequest,
        control: ActionExecutionControl,
    ) -> ProcessOutcome:
        del request, control
        return ProcessOutcome(
            status=ProcessStatus.COMPLETED,
            exit_code=0,
            stdout=json.dumps(
                {
                    "ok": True,
                    "markdown_file": "../escape.md",
                    "assets": [],
                    "content_status": "complete",
                    "visual_refs": [],
                    "warning_codes": [],
                }
            ),
        )


def _stage_worker_markdown(request: ProcessRequest) -> dict[str, object]:
    assert request.stdin_text is not None
    payload = json.loads(request.stdin_text)
    output = Path(payload["output_path"])
    output.mkdir(parents=True)
    (output / "document.md").write_text("# Converted\n", encoding="utf-8")
    return {
        "ok": True,
        "markdown_file": "document.md",
        "assets": [],
        "content_status": "complete",
        "visual_refs": [],
        "warning_codes": [],
    }


def _resource_execution() -> ActionExecution:
    with builtin_action_catalog_root() as root:
        action = ActionCatalogLoader().load(root).get_action(RESOURCE_PYPDF_ACTION)
    return ActionExecution(
        action=action,
        call=ActionCall(
            call_id="call_1",
            action_name=RESOURCE_PYPDF_ACTION,
            params={
                "source_ref": "workspace:incoming/blank.pdf",
                "target_ref": "workspace:converted/blank.md",
            },
            sequence=1,
        ),
        framework=ActionFramework(
            invoke_id="invoke_1",
            batch_id="batch_1",
            scope=RunScope(),
            domain="workspace",
            turn_id="2026-10-06/1000",
        ),
    )


def _workspace(root: Path):
    return WorkspaceEngineBuilder(
        WorkspaceSettings(root=(root / "workspace").resolve(), max_files=100)
    ).build()


def _staging(root: Path) -> StagingDirectoryManager:
    staging = StagingDirectoryManager(root.resolve())
    staging.prepare()
    return staging


def _write_docx(path: Path) -> None:
    path.parent.mkdir(parents=True)
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr(
            "[Content_Types].xml",
            """<?xml version="1.0" encoding="UTF-8"?>
            <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
              <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
              <Default Extension="xml" ContentType="application/xml"/>
              <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
            </Types>""",
        )
        archive.writestr(
            "_rels/.rels",
            """<?xml version="1.0" encoding="UTF-8"?>
            <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
              <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
            </Relationships>""",
        )
        archive.writestr(
            "word/document.xml",
            """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:body><w:p><w:r><w:t>Hello TinySoul</w:t></w:r></w:p></w:body>
            </w:document>""",
        )
        archive.writestr("word/media/image1.png", _PNG)


def _write_image_pdf(path: Path) -> None:
    path.parent.mkdir(parents=True)
    first = Image.new("RGB", (10, 10), "red")
    second = Image.new("RGB", (10, 10), "blue")
    try:
        first.save(path, "PDF", save_all=True, append_images=[second])
    finally:
        first.close()
        second.close()
