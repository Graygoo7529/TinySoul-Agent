"""Failures of Agent request admission and lifecycle contracts."""


class AgentError(Exception):
    """Base failure at the Agent module boundary."""


class AgentContractError(AgentError):
    """Invalid input to an Agent boundary."""


class AgentInvariantError(AgentError):
    """Agent assembly or lifecycle invariants were violated."""


class AgentSDKError(AgentError):
    """The embedding call cannot satisfy the Agent contract."""


class AgentAttachmentError(AgentSDKError):
    """The requested input cannot be prepared as bounded images."""


class AgentAttachmentDayError(AgentAttachmentError):
    """The selected images no longer belong to the day accepting this input."""


class AgentQueueFullError(AgentSDKError):
    """The bounded root queue cannot accept another request."""


class AgentClosedError(AgentSDKError):
    """The Agent is not accepting work."""


class AgentServiceStaleError(AgentSDKError):
    """The service's generation or CalendarDay no longer owns active resources."""


class AgentGenerationMismatchError(AgentServiceStaleError):
    def __init__(self, active_generation_id: str) -> None:
        super().__init__("The target generation is no longer active")
        self.active_generation_id = active_generation_id


class AgentEffortControlUnavailableError(AgentSDKError):
    """A host-provided LLM runner does not expose generation-owned effort control."""


class AgentServiceUnavailableError(AgentSDKError):
    """Owner preparation failed during an SDK call, without requiring a Trap."""

    def __init__(self, *, module: str, kind: str) -> None:
        super().__init__("Agent service preparation failed")
        self.module = module
        self.kind = kind


class AgentTurnUnavailableError(AgentSDKError):
    """A requested Turn or Turn-owned resource is no longer available."""
