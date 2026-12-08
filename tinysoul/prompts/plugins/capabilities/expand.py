"""Model-visible text owned by plugins.capabilities.expand.

Consumers listed below decide visibility, role, data and failure semantics.
"""

# Local model feedback. Used by plugins/capabilities/expand/actions.py:execute.
REMOTE_TOOL_REPORTED_A_FAILURE = "Remote tool reported a failure."

# Local model feedback. Used by plugins/capabilities/expand/actions.py:_execute.
TOOL_SEARCH_IS_NOT_CONFIGURED = "Tool search is not configured"

# Local model feedback. Used by plugins/capabilities/expand/engine.py:tools_view.
UNKNOWN_MCP_SERVER = "Unknown MCP server"

# Local model feedback. Used by plugins/capabilities/expand/engine.py:refresh.
MCP_SERVER_IS_NOT_ENABLED = "MCP server is not enabled"

# Local model feedback. Used by plugins/capabilities/expand/engine.py:search_corpus.
MCP_SEARCH_USES_A_DECLARED_SERVER_TOOL_DIRECTORY = (
    "MCP search uses a declared server/tool directory"
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:search_corpus.
MCP_SCOPE_MUST_BE_ALL_OR_SERVER_ID = "MCP scope must be all or server:<id>"

# Local model feedback. Used by plugins/capabilities/expand/engine.py:search_corpus.
SELECTED_SERVER_UNAVAILABLE = (
    "A selected MCP server is unavailable; choose an available server scope"
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:search_corpus.
MCP_REF_IS_NOT_AVAILABLE_IN_THE_TOOL_DIRECTORY = (
    "MCP ref is not available in the tool directory"
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:search_corpus.
DIRECTORY_CAPACITY_EXCEEDED = (
    "MCP candidate directory exceeds input capacity; narrow server scope or browse "
    "mcp: with expand.inspect"
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:inspect.
DIRECTORY_PAGE_EXPIRED_DESCRIBE_THE_SCOPE_AGAIN = (
    "The directory changed; open the original reference again with expand.inspect."
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:call.
TOOL_IS_UNAVAILABLE_OR_EXCLUDED_BY_SERVER_POLICY = (
    "Tool is unavailable or excluded by server policy."
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:call.
UNSUPPORTED_TOOL_DEFINITION = "Tool definition is unsupported or exceeds its bound."

# Local model feedback. Used by plugins/capabilities/expand/engine.py:call.
ARGUMENTS_DO_NOT_SATISFY_THE_TOOL_DEFINITION = (
    "Arguments do not satisfy the tool definition."
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:call.
TOOL_SCHEMA_COULD_NOT_BE_RESOLVED = "Tool schema could not be resolved."

# Local model feedback. Used by plugins/capabilities/expand/engine.py:call.
INVALID_TOOL_OUTPUT = "Tool returned output that does not satisfy its schema."

# Local model feedback. Used by plugins/capabilities/expand/engine.py:_project_result.
TOOL_OUTPUT_LIMIT_EXCEEDED = (
    "Tool result exceeds the configured output bound; effects may already exist."
)

# Local model feedback. Used by plugins/capabilities/expand/engine.py:_project_result.
TOOL_CONTENT_IS_INVALID = "Tool content is invalid."

# Local model feedback. Used by plugins/capabilities/expand/engine.py:_project_result.
TOOL_RETURNED_INVALID_EMBEDDED_CONTENT = "Tool returned invalid embedded content."

# Local model feedback. Used by plugins/capabilities/expand/mcp/client.py:_serve.
MCP_SERVER_COULD_NOT_CONNECT = "MCP server could not connect."

# Local model feedback. Used by plugins/capabilities/expand/mcp/client.py:_connect.
MCP_CONNECTION_TIMED_OUT = "MCP connection timed out."

# Local model feedback. Used by plugins/capabilities/expand/mcp/client.py:directory.
SERVER_DIRECTORY_LIMIT_EXCEEDED = "Server tool directory exceeds its configured bound."

# Local model feedback. Used by plugins/capabilities/expand/mcp/client.py:directory.
SERVER_TOOL_PAGINATION_DID_NOT_CONVERGE = "Server tool pagination did not converge."

# Local model feedback. Used by plugins/capabilities/expand/mcp/client.py:directory.
MCP_TOOL_DIRECTORY_IS_UNAVAILABLE = "MCP tool directory is unavailable."

# Local model feedback. Used by plugins/capabilities/expand/mcp/client.py:call.
UNSUPPORTED_INPUT_EXCHANGE = (
    "MCP tool requires an unsupported input exchange; no continuation was sent. "
    "External effects may already exist."
)

# Local model feedback. Used by plugins/capabilities/expand/mcp/client.py:call.
MCP_CALL_RESULT_UNAVAILABLE = (
    "MCP call did not return a usable result; external effects may already exist. "
    "Inspect before retrying."
)
INVALID_DIRECTORY_REF = (
    "Use a directory reference from expand.inspect or expand.search; start at mcp:."
)


def service_summary(
    description: str, connected: bool, discovered: bool, stale: bool
) -> str:
    state = (
        "directory stale"
        if stale
        else "directory known"
        if discovered
        else "not yet discovered"
    )
    return f"{description}\n{'Connected' if connected else 'Not connected'}; {state}."


def spilled_text_block(*, ref: str, summary: str) -> str:
    return f"Saved text ({ref}):\n{summary}" if summary else f"Saved text: {ref}"


def spilled_resource_block(*, ref: str, media_type: str) -> str:
    return (
        f"Saved resource ({media_type}): {ref}"
        if media_type
        else f"Saved resource: {ref}"
    )


def external_resource_block(*, name: str, uri: str) -> str:
    return f"External resource {name}: {uri}" if name else f"External resource: {uri}"


def call_narrative(
    *,
    server_id: str,
    tool_name: str,
    pieces: tuple[str, ...],
    result_ref: str = "",
) -> str:
    lines = [f"{server_id} / {tool_name}"]
    lines.extend(piece for piece in pieces if piece)
    if result_ref:
        lines.append(f"Saved result: {result_ref}")
    return "\n".join(lines)


def call_memory(
    *,
    server_id: str,
    tool_name: str,
    excerpt: str,
    refs: tuple[str, ...],
) -> str:
    lines = [f"{server_id} / {tool_name}"]
    if excerpt:
        lines.append(excerpt)
    if refs:
        lines.append("Saved outputs: " + ", ".join(refs))
    return "\n".join(lines)
