"""Workspace prompt reference integration."""

from __future__ import annotations

from urllib.parse import unquote
from tinysoul.kernel.retrieval.disclosure import fragment_range
from tinysoul.prompts.plugins import workspace as prompt_text
from tinysoul.kernel.context import PromptBlock
from tinysoul.llm.protocol.messages import ImagePart, TextPart, UserMessage

from .inspection.models import (
    WorkspaceTextSlice,
)
from .services import WorkspaceService
from .runtime_bridge import RuntimeWorkspaceBridge
from .errors import (
    WorkspaceError,
    WorkspaceImageValidationError,
    WorkspaceContractError,
    WorkspacePromptReferenceError,
)
from .refs import WORKSPACE_REF_PREFIX
from .storage.manifest import WorkspaceResourceKind


class WorkspacePromptReferenceResolver:
    """Resolve workspace refs into task prompt blocks."""

    def __init__(
        self,
        workspace: WorkspaceService,
        *,
        runtime_bridge: RuntimeWorkspaceBridge | None = None,
    ) -> None:
        self._workspace = workspace
        self._runtime_bridge = runtime_bridge

    def supports(self, ref: str) -> bool:
        return isinstance(ref, str) and ref.startswith(WORKSPACE_REF_PREFIX)

    async def resolve_reference(self, ref: str) -> tuple[PromptBlock, ...]:
        """Resolve a workspace ref as read-only prompt input."""

        if not isinstance(ref, str) or not ref:
            raise WorkspacePromptReferenceError(
                prompt_text.REFERENCE_REF_REQUIRED,
                reason="missing_workspace_ref",
            )
        if not self.supports(ref):
            raise WorkspacePromptReferenceError(
                prompt_text.WORKSPACE_REFERENCE_REQUIRED,
                reason="unsupported_workspace_ref",
                payload={"ref": ref},
            )
        try:
            resource, marker, fragment = ref.partition("#")
            record = await self._workspace.stat(resource)
            if record.kind is WorkspaceResourceKind.TEXT:
                limit = self._workspace.compose_settings.max_reference_chars
                if marker:
                    read = await self._workspace.read_text(resource, max_chars=limit)
                    if not fragment or read.truncated:
                        raise WorkspacePromptReferenceError(
                            prompt_text.REFERENCE_FRAGMENT_LIMIT,
                            reason="reference_fragment_invalid",
                        )
                    first, last = fragment_range(read.text, unquote(fragment))
                    value = "".join(
                        read.text.splitlines(keepends=True)[first - 1 : last]
                    )
                    return (
                        _block_from_slice(
                            WorkspaceTextSlice(
                                ref, f"lines:{first}-{last}", value, False, read.size
                            )
                        ),
                    )
                prompt_input = await self._workspace.prepare_task_input(
                    (ref,), max_chars_per_resource=limit
                )
                return tuple(_block_from_slice(item) for item in prompt_input.slices)
            if marker:
                raise WorkspaceContractError("Only text has fragments")
            if record.kind is WorkspaceResourceKind.IMAGE:
                image = await self._workspace.read_image(ref)
                label = f"task_prompt:input:workspace:reference:{image.ref}:image"
                metadata = "\n".join(
                    (
                        prompt_text.WORKSPACE_REFERENCE,
                        f"ref: {image.ref}",
                        f"media_type: {image.media_type}",
                        f"size: {image.size} bytes",
                    )
                )
                return (
                    PromptBlock(
                        label=label,
                        message=UserMessage.from_parts(
                            TextPart(metadata),
                            ImagePart(data=image.data, mime_type=image.media_type),
                            label=label,
                        ),
                    ),
                )
            if record.kind is WorkspaceResourceKind.DIRECTORY:
                raise WorkspacePromptReferenceError(
                    prompt_text.unsupported_directory_reference(ref=ref[:256]),
                    reason="directory_requires_inspection",
                    payload={"ref": ref, "kind": record.kind.value},
                )
            if record.kind is WorkspaceResourceKind.DOCUMENT:
                raise WorkspacePromptReferenceError(
                    prompt_text.reference_requires_conversion(ref=ref[:256]),
                    reason="conversion_required",
                    payload={
                        "ref": ref,
                        "kind": record.kind.value,
                        "media_type": record.media_type,
                    },
                )
            raise WorkspacePromptReferenceError(
                prompt_text.unsupported_binary_reference(ref=ref[:256]),
                reason="unsupported_binary_resource",
                payload={
                    "ref": ref,
                    "kind": record.kind.value,
                    "media_type": record.media_type,
                },
            )
        except WorkspacePromptReferenceError:
            raise
        except WorkspaceImageValidationError as exc:
            raise WorkspacePromptReferenceError(
                prompt_text.invalid_image_reference(ref=ref[:256]),
                reason="invalid_image_resource",
                payload={"error_type": type(exc).__name__, "ref": ref},
            ) from exc
        except WorkspaceContractError as exc:
            raise WorkspacePromptReferenceError(
                prompt_text.REFERENCE_UNAVAILABLE,
                reason="workspace_reference_failed",
                payload={"error_type": type(exc).__name__, "ref": ref},
            ) from exc
        except WorkspaceError as exc:
            raise (
                self._runtime_bridge or RuntimeWorkspaceBridge()
            ).from_workspace_error(exc) from exc


def _block_from_slice(text_slice: WorkspaceTextSlice) -> PromptBlock:
    truncated = "true" if text_slice.truncated else "false"
    lines = [
        prompt_text.WORKSPACE_REFERENCE,
        f"ref: {text_slice.ref}",
        f"range: {text_slice.range_label}",
        f"size: {text_slice.size} bytes",
        f"truncated: {truncated}",
        "",
        text_slice.text,
    ]
    return PromptBlock.from_text(
        f"task_prompt:input:workspace:reference:{text_slice.ref}:{text_slice.range_label}",
        "\n".join(lines),
    )
