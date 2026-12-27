"""Current Workspace service and explicit read-only archive contributions."""

from collections.abc import Callable
from dataclasses import dataclass, replace
from functools import partial

from tinysoul.infra.concurrency import CleanupDiagnostic, JoinedOperations
from tinysoul.infra.model_services import ModelServices
from tinysoul.llm.protocol.messages import ImagePart
from tinysoul.infra.references import ReferenceResolver
from tinysoul.infra.time import CalendarDay
from tinysoul.plugins.archive.errors import ArchiveError
from tinysoul.plugins.archive.projection import ArchiveLookup
from tinysoul.kernel.action.config import ActionSettings
from tinysoul.kernel.action.models import (
    ModelImplementation,
    ModelOperation,
    ModelUseDescriptor,
    ModelUseRegistry,
)
from tinysoul.kernel.action.tasks import ActionTaskFactory
from tinysoul.kernel.loop.interaction.events import TurnEventSubscription
from tinysoul.kernel.loop.phases import LLMRunner
from tinysoul.kernel.registration import (
    GenerationBuildContext,
    PluginConfig,
    PluginGeneration,
    PluginProfileExtension,
    PluginServiceExport,
    PluginTurnResource,
    ProfileBuildContext,
    ProfileKind,
    Service,
    ServiceLifetime,
    TurnResourceStage,
)
from tinysoul.kernel.retrieval.contracts import (
    OperationKind,
    SourceKind,
)
from tinysoul.kernel.retrieval.operations import SearchSession
from tinysoul.kernel.retrieval.policy import SearchCapability
from tinysoul.kernel.retrieval.selection import CandidateSelector
from tinysoul.runtime import RunScope, Signal
from tinysoul.runtime.events import EnvironmentEvent, EventFilter
from tinysoul.runtime.sources import RuntimeWatcher

from .actions import register_workspace_actions
from .config import WorkspaceSettings, parse_workspace_settings
from .engine import (
    WORKSPACE_SEARCH_FILTERS,
    WorkspaceArchiveView,
    WorkspaceEngine,
    WorkspaceEngineBuilder,
    WorkspaceHistory,
)
from .errors import WorkspaceContractError, WorkspaceError, WorkspaceIOError, WorkspaceReconciliationError
from .events import (
    WORKSPACE_CHANGED,
    WORKSPACE_ACTION,
    WORKSPACE_OWNER,
    WORKSPACE_WATCH,
    WorkspaceRuntime,
)
from .failures import WorkspaceFailureKind
from .inspection.search import WorkspaceTextMatcher
from .projection import (
    WorkspaceTurnPreparationHandler,
    archived_workspace_segment_registration,
    workspace_refresh_signal,
    workspace_segment_registration,
)
from .runtime_bridge import RuntimeWorkspaceBridge
from .services import WorkspaceExecutionService, WorkspaceService


@dataclass(frozen=True)
class WorkspaceProfileSource:
    archive: Callable[[], WorkspaceArchiveView | None]
    lookup: Callable[[CalendarDay], WorkspaceArchiveView | None] | None = None


class WorkspaceTurnResources:
    def __init__(self, owner: WorkspaceEngine) -> None:
        self._owner = owner

    async def close_turn(self, turn_id: str) -> tuple[CleanupDiagnostic, ...]:
        joined = JoinedOperations()
        try:
            result = await joined.run(self._owner.reconcile)
            if not result.complete:
                raise WorkspaceReconciliationError(
                    "Final Workspace reconciliation is incomplete"
                )
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
        await joined.finish(self._owner.events.flush)
        joined.check_cancelled()
        return ()


@dataclass(frozen=True)
class WorkspacePlugin:
    id = "workspace"
    search_capabilities = (
        SearchCapability(
            "workspace.search",
            (
                SourceKind.QUERY,
                SourceKind.BACKLINKS,
                SourceKind.DIRECTORY,
                SourceKind.REFS,
                SourceKind.RESULT,
            ),
            tuple(OperationKind),
            filters=WORKSPACE_SEARCH_FILTERS,
            resource_scope=True,
            lexical_syntax=True,
        ),
    )
    model_uses = (
        ModelUseDescriptor(
            "workspace.search.select",
            "workspace.search",
            ModelOperation.SELECT,
            (ModelImplementation.LLM_TASK, ModelImplementation.DECISION),
        ),
        ModelUseDescriptor(
            "workspace.search.rerank",
            "workspace.search",
            ModelOperation.RERANK,
            (ModelImplementation.LLM_TASK, ModelImplementation.DECISION),
        ),
        ModelUseDescriptor(
            "workspace.compose.generate", "workspace.compose", ModelOperation.GENERATE
        ),
    )
    provides = (WorkspaceEngine, WorkspaceService, WorkspaceExecutionService)
    requires = (RuntimeWatcher, ReferenceResolver, ModelServices, ArchiveLookup)
    configuration = (
        PluginConfig(
            "workspace",
            WorkspaceSettings,
            lambda tree, root: parse_workspace_settings(tree, project_root=root),
            RuntimeWorkspaceBridge().from_config_error,
        ),
    )

    async def build_generation(
        self, context: GenerationBuildContext
    ) -> PluginGeneration:
        try:
            owner = WorkspaceEngineBuilder(
                context.settings.get(WorkspaceSettings),
                observations=context.observations,
            ).build()
        except WorkspaceError as exc:
            raise RuntimeWorkspaceBridge().startup_failure(
                message="Workspace could not be initialized.",
                payload={"error_type": type(exc).__name__},
            ) from exc
        references = context.services.get(ReferenceResolver)

        async def source(request):
            operations = JoinedOperations()
            result = await operations.run(
                lambda: owner.retrieval_corpus(request, references=references)
            )
            await operations.finish(owner.events.flush)
            operations.check_cancelled()
            return result

        selector = CandidateSelector(
            models=context.settings.get(ModelUseRegistry),
            invoke=context.llm.invoke,
            services=context.services.get(ModelServices),
        )

        def queries():
            return SearchSession(
                observations=context.observations,
                action_id="workspace.search",
                retrieval_policies=context.settings.get(
                    ActionSettings
                ).retrieval_policies,
                source=source,
                selector=selector,
                filters=WORKSPACE_SEARCH_FILTERS,
                lexical=WorkspaceTextMatcher(owner.settings.search).match,
            )

        service = WorkspaceService(owner, queries=queries())

        archives = context.services.get(ArchiveLookup)

        def historical(day: CalendarDay) -> WorkspaceArchiveView | None:
            active = owner.active_day
            if active is None or day >= active:
                return None
            try:
                archive = archives.find(day)
            except ArchiveError as exc:
                raise WorkspaceIOError("Cannot open Workspace archive") from exc
            return owner.open_archive(archive) if archive else None

        history = WorkspaceHistory(historical)

        runtime = WorkspaceRuntime(
            owner,
            context.services.get(RuntimeWatcher),
            observations=context.observations,
        )

        def extend(
            kind: ProfileKind, profile: ProfileBuildContext
        ) -> PluginProfileExtension:
            source_binding = (
                profile.bindings.get(WorkspaceProfileSource)
                if kind is ProfileKind.MEMORY_REFLECTION
                else None
            )
            archive = source_binding.archive if source_binding is not None else None
            grant = history if kind is ProfileKind.USER else None
            if source_binding is not None:
                grant = WorkspaceHistory(
                    source_binding.lookup or (lambda _day: source_binding.archive())
                )

            async def load_image(ref: str) -> ImagePart | None:
                try:
                    if grant is not None and ref.startswith("workspace_archive:"):
                        def read():
                            reader, original = grant.file(ref)
                            return reader.read_image(original)

                        operations = JoinedOperations()
                        image = await operations.run(read)
                        operations.check_cancelled()
                    else:
                        image = await service.read_image(ref)
                except WorkspaceContractError:
                    return None
                except WorkspaceError as exc:
                    raise RuntimeWorkspaceBridge().from_workspace_error(exc) from exc
                return ImagePart(image.data, image.media_type, optional=True)

            profile.context.bind_image_loader(load_image)
            search = queries()
            extension = declare_workspace(
                WorkspaceService(owner, queries=search, history=grant),
                owner=owner,
                tasks=profile.tasks,
                llm=profile.llm,
                archive_source=archive,
                history=grant,
            )
            return replace(
                extension,
                preparation=(*extension.preparation, search),
                turn_resources=(*extension.turn_resources, PluginTurnResource(search)),
            )

        return PluginGeneration(
            self.id,
            services=(
                Service(WorkspaceEngine, owner),
                Service(WorkspaceService, service),
                Service(WorkspaceExecutionService, WorkspaceExecutionService(owner)),
            ),
            profile_extension_factory=extend,
            sources=(runtime,),
            close=lambda: _unbind_runtime(runtime),
            sdk_exports=(
                PluginServiceExport(
                    WorkspaceService,
                    lambda scope: WorkspaceService(owner, scope, queries=queries(), history=history),
                    ServiceLifetime.DAY,
                ),
            ),
        )


async def _unbind_runtime(runtime: WorkspaceRuntime) -> None:
    runtime.unbind()


def _refresh(event: EnvironmentEvent, scope: RunScope) -> tuple[Signal, ...]:
    return (
        workspace_refresh_signal(
            call_id=event.event_id, scope=scope, source=event.source
        ),
    )


def _unavailable(event: EnvironmentEvent, scope: RunScope) -> tuple[Signal, ...]:
    raise RuntimeWorkspaceBridge().from_failure(
        WorkspaceFailureKind.IO_FAILED,
        message="Workspace discovery could not complete.",
        payload=event.payload,
    )


def declare_workspace(
    workspace: WorkspaceService,
    *,
    tasks: ActionTaskFactory,
    llm: LLMRunner,
    owner: WorkspaceEngine,
    archive_source: Callable[[], WorkspaceArchiveView | None] | None = None,
    history: WorkspaceHistory | None = None,
) -> PluginProfileExtension:
    return PluginProfileExtension(
        "workspace",
        services=(Service(WorkspaceService, workspace),),
        segments=(
            workspace_segment_registration(owner),
            *(
                (
                    archived_workspace_segment_registration(
                        archive_source, owner.settings.max_context_tokens, history=history
                    ),
                )
                if archive_source is not None or history is not None
                else ()
            ),
        ),
        actions=partial(
            register_workspace_actions,
            workspace=workspace,
            tasks=tasks,
            llm=llm,
            runtime_bridge=RuntimeWorkspaceBridge(),
        ),
        preparation=(WorkspaceTurnPreparationHandler(owner, RuntimeWorkspaceBridge()),),
        turn_resources=(
            PluginTurnResource(
                WorkspaceTurnResources(owner), TurnResourceStage.SYNCHRONIZE
            ),
        ),
        events=tuple(
            TurnEventSubscription(
                EventFilter(topic=WORKSPACE_CHANGED, source=name),
                _refresh,
                coalesce=True,
                requires_decision=False,
                record_trace_note=name != WORKSPACE_ACTION,
            )
            for name in (WORKSPACE_OWNER, WORKSPACE_WATCH, WORKSPACE_ACTION)
        )
        + (
            TurnEventSubscription(
                EventFilter(topic="workspace.unavailable", source=WORKSPACE_WATCH),
                _unavailable,
            ),
        ),
    )
