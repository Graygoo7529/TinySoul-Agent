# TinySoul Endpoint v2 contracts

These files describe the stable response envelope used by the remote
visualization. They are a contract projection at the HTTP boundary; the
runtime owner remains responsible for the full JSON value and may add owner
fields through `additionalProperties`.

The current protocol is v2. An Agent service response is scoped to the generation and, when a
day or Turn is present, to that lease. The frontend must keep the returned
`generation_id`, `day`, `turn_id`, `ref`, and continuation together. Live control
uses the separate `request_id` through `/v2/requests`; a queued request may
have no allocated Turn yet. Session history uses the formal date/sequence
identity through `/v2/session/turns/{day}/{sequence}`. The frontend should
discard a continuation after a generation/day change or when the server
returns an invalid-continuation error.

Presentation configuration and assets are project-scoped. They carry no
generation/day lease and remain available while the Endpoint is running,
including Agent generation rebinding. Their source is the project's
`presentation/` directory, managed by the independent Gateway owner.

Fixed envelopes are defined by the public Pydantic response models in
`tinysoul/gateway/endpoint/http/schemas/responses.py`. `schemas/` exports their
`model_json_schema(mode="serialization")` with the Draft 2020-12 declaration;
the contract tests compare these files with the model export and the actual
OpenAPI field definitions. Owner content remains JSON-safe dynamic data.

Workspace v7 and optional interaction image references are owner fields; the
page envelope does not change. See [Workspace](../workspace.md#manifest-与项目)
and [input and reply](../runtime.md#结构化-turn). Preparing a conversation
input image (`POST /v2/workspace/inputs`) returns `{ticket, day}` without a
resource record or manifest; direct Workspace file mutations (`PUT /v2/workspace/blob`,
`POST /v2/workspace/copy`) return `record` and `manifest`, whereas batch pin
(`POST /v2/workspace/pin`) returns `records` and `manifest`.
Use `attachment_locators` from the interaction, not the draft file or today's
date. Active records expose `can_pin` and `read_only`; v7 archived files expose
`body_status` (`stored` or `not_archived`). Older v5/v6 archives keep their
original full snapshots. The `image` model message projection is a size and digest, not a blob URL.

| Response family | Schema | Example |
| --- | --- | --- |
| Owner/Disclosure page | `page.json` | `home-effective`, `memory-document`, `context-trace-page` |
| Installed Context messages | `context-messages.json` | `context-messages` |
| Turn and history | `turn-list.json`, `turn-snapshot.json`, `interaction-page.json`, `command-receipt.json` | `turn-waiting`, `turn-finished`, `interactions`, `question-reply` |
| Search result | `search-page.json` | `search-evidence` |
| Job detail/output | `job.json`, `job-output.json`, `job-list.json` | `job-detail`, `job-output` |
| Configuration and presets | `configuration.json`, `config-mutation.json`, `preset.json`, `preset-list.json` | `config-views`, `config-apply`, `preset` |
| Generation-local reasoning efforts | `reasoning-efforts.json` | `reasoning-efforts` |
| Activated Context layout (no Turn required) | `context-layout.json` | `config-context` |
| Project presentation | `presentation-config.json`, `presentation-assets.json`, `presentation-shortcuts.json` | `presentation-config`, `presentation-assets` |
| Navigation, runtime and errors | `context-overview.json`, `session-context-overview.json`, `resource-resolve.json`, `resource-locator.json`, `runtime-status.json`, `error.json` | `context-overview`, `memory-fragment`, `runtime-status` |

`tests/gateway/endpoint/test_contracts.py::collect_contract_responses` runs the
local Agent, SDK and ASGI paths that supply `examples/`. Only model outputs are
fake; owners, paging, question/reply, budget recovery, configuration activation
and the local process Job are real. IDs, timestamps and opaque continuation
tokens are normalized for readability, without removing fields or nulls.
Example tokens are illustrative and cannot be sent to a running server.

`home-fragment` and `home-fragment-end` show the first and final pages of one
long item, not adjacent pages; the test consumes every intermediate page and
checks the exact body and coverage. Inspect slices contain readable `text`
with `ref/title/coverage`, not serialized framework JSON. Direct references
are paged `child` items with labels and clues. Raw machine data endpoints
still support canonical JSON fragments. Consume current content before
checking `next_continuation`; Job output channel positions (`next_cursor`) instead support polling after
an empty read.

`config-views` and `preset` come from a minimal local ConfigController to keep
the full source and field serialization small; absent model settings remain
null in the preset definition. The HTTP test also validates saved/active and
preset responses from the assembled Agent. `capabilities` captures an
unconfigured ACP/MCP directory, not a simulated live connection.
`model-observation` is a real retrieval invocation event linking the consumer,
Search step and model task; it is not a page response.

Job IDs are opaque strings such as `20261007-1-1`. Job detail `result_refs` and
output `result_locators` point to concrete output files; the Job directory is
available through the owner `workspace_refs` projection.

HTTP errors keep the existing `{error: {code, message, details}}` shape and are covered
by `schemas/error.json`. The frontend
should branch on `code`, preserve the structured `details`, and avoid parsing
human-facing `message` text. Page and Search responses are read-only
projections; receiving a page does not imply a write or an implicit resource
load.

The OpenAPI document exposes the fixed response models on the critical v2
routes. Ordinary pages, Search results, Job output and model observations
retain their separate envelopes; no second business DTO hierarchy is implied.
