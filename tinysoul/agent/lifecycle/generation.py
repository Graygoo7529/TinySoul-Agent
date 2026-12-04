"""Application-owned Runtime Generation aggregate."""

from __future__ import annotations

from dataclasses import dataclass, field

from tinysoul.agent.user import UserTurnEntry
from tinysoul.infra import InfraSettings
from tinysoul.infra.concurrency import (
    AsyncResourceScope,
    CleanupDiagnostic,
)
from tinysoul.infra.config import ConfigEnvironment
from tinysoul.infra.network import ResolvedNetwork
from tinysoul.kernel.action import LoadedActionCatalog
from tinysoul.kernel.action.config import ActionSettings
from tinysoul.kernel.action.models import ModelUseRegistry
from tinysoul.kernel.context import ContextSettings
from tinysoul.kernel.jobs.models import JobControl
from tinysoul.kernel.loop.assembly import TurnProfile
from tinysoul.kernel.loop.config import LoopSettings
from tinysoul.kernel.registration import (
    PluginGeneration,
    ServiceExport,
    ServiceRegistration,
    ServiceRegistry,
)
from tinysoul.llm.config.types import LLMConfig, ProviderCredentialStatus
from tinysoul.llm.execution.effort import ReasoningEffortControl
from tinysoul.plugins.reflection import ReflectionEngine, ReflectionSettings
from tinysoul.plugins.workspace import WorkspaceEngine

from ..config import AgentSettings
from .day import AgentDayCoordinator
from .sources import GenerationSources


@dataclass(frozen=True)
class AgentConfigPlan:
    """One validated cross-module settings snapshot for Generation assembly."""

    environment: ConfigEnvironment
    infra: InfraSettings
    network: ResolvedNetwork
    agent: AgentSettings
    action: ActionSettings
    model_uses: ModelUseRegistry
    action_catalog: LoadedActionCatalog
    context: ContextSettings
    llm: LLMConfig
    loop: LoopSettings
    reflection: ReflectionSettings
    plugin_settings: tuple[ServiceRegistration, ...]


@dataclass(frozen=True)
class AgentGeneration:
    """Business objects that are replaced together at an idle boundary."""

    config: ConfigEnvironment
    plan: AgentConfigPlan
    llm_provider_credentials: tuple[ProviderCredentialStatus, ...]
    user_turn: UserTurnEntry
    reflection: ReflectionEngine
    day: AgentDayCoordinator
    workspace: WorkspaceEngine
    jobs: JobControl
    agent_settings: AgentSettings
    reflection_settings: ReflectionSettings
    effort_control: ReasoningEffortControl | None = None
    resources: AsyncResourceScope = field(default_factory=AsyncResourceScope)
    reflection_profiles: tuple[TurnProfile, ...] = ()
    plugin_generations: tuple[PluginGeneration, ...] = ()
    sources: GenerationSources = field(default_factory=GenerationSources)

    @property
    def profiles(self) -> tuple[TurnProfile, ...]:
        return (self.user_turn.profile, *self.reflection_profiles)

    @property
    def plugin_services(self) -> ServiceRegistry:
        return ServiceRegistry(
            tuple(
                service
                for plugin in self.plugin_generations
                for service in plugin.services
            )
        )

    @property
    def sdk_exports(self) -> tuple[ServiceExport, ...]:
        return tuple(
            export
            for plugin in self.plugin_generations
            for export in plugin.sdk_exports
        )

    async def close(self) -> tuple[CleanupDiagnostic, ...]:
        """Release explicitly registered generation-owned resources once retired."""

        diagnostics = await self.sources.close()
        return (*diagnostics, *await self.resources.close())
