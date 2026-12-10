"""Model-visible text owned by plugins.capabilities.resource.

Consumers listed below decide visibility, role, data and failure semantics.
"""

# Local model feedback. Used by plugins/capabilities/resource/actions.py:execute.
INVALID_CONVERSION_RESULT = "Resource conversion returned an invalid staged result."

# Local model feedback. Used by plugins/capabilities/resource/service.py.
WORKER_OUTPUT_COULD_NOT_BE_COLLECTED = "Resource conversion output could not be collected."

# Local model feedback. Used by plugins/capabilities/resource/actions.py:execute.
CONVERSION_STAGING_FAILED = "Resource conversion staging could not be completed."

# Local model feedback. Used by plugins/capabilities/resource/actions.py:execute.
RESOURCE_CONVERSION_COULD_NOT_BE_COMPLETED = (
    "Resource conversion could not be completed."
)


# Local model feedback. Used by plugins/capabilities/resource/actions.py:_params.
def source_ref_required(*, action_name: str) -> str:
    return f"{action_name} requires a non-empty 'source_ref'."


# Local model feedback. Used by plugins/capabilities/resource/actions.py:_params.
def target_ref_required(*, action_name: str) -> str:
    return f"{action_name} requires a non-empty 'target_ref'."


# Local model feedback. Used by plugins/capabilities/resource/actions.py:_params.
RESOURCE_CONVERSION_OVERWRITE_MUST_BE_BOOLEAN = (
    "Resource conversion overwrite must be boolean."
)
# Committed conversion receipt, used by plugins/capabilities/resource/actions.py.
# Committed conversion receipt, used by plugins/capabilities/resource/actions.py.
def conversion_completed(
    source: str,
    target: str,
    converter: str,
    status: str,
    lines: int,
    chars: int,
    resources: int,
    visuals: tuple[str, ...],
    warnings: tuple[str, ...],
) -> str:
    parts = [
        f"Converted {source} to {target} with {converter}: {lines} lines, "
        f"{chars} characters ({status}; {resources} resources written)."
    ]
    if visuals:
        parts.append("Visual assets for review: " + ", ".join(visuals))
    if warnings:
        parts.append("Warnings: " + ", ".join(warnings))
    return "\n".join(parts)
