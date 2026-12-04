// @vitest-environment jsdom
import { t } from "../../../i18n";
/**
 * Models & Services page behavior tests (plan §16): provider deletion reports
 * referencing models before staging subtree deletes; credential edits stage
 * dotenv drafts without ever writing the masked placeholder back; the model
 * page's provider picker sees draft-created providers; model rename rewrites
 * task-chain references in the same draft; the task-chain model order editor
 * stages reorders through both buttons and drag callbacks.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Configuration, JsonObject, JsonValue } from "../../../api/v2/types";
import type { ConfigCatalog } from "../../../api/v2/types";
import { createV2Clients } from "../../../api/v2/clients";
import { parseEndpointAddress } from "../../../api/v2/connection";
import { V2Transport } from "../../../api/v2/transport";
import { useConnectionStore } from "../../../store/connectionStore";
import { initialUiPrefsState, useUiPrefsStore } from "../../../store/uiPrefsStore";
import { draftOperations, useConfigDraftStore } from "../draft/store";
import { pageForDraft } from "../pages";
import { useSettingsUiStore } from "../uiStore";
import { LlmModelsPage } from "./llm/LlmModelsPage";
import { LlmProvidersPage } from "./LlmProvidersPage";
import { ModelSelectionList } from "./ModelPicker";
import { LlmTaskChainsPage } from "./LlmTaskChainsPage";
import { CredentialsPage } from "./CredentialsPage";
import { projectCollection } from "./collectionDrafts";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const PROVIDERS = "project:configs/llm/providers.toml";
const MODELS_KIMI_SOURCE = "project:configs/llm/models/kimi.toml";
const MODELS_GLM_SOURCE = "project:configs/llm/models/glm.toml";
const TASKS = "project:configs/llm/tasks.toml";

describe("settings draft routing", () => {
  it("routes a new model source draft to the LLM models page", () => {
    expect(
      pageForDraft({
        key: "source:project:configs/llm/models/glm.toml",
        sourceId: "project:configs/llm/models/glm.toml",
        op: { op: "create_source" },
      })?.id,
    ).toBe("llm-models");
  });
});

function makeCatalog(): ConfigCatalog {
  const field = (
    path: string,
    valueKind: string,
    extra: Record<string, unknown> = {},
  ) => ({
    path,
    surface: "models",
    group: "g",
    title: path.split(".").pop() ?? path,
    description: "",
    value_kind: valueKind,
    importance: "primary",
    ...extra,
  });
  return {
    surfaces: [],
    field_groups: [],
    collections: [
      {
        id: "llm.providers",
        surface: "providers",
        root: "llm.providers",
        title: "Provider",
        description: "",
        create_source: PROVIDERS,
        create_template: {},
        allow_create: true,
        delete_policy: "all",
      },
      {
        id: "llm.models",
        surface: "models",
        root: "llm.models",
        title: "Model",
        description: "",
        create_template: {},
        allow_create: true,
        delete_policy: "all",
      },
      {
        id: "llm.tasks",
        surface: "task_chains",
        root: "llm.tasks",
        title: "Task Chain",
        description: "",
        create_source: TASKS,
        create_template: { models: [] },
        allow_create: true,
        delete_policy: "all",
      },
    ],
    fields: [
      field("llm.providers.*.enabled", "boolean"),
      field("llm.providers.*.endpoints", "object"),
      field("llm.providers.*.endpoints.*.base_url", "string"),
      field("llm.providers.*.api_key_envs", "string_list", {
        credential_reference: true,
      }),
      field("llm.models.*.adapter", "enum", { choices: [
        { value: "kimi", label: "Kimi" },
        { value: "openai-chat", label: "OpenAI Compatible Chat" },
      ] }),
      field("llm.models.*.providers", "object_list"),
      field("llm.models.*.capabilities", "string_list"),
      field("llm.models.*.collapsed", "boolean"),
      field("llm.models.*.family", "string"),
      field("llm.models.*.summary", "string"),
      field("llm.models.*.order", "integer", { importance: "advanced" }),
      field("llm.tasks.*.models", "reference_list"),
      field("llm.tasks.*.allow_effort_override", "boolean"),
      field("llm.tasks.*.reasoning_efforts", "object"),
    ],
    document_fields: [],
    rules: { llm: {
      api_modes: ["openai-chat", "openai-responses"].map((id) => ({ id, runtime_available: true })),
      adapters: ["kimi", "openai-chat"].map((id) => ({
        id, api_mode: "openai-chat", runtime_available: true,
        common_options: [{ id: "reasoning_effort", value_kind: "string", choices: [], source: "api-mode" }], variants: [],
      })),
    } },
  } as unknown as ConfigCatalog;
}

function makeSaved(): Configuration {
  const fields: Record<string, { value: JsonValue; source: string }> = {
    "config.include": { value: ["configs/llm/models/*.toml"], source: "project:tinysoul.toml" },
    "llm.providers.kimi.enabled": { value: true, source: PROVIDERS },
    "llm.providers.kimi.endpoints.openai-chat.base_url": { value: "https://api.moonshot.cn/v1", source: PROVIDERS },
    "llm.providers.kimi.api_key_envs": { value: ["KIMI_API_KEY"], source: PROVIDERS },
    "llm.models.kimi-k2.adapter": { value: "kimi", source: MODELS_KIMI_SOURCE },
    "llm.models.kimi-k2.family": { value: "Kimi", source: MODELS_KIMI_SOURCE },
    "llm.models.kimi-k2.context_window_tokens": { value: 1000000, source: MODELS_KIMI_SOURCE },
    "llm.models.kimi-k2.providers": {
      value: [{ provider: "kimi", provider_model: "kimi-k2" }],
      source: MODELS_KIMI_SOURCE,
    },
    "llm.models.glm-latest.adapter": { value: "kimi", source: MODELS_GLM_SOURCE },
    "llm.models.glm-latest.providers": {
      value: [{ provider: "kimi", provider_model: "glm-latest" }],
      source: MODELS_GLM_SOURCE,
    },
    "llm.tasks.default.models": { value: ["kimi-k2", "glm-latest"], source: TASKS },
  };
  const sourceIds = [...new Set(Object.values(fields).map((field) => field.source))];
  return {
    view: "saved",
    generation_id: "gen_saved",
    activity: { state: "idle", can_write: true, can_reload: true, reason: "" },
    pending_reload: false,
    sources: [
      ...sourceIds.map((id) => ({
        id,
        kind: "project_toml",
        path: id,
        exists: true,
        writable: true,
        values: Object.fromEntries(
          Object.entries(fields)
            .filter(([, field]) => field.source === id)
            .map(([key, field]) => [key, field.value]),
        ),
      })),
      {
        id: "dotenv",
        kind: "dotenv",
        path: ".env",
        exists: true,
        writable: true,
        values: { KIMI_API_KEY: "<redacted>" },
      },
    ],
    fields: Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [
        key,
        { value: field.value, source: field.source, writable: true },
      ]),
    ),
  };
}

const store = () => useConfigDraftStore.getState();

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Select the object whose row shows this exact id (pages stay list-first). */
async function selectObjectRow(id: string): Promise<void> {
  const cell = [...container.querySelectorAll("aside span.font-mono")].find(
    (item) => item.textContent === id,
  );
  expect(cell, `object row "${id}"`).toBeDefined();
  await act(async () => {
    cell!.closest("button")!.click();
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
  expect(button, `button containing "${text}"`).toBeDefined();
  return button as HTMLButtonElement;
}

beforeEach(() => {
  useUiPrefsStore.setState(initialUiPrefsState());
  store().reset();
  store().applySnapshots({
    saved: makeSaved(),
    active: { ...makeSaved(), view: "active", generation_id: "gen_active" },
    catalogRaw: makeCatalog(),
    presets: [],
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  useConnectionStore.setState({ clients: null });
  useUiPrefsStore.setState(initialUiPrefsState());
});

it("keeps a credential editor open when its catalog title or interface language changes", async () => {
  const catalog = store().catalog!;
  const group = { id: "g", surface: "models", title: "Original title", description: "" };
  useConfigDraftStore.setState({ catalog: { ...catalog, fieldGroups: [group] } });
  await act(async () => root.render(<CredentialsPage />));
  await act(async () => buttonByText(t("settings.setValue")).click());
  const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(input).not.toBeNull();
  await act(async () => setInputValue(input, "draft-key"));
  await act(async () => {
    useConfigDraftStore.setState({ catalog: { ...catalog, fieldGroups: [{ ...group, title: "Renamed title" }] } });
    useUiPrefsStore.setState({ pending: { locale: "en-US" } });
  });
  expect(container.querySelector('input[type="password"]')).toBe(input);
  expect(input.value).toBe("draft-key");
  expect(container.textContent).toContain("Renamed title");
  expect(container.textContent).toContain(t("settings.credentialsTitle"));
  expect(draftOperations(store())).toEqual([]);
  const stage = container.querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.stageCredential")}"]`)!;
  await act(async () => stage.click());
  expect(draftOperations(store())).toEqual([
    { op: "set", source_id: "dotenv", path: "KIMI_API_KEY", value: "draft-key" },
  ]);
});

async function renderSelected(id: string): Promise<void> {
  await act(async () => root.render(<LlmModelsPage />));
  await flush();
  const item = [...container.querySelectorAll<HTMLButtonElement>("aside button")].find((button) =>
    button.textContent?.includes(id),
  );
  expect(item, `list item ${id}`).toBeDefined();
  await act(async () => item!.click());
  await flush();
}

function anthropicCatalog(): ConfigCatalog {
  const catalog = makeCatalog();
  const llm = (catalog.rules as Record<string, JsonValue>).llm as Record<string, JsonValue>;
  (llm.adapters as JsonValue[]).push({ id: "anthropic-messages", api_mode: "anthropic-messages", runtime_available: true, variants: [], common_options: [
    { id: "thinking", value_kind: "enum", choices: ["adaptive", "enabled", "disabled", "between_tools"] },
    { id: "reasoning_effort", value_kind: "string", choices: [] },
  ] });
  return catalog;
}

it("only applies retrieved Anthropic candidates after explicit adoption", async () => {
  const catalog = anthropicCatalog();
  store().applySnapshots({ saved: makeSaved(), active: makeSaved(), catalogRaw: catalog, presets: [] });
  store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.adapter", "anthropic-messages");
  store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.adapter_options", { choices: { reasoning_effort: ["max"] } });
  store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.reasoning_effort", "max");
  const address = parseEndpointAddress("http://127.0.0.1:1430");
  if (address === null) throw new Error("Invalid fixture address");
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
    provider_id: "kimi", model_id: "kimi-k2", display_name: null, lifecycle: null,
    max_input_tokens: null, max_tokens: null,
    thinking: { supported: true, choices: ["adaptive"] },
    reasoning_effort: { supported: true, choices: ["high"] },
  }), { status: 200, headers: { "content-type": "application/json" } }));
  useConnectionStore.setState({ clients: createV2Clients(new V2Transport({
    connection: { address, token: "test" }, fetchImpl,
  })) });
  await renderSelected("kimi-k2");
  expect(fetchImpl).not.toHaveBeenCalled();
  const before = draftOperations(store());
  await act(async () => buttonByText(t("settings.readAnthropicCapabilities")).click());
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(draftOperations(store())).toEqual(before);
  await act(async () => buttonByText(t("settings.adoptSuggestions")).click());
  const model = projectCollection(store(), "llm.models").find((item) => item.id === "kimi-k2")!;
  expect(model.value.reasoning_effort).toBeUndefined();
  expect(model.value.adapter_options).toEqual({ choices: { thinking: ["adaptive"], reasoning_effort: ["high"] } });
});

it.each([
  { change: "model", oldFailure: false },
  { change: "binding", oldFailure: true },
])("ignores late capability completion after changing $change", async ({ change, oldFailure }) => {
  store().applySnapshots({ saved: makeSaved(), active: makeSaved(), catalogRaw: anthropicCatalog(), presets: [] });
  for (const [id, source] of [["kimi-k2", MODELS_KIMI_SOURCE], ["glm-latest", MODELS_GLM_SOURCE]] as const) {
    store().setValue(source, `llm.models.${id}.adapter`, "anthropic-messages");
  }
  const address = parseEndpointAddress("http://127.0.0.1:1430");
  if (address === null) throw new Error("Invalid fixture address");
  const pending: { resolve: (value: Response) => void; reject: (error: Error) => void }[] = [];
  const fetchImpl = vi.fn<typeof fetch>(() => new Promise<Response>((resolve, reject) => pending.push({ resolve, reject })));
  useConnectionStore.setState({ clients: createV2Clients(new V2Transport({ connection: { address, token: "test" }, fetchImpl })) });
  const response = (model: string, effort: string) => new Response(JSON.stringify({
    provider_id: "kimi", model_id: model, display_name: null, lifecycle: null,
    max_input_tokens: null, max_tokens: null,
    thinking: { supported: true, choices: ["adaptive"] },
    reasoning_effort: { supported: true, choices: [effort] },
  }), { status: 200, headers: { "content-type": "application/json" } });

  await renderSelected("kimi-k2");
  await act(async () => buttonByText(t("settings.readAnthropicCapabilities")).click());
  if (change === "model") {
    await renderSelected("glm-latest");
  } else {
    await act(async () => store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.providers", [{ provider: "kimi", provider_model: "new-model" }]));
  }
  expect(buttonByText(t("settings.readAnthropicCapabilities")).disabled).toBe(false);
  await act(async () => buttonByText(t("settings.readAnthropicCapabilities")).click());
  const before = draftOperations(store());
  await act(async () => {
    if (oldFailure) pending[0]!.reject(new Error("old request failed"));
    else pending[0]!.resolve(response("kimi-k2", "max"));
  });
  expect(container.textContent).not.toContain(t("settings.adoptSuggestions"));
  expect(container.textContent).not.toContain(t("common.readFailed"));
  expect(buttonByText(t("settings.readAnthropicCapabilities")).disabled).toBe(true);
  expect(draftOperations(store())).toEqual(before);

  const selected = change === "model" ? "glm-latest" : "kimi-k2";
  await act(async () => pending[1]!.resolve(response(change === "model" ? selected : "new-model", "high")));
  expect(buttonByText(t("settings.readAnthropicCapabilities")).disabled).toBe(false);
  await act(async () => buttonByText(t("settings.adoptSuggestions")).click());
  expect(projectCollection(store(), "llm.models").find((model) => model.id === selected)!.value.adapter_options).toEqual({
    choices: { thinking: ["adaptive"], reasoning_effort: ["high"] },
  });
});

// ---------------------------------------------------------------------------
// LLM Providers page
// ---------------------------------------------------------------------------

describe("LlmProvidersPage", () => {
  it("changes an endpoint proxy in the shared draft while preserving connection fields", async () => {
    const endpoint = {
      base_url: "https://example.test/v1", headers: { "X-Route": "static" },
      network: { mode: "override", https_proxy: "http://proxy:8000" },
    };
    store().setValue(PROVIDERS, "llm.providers.kimi.endpoints", { "openai-chat": endpoint });
    await act(async () => root.render(<LlmProvidersPage />));
    await selectObjectRow("kimi");
    const disclosure = [...container.querySelectorAll("button")].find((node) => node.textContent === t("settings.entrypointProxy"))!;
    await act(async () => disclosure.click());
    const mode = disclosure.parentElement!.querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      mode.value = "direct";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const provider = projectCollection(store(), "llm.providers").find((item) => item.id === "kimi")!;
    expect(provider.value.api_key_envs).toEqual(["KIMI_API_KEY"]);
    expect(provider.value.endpoints).toEqual({ "openai-chat": { ...endpoint, network: { mode: "direct" } } });
    expect(draftOperations(store())).toEqual([{
      op: "set", source_id: PROVIDERS, path: "llm.providers.kimi.endpoints",
      value: provider.value.endpoints,
    }]);
  });

  it("adds an API endpoint while preserving the shared credential and existing endpoint", async () => {
    await act(async () => root.render(<LlmProvidersPage />));
    await selectObjectRow("kimi");
    const mode = container.querySelector<HTMLSelectElement>(`select[aria-label="${t("settings.addApiMode")}"]`)!;
    await act(async () => { mode.value = "openai-responses"; mode.dispatchEvent(new Event("change", { bubbles: true })); });
    const url = container.querySelector<HTMLInputElement>('input[aria-label="openai-responses Base URL"]')!;
    await act(async () => setInputValue(url, "https://example.test/responses"));
    await act(async () => url.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    const provider = projectCollection(store(), "llm.providers").find((item) => item.id === "kimi")!;
    expect(provider.value.api_key_envs).toEqual(["KIMI_API_KEY"]);
    expect(provider.value.endpoints).toEqual({
      "openai-chat": { base_url: "https://api.moonshot.cn/v1" },
      "openai-responses": { base_url: "https://example.test/responses" },
    });
    expect(draftOperations(store())).toHaveLength(1);
  });
  it("delete modal lists referencing models and confirm stages the subtree delete", async () => {
    await act(async () => {
      root.render(<LlmProvidersPage />);
    });
    await flush();

    // The list shows both projected providers; select kimi.
    const kimiItem = [...container.querySelectorAll("aside button")].find((item) =>
      item.textContent?.includes("kimi"),
    );
    await act(async () => {
      (kimiItem as HTMLButtonElement).click();
    });
    await flush();

    await act(async () => {
      buttonByText(t("settings.delete")).click();
    });
    await flush();

    // The modal names the referencing model chains before anything is staged.
    expect(container.textContent).toContain("llm.models.kimi-k2.providers");
    expect(container.textContent).toContain("llm.models.glm-latest.providers");
    expect(draftOperations(store())).toEqual([]);

    const modal = container.querySelector(".fixed.inset-0");
    const confirm = [...(modal?.querySelectorAll("button") ?? [])].find(
      (item) => item.textContent?.trim() === t("settings.delete"),
    );
    await act(async () => {
      (confirm as HTMLButtonElement).click();
    });
    await flush();

    expect(draftOperations(store())).toEqual([
      { op: "delete", source_id: PROVIDERS, path: "llm.providers.kimi" },
    ]);
  });

  it("credential editor stages dotenv set/delete and never writes the mask back", async () => {
    await act(async () => {
      root.render(<LlmProvidersPage />);
    });
    await flush();
    await selectObjectRow("kimi");
    expect(container.textContent).toContain("KIMI_API_KEY");
    expect(container.textContent).not.toContain("sk-");

    // Set a new value through the inline credential editor.
    await act(async () => {
      buttonByText(t("settings.setValue")).click();
    });
    await flush();
    const input = container.querySelector(
      `input[aria-label="${t("settings.newValueFor", { name: "KIMI_API_KEY" })}"]`,
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "sk-new-secret");
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    await flush();
    expect(draftOperations(store())).toEqual([
      { op: "set", source_id: "dotenv", path: "KIMI_API_KEY", value: "sk-new-secret" },
    ]);

    // The masked placeholder never becomes a draft value.
    store().setValue("dotenv", "KIMI_API_KEY", "<redacted>");
    expect(draftOperations(store())).toEqual([
      { op: "set", source_id: "dotenv", path: "KIMI_API_KEY", value: "sk-new-secret" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// LLM Models page
// ---------------------------------------------------------------------------

describe("LlmModelsPage", () => {
  it("shows the nominal window and links to the global budget without editing the model", async () => {
    await renderSelected("kimi-k2");
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${t("settings.contextWindowTokens")}"]`)!;
    expect(input.value).toBe("1000000");
    await act(async () => buttonByText(t("settings.configureTheGlobalWindowLimit")).click());
    expect(useSettingsUiStore.getState().page).toBe("context");
    expect(draftOperations(store())).toEqual([]);
  });

  it.each([true, false])("confirms adapter switching with retain=%s before staging the result", async (retain) => {
    const raw = makeCatalog();
    const llm = (raw.rules as Record<string, JsonValue>).llm as Record<string, JsonValue>;
    (llm.adapters as JsonValue[]).push({
      id: "minimax", api_mode: "openai-chat", runtime_available: true, variants: [], common_options: [
        { id: "thinking", value_kind: "enum", choices: ["adaptive", "disabled"] },
        { id: "reasoning_effort", value_kind: "string", choices: [] },
        { id: "extra_body", value_kind: "object", choices: [] },
      ],
    });
    const adapterField = (raw.fields as JsonObject[]).find((field) => field.path === "llm.models.*.adapter")!;
    (adapterField.choices as JsonValue[]).push({ value: "minimax", label: "MiniMax" });
    store().applySnapshots({ saved: makeSaved(), active: makeSaved(), catalogRaw: raw, presets: [] });
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.adapter_options", {
      thinking: "enabled", choices: { thinking: ["enabled", "disabled"], reasoning_effort: ["high"] },
      extra_body: { extension: true },
    });
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.reasoning_effort", "high");
    await renderSelected("kimi-k2");
    const before = draftOperations(store());
    const adapter = container.querySelector<HTMLSelectElement>(`select[aria-label="${t("settings.adapter")}"]`)!;
    await act(async () => { adapter.value = "minimax"; adapter.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(draftOperations(store())).toEqual(before);
    const checkbox = [...container.querySelectorAll("label")].find((label) => label.textContent?.includes("保留目标 adapter"))!.querySelector("input")!;
    expect(checkbox.checked).toBe(true);
    if (!retain) await act(async () => checkbox.click());
    await act(async () => buttonByText(t("settings.switchAdapter")).click());
    const model = projectCollection(store(), "llm.models").find((item) => item.id === "kimi-k2")!;
    expect(model.value.adapter).toBe("minimax");
    expect(model.value.adapter_options).toEqual(retain ? { choices: { thinking: ["disabled"], reasoning_effort: ["high"] } } : undefined);
    expect(model.value.reasoning_effort).toBe(retain ? "high" : undefined);
    expect(model.value.providers).toEqual([{ provider: "kimi", provider_model: "kimi-k2" }]);
  });

  it("edits effort candidates independently and requires an explicit selection after removal", async () => {
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.adapter", "openai-chat");
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.adapter_options", { choices: { reasoning_effort: ["high"] } });
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.reasoning_effort", "high");
    await renderSelected("kimi-k2");
    const candidates = container.querySelector<HTMLInputElement>('input[aria-label="choices.reasoning_effort"]')!;
    await act(async () => setInputValue(candidates, "xhigh, max, xhigh"));
    await act(async () => candidates.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(container.textContent).not.toContain("invalid selected effort");
    expect(projectCollection(store(), "llm.models").find((item) => item.id === "kimi-k2")!.value.reasoning_effort).toBeUndefined();
    const choice = container.querySelector<HTMLSelectElement>(`select[aria-label="${t("settings.reasoningEffort")}"]`)!;
    await act(async () => { choice.value = "max"; choice.dispatchEvent(new Event("change", { bubbles: true })); });
    const model = projectCollection(store(), "llm.models").find((item) => item.id === "kimi-k2")!;
    expect(model.value.adapter_options).toEqual({ choices: { reasoning_effort: ["xhigh", "max"] } });
    expect(model.value.reasoning_effort).toBe("max");
    expect(container.textContent).not.toContain("当前档位不在候选列表中");
  });

  it("keeps configured-only models editable behind the availability filter", async () => {
    const raw = makeCatalog();
    const llm = (raw.rules as Record<string, JsonValue>).llm as Record<string, JsonValue>;
    (llm.adapters as JsonValue[]).push({ id: "anthropic-messages", api_mode: "anthropic-messages", runtime_available: false, common_options: [], variants: [] });
    store().applySnapshots({ saved: makeSaved(), active: makeSaved(), catalogRaw: raw, presets: [] });
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.claude-latest", { family: "Claude", adapter: "anthropic-messages", providers: [] });
    const select = vi.fn();
    await act(async () => root.render(<ModelSelectionList models={projectCollection(store(), "llm.models")} value={null} onSelect={select} />));
    expect(container.textContent).not.toContain("claude-latest");
    const toggle = [...container.querySelectorAll("label")].find((label) => label.textContent?.includes(t("settings.notCallable")))!.querySelector("input")!;
    await act(async () => toggle.click());
    await act(async () => buttonByText("claude-latest").click());
    expect(select).toHaveBeenCalledWith("claude-latest");
  });
  it("clears dependent adapter options when the user changes their required mode", async () => {
    const raw = makeCatalog();
    const llm = (raw.rules as Record<string, JsonValue>).llm as Record<string, JsonValue>;
    (llm.adapters as JsonValue[]).push({
      id: "anthropic-messages", api_mode: "anthropic-messages", runtime_available: true,
      common_options: [
        { id: "thinking", value_kind: "enum", choices: ["enabled", "disabled"], source: "api-mode" },
        { id: "thinking_budget_tokens", value_kind: "integer", minimum: 1024, source: "api-mode", requires: { thinking: ["enabled"] } },
      ], variants: [],
    });
    store().applySnapshots({ saved: makeSaved(), active: makeSaved(), catalogRaw: raw, presets: [] });
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.adapter", "anthropic-messages");
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.adapter_options", { thinking: "enabled", thinking_budget_tokens: 2048 });
    await renderSelected("kimi-k2");
    const mode = container.querySelector<HTMLSelectElement>('select[aria-label="thinking"]')!;
    await act(async () => {
      mode.value = "disabled";
      mode.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const model = projectCollection(store(), "llm.models").find((item) => item.id === "kimi-k2")!;
    expect(model.value.adapter_options).toEqual({ thinking: "disabled" });
    expect(container.querySelector('input[aria-label="thinking_budget_tokens"]')).toBeNull();
  });
  async function choose(label: string, value: string): Promise<void> {
    const select = container.querySelector(`.fixed select[aria-label="${label}"]`) as HTMLSelectElement;
    expect(select).not.toBeNull();
    await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
  }

  async function fill(label: string, value: string): Promise<void> {
    const input = container.querySelector(`.fixed input[aria-label="${label}"]`) as HTMLInputElement;
    expect(input).not.toBeNull();
    await act(async () => setInputValue(input, value));
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  }

  async function confirm(text: string): Promise<void> {
    const button = [...container.querySelectorAll<HTMLButtonElement>(".fixed button")].find((item) => item.textContent?.trim() === text);
    expect(button).toBeDefined();
    expect(button!.disabled).toBe(false);
    await act(async () => button!.click());
  }

  async function createModel(id: string, family: string, isNew = false): Promise<void> {
    await act(async () => (container.querySelector(`button[aria-label="${t("settings.newModel")}"]`) as HTMLButtonElement).click());
    await fill(t("settings.modelId"), id);
    await choose(t("settings.family"), isNew ? "__new__" : family);
    if (isNew) await fill(t("settings.newFamilyName"), family);
    await choose(t("settings.adapter"), "kimi");
    await fill(t("settings.providerModel"), `remote-${id}`);
    await confirm("创建");
  }

  it("creates a family, renames its first draft model, and shares the file until its last model is removed", async () => {
    await act(async () => root.render(<LlmModelsPage />));
    const source = "project:configs/llm/models/qwen.toml";
    await createModel("qwen-latest", "Qwen", true);
    await act(async () => buttonByText(t("settings.rename")).click());
    await fill(t("settings.newIdPlaceholder"), "qwen-pro");
    await confirm("重命名");
    expect(draftOperations(store())).toContainEqual({ op: "create_source", source_id: source });
    expect(draftOperations(store()).some((op) => "path" in op && op.path.includes("qwen-latest"))).toBe(false);

    await createModel("qwen-flash", "Qwen");
    const operations = draftOperations(store());
    expect(operations.filter((op) => op.op === "create_source")).toEqual([{ op: "create_source", source_id: source }]);
    expect(operations.filter((op) => op.op === "set").map((op) => [op.source_id, op.path])).toEqual([
      [source, "llm.models.qwen-flash"], [source, "llm.models.qwen-pro"],
    ]);
    await act(async () => buttonByText(t("settings.delete")).click());
    await confirm("删除");
    expect(draftOperations(store())).toContainEqual({ op: "create_source", source_id: source });
    await renderSelected("qwen-pro");
    await act(async () => buttonByText(t("settings.delete")).click());
    await confirm("删除");
    expect(draftOperations(store())).toEqual([]);
  });

  it("appends to an existing family and reuses an empty model file without creating it", async () => {
    const saved = makeSaved();
    const source = "project:configs/llm/models/qwen.toml";
    saved.sources.push({ id: source, kind: "project_toml", path: "configs/llm/models/qwen.toml", exists: true, writable: true, values: {} });
    store().applySnapshots({ saved, active: saved, catalogRaw: makeCatalog(), presets: [] });
    await act(async () => root.render(<LlmModelsPage />));
    await createModel("kimi-new", "Kimi");
    await createModel("qwen-latest", "Qwen", true);
    const operations = draftOperations(store());
    expect(operations.every((op) => op.op === "set")).toBe(true);
    expect(operations).toEqual(expect.arrayContaining([
      expect.objectContaining({ source_id: MODELS_KIMI_SOURCE, path: "llm.models.kimi-new" }),
      expect.objectContaining({ source_id: source, path: "llm.models.qwen-latest" }),
    ]));
  });

  it("selects adapters independently and offers only compatible providers", async () => {
    store().setValue(PROVIDERS, "llm.providers.chat", { endpoints: { "openai-chat": { base_url: "https://example.test/v1" } } });
    await act(async () => root.render(<LlmModelsPage />));
    await act(async () => (container.querySelector(`button[aria-label="${t("settings.newModel")}"]`) as HTMLButtonElement).click());
    await choose(t("settings.adapter"), "openai-chat");
    const provider = container.querySelector(`.fixed select[aria-label="${t("settings.provider")}"]`) as HTMLSelectElement;
    expect([...provider.options].filter((option) => option.value !== "").map((option) => option.value)).toEqual(["chat", "kimi"]);
    await choose(t("settings.adapter"), "kimi");
    expect(provider.value).toBe("chat");
    expect((container.querySelector(`.fixed select[aria-label="${t("settings.adapter")}"]`) as HTMLSelectElement).value).toBe("kimi");
    await confirm("取消");
    expect(draftOperations(store()).every((op) => op.op === "set" && op.path.startsWith("llm.providers."))).toBe(true);
  });

  it("the provider chain picker includes providers created in the same draft", async () => {
    store().setValue(PROVIDERS, "llm.providers.drafty", {
      enabled: false,
      endpoints: { "openai-chat": { base_url: "https://example.test/v1" } },
      base_url: "https://draft.example.com/v1",
      api_key_envs: ["DRAFTY_API_KEY"],
    });
    await renderSelected("kimi-k2");

    const select = container.querySelector(
      'select[aria-label="Provider 1"]',
    ) as HTMLSelectElement;
    const labels = [...select.options].map((option) => option.textContent);
    expect(labels).toContain("drafty");
  });

  it("rename with references stages the move and rewrites the task chain", async () => {
    store().setValue(TASKS, "llm.tasks.default.reasoning_efforts", {
      "glm-latest": "high",
    });
    await renderSelected("glm-latest");
    await act(async () => {
      buttonByText(t("settings.rename")).click();
    });
    await flush();

    // References are listed before anything is staged.
    expect(container.textContent).toContain("llm.tasks.default.models");
    const input = container.querySelector(
      `input[aria-label="${t("settings.newIdPlaceholder")}"]`,
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "glm-latest-2");
    });
    const rename = [...container.querySelectorAll(".fixed.inset-0 button")].find(
      (item) => item.textContent?.trim() === t("settings.rename"),
    );
    await act(async () => {
      (rename as HTMLButtonElement).click();
    });
    await flush();

    const operations = draftOperations(store());
    expect(operations).toContainEqual({
      op: "delete",
      source_id: MODELS_GLM_SOURCE,
      path: "llm.models.glm-latest",
    });
    expect(operations).toContainEqual({
      op: "set",
      source_id: TASKS,
      path: "llm.tasks.default.models",
      value: ["kimi-k2", "glm-latest-2"],
    });
    expect(operations).toContainEqual({
      op: "set",
      source_id: TASKS,
      path: "llm.tasks.default.reasoning_efforts",
      value: { "glm-latest-2": "high" },
    });
    const create = operations.find(
      (operation) =>
        operation.op === "set" && operation.path === "llm.models.glm-latest-2",
    );
    expect(create).toBeDefined();
    expect(create?.op === "set" && create.value).toMatchObject({
      adapter: "kimi",
    });
  });

  it("models can be deleted or renamed according to the collection policy", async () => {
    await renderSelected("kimi-k2");
    const deleteButton = buttonByText(t("settings.delete"));
    const renameButton = buttonByText(t("settings.rename"));
    expect(deleteButton.disabled).toBe(false);
    expect(renameButton.disabled).toBe(false);
  });

  it("labels the capabilities field distinctly from its section heading", async () => {
    await renderSelected("kimi-k2");
    const exactDivs = (text: string) =>
      [...container.querySelectorAll("div")].filter(
        (node) => node.textContent === text,
      );
    // One section heading only; the field row carries the more specific label.
    expect(container.textContent).toContain(t("settings.featureCapabilities"));
    expect(exactDivs("模型能力")).toHaveLength(1);
  });

  it("opens the highest-ranked family model from unselected overview, shows summary in header, and stages set/delete for summary and order", async () => {
    const geminiSource = "project:configs/llm/models/gemini.toml";
    store().createSource(geminiSource);
    store().setValue(geminiSource, "llm.models.gemini-hydrogen", {
      family: "Gemini",
      summary: "高速轻量 · 日常高频执行",
      order: 30,
      adapter: "kimi",
      providers: [{ provider: "kimi", provider_model: "gemini-4-hydrogen" }],
    });
    store().setValue(geminiSource, "llm.models.gemini-carbon", {
      family: "Gemini",
      summary: "重型旗舰 · 深度长程推理",
      order: 10,
      adapter: "kimi",
      providers: [{ provider: "kimi", provider_model: "gemini-4-carbon" }],
    });

    await act(async () => root.render(<LlmModelsPage />));
    await flush();

    // Clicking the Gemini overview pill opens gemini-carbon (order 10) instead of alphabetical hydrogen
    const geminiPill = [...container.querySelectorAll<HTMLButtonElement>("main button")].find(
      (btn) => btn.textContent?.includes("Gemini"),
    );
    expect(geminiPill).toBeDefined();
    await act(async () => geminiPill!.click());
    await flush();

    expect(container.querySelector("main h2")?.textContent).toBe("gemini-carbon");
    expect(container.querySelector(".settings-object-header")?.textContent).toContain(
      "重型旗舰 · 深度长程推理",
    );

    // Select saved model kimi-k2 via focusPath targeting `.order` so listDisplay auto-expands
    await act(async () => {
      useSettingsUiStore.getState().navigateTo("llm-models", "llm.models.kimi-k2.order");
    });
    await flush();
    await flush();

    const disclosure = container.querySelector<HTMLDetailsElement>(
      'details[data-settings-paths*="llm.models.kimi-k2.order"]',
    )!;
    expect(disclosure.open).toBe(true);

    const summaryInput = disclosure.querySelector<HTMLInputElement>(
      'input[aria-label="定位标签"]',
    )!;
    const orderInput = disclosure.querySelector<HTMLInputElement>(
      'input[aria-label="显示顺序"]',
    )!;
    expect(summaryInput).not.toBeNull();
    expect(orderInput).not.toBeNull();

    // Stage summary (trimming surrounding whitespace) and order = 0
    await act(async () => {
      setInputValue(summaryInput, "  均衡主力 · 长上下文  ");
      setInputValue(orderInput, "0");
    });
    await act(async () => {
      summaryInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      orderInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: MODELS_KIMI_SOURCE,
      path: "llm.models.kimi-k2.summary",
      value: "均衡主力 · 长上下文",
    });
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: MODELS_KIMI_SOURCE,
      path: "llm.models.kimi-k2.order",
      value: 0,
    });

    // Clear summary and order on a saved model -> stages delete ops
    const savedWithMeta = makeSaved();
    savedWithMeta.fields["llm.models.kimi-k2.summary"] = {
      value: "旧定位",
      source: MODELS_KIMI_SOURCE,
      writable: true,
    };
    savedWithMeta.fields["llm.models.kimi-k2.order"] = {
      value: 20,
      source: MODELS_KIMI_SOURCE,
      writable: true,
    };
    const kimiSource = savedWithMeta.sources.find((s) => s.id === MODELS_KIMI_SOURCE)!;
    kimiSource.values = {
      ...kimiSource.values,
      "llm.models.kimi-k2.summary": "旧定位",
      "llm.models.kimi-k2.order": 20,
    };
    await act(async () => {
      store().reset();
      store().applySnapshots({
        saved: savedWithMeta,
        active: savedWithMeta,
        catalogRaw: makeCatalog(),
        presets: [],
      });
    });
    await flush();

    await act(async () => {
      setInputValue(summaryInput, "   ");
    });
    await act(async () => {
      summaryInput.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      disclosure
        .querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.clearOrder")}"]`)!
        .click();
    });
    expect(draftOperations(store())).toContainEqual({
      op: "delete",
      source_id: MODELS_KIMI_SOURCE,
      path: "llm.models.kimi-k2.summary",
    });
    expect(draftOperations(store())).toContainEqual({
      op: "delete",
      source_id: MODELS_KIMI_SOURCE,
      path: "llm.models.kimi-k2.order",
    });
  });
});

// ---------------------------------------------------------------------------
// LLM Task Chains page
// ---------------------------------------------------------------------------

describe("LlmTaskChainsPage", () => {
  function modalModel(id: string) {
    const row = [...container.querySelectorAll<HTMLButtonElement>(".fixed [data-slot='model-selection-list'] button")].find((item) => item.querySelector(".font-mono")?.textContent === id);
    expect(row).toBeDefined();
    return row!;
  }

  it("filters and cancels without edits; replacing one row preserves the other rows", async () => {
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.collapsed", true);
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-next", { family: "Kimi", adapter: "kimi", providers: [] });
    const prior = draftOperations(store());
    await act(async () => root.render(<LlmTaskChainsPage />));
    await selectObjectRow("default");
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Model 1"]')!;
    expect(trigger.textContent).toBe("kimi-k2");
    expect(container.querySelector(`[aria-label="${t("settings.modelFamily")}"]`)).toBeNull();
    await act(async () => trigger.click());
    expect(document.activeElement?.getAttribute("aria-label")).toBe("搜索模型");
    await act(async () => buttonByText(t("settings.ungrouped")).click());
    expect(modalModel("glm-latest").disabled).toBe(true);
    expect(draftOperations(store())).toEqual(prior);
    await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(document.activeElement).toBe(trigger);
    expect(draftOperations(store())).toEqual(prior);
    await act(async () => trigger.click());
    await act(async () => modalModel("kimi-next").click());
    expect(container.querySelector(".fixed")).toBeNull();
    expect(draftOperations(store()).filter((op) => "path" in op && op.path.startsWith("llm.tasks"))).toEqual([
      { op: "set", source_id: TASKS, path: "llm.tasks.default.models", value: ["kimi-next", "glm-latest"] },
    ]);
  });

  it("appends a draft model once and stages its family file and task reference together", async () => {
    const source = "project:configs/llm/models/qwen.toml";
    store().createSource(source);
    store().setValue(source, "llm.models.qwen-latest", { family: "Qwen", adapter: "kimi", providers: [{ provider: "kimi", provider_model: "remote-qwen" }] });
    await act(async () => root.render(<LlmTaskChainsPage />));
    await selectObjectRow("default");
    await act(async () => buttonByText(t("settings.addModel")).click());
    expect(modalModel("kimi-k2").disabled).toBe(true);
    await act(async () => modalModel("qwen-latest").click());
    expect(container.querySelector('button[aria-label="Model 3"]')?.textContent).toBe("qwen-latest");
    const operations = draftOperations(store());
    expect(operations[0]).toEqual({ op: "create_source", source_id: source });
    expect(operations).toContainEqual({ op: "set", source_id: TASKS, path: "llm.tasks.default.models", value: ["kimi-k2", "glm-latest", "qwen-latest"] });
    expect(operations.filter((op) => "path" in op && op.path === "llm.models.qwen-latest")).toHaveLength(1);
    await act(async () => buttonByText(t("settings.addModel")).click());
    expect(modalModel("qwen-latest").disabled).toBe(true);
  });

  it("requires an explicit first model and keeps it selected when filtering candidates", async () => {
    await act(async () => root.render(<LlmTaskChainsPage />));
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${t("settings.newTaskChain")}"]`)!.click());
    const id = container.querySelector<HTMLInputElement>(".fixed input:not([aria-label='搜索模型'])")!;
    await act(async () => setInputValue(id, "new-task"));
    const create = [...container.querySelectorAll<HTMLButtonElement>(".fixed button")].find((item) => item.textContent?.trim() === t("settings.create"))!;
    expect(create.disabled).toBe(true);
    await act(async () => buttonByText(t("settings.ungrouped")).click());
    expect(create.disabled).toBe(true);
    expect(draftOperations(store())).toEqual([]);
    await act(async () => modalModel("glm-latest").click());
    await act(async () => buttonByText("Kimi").click());
    expect(container.querySelector(".fixed")?.textContent).toContain("首模型：glm-latest");
    expect(create.disabled).toBe(false);
    await act(async () => create.click());
    expect(draftOperations(store())).toEqual([{ op: "set", source_id: TASKS, path: "llm.tasks.new-task", value: { models: ["glm-latest"] } }]);
  });

  it("move buttons reorder the chain and stage one models draft", async () => {
    await act(async () => {
      root.render(<LlmTaskChainsPage />);
    });
    await flush();
    await selectObjectRow("default");
    const moveDown = container.querySelector(
      `button[aria-label="${t("settings.moveDown")}"]`,
    ) as HTMLButtonElement;
    expect(moveDown.disabled).toBe(false);
    await act(async () => {
      moveDown.click();
    });
    await flush();

    expect(draftOperations(store())).toEqual([
      {
        op: "set",
        source_id: TASKS,
        path: "llm.tasks.default.models",
        value: ["glm-latest", "kimi-k2"],
      },
    ]);
  });

  it("the used-by section lists phase bindings and consumers read-only", async () => {
    store().setValue("project:tinysoul.toml", "loop.cycle.phase1_task_profile", "default");
    await act(async () => {
      root.render(<LlmTaskChainsPage />);
    });
    await flush();
    await selectObjectRow("default");
    expect(container.textContent).toContain(t("settings.usedBy"));
    expect(container.textContent).toContain("loop.cycle.phase1_task_profile");
  });

  it("stages allow_effort_override, per-model reasoning_efforts baselines, and prunes orphan keys on model removal", async () => {
    const saved = makeSaved();
    saved.fields["llm.models.kimi-k2.reasoning_effort"] = {
      value: "high",
      source: MODELS_KIMI_SOURCE,
      writable: true,
    };
    saved.fields["llm.models.kimi-k2.adapter_options.choices.reasoning_effort"] = {
      value: ["low", "medium", "high"],
      source: MODELS_KIMI_SOURCE,
      writable: true,
    };
    saved.fields["llm.tasks.default.reasoning_efforts"] = {
      value: { "kimi-k2": "medium" },
      source: TASKS,
      writable: true,
    };
    saved.sources.find((s) => s.id === TASKS)!.values["llm.tasks.default.reasoning_efforts"] = {
      "kimi-k2": "medium",
    };
    store().applySnapshots({ saved, active: saved, catalogRaw: makeCatalog(), presets: [] });

    await act(async () => {
      root.render(<LlmTaskChainsPage />);
    });
    await flush();
    await selectObjectRow("default");

    // `kimi-k2` has declared effort choices -> select is rendered; `glm-latest` has none -> select omitted.
    const kimiSelect = container.querySelector<HTMLSelectElement>(
      `select[aria-label="${t("settings.taskChainModelEffortLabel", { model: "kimi-k2" })}"]`,
    );
    const glmSelect = container.querySelector<HTMLSelectElement>(
      `select[aria-label="${t("settings.taskChainModelEffortLabel", { model: "glm-latest" })}"]`,
    );
    expect(kimiSelect).not.toBeNull();
    expect(glmSelect).toBeNull();
    expect(kimiSelect!.value).toBe("medium");
    expect(kimiSelect!.options[0]?.textContent).toBe(
      t("settings.taskChainEffortDefault", { effort: "高" }),
    );

    // Toggle `allow_effort_override` on
    const overrideSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"]',
    )!;
    expect(overrideSwitch.getAttribute("aria-checked")).toBe("false");
    await act(async () => overrideSwitch.click());
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: TASKS,
      path: "llm.tasks.default.allow_effort_override",
      value: true,
    });

    // Change baseline effort to `low`
    await act(async () => {
      kimiSelect!.value = "low";
      kimiSelect!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: TASKS,
      path: "llm.tasks.default.reasoning_efforts",
      value: { "kimi-k2": "low" },
    });

    // Removing `kimi-k2` from the chain prunes its `reasoning_efforts` entry and emits a clean `delete`
    const firstRow = container.querySelector('[aria-label="模型位置 1"]')!;
    const removeBtn = firstRow.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("common.remove")}"]`,
    )!;
    await act(async () => removeBtn.click());
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: TASKS,
      path: "llm.tasks.default.models",
      value: ["glm-latest"],
    });
    expect(draftOperations(store())).toContainEqual({
      op: "delete",
      source_id: TASKS,
      path: "llm.tasks.default.reasoning_efforts",
    });
  });
});

describe("shared model candidate list", () => {
  it("groups all candidates and exposes collapsed entries through search or the switch without choosing", async () => {
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-old", { family: "Kimi", collapsed: true });
    const select = vi.fn();
    await act(async () => root.render(<ModelSelectionList models={projectCollection(store(), "llm.models")} value="kimi-old" onSelect={select} />));
    expect(container.textContent).not.toContain("kimi-old");
    expect(container.textContent).toContain(t("settings.ungrouped"));
    const search = container.querySelector<HTMLInputElement>(`input[aria-label="${t("settings.searchModels")}"]`)!;
    await act(async () => setInputValue(search, "kimi-old"));
    expect(container.textContent).toContain("kimi-old");
    expect(container.textContent).toContain(t("settings.collapsedByDefault"));
    await act(async () => buttonByText(t("settings.ungrouped")).click());
    expect(container.textContent).toContain("没有匹配的模型");
    expect(select).not.toHaveBeenCalled();
    await act(async () => { setInputValue(search, ""); buttonByText(t("settings.all")).click(); });
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => buttonByText("kimi-old").click());
    expect(select).toHaveBeenCalledExactlyOnceWith("kimi-old");
  });

  it("orders models by family, non-negative order rank, then ID, and matches summary in search and picker triggers", async () => {
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-flash", {
      family: "Kimi",
      summary: "高速轻量 · 低延迟执行",
      order: 30,
      adapter: "kimi",
      providers: [],
    });
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-pro", {
      family: "Kimi",
      summary: "重型旗舰 · 深度推理",
      order: 10,
      adapter: "kimi",
      providers: [],
    });
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-archived", {
      family: "Kimi",
      summary: "归档编码专精",
      order: 20,
      collapsed: true,
      adapter: "kimi",
      providers: [],
    });
    // kimi-k2 in makeSaved() has family="Kimi" and no `order`, so it sorts after ranked Kimi models;
    // glm-latest has family="" (ungrouped), so it sorts after all named families.
    await act(async () =>
      root.render(
        <ModelSelectionList
          models={projectCollection(store(), "llm.models")}
          value="kimi-pro"
          onSelect={() => undefined}
        />,
      ),
    );

    const renderedIds = () =>
      [...container.querySelectorAll("[data-slot='model-selection-list'] span.font-mono")].map(
        (el) => el.textContent,
      );
    expect(renderedIds()).toEqual(["kimi-pro", "kimi-flash", "kimi-k2", "glm-latest"]);
    expect(container.textContent).toContain("重型旗舰 · 深度推理");
    expect(container.textContent).toContain("高速轻量 · 低延迟执行");

    // Searching by summary keyword finds both visible and collapsed models
    const search = container.querySelector<HTMLInputElement>(
      `input[aria-label="${t("settings.searchModels")}"]`,
    )!;
    await act(async () => setInputValue(search, "编码专精"));
    expect(renderedIds()).toEqual(["kimi-archived"]);

    // Task chain ModelPicker trigger displays selected model summary inline
    store().setValue(MODELS_KIMI_SOURCE, "llm.models.kimi-k2.summary", "均衡主力 · 长上下文");
    await act(async () => root.render(<LlmTaskChainsPage />));
    await selectObjectRow("default");
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Model 1"]')!;
    expect(trigger.textContent).toContain("kimi-k2");
    expect(trigger.textContent).toContain("均衡主力 · 长上下文");
  });
});
