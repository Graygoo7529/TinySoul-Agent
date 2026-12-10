"""Configured finite search choices; model implementation belongs to its use binding."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, replace
from enum import StrEnum
from typing import TypeVar, cast

from tinysoul.prompts.kernel import retrieval as prompt_text
from tinysoul.infra.config import ConfigError, reject_unknown_keys
from tinysoul.infra.json import JsonObject

from .contracts import (
    AttributeFilters,
    DocumentQuery,
    FilterStep,
    OperationKind,
    QueryChannel,
    QuerySource,
    ResourceScope,
    RetrievalRequest,
    SearchContext,
    SearchFailure,
    SearchFailureKind,
    SourceKind,
)

E = TypeVar("E", bound=StrEnum)


@dataclass(frozen=True)
class SearchCapability:
    """Code-owned source and operation semantics, narrowed by configuration."""

    action_id: str
    sources: tuple[SourceKind, ...]
    operations: tuple[OperationKind, ...] = ()
    scopes: tuple[str, ...] = ("all",)
    filters: AttributeFilters = AttributeFilters()
    resource_scope: bool = False
    document_query: bool = False
    lexical_syntax: bool = False
    server_scope: bool = False

    def scope_schema(self) -> JsonObject:
        if self.resource_scope:
            return _object_forms(
                [
                    ({"kind": _choices(["workspace"])}, ["kind"]),
                    (
                        {
                            "kind": _choices(["directory", "file"]),
                            "ref": {"type": "string", "minLength": 1},
                        },
                        ["kind", "ref"],
                    ),
                ]
            )
        if self.server_scope:
            return {
                "type": "string",
                "description": prompt_text.ALL_OR_SERVER_REGISTERED_SERVER_ID,
            }
        return {"type": "string", "enum": list(self.scopes)}

    def where_schema(self) -> JsonObject:
        return self.filters.schema()


@dataclass(frozen=True)
class RetrievalOperationPolicy:
    operation: OperationKind
    allowed_context: tuple[SearchContext, ...] = (SearchContext.NONE,)
    max_input_chars: int = 65536

    def __post_init__(self) -> None:
        if not self.allowed_context or len(set(self.allowed_context)) != len(
            self.allowed_context
        ):
            raise ConfigError(
                "Operation contexts must be unique", key=self.operation.value
            )
        if type(self.max_input_chars) is not int or self.max_input_chars < 1:
            raise ConfigError(
                "Operation input budget must be positive", key=self.operation.value
            )

    def projection(self) -> JsonObject:
        return {
            "allowed_context": [item.value for item in self.allowed_context],
            "max_input_chars": self.max_input_chars,
        }


@dataclass(frozen=True)
class RetrievalPolicy:
    action_id: str
    sources: tuple[SourceKind, ...]
    operations: tuple[OperationKind, ...]
    query_channels: tuple[QueryChannel, ...] = (QueryChannel.LEXICAL,)
    operation_policies: tuple[RetrievalOperationPolicy, ...] = ()
    max_steps: int = 8
    max_snapshot_chars: int = 4194304
    page_max_items: int = 50
    page_max_chars: int = 8192
    capability: SearchCapability | None = None

    def __post_init__(self) -> None:
        if not self.action_id or not self.sources:
            raise ConfigError(
                "Retrieval policy requires action and sources", key=self.action_id
            )
        if len(set(self.sources)) != len(self.sources) or len(
            set(self.operations)
        ) != len(self.operations):
            raise ConfigError(
                "Retrieval policy choices must be unique", key=self.action_id
            )
        if (
            not self.query_channels
            or len(set(self.query_channels)) != len(self.query_channels)
            or not set(self.query_channels) <= set(QueryChannel)
        ):
            raise ConfigError("Unknown query channel", key=self.action_id)
        if type(self.max_steps) is not int or not 1 <= self.max_steps <= 32:
            raise ConfigError(
                "max_steps must be between one and 32", key=self.action_id
            )
        for name in ("max_snapshot_chars", "page_max_items", "page_max_chars"):
            if type(getattr(self, name)) is not int or getattr(self, name) < 1:
                raise ConfigError(
                    "Retrieval budgets must be positive", key=f"{self.action_id}.{name}"
                )
        configured = {item.operation for item in self.operation_policies}
        if not configured <= set(self.operations):
            raise ConfigError(
                "Operation policy is not exposed by this action", key=self.action_id
            )

    def operation(self, kind: OperationKind) -> RetrievalOperationPolicy:
        for item in self.operation_policies:
            if item.operation is kind:
                return item
        return RetrievalOperationPolicy(kind)

    def validate_request(self, request: RetrievalRequest) -> None:
        source_kind = request.source_kind
        if source_kind not in self.sources:
            raise SearchFailure(
                SearchFailureKind.INVALID_REQUEST,
                prompt_text.REQUESTED_SOURCE_IS_NOT_AVAILABLE_FOR_THIS_ACTION,
            )
        if request.page_limit > self.page_max_items:
            raise SearchFailure(
                SearchFailureKind.INVALID_REQUEST,
                prompt_text.PAGE_LIMIT_EXCEEDS_ACTION_POLICY,
            )
        if self.capability is not None:
            self._validate_source(request)
        steps = request.steps
        if len(steps) > self.max_steps:
            raise SearchFailure(
                SearchFailureKind.INVALID_REQUEST,
                prompt_text.PIPELINE_STEP_LIMIT_EXCEEDED,
            )
        for step in steps:
            operation = step.op
            if operation not in self.operations:
                raise SearchFailure(
                    SearchFailureKind.INVALID_REQUEST,
                    prompt_text.OPERATION_UNAVAILABLE,
                )
            if operation in {OperationKind.SELECT, OperationKind.RERANK}:
                context = getattr(step, "context", SearchContext.NONE)
                if context not in self.operation(operation).allowed_context:
                    raise SearchFailure(
                        SearchFailureKind.INVALID_REQUEST,
                        prompt_text.OPERATION_CONTEXT_UNAVAILABLE,
                    )

    def _validate_source(self, request: RetrievalRequest) -> None:
        capability = self.capability
        assert capability is not None
        scope = getattr(request.source, "scope", None)
        if scope is not None:
            valid = (
                isinstance(scope, ResourceScope)
                if capability.resource_scope
                else (
                    isinstance(scope, str)
                    and (
                        scope in capability.scopes
                        or (
                            capability.server_scope
                            and scope.startswith("server:")
                            and len(scope) > 7
                        )
                    )
                )
            )
            if not valid:
                raise SearchFailure(
                    SearchFailureKind.INVALID_REQUEST,
                    prompt_text.SOURCE_SCOPE_IS_NOT_SUPPORTED_BY_THIS_OWNER,
                )
        if isinstance(request.source, QuerySource):
            if (
                isinstance(request.source.query, DocumentQuery)
                and not capability.document_query
            ):
                raise SearchFailure(
                    SearchFailureKind.INVALID_REQUEST,
                    prompt_text.THIS_OWNER_REQUIRES_A_TEXT_QUERY,
                )
            if (
                request.source.regex
                or request.source.literal
                or request.source.case_sensitive
            ) and not capability.lexical_syntax:
                raise SearchFailure(
                    SearchFailureKind.INVALID_REQUEST,
                    prompt_text.THIS_OWNER_DOES_NOT_EXPOSE_LITERAL_REGEX_MATCHING,
                )
        conditions = [
            getattr(request.source, "where", {}),
            *(step.where for step in request.steps if isinstance(step, FilterStep)),
        ]
        for where in conditions:
            capability.filters.parse(where)

    def projection(self) -> JsonObject:
        return {
            "scope": self.capability.scope_schema() if self.capability else {},
            "where": self.capability.where_schema() if self.capability else {},
            "sources": [item.value for item in self.sources],
            "operations": [item.value for item in self.operations],
            "query": {"channels": [item.value for item in self.query_channels]},
            "steps": {
                item.operation.value: item.projection()
                for item in self.operation_policies
            },
            "max_steps": self.max_steps,
            "max_snapshot_chars": self.max_snapshot_chars,
            "page": {
                "max_items": self.page_max_items,
                "max_chars": self.page_max_chars,
            },
        }


def parse_retrieval_policies(value: object) -> tuple[RetrievalPolicy, ...]:
    if value in (None, {}):
        return ()
    if not isinstance(value, Mapping):
        raise ConfigError("action.retrieval must be a table", key="action.retrieval")
    result: list[RetrievalPolicy] = []

    for action_id, raw in value.items():
        if not isinstance(action_id, str) or "." not in action_id:
            raise ConfigError(
                "Retrieval requires atomic Action ID keys", key="action.retrieval"
            )
        table = _new_table(raw, key=f"action.retrieval.{action_id}")
        reject_unknown_keys(
            table,
            {
                "sources",
                "operations",
                "query",
                "select",
                "rerank",
                "filter",
                "max_steps",
                "max_snapshot_chars",
                "page",
            },
            key=f"action.retrieval.{action_id}",
        )
        sources = _new_choices(SourceKind, table.get("sources", []), key=action_id)
        operations = _new_choices(
            OperationKind, table.get("operations", []), key=action_id
        )
        query_table = _new_table(table.get("query", {}), key=f"{action_id}.query")
        reject_unknown_keys(query_table, {"channels"}, key=f"{action_id}.query")
        channels = _new_choices(
            QueryChannel,
            query_table.get("channels", [QueryChannel.LEXICAL.value]),
            key=f"{action_id}.query.channels",
        )
        op_policies: list[RetrievalOperationPolicy] = []
        for operation in (
            OperationKind.FILTER,
            OperationKind.SELECT,
            OperationKind.RERANK,
        ):
            if operation.value not in table:
                continue
            raw_op = _new_table(
                table[operation.value], key=f"{action_id}.{operation.value}"
            )
            reject_unknown_keys(
                raw_op,
                {"allowed_context", "max_input_chars"},
                key=f"{action_id}.{operation.value}",
            )
            contexts = _new_choices(
                SearchContext,
                raw_op.get("allowed_context", [SearchContext.NONE.value]),
                key=f"{action_id}.{operation.value}.allowed_context",
            )
            op_policies.append(
                RetrievalOperationPolicy(
                    operation,
                    contexts,
                    _new_int(
                        raw_op.get("max_input_chars", 65536),
                        key=f"{action_id}.{operation.value}.max_input_chars",
                    ),
                )
            )
        page = _new_table(table.get("page", {}), key=f"{action_id}.page")
        reject_unknown_keys(page, {"max_items", "max_chars"}, key=f"{action_id}.page")
        result.append(
            RetrievalPolicy(
                action_id,
                sources,
                operations,
                channels,
                tuple(op_policies),
                _new_int(table.get("max_steps", 8), key=f"{action_id}.max_steps"),
                _new_int(
                    table.get("max_snapshot_chars", 4194304),
                    key=f"{action_id}.max_snapshot_chars",
                ),
                _new_int(page.get("max_items", 50), key=f"{action_id}.page.max_items"),
                _new_int(
                    page.get("max_chars", 8192), key=f"{action_id}.page.max_chars"
                ),
            )
        )
    if len({item.action_id for item in result}) != len(result):
        raise ConfigError("Duplicate retrieval policy", key="action.retrieval")
    return tuple(result)


def validate_retrieval_policies(
    capabilities: tuple[SearchCapability, ...], policies: tuple[RetrievalPolicy, ...]
) -> None:
    declared = {item.action_id: item for item in capabilities}
    for policy in policies:
        capability = declared.get(policy.action_id)
        if capability is None:
            raise ConfigError(
                "Retrieval policy names an undeclared action",
                key=f"action.retrieval.{policy.action_id}",
            )
        supported_sources = set(capability.sources)
        supported_operations = set(capability.operations)
        if (
            not set(policy.sources) <= supported_sources
            or not set(policy.operations) <= supported_operations
        ):
            raise ConfigError(
                "Retrieval policy exceeds its code-owned capability",
                key=f"action.retrieval.{policy.action_id}",
            )


def _choices(values: list[str]) -> JsonObject:
    return {"type": "string", "enum": list(values)}


def _object_forms(forms: list[tuple[dict[str, JsonObject], list[str]]]) -> JsonObject:
    """Declare field types once. Branches restrict field sets and tagged choices."""
    fields: JsonObject = {}
    for props, _ in forms:
        for key, schema in props.items():
            current = fields.get(key)
            if current is None:
                fields[key] = schema
            elif current != schema:
                # Only discriminants and operation-specific context choices vary.
                assert isinstance(current, dict)
                left, right = current["enum"], schema["enum"]
                assert isinstance(left, list) and isinstance(right, list)
                fields[key] = {
                    **schema,
                    "enum": [*left, *(v for v in right if v not in left)],
                }
    common_required = [k for k in forms[0][1] if all(k in req for _, req in forms)]
    result: JsonObject = {
        "type": "object",
        "properties": fields,
        "additionalProperties": False,
        "oneOf": [
            {
                "type": "object",
                "additionalProperties": False,
                "required": list(required),
                "properties": {
                    k: {} if fields[k] == v else v for k, v in props.items()
                },
            }
            for props, required in forms
        ],
    }
    if common_required:
        result["required"] = list(common_required)
    return result


def retrieval_schema(base: JsonObject, policy: RetrievalPolicy) -> JsonObject:
    """Build one schema for the finite source/step language exposed to Phase2."""
    scope_schema = (
        policy.capability.scope_schema() if policy.capability else {"type": "string"}
    )
    where_schema = (
        policy.capability.where_schema() if policy.capability else {"type": "object"}
    )
    source_variants: list[tuple[dict[str, JsonObject], list[str]]] = []
    for source in policy.sources:
        props: dict[str, JsonObject] = {"kind": _choices([source.value])}
        required = ["kind"]
        if source is SourceKind.QUERY:
            props.update(
                {
                    "scope": scope_schema,
                    "query": {
                        "description": prompt_text.DOCUMENT_SEARCH_QUERY,
                        "oneOf": [
                            {"type": "string", "minLength": 1},
                            {
                                "type": "object",
                                "properties": {
                                    "document_ref": {"type": "string", "minLength": 1}
                                },
                                "required": ["document_ref"],
                                "additionalProperties": False,
                            },
                        ]
                    },
                    "where": where_schema,
                    "literal": {"type": "boolean"},
                    "regex": {"type": "boolean"},
                    "case_sensitive": {"type": "boolean"},
                }
            )
            if policy.capability is not None:
                if not policy.capability.document_query:
                    props["query"] = {"type": "string", "minLength": 1, "description": prompt_text.TEXT_SEARCH_QUERY}
                if not policy.capability.lexical_syntax:
                    for key in ("literal", "regex", "case_sensitive"):
                        props.pop(key)
            required += ["query"]
        elif source is SourceKind.BACKLINKS:
            props.update(
                {
                    "scope": scope_schema,
                    "anchor_ref": {"type": "string", "minLength": 1, "description": prompt_text.SEARCH_ANCHOR},
                    "where": where_schema,
                }
            )
            required += ["anchor_ref"]
        elif source is SourceKind.DIRECTORY:
            props.update({"scope": scope_schema, "where": where_schema})
        elif source is SourceKind.REFS:
            props["refs"] = {
                "type": "array",
                "description": prompt_text.SEARCH_EXACT_REFS,
                "items": {"type": "string", "minLength": 1},
                "minItems": 1,
            }
            required.append("refs")
        else:
            props["result_handle"] = {"type": "string", "minLength": 1, "description": prompt_text.SEARCH_HANDLE}
            required.append("result_handle")
        source_variants.append((props, required))
    steps: list[tuple[dict[str, JsonObject], list[str]]] = []
    if OperationKind.FILTER in policy.operations:
        filter_schema = dict(where_schema)
        filter_schema["minProperties"] = 1
        filter_schema["description"] = prompt_text.SEARCH_FILTER_WHERE
        steps.append(({"op": _choices(["filter"]), "where": filter_schema}, ["op", "where"]))
    for op in (OperationKind.SELECT, OperationKind.RERANK):
        if op in policy.operations:
            allowed = policy.operation(op).allowed_context
            steps.append(
                (
                    {
                        "op": _choices([op.value]),
                        "criterion": {"type": "string", "minLength": 1, "description": prompt_text.SEARCH_CRITERION},
                        "context": _choices([item.value for item in allowed]),
                    },
                    ["op", "criterion"],
                )
            )
    request: dict[str, JsonObject] = {
        "source": _object_forms(source_variants),
        "exclude_refs": {"type": "array", "items": {"type": "string"}},
        "steps": {
            "type": "array",
            "items": _object_forms(steps) if steps else {"type": "object"},
            "maxItems": policy.max_steps if steps else 0,
        },
        "page": {
            "type": "object",
            "properties": {
                "limit": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": policy.page_max_items,
                },
                "max_chars": {"type": "integer", "minimum": 1},
            },
            "additionalProperties": False,
        },
    }
    return _object_forms(
        [
            (request, ["source"]),
            (
                {
                    "continuation": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 16,
                        "description": prompt_text.SEARCH_BOOKMARK,
                    }
                },
                ["continuation"],
            ),
        ]
    )


def _new_table(value: object, *, key: str) -> dict[str, object]:
    if not isinstance(value, Mapping):
        raise ConfigError("Expected a table", key=key)
    return dict(cast(Mapping[str, object], value))


def _new_choices(enum: type[E], value: object, *, key: str) -> tuple[E, ...]:
    if not isinstance(value, list):
        raise ConfigError("Expected an array of choices", key=key)
    try:
        result = tuple(enum(item) for item in value)
    except (ValueError, TypeError) as exc:
        raise ConfigError("Unknown retrieval choice", key=key) from exc
    if len(set(result)) != len(result):
        raise ConfigError("Duplicate retrieval choice", key=key)
    return result


def _new_int(value: object, *, key: str) -> int:
    if type(value) is not int or value < 1:
        raise ConfigError("Expected a positive integer", key=key)
    return value


def resolve_retrieval_policies(
    capabilities: tuple[SearchCapability, ...],
    policies: tuple[RetrievalPolicy, ...],
    implementations: Mapping[str, str],
) -> tuple[RetrievalPolicy, ...]:
    validate_retrieval_policies(capabilities, policies)
    declared = {item.action_id: item for item in capabilities}
    resolved = []
    for policy in policies:
        operations = []
        for kind in policy.operations:
            operation = policy.operation(kind)
            if (
                implementations.get(f"{policy.action_id}.{kind.value}")
                == "embedding_similarity"
            ):
                operation = replace(operation, allowed_context=(SearchContext.NONE,))
            operations.append(operation)
        resolved.append(
            replace(
                policy,
                capability=declared[policy.action_id],
                operation_policies=tuple(operations),
            )
        )
    return tuple(resolved)
