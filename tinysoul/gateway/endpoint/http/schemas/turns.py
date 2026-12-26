"""Structured Turn and Turn-owned Job protocol schemas."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from tinysoul.infra.json import JsonValue
from tinysoul.kernel.interaction import AnswerKind, QuestionAnswer


class _WithAttachments(BaseModel):
    attachments: list[Annotated[str, Field(min_length=1)]] = Field(
        default_factory=list, max_length=8
    )


class TurnCreateRequest(_WithAttachments):
    model_config = ConfigDict(extra="forbid")
    attachment_day: str | None = None

    kind: Literal["user", "home", "memory"] = "user"
    text: str = Field(default="", max_length=16384)
    target_day: str = ""
    instructions: str = Field(default="", max_length=16384)
    metadata: dict[str, JsonValue] = Field(default_factory=dict)
    command_id: str = Field(default="", max_length=128)


class TurnInputRequest(_WithAttachments):
    model_config = ConfigDict(extra="forbid")
    attachment_day: str | None = None

    text: str = Field(default="", max_length=16384)
    input_id: str = Field(default="", max_length=128)


class ChoiceAnswerRequest(_WithAttachments):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["choice"]
    option_id: str = Field(min_length=1, max_length=128)
    comment: str = Field(default="", max_length=16384)

    def to_answer(self) -> QuestionAnswer:
        return QuestionAnswer(
            AnswerKind.CHOICE,
            option_id=self.option_id,
            comment=self.comment,
            attachments=tuple(self.attachments),
        )


class TextAnswerRequest(_WithAttachments):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["text"]
    text: str = Field(min_length=1, max_length=16384)

    def to_answer(self) -> QuestionAnswer:
        return QuestionAnswer(
            AnswerKind.TEXT, text=self.text, attachments=tuple(self.attachments)
        )


class TurnReplyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    attachment_day: str | None = None

    question_id: str = Field(min_length=1, max_length=128)
    answer: Annotated[
        ChoiceAnswerRequest | TextAnswerRequest, Field(discriminator="kind")
    ]


class TurnGrantRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    budget_request_id: str = Field(min_length=1, max_length=128)
    count: int = Field(gt=0, strict=True)
