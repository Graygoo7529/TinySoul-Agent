"""Section parsers for LLM configuration."""

from __future__ import annotations

import re
from collections.abc import Mapping

from tinysoul.infra.config import ConfigError, reject_unknown_keys
from tinysoul.infra.network import parse_network
from tinysoul.llm.protocol.routing import ModelChain, RetryPolicy, TaskSpec

from ..adapter.catalog import adapter_spec, selectable_reasoning_efforts
from ..errors import LLMContractError
from ..execution.model_chain import TaskSpecTable
from ..execution.registry import ModelRegistry
from ..protocol.adapter_types import AdapterKind, ApiMode
from ..protocol.models import ModelCapability, ModelProviderBinding, ModelSpec
from ..protocol.requests import CallSettings
from ..protocol.responses import AnswerFormat
from ..protocol.tools import ToolUse
from .helpers import (
    as_table,
    enum_value,
    optional_adapter_options,
    optional_capability_set,
    optional_float,
    optional_float_or_none,
    optional_int,
    optional_int_or_none,
    optional_request_overrides,
    optional_str,
    required_bool,
    required_capability_set,
    required_int,
    required_str,
    required_str_list,
)
from .types import ProviderEndpoint, ProviderSpec


def _validate_object_id(value: str, *, key: str) -> None:
    if re.fullmatch(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*", value) is None:
        raise ConfigError(
            "LLM configuration object ID must use lower-kebab-case",
            key=key,
            value=value,
            expected="lower-kebab-case",
        )


def _string_mapping(value: object, *, key: str) -> dict[str, str]:
    if not isinstance(value, Mapping):
        raise ConfigError(
            "Configuration value must be a string mapping", key=key, value=value
        )
    result: dict[str, str] = {}
    for name, item in value.items():
        if (
            not isinstance(name, str)
            or not name
            or not isinstance(item, str)
            or not item
        ):
            raise ConfigError(
                "Configuration value must be a string mapping", key=key, value=value
            )
        result[name] = item
    return result


class ProviderConfigParser:
    """Parse configured LLM provider definitions."""

    def parse(self, table: Mapping[str, object]) -> list[ProviderSpec]:
        providers: list[ProviderSpec] = []
        for provider_id, value in table.items():
            _validate_object_id(provider_id, key=f"llm.providers.{provider_id}")
            provider_table = as_table(value, key=f"llm.providers.{provider_id}")
            reject_unknown_keys(
                provider_table,
                {
                    "enabled",
                    "endpoints",
                    "api_key_envs",
                    "headers",
                    "header_refs",
                    "network",
                    "cache_key_header",
                },
                key=f"llm.providers.{provider_id}",
            )
            endpoints_table = as_table(
                provider_table.get("endpoints"),
                key=f"llm.providers.{provider_id}.endpoints",
            )
            endpoints: list[ProviderEndpoint] = []
            for mode_id, endpoint_value in endpoints_table.items():
                mode = enum_value(
                    ApiMode, mode_id, key=f"llm.providers.{provider_id}.endpoints"
                )
                endpoint_key = f"llm.providers.{provider_id}.endpoints.{mode_id}"
                endpoint_table = as_table(endpoint_value, key=endpoint_key)
                reject_unknown_keys(
                    endpoint_table,
                    {"base_url", "api_version", "headers", "header_refs", "network"},
                    key=endpoint_key,
                )
                try:
                    endpoints.append(
                        ProviderEndpoint(
                            api_mode=mode,
                            network=parse_network(
                                endpoint_table.get("network", {}),
                                key=f"{endpoint_key}.network",
                            ),
                            api_version=required_str(
                                endpoint_table, "api_version", key=endpoint_key
                            )
                            if "api_version" in endpoint_table
                            else None,
                            base_url=required_str(
                                endpoint_table, "base_url", key=endpoint_key
                            ),
                            headers=_string_mapping(
                                endpoint_table.get("headers", {}),
                                key=f"{endpoint_key}.headers",
                            ),
                            header_refs=_string_mapping(
                                endpoint_table.get("header_refs", {}),
                                key=f"{endpoint_key}.header_refs",
                            ),
                        )
                    )
                except LLMContractError as exc:
                    raise ConfigError(str(exc), key=endpoint_key) from exc
            try:
                providers.append(
                    ProviderSpec(
                        id=provider_id,
                        network=parse_network(
                            provider_table.get("network", {}),
                            key=f"llm.providers.{provider_id}.network",
                        ),
                        cache_key_header=required_str(
                            provider_table,
                            "cache_key_header",
                            key=f"llm.providers.{provider_id}",
                        )
                        if "cache_key_header" in provider_table
                        else None,
                        enabled=required_bool(
                            provider_table,
                            "enabled",
                            key=f"llm.providers.{provider_id}",
                        ),
                        endpoints=tuple(endpoints),
                        api_key_envs=tuple(
                            required_str_list(
                                provider_table,
                                "api_key_envs",
                                key=f"llm.providers.{provider_id}",
                                non_empty=True,
                            )
                        ),
                        headers=_string_mapping(
                            provider_table.get("headers", {}),
                            key=f"llm.providers.{provider_id}.headers",
                        ),
                        header_refs=_string_mapping(
                            provider_table.get("header_refs", {}),
                            key=f"llm.providers.{provider_id}.header_refs",
                        ),
                    )
                )
            except LLMContractError as exc:
                raise ConfigError(
                    str(exc),
                    key=f"llm.providers.{provider_id}",
                ) from exc
        return providers


class ModelConfigParser:
    """Parse configured LLM model definitions."""

    def parse(
        self,
        table: Mapping[str, object],
        *,
        providers: Mapping[str, ProviderSpec],
    ) -> ModelRegistry:
        registry = ModelRegistry()
        for model_id, value in table.items():
            _validate_object_id(model_id, key=f"llm.models.{model_id}")
            model_table = as_table(value, key=f"llm.models.{model_id}")
            family = model_table.get("family", "")
            if not isinstance(family, str):
                raise ConfigError(
                    "Model family must be text", key=f"llm.models.{model_id}.family"
                )
            summary = model_table.get("summary", "")
            if not isinstance(summary, str) or "\n" in summary or "\r" in summary:
                raise ConfigError(
                    "Model summary must be single-line text",
                    key=f"llm.models.{model_id}.summary",
                )
            order = optional_int_or_none(
                model_table, "order", default=None, key=f"llm.models.{model_id}"
            )
            if order is not None and order < 0:
                raise ConfigError(
                    "Model display order must be non-negative",
                    key=f"llm.models.{model_id}.order",
                    value=order,
                    expected="int >= 0",
                )
            reject_unknown_keys(
                model_table,
                {
                    "adapter",
                    "providers",
                    "context_window_tokens",
                    "capabilities",
                    "adapter_options",
                    "request_overrides",
                    "reasoning_effort",
                    "family",
                    "collapsed",
                    "summary",
                    "order",
                },
                key=f"llm.models.{model_id}",
            )
            adapter = enum_value(
                AdapterKind,
                required_str(
                    model_table,
                    "adapter",
                    key=f"llm.models.{model_id}",
                ),
                key=f"llm.models.{model_id}.adapter",
            )
            provider_bindings = self._parse_provider_bindings(
                model_table,
                model_id=model_id,
                providers=providers,
                adapter=adapter,
            )
            try:
                adapter_options = optional_adapter_options(
                    model_table,
                    key=f"llm.models.{model_id}",
                )
                request_overrides = optional_request_overrides(
                    model_table,
                    key=f"llm.models.{model_id}",
                )
                reasoning_effort = (
                    required_str(
                        model_table, "reasoning_effort", key=f"llm.models.{model_id}"
                    )
                    if "reasoning_effort" in model_table
                    else None
                )
                adapter_spec(adapter).validate_options(
                    adapter_options.values,
                    key=f"llm.models.{model_id}.adapter_options",
                    reasoning_effort=reasoning_effort,
                )
                registry.register(
                    ModelSpec(
                        id=model_id,
                        adapter=adapter,
                        providers=provider_bindings,
                        context_window_tokens=required_int(
                            model_table,
                            "context_window_tokens",
                            key=f"llm.models.{model_id}",
                        ),
                        capabilities=required_capability_set(
                            model_table,
                            "capabilities",
                            key=f"llm.models.{model_id}",
                        ),
                        adapter_options=adapter_options,
                        request_overrides=request_overrides,
                        reasoning_effort=reasoning_effort,
                        family=family,
                        summary=summary,
                        order=order,
                        collapsed=required_bool(
                            {"collapsed": model_table.get("collapsed", False)},
                            "collapsed",
                            key=f"llm.models.{model_id}",
                        ),
                    )
                )
            except LLMContractError as exc:
                raise ConfigError(str(exc), key=f"llm.models.{model_id}") from exc
        return registry

    def _parse_provider_bindings(
        self,
        table: Mapping[str, object],
        *,
        model_id: str,
        providers: Mapping[str, ProviderSpec],
        adapter: AdapterKind,
    ) -> tuple[ModelProviderBinding, ...]:
        value = table.get("providers")
        if not isinstance(value, list) or not value:
            raise ConfigError(
                "Model providers must be a non-empty list",
                key=f"llm.models.{model_id}.providers",
                value=value,
                expected="non-empty list[table]",
            )
        bindings: list[ModelProviderBinding] = []
        for index, item in enumerate(value):
            key = f"llm.models.{model_id}.providers.{index}"
            binding_table = as_table(item, key=key)
            reject_unknown_keys(binding_table, {"provider", "provider_model"}, key=key)
            provider_id = required_str(binding_table, "provider", key=key)
            provider = providers.get(provider_id)
            if provider is None:
                raise ConfigError(
                    "Model references unknown provider",
                    key=f"{key}.provider",
                    value=provider_id,
                )
            if not provider.supports_adapter(adapter):
                raise ConfigError(
                    "Provider does not expose the API mode required by the model adapter",
                    key=f"llm.models.{model_id}.adapter",
                    value=adapter.value,
                    expected=f"provider {provider_id} endpoints",
                )
            try:
                bindings.append(
                    ModelProviderBinding(
                        provider_id=provider_id,
                        provider_model=required_str(
                            binding_table, "provider_model", key=key
                        ),
                    )
                )
            except LLMContractError as exc:
                raise ConfigError(str(exc), key=key) from exc
        if len({binding.provider_id for binding in bindings}) != len(bindings):
            raise ConfigError(
                "Model providers must be unique",
                key=f"llm.models.{model_id}.providers",
            )
        return tuple(bindings)


class TaskConfigParser:
    """Parse configured LLM task profiles."""

    def parse(
        self,
        table: Mapping[str, object],
        *,
        models: ModelRegistry,
    ) -> TaskSpecTable:
        tasks = TaskSpecTable()
        for profile, value in table.items():
            _validate_object_id(profile, key=f"llm.tasks.{profile}")
            task_table = as_table(value, key=f"llm.tasks.{profile}")
            reject_unknown_keys(
                task_table,
                {
                    "models",
                    "reasoning_efforts",
                    "allow_effort_override",
                    "required_capabilities",
                    "answer_format",
                    "tool_use",
                    "temperature",
                    "top_p",
                    "max_output_tokens",
                    "max_retries_per_provider",
                    "retry_wait_seconds",
                    "provider_switch_wait_seconds",
                    "model_switch_wait_seconds",
                    "max_cycles",
                    "prefer_successful_provider_seconds",
                    "prefer_successful_model_seconds",
                },
                key=f"llm.tasks.{profile}",
            )
            model_ids = tuple(
                required_str_list(
                    task_table,
                    "models",
                    key=f"llm.tasks.{profile}",
                    non_empty=True,
                )
            )
            for model_id in model_ids:
                if not models.has(model_id):
                    raise ConfigError(
                        "Task references unknown model",
                        key=f"llm.tasks.{profile}.models",
                        value=model_id,
                    )
            effort_key = f"llm.tasks.{profile}.reasoning_efforts"
            efforts: dict[str, str] = {}
            for model_id, effort in as_table(task_table.get("reasoning_efforts", {}), key=effort_key).items():
                if model_id not in model_ids:
                    raise ConfigError("Model is outside this task chain", key=f"{effort_key}.{model_id}")
                choices = selectable_reasoning_efforts(models.get(model_id))
                if not isinstance(effort, str) or effort not in choices:
                    raise ConfigError(
                        "Reasoning effort is not selectable", key=f"{effort_key}.{model_id}",
                        value=effort, expected=" | ".join(choices),
                    )
                efforts[model_id] = effort
            required_capabilities = optional_capability_set(
                task_table,
                "required_capabilities",
                key=f"llm.tasks.{profile}",
            )
            self._validate_task_required_capabilities(
                profile=profile,
                model_ids=model_ids,
                models=models,
                required_capabilities=required_capabilities,
            )
            retry_policy = self._parse_retry_policy(
                task_table,
                key=f"llm.tasks.{profile}",
            )
            try:
                tasks.register(
                    TaskSpec(
                        profile=profile,
                        reasoning_efforts=efforts,
                        allow_effort_override=required_bool(
                            task_table, "allow_effort_override", key=f"llm.tasks.{profile}"
                        ) if "allow_effort_override" in task_table else False,
                        chain=self._parse_model_chain(
                            profile=profile,
                            model_ids=model_ids,
                            retry_policy=retry_policy,
                        ),
                        settings=CallSettings(
                            answer_format=enum_value(
                                AnswerFormat,
                                optional_str(
                                    task_table,
                                    "answer_format",
                                    default=AnswerFormat.JSON_OBJECT.value,
                                    key=f"llm.tasks.{profile}",
                                ),
                                key=f"llm.tasks.{profile}.answer_format",
                            ),
                            tool_use=enum_value(
                                ToolUse,
                                optional_str(
                                    task_table,
                                    "tool_use",
                                    default=ToolUse.DISABLED.value,
                                    key=f"llm.tasks.{profile}",
                                ),
                                key=f"llm.tasks.{profile}.tool_use",
                            ),
                            temperature=optional_float_or_none(
                                task_table,
                                "temperature",
                                default=None,
                                key=f"llm.tasks.{profile}",
                            ),
                            top_p=optional_float_or_none(
                                task_table,
                                "top_p",
                                default=None,
                                key=f"llm.tasks.{profile}",
                            ),
                            max_output_tokens=optional_int_or_none(
                                task_table,
                                "max_output_tokens",
                                default=None,
                                key=f"llm.tasks.{profile}",
                            ),
                            required_capabilities=required_capabilities,
                        ),
                    )
                )
            except LLMContractError as exc:
                raise ConfigError(str(exc), key=f"llm.tasks.{profile}") from exc
        return tasks

    def _parse_retry_policy(
        self,
        table: Mapping[str, object],
        *,
        key: str,
    ) -> RetryPolicy:
        try:
            defaults = RetryPolicy()
            return RetryPolicy(
                max_retries_per_provider=optional_int(
                    table,
                    "max_retries_per_provider",
                    default=defaults.max_retries_per_provider,
                    key=key,
                ),
                retry_wait_seconds=optional_float(
                    table,
                    "retry_wait_seconds",
                    default=defaults.retry_wait_seconds,
                    key=key,
                ),
                provider_switch_wait_seconds=optional_float(
                    table,
                    "provider_switch_wait_seconds",
                    default=defaults.provider_switch_wait_seconds,
                    key=key,
                ),
                model_switch_wait_seconds=optional_float(
                    table,
                    "model_switch_wait_seconds",
                    default=defaults.model_switch_wait_seconds,
                    key=key,
                ),
                max_cycles=optional_int_or_none(
                    table,
                    "max_cycles",
                    default=defaults.max_cycles,
                    key=key,
                ),
                prefer_successful_provider_seconds=optional_float(
                    table,
                    "prefer_successful_provider_seconds",
                    default=defaults.prefer_successful_provider_seconds,
                    key=key,
                ),
                prefer_successful_model_seconds=optional_float(
                    table,
                    "prefer_successful_model_seconds",
                    default=defaults.prefer_successful_model_seconds,
                    key=key,
                ),
            )
        except LLMContractError as exc:
            raise ConfigError(str(exc), key=key) from exc

    def _parse_model_chain(
        self,
        *,
        profile: str,
        model_ids: tuple[str, ...],
        retry_policy: RetryPolicy,
    ) -> ModelChain:
        try:
            return ModelChain(
                profile=profile,
                model_ids=model_ids,
                retry_policy=retry_policy,
            )
        except LLMContractError as exc:
            raise ConfigError(str(exc), key=f"llm.tasks.{profile}.models") from exc

    def _validate_task_required_capabilities(
        self,
        *,
        profile: str,
        model_ids: tuple[str, ...],
        models: ModelRegistry,
        required_capabilities: frozenset[ModelCapability],
    ) -> None:
        if not required_capabilities:
            return
        for model_id in model_ids:
            model = models.get(model_id)
            missing = [
                capability
                for capability in required_capabilities
                if not model.supports(capability)
            ]
            if missing:
                names = ", ".join(capability.value for capability in missing)
                raise ConfigError(
                    "Task model lacks required capabilities",
                    key=f"llm.tasks.{profile}.required_capabilities",
                    value=f"{model_id}: {names}",
                )
