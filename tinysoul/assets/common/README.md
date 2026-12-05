# TinySoul Project

This is an editable TinySoul project created from a packaged config profile. Its configuration, Home, Memory, runtime state, and archives are project-owned.

`presentation/configs/interface.toml` stores shared interface preferences;
`presentation/assets/` holds optional shared presentation files. See
[project presentation](presentation/README.md) for saving, reading, and reset behavior.

`init` also creates `.auth`, the project-local stable bearer token for the
Endpoint. Keep it on the backend host and do not commit it. `.env` is a separate
backend configuration file for provider credentials and optional Endpoint
socket settings:

```dotenv
TINYSOUL_ENDPOINT__BIND_HOST=127.0.0.1
TINYSOUL_ENDPOINT__PORT=1430
```

For a trusted remote host, set `TINYSOUL_ENDPOINT__BIND_HOST=0.0.0.0` and connect from the
frontend using the host's reachable IP, port 1430, and the token from `.auth`.

## Model presets

In Settings, preview and apply a preset to switch all three task profiles together:

| Preset | ID | Phase1 | Phase2 | LLM-backed actions |
| --- | --- | --- | --- | --- |
| Claude | `claude` | Opus | Opus | Opus |
| DeepSeek (default) | `deepseek` | Flash | Flash | Flash |
| Gemini | `gemini` | Hydrogen | Neon | Neon |
| GPT | `gpt` | Luna | Sol | Sol |

Each preset restores the full task
settings (including sampling and retries) and the two phase routes. It does not
change provider credentials, enable providers, or replace action bindings,
retrieval policies, or context and turn budgets.

Enable at least one provider for each model in the selected preset to run a turn.
The model can fall back to another enabled provider in its list, not to a
different model. For example, the Flash route is DeepSeek → OpenCode → Orca.

The three bundled task profiles allow up to five model-chain passes per
generation step. A transiently failing provider can recover on a later pass;
an authentication or configuration rejection does not repeat for the same
binding and request. This does not change the Turn's cycle budget. The Phase1
and Phase2 profiles require tools and expect no separate answer text. SDK
callers using them directly must supply a tool scope or explicitly override the
call settings. Existing projects and saved presets keep their explicit values.

On Orca the DeepSeek bindings use dated snapshots: `deepseek/deepseek-v4.1-flash-1017`
and `deepseek/deepseek-v4-pro-0813`. To adopt these in an existing project,
edit only Orca's `provider_model` in `configs/llm/models/deepseek.toml` and
apply or reload. The logical model IDs and provider order are unchanged.

The Gemini 4 models use only the `google` provider (`GEMINI_API_KEY`).
Enable it in standard projects; it is already enabled in development projects.
Carbon is also available for custom task chains. Existing projects are not
migrated automatically: before removing `gemini-argon`, `gemini-pro`, or
`gemini-flash`, update references in task chains and saved presets. The new
models do not inherit Argon's OpenCode fallback.

If an existing project's `configs/llm/models/gemini.toml` explicitly sets
`tool_choice_policy = "native"`, change it to `"auto"` for the affected models
and apply or reload the configuration. No project reset is needed. The default
`auto` sends the full tool schemas without forcing Google's `ANY` mode, which
can reject complex Phase2 tools. You can still choose `native` for a compatible
tool set; TinySoul checks required tool calls in either mode.

## Standard

The standard profile starts with every LLM provider disabled, so the backend and frontend can run before credentials are configured:

```powershell
tinysoul start . --console quiet
```

The frontend uses the same address-plus-token form for local and remote
connections. It remembers the pair on the client; **Log out** clears it and
returns to the login form. Console output is independent from frontend
Observation levels; use `--console detail` when more runtime progress is useful.

Use the frontend settings to add a credential and enable its provider, or edit `.env` and `configs/llm/providers.toml`. Enabling a provider without any non-empty declared credential is invalid and startup or configuration activation will fail with a configuration error.

## Development

The development profile enables the repository maintainer's providers and capability settings, including Kimi search, but contains no credentials. Its enabled providers must have their declared credentials before the backend starts, including `OPENAI_API_KEY` for OpenAI and `GEMINI_API_KEY` for Google. To use Claude Opus, enable Anthropic or Token Advant; neither is enabled by default.

### Backend

Add the required credentials to `.env` and install any enabled optional dependencies or host executables, then start the backend:

```powershell
tinysoul start . --console quiet
```

To rebuild this disposable development project, stop the backend and run the following command from its parent directory:

```powershell
tinysoul reset my-agent-dev --config-profile development
```

`reset` preserves `.env` and `.auth` and replaces everything else, including
runtime data, conversations, Memory, archives, and `.git`. If either local file
is absent, reset leaves it absent; a normal Endpoint start then fails clearly
when `.auth` is missing.

### Frontend

Keep the backend running. In another terminal, open the TinySoul source checkout and run:

```powershell
cd visualization
pnpm install
pnpm tauri dev
```

The frontend requires Node.js 20+, pnpm, and Rust 1.97+. Enter the running
backend's `IP:Port` and `.auth` token once; it does not discover a project path
or manage the backend process.
