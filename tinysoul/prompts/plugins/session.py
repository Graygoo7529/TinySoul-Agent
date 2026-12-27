"""Model-visible text owned by plugins.session.

Consumers listed below decide visibility, role, data and failure semantics.
"""

# Narrative projection. Used by plugins/session/views/background.py.
INTERACTION_LABELS = (
    ("user.input", "User input"),
    ("user.append", "User added"),
    ("user.reply", "User answer"),
    ("agent.question", "Agent question"),
    ("agent.reason", "Agent reasoning action"),
    ("agent.action", "Agent action"),
    ("agent.output", "Agent answer"),
)
EXCERPT_NOTICE = "Excerpt; inspect the reference for the retained facts."
FOLDED_NOTICE = "History folded; inspect this Turn to recall its interactions."

# Dated inspection in plugins/session/projection.py.
INVALID_HISTORY_DAY = "Use a Session date in YYYY-MM-DD format."
NO_HISTORY_DAY = "No Session history is available for this date."


# Dated input narratives in plugins/session/views/navigation.py and inspection.py.
def unavailable_attachments(count: int, *, expired: bool) -> str:
    state = "expired" if expired else "unavailable"
    return f"Images originally attached: {count}. Originals {state}."


def map_header(*, day: str, count: int) -> str:
    return (
        f"Session · {day} · {count} completed turns\n"
        "Topics and relationships: session:map\n"
        "Turn history: session:history\n"
        "Topics: session:topics · Notes: session:annotations · Unclassified: session:unclassified"
    )


def turn_header(*, day: str, status: str, ref: str) -> str:
    return f"Turn · {day} · {status}\nReference: {ref}"


def interaction(*, label: str, ref: str, body: str) -> str:
    return f"{label} · {ref}\n{body}"


def action_result(*, action: str, outcome: str, request: str, result: str) -> str:
    return f"{action} · {outcome}\nRequest: {request}\nResult: {result}"


def referenced_content(*, text: str, refs: tuple[str, ...]) -> str:
    return text + ("\nReferences: " + ", ".join(refs) if refs else "")


# Local model feedback. Used by plugins/session/annotations/models.py:_text.
def bounded_text_required(*, name: str, limit: int) -> str:
    return f"{name} must be text within {limit} characters"


# Local model feedback. Used by plugins/session/annotations/models.py:_refs.
def bounded_references_required(*, name: str) -> str:
    return f"{name} must be a bounded list of references"


# Local model feedback. Used by plugins/session/annotations/models.py:_refs.
def distinct_references_required(*, name: str) -> str:
    return f"{name} must contain distinct references"


# Local model feedback. Used by plugins/session/annotations/models.py:_object.
INVALID_ANNOTATION_FIELDS = "Annotation fields do not match the declared object"

# Local model feedback. Used by plugins/session/annotations/models.py:_identity.
USE_AN_EXISTING_ANNOTATION_REF_OR_LOCAL_KEY_FOR_A = (
    "Use an existing annotation ref or local:<key> for a new object"
)

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
NODE_REQUIRES_A_TYPED_KIND_AND_STATUS = "Node requires a typed kind and status"

# Local model feedback. Used by plugins/session/annotations/models.py:parse.
INVALID_ANNOTATION_KIND_OR_STATUS = "Invalid annotation kind or status"

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
EDGE_REQUIRES_A_TYPED_RELATION_AND_STATUS = "Edge requires a typed relation and status"

# Local model feedback. Used by plugins/session/annotations/models.py:parse.
INVALID_RELATION_OR_STATUS = "Invalid relation or status"

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
ORGANIZE_REQUIRES_A_BOUNDED_NON_EMPTY_CHANGE = (
    "Organize requires a bounded non-empty change"
)

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
ORGANIZE_REQUIRES_TYPED_OBJECTS = "Organize requires typed objects"

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
AN_OBJECT_MAY_ONLY_BE_CHANGED_ONCE_PER_CALL = (
    "An object may only be changed once per call"
)

# Local model feedback. Used by plugins/session/annotations/models.py:parse.
UPSERTS_MUST_BE_LISTS = "Upserts must be lists"

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
INVALID_STORED_ANNOTATION_IDENTITIES = (
    "Stored annotations require distinct stable identities"
)

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
RETRACTED_NODES_CANNOT_RETAIN_ACTIVE_RELATIONS = (
    "Retracted nodes cannot retain active relations"
)

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.
INVALID_RELATION_ENDPOINTS = "Relations must connect semantic nodes or history facts"

# Local model feedback. Used by plugins/session/annotations/models.py:__post_init__.

# Local model feedback. Used by plugins/session/annotations/models.py:identity.
UNKNOWN_ANNOTATION_USE_LOCAL_KEY_TO_CREATE_IT = (
    "Unknown annotation; use local:<key> to create it"
)

# Local model feedback. Used by plugins/session/annotations/models.py:apply.
AN_EXISTING_NODE_CANNOT_CHANGE_KIND = "An existing node cannot change kind"

# Local model feedback. Used by plugins/session/annotations/models.py:apply.
UNKNOWN_ANNOTATION_TO_RETRACT = "Unknown annotation to retract"

# Local model feedback. Used by plugins/session/engine.py:organize.
THERE_ARE_NO_COMPLETED_TURNS_TO_ORGANIZE_YET = (
    "There are no completed Turns to organize yet"
)

# Local model feedback. Used by plugins/session/views/inspection.py:fact_ref.
UNAVAILABLE_EVIDENCE_REFERENCE = (
    "Reference must identify an available history fact or accepted current evidence"
)
INVALID_TURN_MEMBERS = (
    "Topic membership requires complete prior Turn references from this day."
)
TOPICS_NOTES = "Topics & Notes"
RELATIONS = "Relations"


# Session Background map and folded Turn cards.
def digest(inputs: str, conclusion: str, replies: int) -> str:
    return f"Input: {inputs}\nConclusion: {conclusion}" + (
        f"\n{replies} question replies" if replies else ""
    )


def unclassified_count(count: str) -> str:
    return f"Unclassified turns: {count}"


def members(refs: tuple[str, ...]) -> str:
    return "Member turns: " + ", ".join(refs)
