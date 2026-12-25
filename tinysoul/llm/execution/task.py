"""LLM task execution."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
from itertools import count

from tinysoul.infra.concurrency import CleanupDiagnostic
from tinysoul.infra.json import JsonObject, to_json_object
from tinysoul.llm.protocol.routing import ChainErrorDisposition, ModelChain, TaskSpec
from tinysoul.llm.runtime_bridge import RuntimeLLMBridge
from tinysoul.prompts import llm as prompt_text
from tinysoul.runtime import (
    NullObservationEmitter,
    ObservationEmitter,
    ObservationEvent,
    ObservationLevel,
    RuntimeException,
    RuntimeTransferInterrupt,
    emit_observation,
    observation_enabled,
)

from ..adapter import (
    ProviderError,
    ProviderErrorKind,
    ProviderFailureScope,
    ProviderRegistry,
    ProviderRequest,
)
from ..adapter.base import ProviderAdapter
from ..errors import (
    LLMContractError,
    LLMError,
    LLMInvariantError,
    LLMInvocationFailure,
    TaskCancelled,
)
from ..failures import LLMFailureKind
from ..protocol.messages import (
    AssistantMessage,
    ImagePart,
    ImageUrlPart,
    TextPart,
    UserMessage,
)
from ..protocol.models import ModelCapability, ModelProviderBinding, ModelSpec
from ..protocol.requests import (
    CallSettings,
    ModelContextOverflowPolicy,
    TaskCall,
    TaskProfile,
)
from ..protocol.responses import (
    AnswerFormat,
    RawResponse,
    ResponseInterpreter,
    ResponseInterpretError,
    ResponseStopReason,
    TaskFailure,
    TaskFailureReason,
    TaskFailureScope,
    TaskResult,
    TaskResultStatus,
)
from ..protocol.tools import ToolScope, ToolSelection, ToolUse
from .context_window import (
    ModelContextPolicy,
    ModelContextPressureError,
    RequestTokenEstimator,
)
from .effort import ReasoningEffortControl, TaskModel
from .model_chain import (
    Clock,
    LLMRouteState,
    ModelChainExhaustedError,
    ModelChainPlanner,
    ModelChainRunner,
    Sleeper,
    TaskSpecTable,
)
from .observation_payloads import task_request_observation, task_response_observation
from .registry import ModelRegistry


class LLMTaskError(LLMContractError):
    """Raised when an LLM task cannot complete."""


class ModelCapabilityError(LLMTaskError):
    """Raised when a model cannot satisfy a request."""

    def __init__(
        self,
        *,
        model_id: str,
        missing: tuple[ModelCapability, ...],
    ) -> None:
        names = ", ".join(capability.value for capability in missing)
        super().__init__(f"Model '{model_id}' lacks required capabilities: {names}")
        self.model_id = model_id
        self.missing = missing


class _ProviderChainExhaustedError(LLMError):
    """Aggregate provider-scoped failures for one model attempt."""

    def __init__(
        self,
        *,
        last_error: ProviderError,
        had_transient_failure: bool,
    ) -> None:
        super().__init__("Provider chain exhausted")
        self.last_error = last_error
        self.had_transient_failure = had_transient_failure


@dataclass(frozen=True)
class CurrentModelCapabilities:
    """Current preferred model capability view for a task."""

    profile: str
    model_id: str
    provider_id: str
    provider_model: str
    context_window_tokens: int
    capabilities: frozenset[ModelCapability]

    def supports(self, capability: ModelCapability) -> bool:
        return capability in self.capabilities


class CapabilityPolicy:
    """Resolve and validate hard model capabilities for a task call."""

    def required_capabilities(
        self,
        call: TaskCall,
        *,
        settings: CallSettings,
    ) -> frozenset[ModelCapability]:
        required = {ModelCapability.TEXT_INPUT} | set(settings.required_capabilities)
        if settings.tool_use is not ToolUse.DISABLED:
            required.add(ModelCapability.TOOL_CALLING)
        for message in call.messages.messages:
            for part in message.parts:
                if isinstance(part, ImagePart):
                    required.add(ModelCapability.IMAGE_INPUT)
                if isinstance(part, ImageUrlPart):
                    required.add(ModelCapability.IMAGE_REMOTE_URL)
        return frozenset(required)

    def missing_capabilities(
        self,
        model: ModelSpec,
        required: frozenset[ModelCapability],
    ) -> tuple[ModelCapability, ...]:
        return tuple(
            capability for capability in required if not model.supports(capability)
        )

    def ensure_supported(
        self,
        model: ModelSpec,
        required: frozenset[ModelCapability],
    ) -> None:
        missing = self.missing_capabilities(model, required)
        if missing:
            raise ModelCapabilityError(model_id=model.id, missing=missing)


class TaskCallValidator:
    """Validate semantic consistency of a task call."""

    def validate(self, call: TaskCall, *, settings: CallSettings) -> None:
        tool_use = settings.tool_use
        if tool_use is None:
            raise LLMTaskError("Task has no tool use policy")
        if tool_use is ToolUse.DISABLED:
            if not call.tool_scope.is_empty():
                raise LLMTaskError("Tool scope must be empty when tool use is disabled")
            return
        if not call.tool_scope.visible_tools():
            raise LLMTaskError("Tool use requires at least one visible tool")
        if (
            call.tool_scope.selection.forced_name is not None
            and tool_use is not ToolUse.REQUIRED
        ):
            raise LLMTaskError("Forced tool selection requires required tool use")


class LLMTaskRunner:
    """Execute LLM task calls over registered model chains."""

    def __init__(
        self,
        *,
        models: ModelRegistry,
        providers: ProviderRegistry,
        tasks: TaskSpecTable,
        interpreter: ResponseInterpreter | None = None,
        route_state: LLMRouteState | None = None,
        chain_planner: ModelChainPlanner | None = None,
        sleeper: Sleeper | None = None,
        clock: Clock | None = None,
        chain_runner: ModelChainRunner | None = None,
        capability_policy: CapabilityPolicy | None = None,
        call_validator: TaskCallValidator | None = None,
        runtime_bridge: RuntimeLLMBridge | None = None,
        observations: ObservationEmitter | None = None,
        context_trigger_ratio: float = 0.80,
        context_max_window_tokens: int | None = None,
        token_estimator: RequestTokenEstimator | None = None,
    ) -> None:
        if chain_runner is not None and route_state is not None:
            raise LLMTaskError("route_state cannot be combined with chain_runner")
        self._models = models
        self._providers = providers
        self._tasks = tasks
        self.effort_control = ReasoningEffortControl(tasks, models)
        self._interpreter = interpreter or ResponseInterpreter()
        self._capability_policy = capability_policy or CapabilityPolicy()
        self._call_validator = call_validator or TaskCallValidator()
        self._sleeper = sleeper or Sleeper()
        self._runtime_bridge = runtime_bridge or RuntimeLLMBridge()
        self._observations = observations or NullObservationEmitter()
        self._context_policy = ModelContextPolicy(
            trigger_ratio=context_trigger_ratio,
            max_window_tokens=context_max_window_tokens,
            estimator=token_estimator,
        )
        self._chain_runner = chain_runner or ModelChainRunner(
            state=route_state,
            planner=chain_planner,
            sleeper=self._sleeper,
            clock=clock,
        )
        self._route_state = self._chain_runner.state

    async def run(self, call: TaskCall) -> TaskResult:
        """Runtime-facing bridge over the same composable invocation."""
        try:
            return await self.invoke(call)
        except LLMInvocationFailure as exc:
            raise self._runtime_bridge.from_exception(
                exc.kind, exc, payload=exc.payload
            ) from exc

    async def invoke(self, call: TaskCall) -> TaskResult:
        """Invoke the unique model pipeline without requesting Runtime transfer."""
        self._emit(
            call,
            "llm.task.started",
            ObservationLevel.VERBOSE,
            "LLM task started.",
            {"profile": call.profile},
        )
        try:
            result = await self._run_cancellable_task(call)
        except Exception as exc:
            self._emit(
                call,
                "llm.task.failed",
                ObservationLevel.VERBOSE,
                "LLM task failed.",
                {
                    "profile": call.profile,
                    "error_type": type(exc).__name__,
                },
            )
            raise
        completion_payload: JsonObject = {
            "profile": call.profile,
            "status": result.status.value,
        }
        if result.failure is not None:
            completion_payload.update(
                {
                    "reason": result.failure.reason.value,
                    "scope": result.failure.scope.value,
                    "constraint": result.failure.constraint,
                    "feedback": result.failure.model_feedback,
                }
            )
        self._emit(
            call,
            "llm.task.completed",
            ObservationLevel.VERBOSE,
            "LLM task completed.",
            completion_payload,
        )
        return result

    async def _run_cancellable_task(self, call: TaskCall) -> TaskResult:
        """One cancellation boundary covers provider I/O and every backoff."""
        _check_cancellation(call)
        live = self.effort_control.for_profile(call.profile)
        task = asyncio.create_task(self._run_task(call, live))
        try:
            while not task.done():
                if call.cancellation is None:
                    await asyncio.shield(task)
                else:
                    await asyncio.wait((task,), timeout=0.05)
                    _check_cancellation(call)
            _check_cancellation(call)
            return task.result()
        except BaseException:
            if not task.done():
                task.cancel()
            settled = asyncio.gather(task, return_exceptions=True)
            while not settled.done():
                try:
                    await asyncio.shield(settled)
                except asyncio.CancelledError:
                    # Caller cancellation must not interrupt provider cleanup
                    # or replace the original control exception.
                    continue
            raise

    async def _run_task(self, call: TaskCall, live: dict[str, str]) -> TaskResult:
        try:
            _check_cancellation(call)
            task = self._tasks.get(call.profile)
            models = self.effort_control.task_models(task, live)
            attempts = count(1)
            first = await self._run_step(call, task, models, attempts)
            forced = call.tool_scope.selection.forced_name
            if (
                not forced
                or first.status is TaskResultStatus.FAILURE
                or any(c.name == forced for c in first.tool_calls)
            ):
                return first
            assert first.raw_response is not None
            spec = next(t for t in call.tool_scope.visible_tools() if t.name == forced)
            messages = call.messages.append(
                AssistantMessage(
                    parts=(TextPart(first.raw_response.answer_text),)
                    if first.raw_response.answer_text
                    else (),
                    tool_calls=first.tool_calls,
                    reasoning=first.raw_response.reasoning,
                )
            ).append(UserMessage.from_text(prompt_text.supplement_forced_tool(forced)))
            second = await self._run_step(
                replace(
                    call,
                    messages=messages,
                    tool_scope=ToolScope((spec,), ToolSelection(forced_name=forced)),
                    settings=replace(call.settings, answer_format=AnswerFormat.NONE),
                ),
                task,
                models,
                attempts,
            )
            if second.failure is not None:
                if second.failure.reason is TaskFailureReason.INVALID_OUTPUT_PROTOCOL:
                    second = replace(
                        second,
                        failure=replace(
                            second.failure,
                            model_feedback=prompt_text.supplement_failure(
                                forced,
                                tuple(dict.fromkeys(c.name for c in first.tool_calls)),
                                second.failure.model_feedback or "",
                            ),
                        ),
                    )
                return second
            # IDs are local to a provider response. Preserve both intentions.
            calls = []
            seen: set[str] = set()
            reserved = {c.id for c in (*first.tool_calls, *second.tool_calls)}
            suffix = count(1)
            for c in (*first.tool_calls, *second.tool_calls):
                if c.id in seen:
                    identity = f"supplement_{next(suffix)}"
                    while identity in reserved or identity in seen:
                        identity = f"supplement_{next(suffix)}"
                    c = replace(c, id=identity)
                seen.add(c.id)
                calls.append(c)
            return replace(second, answer=first.answer, tool_calls=tuple(calls))
        except ModelContextPressureError as exc:
            if (
                call.context_overflow_policy
                is ModelContextOverflowPolicy.RETURN_FAILURE
            ):
                return TaskResult(
                    status=TaskResultStatus.FAILURE,
                    raw_response=None,
                    answer=None,
                    failure=TaskFailure(
                        reason=TaskFailureReason.INPUT_CAPACITY,
                        model_feedback=prompt_text.INPUT_CAPACITY_EXCEEDED,
                        constraint={"capacity_exceeded": True},
                    ),
                )
            kind = LLMFailureKind.MODEL_CONTEXT_LIMIT_REACHED
            if (
                call.context_overflow_policy
                is ModelContextOverflowPolicy.REQUEST_RECOVERY
            ):
                kind = LLMFailureKind.MODEL_CONTEXT_PRESSURE
            raise LLMInvocationFailure(
                kind,
                payload=to_json_object(
                    {"profile": call.profile, **exc.usage.to_payload()}
                ),
            ) from exc
        except ModelChainExhaustedError as exc:
            raise LLMInvocationFailure(
                LLMFailureKind.MODEL_CHAIN_EXHAUSTED,
                payload=self._model_chain_exhausted_payload(call, exc),
            ) from exc
        except TaskCancelled:
            raise
        except LLMContractError as exc:
            raise LLMInvocationFailure(
                LLMFailureKind.CONTRACT_VIOLATION,
                payload={"profile": call.profile},
            ) from exc
        except LLMError as exc:
            raise LLMInvocationFailure(
                LLMFailureKind.INTERNAL_FAILURE,
                payload={"profile": call.profile},
            ) from exc
        except (RuntimeException, RuntimeTransferInterrupt):
            raise
        except Exception as exc:
            raise LLMInvocationFailure(
                LLMFailureKind.INTERNAL_FAILURE,
                payload={"profile": call.profile},
            ) from exc

    async def _run_step(
        self, call: TaskCall, task: TaskSpec, models: dict[str, TaskModel], attempts: count[int]
    ) -> TaskResult:
        # The supplement has a different message/tool scope and starts a fresh step.
        rejected_by_model: dict[str, set[str]] = {}
        chain = self._routable_chain(task)
        images = [
            p
            for m in call.messages.messages
            for p in m.parts
            if isinstance(p, ImagePart)
        ]
        if (
            call.consumer
            and any(not image.optional for image in images)
            and not any(
                models[mid].model.supports(ModelCapability.IMAGE_INPUT)
                for mid in chain.model_ids
            )
        ):
            return TaskResult(
                status=TaskResultStatus.FAILURE,
                raw_response=None,
                answer=None,
                failure=TaskFailure(
                    reason=TaskFailureReason.INPUT_CAPABILITY,
                    model_feedback=prompt_text.IMAGE_REQUIRED,
                ),
            )
        deferred: frozenset[str] = frozenset()
        text_call = call
        if (
            images
            and all(p.optional for p in images)
            and (
                ModelCapability.IMAGE_INPUT
                not in self._resolve_settings(call, task).required_capabilities
            )
        ):
            deferred = frozenset(
                mid
                for mid in chain.model_ids
                if not models[mid].model.supports(ModelCapability.IMAGE_INPUT)
            )
            if deferred:
                messages = tuple(
                    replace(
                        message,
                        parts=tuple(
                            TextPart(prompt_text.IMAGE_NOT_VISIBLE)
                            if isinstance(part, ImagePart)
                            else part
                            for part in message.parts
                        ),
                    )
                    if any(isinstance(part, ImagePart) for part in message.parts)
                    else message
                    for message in call.messages.messages
                )
                text_call = replace(
                    call, messages=replace(call.messages, messages=messages)
                )

        async def run_model(model_id: str) -> TaskResult:
            first_attempt = model_id not in rejected_by_model
            return await self._run_model(
                text_call if model_id in deferred else call,
                task,
                models[model_id],
                attempts,
                rejected_providers=rejected_by_model.setdefault(model_id, set()),
                use_provider_preference=first_attempt,
            )

        return await self._chain_runner.run(
            chain,
            run_model,
            classify_error=self._classify_chain_error,
            deferred=deferred,
        )

    async def close(self) -> tuple[CleanupDiagnostic, ...]:
        return await self._providers.close()

    def reset_route(self, profile: TaskProfile | str | None = None) -> None:
        self._chain_runner.reset(profile)

    def current_model_capabilities(
        self,
        profile: TaskProfile | str,
    ) -> CurrentModelCapabilities:
        task = self._tasks.get(profile)
        chain = self._routable_chain(task)
        model_id = self._chain_runner.current_model_id(chain)
        model = self._models.get(model_id)
        bindings = self._available_bindings(model)
        provider_ids = tuple(binding.provider_id for binding in bindings)
        provider_id = self._route_state.provider_order(
            task.profile,
            model.id,
            provider_ids,
            now=self._chain_runner.now(),
            prefer_seconds=task.chain.retry_policy.prefer_successful_provider_seconds,
        )[0]
        binding = next(item for item in bindings if item.provider_id == provider_id)
        return CurrentModelCapabilities(
            profile=task.profile,
            model_id=model.id,
            provider_id=binding.provider_id,
            provider_model=binding.provider_model,
            context_window_tokens=model.context_window_tokens,
            capabilities=model.capabilities,
        )

    async def _try_model(
        self,
        call: TaskCall,
        task: TaskSpec,
        selected: TaskModel,
        attempts: count[int],
        *,
        rejected_providers: set[str],
        use_provider_preference: bool,
    ) -> TaskResult:
        _check_cancellation(call)
        model = selected.model
        settings = self._resolve_settings(call, task)
        answer_format = settings.answer_format
        if answer_format is None:
            raise LLMTaskError(f"Task '{task.profile}' has no answer format")
        tool_use = settings.tool_use
        if tool_use is None:
            raise LLMTaskError(f"Task '{task.profile}' has no tool use policy")
        self._call_validator.validate(call, settings=settings)
        self._capability_policy.ensure_supported(
            model,
            self._capability_policy.required_capabilities(call, settings=settings),
        )
        temperature = _effective_temperature(model, settings)
        top_p = _effective_top_p(model, settings)
        max_output_tokens = _effective_max_output_tokens(model, settings)
        reserved_output_tokens = max_output_tokens or 0
        context_usage = self._context_policy.usage(
            model=model,
            messages=call.messages,
            tool_scope=call.tool_scope,
            reserved_output_tokens=reserved_output_tokens,
        )
        if context_usage.over_trigger:
            raise ModelContextPressureError(context_usage)
        active_bindings = self._available_bindings(model)
        provider_ids = tuple(binding.provider_id for binding in active_bindings)
        provider_order = provider_ids
        if use_provider_preference:
            provider_order = self._route_state.provider_order(
                task.profile,
                model.id,
                provider_ids,
                now=self._chain_runner.now(),
                prefer_seconds=task.chain.retry_policy.prefer_successful_provider_seconds,
            )
        bindings = {binding.provider_id: binding for binding in active_bindings}
        last_error: ProviderError | None = None
        context_limit_count = 0
        had_transient_failure = False

        eligible = (p for p in provider_order if p not in rejected_providers)
        for provider_index, provider_id in enumerate(eligible):
            if provider_index > 0:
                await self._sleeper.sleep(
                    task.chain.retry_policy.provider_switch_wait_seconds
                )
                _check_cancellation(call)
            binding = bindings[provider_id]
            provider = self._providers.get(provider_id, model.adapter)
            try:
                result = await self._try_provider(
                    call,
                    task,
                    selected,
                    binding,
                    provider,
                    attempts,
                    answer_format=answer_format,
                    tool_use=tool_use,
                    temperature=temperature,
                    top_p=top_p,
                    max_output_tokens=max_output_tokens,
                )
            except ProviderError as exc:
                last_error = exc
                if exc.scope is ProviderFailureScope.MODEL:
                    raise
                if exc.kind in (
                    ProviderErrorKind.AUTH, ProviderErrorKind.CONFIG, ProviderErrorKind.CAPABILITY,
                ):
                    rejected_providers.add(provider_id)
                if exc.kind is ProviderErrorKind.TRANSIENT:
                    had_transient_failure = True
                if exc.kind is ProviderErrorKind.CONTEXT_LIMIT:
                    context_limit_count += 1
                continue
            self._route_state.mark_provider_success(
                task.profile,
                model.id,
                binding.provider_id,
                provider_ids,
                now=self._chain_runner.now(),
            )
            return result

        if last_error is None:
            raise LLMInvariantError("Provider chain failed without a provider error")
        # Previously rejected bindings are not evidence of context pressure.
        if context_limit_count == len(provider_ids):
            raise ModelContextPressureError(
                self._context_policy.usage(
                    model=model,
                    messages=call.messages,
                    tool_scope=call.tool_scope,
                    reserved_output_tokens=reserved_output_tokens,
                    provider_reported_limit=True,
                )
            ) from last_error
        raise _ProviderChainExhaustedError(
            last_error=last_error,
            had_transient_failure=had_transient_failure,
        ) from last_error

    async def _try_provider(
        self,
        call: TaskCall,
        task: TaskSpec,
        selected: TaskModel,
        binding: ModelProviderBinding,
        provider: ProviderAdapter,
        attempts: count[int],
        *,
        answer_format: AnswerFormat,
        tool_use: ToolUse,
        temperature: float | None,
        top_p: float | None,
        max_output_tokens: int | None,
    ) -> TaskResult:
        model = selected.model
        for provider_attempt in range(
            1, task.chain.retry_policy.max_retries_per_provider + 2
        ):
            _check_cancellation(call)
            if provider_attempt > 1:
                await self._sleeper.sleep(task.chain.retry_policy.retry_wait_seconds)
                _check_cancellation(call)
            attempt = next(attempts)
            if provider_attempt > 1:
                self._emit(
                    call,
                    "llm.provider.retry",
                    ObservationLevel.VERBOSE,
                    "Retrying transient provider failure.",
                    {
                        "profile": task.profile,
                        "model_id": model.id,
                        "provider_id": binding.provider_id,
                        "provider_model": binding.provider_model,
                        "adapter": model.adapter.value,
                        "attempt": attempt,
                        "provider_attempt": provider_attempt,
                    },
                )
            if observation_enabled(self._observations, ObservationLevel.MODEL):
                request_payload = task_request_observation(
                    call.messages,
                    call.tool_scope,
                )
                request_payload.update(
                    {
                        "profile": task.profile,
                        "model_id": model.id,
                        "provider_id": binding.provider_id,
                        "provider_model": binding.provider_model,
                        "adapter": model.adapter.value,
                        "attempt": attempt,
                        "max_output_tokens": max_output_tokens,
                    }
                )
                self._emit(
                    call,
                    "llm.model.request",
                    ObservationLevel.MODEL,
                    "Provider-neutral model request.",
                    request_payload,
                )
            self._emit(
                call,
                "llm.provider.started",
                ObservationLevel.VERBOSE,
                "Starting provider attempt.",
                {
                    **({
                        "reasoning_effort": model.reasoning_effort,
                        "reasoning_effort_source": selected.source.value,
                    } if model.reasoning_effort is not None else {}),
                    "profile": task.profile,
                    "model_id": model.id,
                    "provider_id": binding.provider_id,
                    "provider_model": binding.provider_model,
                    "adapter": model.adapter.value,
                    "attempt": attempt,
                },
            )
            try:
                _check_cancellation(call)
                response = await provider.invoke(
                    ProviderRequest(
                        model=model,
                        binding=binding,
                        messages=call.messages,
                        answer_format=answer_format,
                        tool_use=tool_use,
                        tool_scope=call.tool_scope,
                        prompt_cache=call.prompt_cache,
                        temperature=temperature,
                        top_p=top_p,
                        max_output_tokens=max_output_tokens,
                        timeout_seconds=_remaining_seconds(call),
                    ),
                )
            except ProviderError as exc:
                self._emit(
                    call,
                    "llm.provider.failed",
                    ObservationLevel.VERBOSE,
                    "Provider attempt failed.",
                    {
                        "profile": task.profile,
                        "model_id": model.id,
                        "provider_id": binding.provider_id,
                        "provider_model": binding.provider_model,
                        "adapter": model.adapter.value,
                        "attempt": attempt,
                        **(
                            {"http_status": exc.http_status}
                            if exc.http_status is not None
                            else {}
                        ),
                        "provider_error_kind": exc.kind.value,
                        "provider_failure_scope": exc.scope.value,
                    },
                )
                if (
                    exc.kind is not ProviderErrorKind.TRANSIENT
                    or exc.scope is not ProviderFailureScope.PROVIDER
                ):
                    raise
                last_error = exc
                continue
            images_sent = any(
                isinstance(p, ImagePart)
                for m in call.messages.messages
                for p in m.parts
            )
            if call.receipt is not None:
                call.receipt.received = True
                call.receipt.images_sent |= images_sent
            self._emit(
                call,
                "llm.provider.completed",
                ObservationLevel.VERBOSE,
                "Provider attempt completed.",
                {
                    "images_sent": images_sent,
                    "profile": task.profile,
                    "model_id": model.id,
                    "provider_id": binding.provider_id,
                    "provider_model": binding.provider_model,
                    "adapter": model.adapter.value,
                    "attempt": attempt,
                },
            )
            if observation_enabled(self._observations, ObservationLevel.MODEL):
                response_payload = task_response_observation(response, call.tool_scope)
                response_payload.update(
                    {
                        "profile": task.profile,
                        "model_id": model.id,
                        "provider_id": binding.provider_id,
                        "provider_model": binding.provider_model,
                        "adapter": model.adapter.value,
                        "attempt": attempt,
                    }
                )
                self._emit(
                    call,
                    "llm.model.response",
                    ObservationLevel.MODEL,
                    "Provider-neutral model response.",
                    response_payload,
                )
            completion_failure = _completion_failure(
                response,
                max_output_tokens=max_output_tokens,
            )
            if completion_failure is not None:
                return TaskResult.failure_result(
                    raw_response=response,
                    failure=completion_failure,
                )
            try:
                scope = call.tool_scope
                if scope.selection.forced_name and len(scope.visible_tools()) > 1:
                    # Only the final logical result must contain the named tool.
                    scope = ToolScope(scope.visible_tools())
                return self._interpreter.interpret(
                    response,
                    answer_format,
                    tool_use,
                    tool_scope=scope,
                )
            except ResponseInterpretError as exc:
                return TaskResult.failure_result(
                    raw_response=response,
                    failure=TaskFailure(
                        model_feedback=str(exc),
                        reason=TaskFailureReason.INVALID_OUTPUT_PROTOCOL,
                        scope=TaskFailureScope.OUTPUT_PROTOCOL,
                        frame_data={
                            "task_profile": task.profile,
                            "model_id": model.id,
                            "provider_id": binding.provider_id,
                        },
                    ),
                )

        if last_error is None:
            raise LLMInvariantError("Provider retry failed without a provider error")
        raise last_error

    async def _run_model(
        self,
        call: TaskCall,
        task: TaskSpec,
        selected: TaskModel,
        attempts: count[int],
        *,
        rejected_providers: set[str],
        use_provider_preference: bool,
    ) -> TaskResult:
        model = selected.model
        payload: JsonObject = {
            "profile": task.profile,
            "model_id": model.id,
        }
        self._emit(
            call,
            "llm.model.started",
            ObservationLevel.VERBOSE,
            "Starting model attempt.",
            payload,
        )
        try:
            result = await self._try_model(
                call,
                task,
                selected,
                attempts,
                rejected_providers=rejected_providers,
                use_provider_preference=use_provider_preference,
            )
        except Exception as exc:
            failure_payload = {**payload, "error_type": type(exc).__name__}
            provider_error = _provider_error_from(exc)
            if provider_error is not None:
                failure_payload["provider_error_kind"] = provider_error.kind.value
                failure_payload["provider_failure_scope"] = provider_error.scope.value
            self._emit(
                call,
                "llm.model.failed",
                ObservationLevel.VERBOSE,
                "Model attempt failed.",
                failure_payload,
            )
            raise
        self._emit(
            call,
            "llm.model.completed",
            ObservationLevel.VERBOSE,
            "Model attempt completed.",
            {**payload, "status": result.status.value},
        )
        return result

    def _emit(
        self,
        call: TaskCall,
        name: str,
        level: ObservationLevel,
        message: str,
        payload: JsonObject,
    ) -> None:
        if not observation_enabled(self._observations, level):
            return
        emit_observation(
            self._observations,
            ObservationEvent(
                name=name,
                level=level,
                source="llm.task",
                scope=call.scope,
                message=message,
                payload={
                    "task_id": call.task_id,
                    "consumer": call.consumer,
                    "implementation": "llm_task",
                    "target": str(call.profile),
                    **payload,
                },
            ),
        )

    def _classify_chain_error(self, error: Exception) -> ChainErrorDisposition:
        if isinstance(error, TaskCancelled):
            return ChainErrorDisposition.ABORT
        if isinstance(error, (RuntimeException, RuntimeTransferInterrupt)):
            return ChainErrorDisposition.ABORT
        if isinstance(error, ModelContextPressureError):
            return ChainErrorDisposition.ABORT
        if isinstance(error, ModelCapabilityError):
            return ChainErrorDisposition.SWITCH
        if isinstance(error, _ProviderChainExhaustedError):
            if error.had_transient_failure:
                return ChainErrorDisposition.RETRY_NEXT_CYCLE
            return ChainErrorDisposition.SWITCH
        if isinstance(error, ProviderError):
            if (
                error.scope is ProviderFailureScope.PROVIDER
                and error.kind is ProviderErrorKind.TRANSIENT
            ):
                return ChainErrorDisposition.RETRY_NEXT_CYCLE
            return ChainErrorDisposition.SWITCH
        return ChainErrorDisposition.ABORT

    def _model_chain_exhausted_payload(
        self,
        call: TaskCall,
        error: ModelChainExhaustedError,
    ) -> JsonObject:
        payload: JsonObject = {"profile": call.profile}
        last_error = error.last_error
        if last_error is None:
            return payload
        provider_error = _provider_error_from(last_error)
        payload["last_error_type"] = (
            type(provider_error).__name__
            if provider_error is not None
            else type(last_error).__name__
        )
        if provider_error is not None:
            payload["provider_error_kind"] = provider_error.kind.value
            if provider_error.http_status is not None:
                payload["http_status"] = provider_error.http_status
            payload["provider_failure_scope"] = provider_error.scope.value
        if isinstance(last_error, _ProviderChainExhaustedError):
            payload["provider_chain_had_transient_failure"] = (
                last_error.had_transient_failure
            )
        if isinstance(last_error, ModelCapabilityError):
            payload["model_id"] = last_error.model_id
            payload["missing_capabilities"] = [
                capability.value for capability in last_error.missing
            ]
        return payload

    def _resolve_settings(
        self,
        call: TaskCall,
        task: TaskSpec,
    ) -> CallSettings:
        return task.settings.override_with(call.settings)

    def _available_bindings(
        self,
        model: ModelSpec,
    ) -> tuple[ModelProviderBinding, ...]:
        bindings = tuple(
            binding
            for binding in model.providers
            if self._providers.has(binding.provider_id, model.adapter)
        )
        if not bindings:
            raise LLMInvariantError(
                f"Model '{model.id}' has no enabled provider for adapter "
                f"'{model.adapter.value}'"
            )
        return bindings

    def _routable_chain(self, task: TaskSpec) -> ModelChain:
        model_ids = tuple(
            model_id
            for model_id in task.chain.model_ids
            if self._model_is_routable(model_id)
        )
        if not model_ids:
            raise ModelChainExhaustedError(
                f"Task '{task.profile}' has no model with a registered runtime route",
                last_error=ProviderError("No executable provider route", kind=ProviderErrorKind.CONFIG)
            )
        return ModelChain(
            profile=task.chain.profile,
            model_ids=model_ids,
            retry_policy=task.chain.retry_policy,
        )

    def _model_is_routable(self, model_id: str) -> bool:
        model = self._models.get(model_id)
        return any(
            self._providers.has(binding.provider_id, model.adapter)
            for binding in model.providers
        )


def _provider_error_from(error: Exception) -> ProviderError | None:
    if isinstance(error, ProviderError):
        return error
    if isinstance(error, _ProviderChainExhaustedError):
        return error.last_error
    return None


def _completion_failure(
    response: RawResponse,
    *,
    max_output_tokens: int | None,
) -> TaskFailure | None:
    if response.stop_reason is ResponseStopReason.OUTPUT_LIMIT:
        constraint: JsonObject = {}
        if max_output_tokens is not None:
            constraint["max_output_tokens"] = max_output_tokens
        return TaskFailure(
            model_feedback=prompt_text.model_generation_reached_output_limit(
                max_output_tokens=max_output_tokens
            ),
            reason=TaskFailureReason.OUTPUT_LIMIT_REACHED,
            scope=TaskFailureScope.OUTPUT,
            constraint=constraint,
        )
    if response.stop_reason is ResponseStopReason.CONTENT_FILTER:
        return TaskFailure(
            model_feedback=prompt_text.MODEL_GENERATION_WAS_STOPPED_BY_A_CONTENT_FILTER,
            reason=TaskFailureReason.CONTENT_FILTERED,
            scope=TaskFailureScope.OUTPUT,
        )
    if response.stop_reason is ResponseStopReason.INCOMPLETE:
        return TaskFailure(
            model_feedback=prompt_text.INCOMPLETE_RESPONSE,
            reason=TaskFailureReason.INCOMPLETE_RESPONSE,
            scope=TaskFailureScope.OUTPUT,
        )
    return None


def _effective_max_output_tokens(
    model: ModelSpec,
    settings: CallSettings,
) -> int | None:
    override = model.request_overrides.max_output_tokens
    if override is not None:
        return override
    return settings.max_output_tokens


def _effective_temperature(
    model: ModelSpec,
    settings: CallSettings,
) -> float | None:
    override = model.request_overrides.temperature
    if override is not None:
        return override
    return settings.temperature


def _effective_top_p(model: ModelSpec, settings: CallSettings) -> float | None:
    override = model.request_overrides.top_p
    if override is not None:
        return override
    return settings.top_p


def _check_cancellation(call: TaskCall) -> None:
    if call.cancellation is not None:
        call.cancellation.check()


def _remaining_seconds(call: TaskCall) -> float | None:
    if call.cancellation is None:
        return None
    remaining = call.cancellation.remaining_seconds()
    if remaining is None:
        return None
    if remaining <= 0:
        call.cancellation.check()
        raise TaskCancelled("deadline_expired")
    return remaining
