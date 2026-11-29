"""TinySoul workspace resource module."""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .actions import register_workspace_actions
from .config import (
    WorkspaceComposeSettings,
    WorkspaceSearchSettings,
    WorkspaceSettings,
    parse_workspace_settings,
)
from .engine import WorkspaceArchiveView, WorkspaceEngine, WorkspaceEngineBuilder
from .errors import (
    WorkspaceContractError,
    WorkspaceError,
    WorkspaceImageValidationError,
    WorkspaceInvariantError,
    WorkspaceIOError,
    WorkspaceReconciliationError,
)
from .inspection.models import (
    WorkspaceBundleResult,
    WorkspaceBundleWrite,
    WorkspaceByteRead,
    WorkspaceDocumentRead,
    WorkspaceImageRead,
    WorkspacePromptInput,
    WorkspaceTextRead,
    WorkspaceTextSlice,
)
from .inspection.text import WorkspaceTextPosition, WorkspaceTextRangeRead
from .refs import WorkspaceRef
from .projection import (
    WorkspaceTurnPreparationHandler,
    workspace_refresh_signal,
)
from .storage.manifest import (
    WorkspaceManifest,
    WorkspaceResourceKind,
    WorkspaceResourceRecord,
)
from .storage.mutations import WorkspaceEditPosition, WorkspaceTextEdit
from .storage.reconcile import (
    WorkspaceDiscoverySkip,
    WorkspaceDiscoverySkipKind,
    WorkspaceReconcileResult,
    WorkspaceReconcileStatus,
)
from .storage.trash import WorkspaceTrashItem

__all__ = [
    "WorkspaceTextEdit",
    "WorkspaceEditPosition",
    "WorkspaceContractError",
    "WorkspaceComposeSettings",
    "WorkspaceArchiveView",
    "WorkspaceBundleResult",
    "WorkspaceBundleWrite",
    "WorkspaceByteRead",
    "WorkspaceDocumentRead",
    "WorkspaceEngine",
    "WorkspaceEngineBuilder",
    "WorkspaceError",
    "WorkspaceDiscoverySkip",
    "WorkspaceDiscoverySkipKind",
    "WorkspaceIOError",
    "WorkspaceImageRead",
    "WorkspaceImageValidationError",
    "WorkspaceInvariantError",
    "WorkspaceReconciliationError",
    "WorkspaceRef",
    "WorkspaceManifest",
    "WorkspacePromptInput",
    "WorkspaceReconcileResult",
    "WorkspaceReconcileStatus",
    "WorkspaceResourceKind",
    "WorkspaceResourceRecord",
    "WorkspaceSettings",
    "WorkspaceSearchSettings",
    "WorkspaceTextRead",
    "WorkspaceTextPosition",
    "WorkspaceTextRangeRead",
    "WorkspaceTextSlice",
    "WorkspaceTurnPreparationHandler",
    "workspace_refresh_signal",
    "WorkspaceTrashItem",
    "parse_workspace_settings",
    "register_workspace_actions",
]


def __getattr__(name: str) -> object:
    if name == "register_workspace_actions":
        from .actions import register_workspace_actions

        return register_workspace_actions
    raise AttributeError(name)
