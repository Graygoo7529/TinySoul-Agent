"""Workspace read and write request schemas."""

from __future__ import annotations

from typing import Self
from pydantic import BaseModel, ConfigDict, Field, model_validator
from tinysoul.plugins.workspace import WorkspaceEditPosition


class WorkspacePinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    refs: list[str] = Field(min_length=1, max_length=32)
    pinned: bool = Field(default=True, strict=True)


class WorkspaceWriteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ref: str = Field(min_length=1)
    text: str
    overwrite: bool = False


class WorkspaceTrashRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ref: str = Field(min_length=1)


class WorkspaceRestoreRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    trash_ref: str | None = Field(
        default=None, pattern=r"^trash:workspace/[0-9a-f]{32}$"
    )
    ref: str | None = Field(default=None, pattern=r"^workspace:.+")

    @model_validator(mode="after")
    def one_selector(self) -> Self:
        if (self.ref is None) == (self.trash_ref is None):
            raise ValueError("Provide exactly one of ref and trash_ref")
        return self


class WorkspaceDirectoryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ref: str = Field(min_length=1)


class WorkspaceTransferRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_ref: str = Field(min_length=1)
    target_ref: str = Field(min_length=1)


class WorkspaceEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    old_text: str = Field(min_length=1)
    new_text: str
    position: WorkspaceEditPosition = WorkspaceEditPosition.REPLACE


class WorkspaceEditRequest(WorkspaceDirectoryRequest):
    edits: list[WorkspaceEdit] = Field(min_length=1, max_length=64)


class WorkspaceAppendRequest(WorkspaceDirectoryRequest):
    text: str
