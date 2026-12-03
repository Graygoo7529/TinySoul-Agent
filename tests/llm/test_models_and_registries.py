from __future__ import annotations

from dataclasses import dataclass, replace
from typing import cast

import pytest

from tinysoul.llm.adapter import ProviderRequest
from tinysoul.llm.adapter.catalog import adapter_spec
from tinysoul.llm.adapter.registry import ProviderRegistry
from tinysoul.llm.errors import LLMContractError, LLMInvariantError
from tinysoul.llm.execution.registry import ModelRegistry
from tinysoul.llm.protocol.adapter_types import AdapterKind, ApiMode
from tinysoul.llm.protocol.messages import MessageStack, UserMessage
from tinysoul.llm.protocol.models import (
    AdapterOptions,
    ModelProviderBinding,
    ModelSpec,
    RequestOverrides,
)
from tinysoul.llm.protocol.reasoning import NativeReplay, NativeReplayMode
from tinysoul.llm.protocol.responses import AnswerFormat, RawResponse
from tinysoul.llm.protocol.tools import ToolCallRecord


def test_adapter_options_contract_and_native_replay() -> None:
    with pytest.raises(LLMContractError):
        AdapterOptions({"native_replay": "forever"}).native_replay_mode()
    assert (
        AdapterOptions({"native_replay": "encrypted"}).native_replay_mode()
        is NativeReplayMode.ENCRYPTED
    )


def test_native_replay_requires_a_message_fingerprint() -> None:
    with pytest.raises(LLMContractError, match="fingerprint"):
        NativeReplay(
            mode=NativeReplayMode.ENCRYPTED,
            api_mode=ApiMode.OPENAI_RESPONSES,
            adapter=AdapterKind.GPT,
            provider_id="provider",
            provider_model="model",
            ordered_items=(
                {"type": "reasoning", "encrypted_content": "opaque"},
            ),
            message_fingerprint="",
        )


def test_request_overrides_reject_invalid_values() -> None:
    with pytest.raises(LLMContractError):
        RequestOverrides(temperature=True)
    with pytest.raises(LLMContractError):
        RequestOverrides(max_output_tokens=0)


def test_explicit_model_cache_options_require_declared_capability() -> None:
    with pytest.raises(LLMContractError, match="prompt_cache capability"):
        ModelSpec(
            id="text-model",
            providers=(ModelProviderBinding("fake", "model"),),
            context_window_tokens=10000,
            adapter=AdapterKind.OPENAI_RESPONSES,
            adapter_options=AdapterOptions({"prompt_cache_mode": "implicit"}),
        )


def test_model_display_metadata_contract() -> None:
    model = _model("test")
    assert model.summary == "" and model.order is None
    ranked = replace(model, order=0, summary="General purpose")
    assert ranked.order == 0 and ranked.summary == "General purpose"
    for summary in (123, "first\nsecond", "trailing\r"):
        with pytest.raises(LLMContractError, match="summary"):
            replace(model, summary=cast(str, summary))
    for order in (True, -1, 1.5, "2"):
        with pytest.raises(LLMContractError, match="order"):
            replace(model, order=cast(int, order))


def test_model_spec_rejects_invalid_identity_capabilities_and_provider_chain() -> None:
    with pytest.raises(LLMContractError):
        ModelSpec(
            id="",
            providers=(ModelProviderBinding("fake", "model"),),
            context_window_tokens=262_144,
            adapter=AdapterKind.OPENAI_CHAT,
        )
    with pytest.raises(LLMContractError):
        ModelSpec(
            id="model",
            providers=(ModelProviderBinding("fake", "model"),),
            context_window_tokens=0,
            adapter=AdapterKind.OPENAI_CHAT,
        )
    with pytest.raises(LLMContractError):
        ModelSpec(
            id="model",
            providers=(
                ModelProviderBinding("fake", "one"),
                ModelProviderBinding("fake", "two"),
            ),
            context_window_tokens=262_144,
            adapter=AdapterKind.OPENAI_CHAT,
        )


def test_provider_spec_rejects_empty_or_duplicate_adapters() -> None:
    from tinysoul.llm.config.types import ProviderEndpoint, ProviderSpec

    with pytest.raises(LLMContractError):
        ProviderSpec(
            id="fake",
            endpoints=(),
            api_key_envs=("API_KEY",),
        )
    with pytest.raises(LLMContractError):
        ProviderSpec(
            id="fake",
            endpoints=(
                ProviderEndpoint(ApiMode.OPENAI_CHAT, "https://example.test/v1"),
                ProviderEndpoint(ApiMode.OPENAI_CHAT, "https://example.test/v1"),
            ),
            api_key_envs=("API_KEY",),
        )


def test_raw_response_rejects_invalid_identity_and_tool_calls() -> None:
    with pytest.raises(LLMContractError):
        RawResponse(answer_text="ok", model_id="", provider_id="fake")
    with pytest.raises(LLMContractError):
        RawResponse(
            answer_text="ok",
            model_id="model",
            provider_id="fake",
            tool_calls=cast(tuple[ToolCallRecord, ...], (object(),)),
        )


def test_registries_use_llm_errors_and_compound_provider_key() -> None:
    model = _model("model_a")
    models = ModelRegistry([model])
    with pytest.raises(LLMInvariantError):
        models.register(model)
    with pytest.raises(LLMContractError):
        models.get("missing")
    chat = FakeProvider("proxy", AdapterKind.OPENAI_CHAT)
    kimi = FakeProvider("proxy", AdapterKind.KIMI)
    providers = ProviderRegistry([chat, kimi])
    assert providers.get("proxy", AdapterKind.KIMI) is kimi
    with pytest.raises(LLMInvariantError):
        providers.register(kimi)


def test_provider_request_requires_model_binding() -> None:
    model = _model("model_a")
    messages = MessageStack.of(UserMessage.from_text("hello"))
    with pytest.raises(LLMContractError, match="binding"):
        ProviderRequest(
            model=model,
            binding=cast(ModelProviderBinding, object()),
            messages=messages,
            answer_format=AnswerFormat.TEXT,
        )
    with pytest.raises(LLMContractError, match="max_output_tokens"):
        ProviderRequest(
            model=model,
            binding=model.providers[0],
            messages=messages,
            answer_format=AnswerFormat.TEXT,
            max_output_tokens=0,
        )


@dataclass
class FakeProvider:
    provider_id: str
    adapter_kind: AdapterKind = AdapterKind.OPENAI_CHAT

    async def close(self) -> None:
        pass

    @property
    def api_mode(self):
        return adapter_spec(self.adapter_kind).api_mode

    async def invoke(self, request: ProviderRequest) -> RawResponse:
        return RawResponse(
            answer_text="ok", model_id=request.model.id, provider_id=self.provider_id
        )


def _model(model_id: str) -> ModelSpec:
    return ModelSpec(
        id=model_id,
        providers=(ModelProviderBinding("fake", model_id),),
        context_window_tokens=262_144,
        adapter=AdapterKind.OPENAI_CHAT,
    )
