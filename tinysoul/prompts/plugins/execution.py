"""Model-visible text owned by plugins.execution.

Consumers listed below decide visibility, role, data and failure semantics.
"""


# Tool description. Used by plugins/execution/actions.py:register_execution_actions.
def available_interpreters_hint(*, names: tuple[str, ...]) -> str:
    available = "Available in this runtime: " + ", ".join(names) + ". "
    shells = tuple(name for name in names if name != "python")
    if not shells:
        return available + "Use source_ref; inline commands are unavailable."
    choices = " or ".join(shells)
    suffix = "; Python uses source_ref." if "python" in names else "."
    return available + f"Inline commands use {choices}" + suffix


# Local feedback. Used by plugins/execution/interpreters.py.
INVALID_OUTPUT_ENCODING = "Use a text encoding such as utf-8, gbk, or platform."
CMD_SCRIPT_ARGUMENTS_UNSUPPORTED = (
    "CMD script paths and args cannot contain quotes, percent signs or newlines; "
    "use a shell command or another interpreter for these values."
)


def source_encoding_unavailable(*, interpreter: str, encoding: str) -> str:
    return f"This script contains text that {interpreter} cannot read using {encoding}."


# Local feedback. Used by plugins/execution/engine.py:start.
def interpreter_unavailable(*, interpreter: str, available: tuple[str, ...]) -> str:
    return (
        f"The {interpreter} interpreter is not enabled in this runtime. "
        f"Available interpreters: {', '.join(available) or 'none'}."
    )


# Local model feedback. Used by plugins/execution/actions.py:execute.
THE_EXECUTION_REQUEST_IS_UNAVAILABLE_OR_INVALID = (
    "The execution request is unavailable or invalid."
)

# Local model feedback. Used by plugins/execution/actions.py:execute.
THE_REQUESTED_PROCESS_COULD_NOT_START = "The requested process could not start."

# Local model feedback. Used by plugins/execution/actions.py:_execute.
PROCESS_EXECUTION_FAILED = (
    "Process execution failed; existing Workspace effects remain available."
)
# plugins/execution/actions.py and backend.py: incremental output.
INVALID_OUTPUT_CURSOR = (
    "This cursor is beyond the readable output; use the last position from this Job."
)


def output_summary(job: str, state: str, code: str, stdout_bytes: str, stderr_bytes: str, refs: tuple[str, ...]) -> str:
    exit_status = f"; exit={code}" if code else ""
    return f"Job {job}: {state}{exit_status}. Logs: {stdout_bytes} stdout bytes, {stderr_bytes} stderr bytes. " + ", ".join(refs)


def output_report(
    summary: str, stdout: str, stderr: str, cursor: str, job: str, more: bool
) -> str:
    parts = [summary]
    if stdout:
        parts.append(f"stdout:\n{stdout}")
    if stderr:
        parts.append(f"stderr:\n{stderr}")
    if more:
        parts.append(f'For more: execution.collect(job_id="{job}", cursor={cursor}).')
    return "\n".join(parts)
