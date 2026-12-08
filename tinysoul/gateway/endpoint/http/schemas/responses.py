"""Stable response envelopes used by the HTTP/OpenAPI boundary.

The endpoint services still own the complete JSON projections.  These models
document the fields consumed by the remote visualization while allowing owner
specific additions to remain visible without copying business state.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from tinysoul.gateway.presentation import (
    BackdropMotion,
    BackdropStyle,
    ChromeStyle,
    ComponentStyle,
    InterfaceDensity,
    InterfaceLocale,
    MonoFont,
    ProseFont,
    SansFont,
    ThemeMode,
)
from tinysoul.infra.json import JsonObject, JsonValue


class ContractResponse(BaseModel):
    model_config = ConfigDict(extra="allow")


class HealthResponse(ContractResponse):
    ok: bool


class InterfaceSettingsResponse(ContractResponse):
    locale: InterfaceLocale
    theme: ThemeMode
    component_style: ComponentStyle
    backdrop: BackdropStyle
    backdrop_motion: BackdropMotion
    chrome_style: ChromeStyle
    font_sans: SansFont
    font_prose: ProseFont
    font_mono: MonoFont
    font_size: int
    code_font_size: int
    line_height: float
    paragraph_spacing: float
    density: InterfaceDensity
    reduced_motion: bool


class PresentationConfigResponse(ContractResponse):
    id: Literal["interface"]
    path: str
    exists: bool
    values: InterfaceSettingsResponse
    defaults: InterfaceSettingsResponse


class ShortcutSettingsResponse(ContractResponse):
    toggle_fullscreen: str
    open_context: str
    open_history: str
    open_settings: str
    workspace_save: str
    workspace_toggle_edit: str
    workspace_rename: str
    workspace_search: str
    editor_heading_1: str
    editor_heading_2: str
    editor_heading_3: str
    editor_code_block: str
    editor_math_block: str
    editor_blockquote: str


class PresentationShortcutsResponse(ContractResponse):
    id: Literal["shortcuts"]
    path: str
    exists: bool
    values: ShortcutSettingsResponse
    defaults: ShortcutSettingsResponse


class PresentationAssetResponse(ContractResponse):
    path: str
    media_type: str
    size: int


class PresentationAssetsResponse(ContractResponse):
    items: list[PresentationAssetResponse]


class CommandReceiptResponse(ContractResponse):
    accepted: bool | None = None
    command_id: str | None = None
    turn_id: str | None = None
    request_id: str | None = None
    state: str | None = None
    kind: str | None = None


class RuntimeStatusResponse(ContractResponse):
    protocol_version: int
    instance_id: str
    project_identity: str
    ready: bool
    active_day: str
    turn_active: bool
    runtime: JsonObject
    latest_event_sequence: int
    event_journal: JsonObject


class ReasoningEffortsResponse(ContractResponse):
    generation_id: str
    supported: bool
    choices: dict[str, list[str]]
    overrides: dict[str, dict[str, str]]


class ResourceLocatorResponse(ContractResponse):
    ref: str
    day: str | None = None
    turn_id: str | None = None
    view: str | None = None


class ResourceResolveResponse(ContractResponse):
    kind: str
    locator: ResourceLocatorResponse
    capabilities: list[str] = Field(default_factory=list)
    resolved_from: str | None = None


type ContextScenario = Literal["user", "home_reflection", "memory_reflection"]


class SegmentBudgetConfigResponse(ContractResponse):
    mode: str | None = None
    pool_share: str | None = None
    min_tokens: str | None = None
    max_tokens: str | None = None
    target_ratio: str | None = None


class _BudgetResponse(ContractResponse):
    mode: Literal["fixed", "pool_share", "exempt_unbounded"]
    pool_share: float | None
    target_ratio: float | None
    global_reclaim: bool
    config: SegmentBudgetConfigResponse | None


class SegmentBudgetResponse(_BudgetResponse):
    effective_max_tokens: int | None
    target_tokens: int | None


class ContextLayoutBudgetResponse(_BudgetResponse):
    max_tokens: int | None
    min_tokens: int


class CompactionResponse(ContractResponse):
    compressed: bool
    summary: str
    baseline_tokens: int | None
    dynamic_tokens: int | None


class _WindowResponse(ContractResponse):
    reference_window_tokens: int
    trigger_ratio: float
    target_ratio: float
    trigger_tokens: int
    reserved_overhead_tokens: int


class ContextLayoutWindowResponse(_WindowResponse):
    config_limit_tokens: int | None
    model_limit_tokens: int | None


class ContextWindowResponse(_WindowResponse):
    fixed_baseline_tokens: int
    elastic_pool_tokens: int
    used_message_tokens: int


class _SegmentDeclarationResponse(ContractResponse):
    id: str
    owner: str
    slot: str
    shape: str
    order: int
    capabilities: list[str] = Field(default_factory=list)


class ContextLayoutSegmentResponse(_SegmentDeclarationResponse):
    budget: ContextLayoutBudgetResponse


class ContextLayoutResponse(ContractResponse):
    generation_id: str
    scenario: ContextScenario
    window: ContextLayoutWindowResponse
    segments: list[ContextLayoutSegmentResponse]


class ContextSegmentResponse(_SegmentDeclarationResponse):
    tokens: int
    budget: SegmentBudgetResponse
    compaction: CompactionResponse
    root_refs: list[str] = Field(default_factory=list)
    chars: int = 0
    image_bytes: int = 0
    available_refs: list[str] = Field(default_factory=list)
    loaded_refs: list[str] = Field(default_factory=list)
    protected_refs: list[str] = Field(default_factory=list)


class ContextOverviewResponse(ContractResponse):
    window: ContextWindowResponse
    generation_id: str
    scenario: ContextScenario
    captured_at: str
    turn_id: str
    measurement: str
    day: str | None = None
    segments: list[ContextSegmentResponse] = Field(default_factory=list)
    resolved_references: dict[str, ResourceLocatorResponse] = Field(
        default_factory=dict
    )


type SessionContextState = Literal["active", "final", "empty"]


class SessionContextOverviewResponse(ContractResponse):
    available: bool
    state: SessionContextState
    generation_id: str
    scenario: ContextScenario
    day: str | None = None
    captured_at: str | None = None
    turn_id: str | None = None
    measurement: str | None = None
    window: ContextWindowResponse | None = None
    segments: list[ContextSegmentResponse] = Field(default_factory=list)
    resolved_references: dict[str, ResourceLocatorResponse] = Field(
        default_factory=dict
    )


class PageResponse(ContractResponse):
    ref: str | None = None
    kind: str | None = None
    view: str | None = None
    items: list[JsonValue]
    next_continuation: str | None = None
    content_fragment: JsonObject | None = None
    metadata: JsonObject | None = None
    truncated: bool | None = None


class ContextMessagesResponse(ContractResponse):
    turn_id: str
    segment_id: str
    messages: list[JsonValue]
    next_continuation: str | None = None
    content_fragment: JsonObject | None = None


class ReflectionOriginResponse(ContractResponse):
    trigger: str
    target_day: str | None
    instructions_excerpt: str
    truncated: bool
    instructions: str | None = None


class TurnSummaryResponse(ContractResponse):
    request_id: str
    turn_id: str | None
    kind: str
    state: str
    status: str | None = None
    generation_id: str | None = None
    active_day: str | None = None
    accepted_at: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    reflection: ReflectionOriginResponse | None = None


class TurnListResponse(ContractResponse):
    items: list[TurnSummaryResponse]
    completed_limit: int


class TurnResponse(TurnSummaryResponse):
    cancel_requested: bool
    wait_reason: str | None
    question: JsonObject | None
    budget_request: JsonObject | None
    result: JsonObject | None
    jobs: list[JsonValue]


class InteractionPageResponse(PageResponse):
    request_id: str | None = None
    turn_id: str | None
    day: str | None
    generation_id: str | None = None
    state: str | None = None
    status: str | None = None
    pending_items: list[JsonValue] = Field(default_factory=list)
    queued_request: JsonObject | None = None
    result: JsonObject | None = None
    history_unavailable: bool | None = None


class SearchResponse(ContractResponse):
    result_handle: str | None = None
    scope: str | JsonObject
    source: str
    items: list[JsonValue]
    coverage: JsonObject
    page: JsonObject
    next_continuation: str | None = None


class JobListResponse(ContractResponse):
    request_id: str
    jobs: list[JsonValue]


class JobDetailResponse(ContractResponse):
    job_id: str
    kind: str
    state: str
    summary: str
    reason: str
    pending_inputs: list[JsonValue]
    result_refs: list[str]
    details: JsonObject | None = None


class JobOutputResponse(ContractResponse):
    job_id: str
    items: list[JsonValue]
    next_cursor: dict[str, int]
    truncated: bool
    result_locators: list[JsonValue]


class ConfigResponse(ContractResponse):
    view: Literal["saved", "active"]
    generation_id: str
    activity: JsonObject
    pending_reload: bool
    sources: list[JsonValue]
    fields: JsonObject
    runtime: JsonObject | None = None
    process_shell: JsonObject | None = None


class NetworkProxyResponse(ContractResponse):
    scheme: str
    host: str
    port: int | None


class NetworkEffectiveResponse(ContractResponse):
    http_proxy: NetworkProxyResponse | None
    https_proxy: NetworkProxyResponse | None
    no_proxy: list[str]


class NetworkRouteResponse(ContractResponse):
    path: str
    mode: Literal["inherit", "direct", "override"]
    source: str
    parent_path: str | None
    effective: NetworkEffectiveResponse


class NetworkStatusResponse(ContractResponse):
    root: NetworkRouteResponse
    consumers: list[NetworkRouteResponse]


class ConfigCatalogResponse(ContractResponse):
    surfaces: list[JsonValue] = Field(default_factory=list)
    field_groups: list[JsonValue] = Field(default_factory=list)
    collections: list[JsonValue] = Field(default_factory=list)
    fields: list[JsonValue] = Field(default_factory=list)
    document_fields: list[JsonValue] = Field(default_factory=list)
    rules: JsonObject = Field(default_factory=dict)


class ActionCatalogResponse(ContractResponse):
    scenario: str | None = None
    domains: list[JsonValue] = Field(default_factory=list)
    actions: list[JsonValue] = Field(default_factory=list)


class ConfigMutationResponse(ContractResponse):
    state: Literal["saved", "active"]
    generation_id: str | None = None
    pending_reload: bool
    changed_fields: list[str]
    changed_sources: list[str]
    matching_presets: list[str] = Field(default_factory=list)
    cleanup_diagnostics: list[JsonValue] = Field(default_factory=list)


class PresetListResponse(ContractResponse):
    presets: list[JsonValue]


class PresetChangeResponse(ContractResponse):
    path: list[str]
    before: JsonValue
    after: JsonValue


class PresetResponse(ContractResponse):
    schema_version: int
    id: str
    name: str
    description: str
    included_scopes: list[str]
    definition: JsonObject | None = None
    matches_current: bool
    changes: list[PresetChangeResponse] | None = None
    validation_issues: list[JsonValue]
    created_at: str
    updated_at: str


class PresetDeleteResponse(ContractResponse):
    deleted: bool
    preset_id: str
