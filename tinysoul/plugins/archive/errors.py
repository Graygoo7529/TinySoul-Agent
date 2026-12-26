"""Archive owner failures interpreted at the Agent day boundary."""


class ArchiveError(Exception):
    """Archive storage or lifecycle cannot continue."""


class ArchiveContractError(ArchiveError):
    """An archive input violates its contract."""


class ArchiveInvariantError(ArchiveError):
    """Archive facts cannot form a consistent active day."""


class ArchiveMigrationError(ArchiveInvariantError):
    """Actionable upgrade prerequisite, without raw filesystem diagnostics."""

    def __init__(self, message: str, *, ref: str = "") -> None:
        self.ref = ref
        self.guidance = message
        super().__init__(message)
