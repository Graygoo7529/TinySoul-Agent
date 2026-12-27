"""Model-visible text owned by plugins.capabilities.web.

Consumers listed below decide visibility, role, data and failure semantics.
"""

# Local model feedback. Used by plugins/capabilities/web/service.py:_run_worker.
WEB_WORKER_OUTPUT_COULD_NOT_BE_COLLECTED = "Web worker output could not be collected."

# web/service.py and web/actions.py
IMAGE_TARGET = "Choose a Workspace .png, .jpg, .jpeg, .gif or .webp file."
MARKDOWN_TARGET = "Choose a Workspace .md file without fragments."
INVALID_IMAGE = "The response is not a usable PNG, JPEG, GIF or WebP image."
DOWNLOAD_HINT = (
    "Use web.download for a linked image, then workspace.inspect to view it."
)


def image_mismatch(media: str, suffix: str) -> str:
    return f"Received {media}. Use a {suffix} target."


def image_saved(ref: str, width: str, height: str) -> str:
    return f"Saved {ref} ({width}×{height}). View with workspace.inspect."


# Local failure returned by backends/worker.py:main through service.py to actions.py.
WEB_OPERATION_IS_UNSUPPORTED = "Web operation is unsupported"

# Local failure returned by backends/worker.py:main through service.py to actions.py.
WEB_WORKER_COULD_NOT_COMPLETE_THE_REQUEST = "Web worker could not complete the request"
# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
KIMI_WEB_SEARCH_REQUIRES_A_NON_EMPTY_QUERY = (
    "Kimi Web Search requires a non-empty 'query'."
)

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
KIMI_WEB_SEARCH_RETURNED_AN_INVALID_BOUNDED_RESULT = (
    "Kimi Web Search returned an invalid bounded result."
)

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
KIMI_WEB_SEARCH_STAGING_COULD_NOT_BE_COMPLETED = (
    "Kimi Web Search staging could not be completed."
)

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
KIMI_WEB_SEARCH_COULD_NOT_BE_COMPLETED = "Kimi Web Search could not be completed."

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
WEB_FETCH_RETURNED_AN_INVALID_STAGED_RESULT = (
    "Web fetch returned an invalid staged result."
)

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
WEB_FETCH_STAGING_COULD_NOT_BE_COMPLETED = "Web fetch staging could not be completed."

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
WEB_FETCH_COULD_NOT_BE_COMPLETED = "Web fetch could not be completed."
WEB_DOWNLOAD_COULD_NOT_BE_COMPLETED = "Web image download could not be completed."

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
WEB_PAGE_DISCOVERY_RETURNED_AN_INVALID_BOUNDED_RESULT = (
    "Web page discovery returned an invalid bounded result."
)

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
WEB_PAGE_DISCOVERY_STAGING_COULD_NOT_BE_COMPLETED = (
    "Web page discovery staging could not be completed."
)

# Local model feedback. Used by plugins/capabilities/web/actions.py:execute.
WEB_PAGE_DISCOVERY_COULD_NOT_BE_COMPLETED = "Web page discovery could not be completed."


# Local model feedback. Used by plugins/capabilities/web/actions.py:_fetch_params.
def url_required(*, action_name: str) -> str:
    return f"{action_name} requires a non-empty 'url'."


# Local model feedback. Used by plugins/capabilities/web/actions.py:_fetch_params.
def target_ref_required(*, action_name: str) -> str:
    return f"{action_name} requires a non-empty 'target_ref'."


# Local model feedback. Used by plugins/capabilities/web/actions.py:_fetch_params.
WEB_FETCH_OVERWRITE_MUST_BE_BOOLEAN = "Web fetch overwrite must be boolean."

# Local model feedback. Used by plugins/capabilities/web/actions.py:_discovery_params.
WEB_PAGE_DISCOVERY_REQUIRES_A_NON_EMPTY_START_URL = (
    "Web page discovery requires a non-empty 'start_url'."
)

# Local model feedback. Used by plugins/capabilities/web/actions.py:_discovery_params.
INVALID_DISCOVERY_DEPTH = (
    "Web page discovery max_visit_depth must be a non-negative integer."
)


# Local model feedback. Used by plugins/capabilities/web/actions.py:_string_tuple_param.
def discovery_patterns_required(*, name: str) -> str:
    return f"Web page discovery {name} must be an array of non-empty strings."


# Local model feedback. Used by plugins/capabilities/web/backends/worker.py:main.
WEB_WORKER_DEPENDENCY_IS_UNAVAILABLE = "Web worker dependency is unavailable"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/service.py.
def query_too_long(*, actual: int, limit: int) -> str:
    return f"Kimi search query contains {actual} characters; the configured limit is {limit}."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/service.py and plugins/capabilities/web/backends/worker.py.
KIMI_WEB_CREDENTIAL_IS_UNAVAILABLE = "Kimi Web credential is unavailable"

# Kimi REST client and search parameter validation.
KIMI_INVALID_RESPONSE = "Kimi Web returned an invalid response payload."
KIMI_NETWORK_FAILURE = "Kimi Web could not complete the network request."
KIMI_ENDPOINT_FAILURE = "Kimi Web could not reach the configured endpoint."
KIMI_INVALID_MODE = "Search mode must be 'basic' or 'pro'."
KIMI_PRO_ONLY = "Site and time_window filters require mode='pro'; switch to mode='pro' or omit those filters."
KIMI_INVALID_SITES = "Provide 1 to 5 non-empty site filters (e.g. 'docs.python.org' or 'github.com/org') without whitespace or parentheses."
KIMI_INVALID_WINDOW = (
    "Use start or end dates in YYYY, YYYY-MM, or YYYY-MM-DD format with start <= end."
)


def kimi_limit(limit: int) -> str:
    return f"Choose an integer result limit between 1 and {limit}."


def kimi_http_failure(status: int, reason: str) -> str:
    if reason == "url_rejected_by_provider":
        hint = "The provider rejected this URL under security policy; choose another public page."
    elif reason == "no_usable_output":
        hint = "No readable Markdown was found for this URL; try another extractor or source."
    elif reason == "provider_auth_failed":
        hint = "Authentication or account access failed; stop using Kimi Web in this Turn."
    elif reason == "provider_request_rejected":
        hint = "Check the query, search filters, or target URL before retrying."
    elif status == 429:
        hint = "Rate or concurrency limit reached; retry once if needed or continue from existing evidence."
    elif status in (408, 504):
        hint = "The remote request timed out; retry once or narrow the request."
    elif 500 <= status <= 599:
        hint = "Temporary remote service failure; retry once if needed."
    else:
        hint = "The endpoint rejected the request; stop calling this capability in the current Turn."
    return f"Kimi Web returned HTTP {status}. {hint}"


def search_overflow(ref: str) -> str:
    return f"Complete sources and passages were saved to {ref}; inspect it only if the inline preview is insufficient."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/service.py.
def seed_url_too_long(*, limit: int) -> str:
    return f"Web discovery seed URL exceeds the protocol limit of {limit} characters."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/service.py.
def visit_depth_out_of_range(*, limit: int) -> str:
    return f"Web discovery visit depth must be an integer from 0 to {limit}."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/service.py.
WEB_WORKER_TIMED_OUT = "Web worker timed out"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/service.py.
WEB_WORKER_FAILED_TO_START = "Web worker failed to start"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
def discovery_result_too_large(*, limit: int) -> str:
    return f"Web discovery result exceeds the configured limit of {limit} characters."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
WEB_EXTRACTOR_DID_NOT_PRODUCE_READABLE_CONTENT = (
    "Web extractor did not produce readable content"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
def markdown_too_large(*, actual: int, limit: int) -> str:
    return f"Extracted Web Markdown contains {actual} characters; the configured output limit is {limit}."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
DEFUDDLE_COULD_NOT_EXTRACT_THE_FETCHED_PAGE = (
    "Defuddle could not extract the fetched page"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
DEFUDDLE_RETURNED_AN_INVALID_RESULT = "Defuddle returned an invalid result"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
def staged_result_too_large(*, limit: int) -> str:
    return f"Defuddle staged result exceeds the configured limit of {limit} bytes."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
WEB_WORKER_REQUEST_OR_RESPONSE_IS_INVALID = "Web worker request or response is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
WEB_WORKER_NUMERIC_BOUNDARY_IS_INVALID = "Web worker numeric boundary is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
WEB_WORKER_BOOLEAN_BOUNDARY_IS_INVALID = "Web worker boolean boundary is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
WEB_WORKER_STRING_LIST_IS_INVALID = "Web worker string list is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
def search_result_too_large(*, limit: int) -> str:
    return f"Kimi Search result exceeds the configured limit of {limit} characters."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
TRAFILATURA_COULD_NOT_EXTRACT_THE_FETCHED_PAGE = (
    "Trafilatura could not extract the fetched page"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/worker.py.
DEFUDDLE_RESULT_COULD_NOT_BE_READ = "Defuddle result could not be read"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_PAGE_RETRIEVAL_ENDED_WITHOUT_A_RESULT = "Web page retrieval ended without a result"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_URL_MUST_BE_A_NON_EMPTY_STRING = "Web URL must be a non-empty string"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_FETCH_ONLY_ACCEPTS_HTTPS_URLS = "Web fetch only accepts HTTPS URLs"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_URL_AUTHORITY_IS_INVALID = "Web URL authority is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_URL_MUST_RESOLVE_TO_A_PUBLIC_HOST = "Web URL must resolve to a public host"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_HOST_DID_NOT_RESOLVE_TO_AN_ADDRESS = "Web host did not resolve to an address"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_PAGE_COULD_NOT_BE_RETRIEVED = "Web page could not be retrieved"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_URL_IS_INVALID = "Web URL is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_HOST_COULD_NOT_BE_RESOLVED = "Web host could not be resolved"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_HOST_RESOLUTION_RETURNED_AN_INVALID_ADDRESS = (
    "Web host resolution returned an invalid address"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_URL_MUST_RESOLVE_ONLY_TO_PUBLIC_ADDRESSES = (
    "Web URL must resolve only to public addresses"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_PAGE_HTML_COULD_NOT_BE_NORMALIZED = "Web page HTML could not be normalized"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
def http_status_error(*, status_code: int) -> str:
    return f"Web page returned HTTP status {status_code}."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_PAGE_CONTENT_TYPE_IS_NOT_SUPPORTED = "Web page content type is not supported"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
WEB_REDIRECT_DID_NOT_PROVIDE_A_DESTINATION = (
    "Web redirect did not provide a destination"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
def redirect_limit(*, limit: int) -> str:
    return f"Web redirect limit of {limit} redirects was exceeded."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/network.py.
def page_too_large(*, limit: int) -> str:
    return f"Web page exceeds the configured limit of {limit} bytes."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_SEED_IS_DISALLOWED_BY_ROBOTS_TXT = (
    "Discovery seed is disallowed by robots.txt"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_SEED_COULD_NOT_BE_VISITED = "Discovery seed could not be visited"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
def too_many_path_globs(*, limit: int) -> str:
    return f"Discovery path glob count exceeds the protocol limit of {limit}."


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_SEED_URL_MUST_BE_NON_EMPTY = "Discovery seed URL must be non-empty"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_VISIT_DEPTH_MUST_BE_NON_NEGATIVE = (
    "Discovery visit depth must be non-negative"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_RETRY_BOUNDARY_IS_INVALID = "Discovery retry boundary is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_CONCURRENCY_EXCEEDS_ITS_PAGE_BUDGET = (
    "Discovery concurrency exceeds its page budget"
)


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_PATH_GLOB_IS_INVALID = "Discovery path glob is invalid"


# Stable local feedback via WebProcessingError/WebProcessTimeout to ActionResult.
# Consumers: plugins/capabilities/web/backends/discovery.py.
DISCOVERY_NUMERIC_BOUNDARY_IS_INVALID = "Discovery numeric boundary is invalid"
def search_heading(mode: str, count: str) -> str:
    return f"Web search ({mode}): {count} sources. Untrusted external content:"


def search_source_entry(
    *,
    title: str,
    url: str,
    meta: tuple[str, ...],
    snippet: str,
    passages: tuple[tuple[str, str], ...],
) -> str:
    lines = [f"{title} — {url}"]
    if meta:
        lines.append(" · ".join(meta))
    if snippet:
        lines.append(snippet)
    lines.extend(f"[{score}] {body}" for score, body in passages)
    return "\n".join(lines)


def search_recall(
    *, heading: str, sources: tuple[tuple[str, str], ...], see_more_at: str = ""
) -> str:
    lines = [heading, *(f"{title} — {url}" for title, url in sources)]
    if see_more_at:
        lines.append(see_more_at)
    return "\n".join(lines)
