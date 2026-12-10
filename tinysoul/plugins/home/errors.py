"""Agent Home module errors."""

from __future__ import annotations

class AgentHomeError(Exception):
    """Base class for Agent Home module errors."""


class AgentHomeContractError(AgentHomeError):
    """Raised when callers violate Agent Home contracts."""

    def __init__(self, message: str, *, feedback: str = "") -> None:
        super().__init__(message)
        self.feedback = feedback


class AgentHomeInvariantError(AgentHomeError):
    """Raised when Agent Home internal invariants are broken."""


class AgentHomeNotFoundError(AgentHomeContractError):
    """Requested Home content is absent from the selected owner view."""


class AgentHomeIOError(AgentHomeError):
    """Raised when Agent Home filesystem operations fail at the module boundary."""
