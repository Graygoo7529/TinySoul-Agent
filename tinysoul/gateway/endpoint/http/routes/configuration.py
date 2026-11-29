"""Configuration and Action catalog routes."""

from __future__ import annotations

from typing import Literal

from fastapi import FastAPI

from tinysoul.infra.config import (
    ConfigCreateSource,
    ConfigError,
    ConfigMutation,
    ConfigOperation,
)
from tinysoul.infra.json import JsonObject

from ...engine import EndpointEngine
from ...errors import EndpointRequestError
from ..schemas import (
    ActionCatalogResponse,
    ConfigApplyRequest,
    ConfigCatalogResponse,
    ConfigCreateSourceMutationRequest,
    ConfigDeleteMutationRequest,
    ConfigMutationRequest,
    ConfigMutationResponse,
    ConfigPatchRequest,
    ConfigResponse,
    ConfigSetMutationRequest,
    ContextLayoutResponse,
    ModelCapabilityLookupRequest,
    ModelCapabilityLookupResponse,
    NetworkStatusResponse,
    PresetCreateRequest,
    PresetDeleteResponse,
    PresetListResponse,
    PresetResponse,
    PresetUpdateRequest,
)


def register_configuration_routes(app: FastAPI, engine: EndpointEngine) -> None:
    @app.get(
        "/v2/config",
        response_model=ConfigResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def config_status(view: Literal["saved", "active"] = "saved") -> JsonObject:
        return await engine.configuration.status(view=view)

    @app.get(
        "/v2/config/catalog",
        response_model=ConfigCatalogResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    def config_catalog() -> JsonObject:
        return engine.configuration.catalog()

    @app.get(
        "/v2/config/network",
        response_model=NetworkStatusResponse,
    )
    def network_status() -> JsonObject:
        return engine.configuration.network_status()

    @app.post(
        "/v2/config/models/anthropic-capabilities",
        response_model=ModelCapabilityLookupResponse,
        response_model_exclude_none=True,
    )
    async def anthropic_model_capabilities(
        body: ModelCapabilityLookupRequest,
    ) -> ModelCapabilityLookupResponse:
        result = await engine.configuration.anthropic_model_capabilities(
            provider_id=body.provider_id,
            model_id=body.model_id,
        )
        return ModelCapabilityLookupResponse.model_validate(result)

    @app.get(
        "/v2/config/actions",
        response_model=ActionCatalogResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def action_catalog(scenario: str = "user") -> JsonObject:
        return await engine.configuration.actions(scenario=scenario)

    @app.get(
        "/v2/config/context",
        response_model=ContextLayoutResponse,
        response_model_exclude_unset=True,
    )
    async def context_layout(scenario: str = "user") -> JsonObject:
        return await engine.configuration.context(scenario=scenario)

    @app.patch(
        "/v2/config",
        response_model=ConfigMutationResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def patch_config(body: ConfigPatchRequest) -> JsonObject:
        return await engine.configuration.patch(_config_mutations(body.operations))

    @app.post(
        "/v2/config/reload",
        response_model=ConfigMutationResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def reload_config() -> JsonObject:
        return await engine.configuration.reload()

    @app.post(
        "/v2/config/apply",
        response_model=ConfigMutationResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def apply_config(body: ConfigApplyRequest) -> JsonObject:
        operations = (
            _config_mutations(body.operations) if body.operations is not None else ()
        )
        return await engine.configuration.apply(operations, preset_id=body.preset_id)

    @app.get(
        "/v2/config/presets",
        response_model=PresetListResponse,
        response_model_exclude_unset=True,
    )
    def presets() -> JsonObject:
        return engine.configuration.presets()

    @app.post(
        "/v2/config/presets",
        response_model=PresetResponse,
        response_model_exclude_unset=True,
    )
    async def create_preset(body: PresetCreateRequest) -> JsonObject:
        return await engine.configuration.save_preset(
            name=body.name,
            description=body.description,
            include_budgets=body.include_budgets,
        )

    @app.get(
        "/v2/config/presets/{preset_id}",
        response_model=PresetResponse,
        response_model_exclude_unset=True,
    )
    def get_preset(preset_id: str) -> JsonObject:
        return engine.configuration.preset(preset_id)

    @app.put(
        "/v2/config/presets/{preset_id}",
        response_model=PresetResponse,
        response_model_exclude_unset=True,
    )
    async def update_preset(preset_id: str, body: PresetUpdateRequest) -> JsonObject:
        capture = body.capture
        return await engine.configuration.update_preset(
            preset_id,
            name=body.name,
            description=body.description,
            recapture=capture is not None,
            include_budgets=capture.include_budgets if capture else True,
        )

    @app.delete(
        "/v2/config/presets/{preset_id}",
        response_model=PresetDeleteResponse,
        response_model_exclude_none=True,
        response_model_exclude_unset=True,
    )
    async def delete_preset(preset_id: str) -> JsonObject:
        return await engine.configuration.delete_preset(preset_id)


def _config_mutations(
    operations: list[ConfigMutationRequest],
) -> tuple[ConfigOperation, ...]:
    try:
        return tuple(_config_mutation(operation) for operation in operations)
    except ConfigError as exc:
        raise EndpointRequestError(
            status_code=422,
            code="config.invalid",
            message=exc.message,
            details={
                **({"key": exc.key} if exc.key else {}),
                **({"source": exc.source} if exc.source else {}),
                **({"expected": exc.expected} if exc.expected else {}),
            },
        ) from exc


def _config_mutation(
    operation: ConfigMutationRequest,
) -> ConfigOperation:
    if isinstance(operation, ConfigSetMutationRequest):
        return ConfigMutation(
            source_id=operation.source_id,
            path=operation.path,
            op="set",
            value=operation.value,
        )
    if isinstance(operation, ConfigDeleteMutationRequest):
        return ConfigMutation(
            source_id=operation.source_id,
            path=operation.path,
            op="delete",
        )
    if isinstance(operation, ConfigCreateSourceMutationRequest):
        return ConfigCreateSource(source_id=operation.source_id)
    raise EndpointRequestError(
        status_code=422,
        code="config.invalid",
        message="Unsupported configuration operation.",
        details={"operation_type": type(operation).__name__},
    )
