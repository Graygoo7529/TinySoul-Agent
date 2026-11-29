"""Model context-window usage estimation and pressure semantics."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol

from tinysoul.infra.json import JsonObject, to_json_object

from ..errors import LLMContractError, LLMError
from ..protocol.messages import MessageStack
from ..protocol.tokens import estimate_messages_tokens, estimate_tool_scope_tokens
from ..protocol.models import ModelSpec
from ..protocol.tools import ToolScope


@dataclass(frozen=True)
class RequestTokenEstimate:
    """Conservative provider-neutral input estimate for one request."""

    message_tokens: int
    non_message_tokens: int

    def __post_init__(self) -> None:
        for name, value in (
            ("message_tokens", self.message_tokens),
            ("non_message_tokens", self.non_message_tokens),
        ):
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise LLMContractError(
                    f"RequestTokenEstimate.{name} cannot be negative"
                )

    @property
    def input_tokens(self) -> int:
        return self.message_tokens + self.non_message_tokens


@dataclass(frozen=True)
class ModelContextUsage:
    """Resolved hard-water usage for one candidate model attempt."""

    model_id: str
    effective_window_tokens: int
    trigger_ratio: float
    estimate: RequestTokenEstimate
    reserved_output_tokens: int
    provider_reported_limit: bool = False
    segment_ids: tuple[str, ...] = ()

    @property
    def used_tokens(self) -> int:
        return self.estimate.input_tokens + self.reserved_output_tokens

    @property
    def trigger_tokens(self) -> int:
        return int(self.effective_window_tokens * self.trigger_ratio)

    @property
    def over_trigger(self) -> bool:
        return self.provider_reported_limit or self.used_tokens > self.trigger_tokens

    def to_payload(self) -> JsonObject:
        return to_json_object(
            {
                "model_id": self.model_id,
                "segment_ids": list(self.segment_ids),
                "effective_window_tokens": self.effective_window_tokens,
                "compression_trigger_ratio": self.trigger_ratio,
                "estimated_message_tokens": self.estimate.message_tokens,
                "estimated_non_message_tokens": self.estimate.non_message_tokens,
                "estimated_input_tokens": self.estimate.input_tokens,
                "reserved_output_tokens": self.reserved_output_tokens,
                "used_tokens": self.used_tokens,
                "trigger_tokens": self.trigger_tokens,
                "provider_reported_limit": self.provider_reported_limit,
            }
        )


class ModelContextPressureError(LLMError):
    """Raised before or after a provider reports model context pressure."""

    def __init__(self, usage: ModelContextUsage) -> None:
        super().__init__(
            f"Model '{usage.model_id}' context usage {usage.used_tokens} exceeds "
            f"the hard-water limit {usage.trigger_tokens}"
        )
        self.usage = usage


class RequestTokenEstimator(Protocol):
    """Estimate one provider-neutral request before adapter invocation."""

    def estimate(
        self,
        messages: MessageStack,
        tool_scope: ToolScope,
    ) -> RequestTokenEstimate: ...


class ConservativeRequestTokenEstimator:
    """A deterministic estimate, not a provider tokenizer or a hard upper bound."""

    def estimate(
        self, messages: MessageStack, tool_scope: ToolScope
    ) -> RequestTokenEstimate:
        return RequestTokenEstimate(
            estimate_messages_tokens(messages.messages),
            estimate_tool_scope_tokens(tool_scope),
        )


class ModelContextPolicy:
    """Resolve each candidate's effective window and hard-water usage."""

    def __init__(
        self,
        *,
        trigger_ratio: float,
        max_window_tokens: int | None = None,
        estimator: RequestTokenEstimator | None = None,
    ) -> None:
        if (
            isinstance(trigger_ratio, bool)
            or not isinstance(trigger_ratio, (int, float))
            or not 0 < trigger_ratio < 1
        ):
            raise LLMContractError(
                "Model context trigger ratio must be between 0 and 1"
            )
        if max_window_tokens is not None and (
            isinstance(max_window_tokens, bool)
            or not isinstance(max_window_tokens, int)
            or max_window_tokens <= 0
        ):
            raise LLMContractError("Model context window limit must be a positive integer")
        self._max_window_tokens = max_window_tokens
        self._trigger_ratio = float(trigger_ratio)
        self._estimator = estimator or ConservativeRequestTokenEstimator()

    def usage(
        self,
        *,
        model: ModelSpec,
        messages: MessageStack,
        tool_scope: ToolScope,
        reserved_output_tokens: int,
        provider_reported_limit: bool = False,
    ) -> ModelContextUsage:
        window = model.context_window_tokens
        if self._max_window_tokens is not None:
            window = min(window, self._max_window_tokens)
        return ModelContextUsage(
            model_id=model.id,
            effective_window_tokens=window,
            trigger_ratio=self._trigger_ratio,
            estimate=self._estimator.estimate(messages, tool_scope),
            reserved_output_tokens=reserved_output_tokens,
            provider_reported_limit=provider_reported_limit,
            segment_ids=tuple(
                dict.fromkeys(
                    origin.segment_id
                    for origin in messages.provenance
                    if origin.message_indices
                )
            ),
        )
