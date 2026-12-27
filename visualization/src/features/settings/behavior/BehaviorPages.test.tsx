// @vitest-environment jsdom
import { localizeField, protocolText, t } from "../../../i18n";
/**
 * Behavior & Invocation page tests (F2-C): phase bindings stage reference
 * edits against the draft-aware task-chain collection; the Actions page reads
 * the generation catalog per scenario without touching the draft and edits
 * model-use bindings per consumer; the Search Policies page stages the
 * retrieval map atom preserving other actions; Loop budgets and Reflection edit
 * their scalar fields with range checks.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import configContext from "../../../../test/fixtures/contracts/config-context.json";
import contextOverview from "../../../../test/fixtures/contracts/context-overview.json";
import type {
  ConfigCatalog,
  Configuration,
  JsonValue,
} from "../../../api/v2/types";
import {
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  queryOf,
  resetAppStores,
  wireConnectedStores,
} from "../../../app/testing";
import { draftOperations, useConfigDraftStore } from "../draft/store";
import { pageForPath } from "../pages";
import { useSettingsUiStore } from "../uiStore";
import { ActionsPage } from "./ActionsPage";
import { PhaseBindingsPage } from "./PhaseBindingsPage";
import { ContextPage } from "../editors/ContextPage";
import { ReflectionPage } from "./ReflectionPage";
import { SearchPoliciesPage } from "./SearchPoliciesPage";
import { SettingsField } from "../editors/draftCompositeControls";
import { resetActionsViewCache } from "./useActionsView";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const TINYSOUL = "project:tinysoul.toml";
const TASKS = "project:configs/llm/tasks.toml";
const SERVICES = "project:configs/infra/model_services.toml";
const ROUTING = "project:configs/action/routing.toml";
const RETRIEVAL = "project:configs/action/retrieval.toml";

function makeCatalog(): ConfigCatalog {
  const field = (
    path: string,
    valueKind: string,
    extra: Record<string, unknown> = {},
  ) => ({
    path,
    surface: "behavior",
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
      field("loop.cycle.phase1_task_profile", "reference", {
        reference: { collection: "llm.tasks" },
      }),
      field("loop.cycle.phase2_task_profile", "reference", {
        reference: { collection: "llm.tasks" },
      }),
      field("loop.user.max_cycles", "integer", { min: 1, max: 64 }),
      field("reflection.home.max_cycles", "integer"),
      field("reflection.memory.max_cycles", "integer"),
      field("context.max_image_bytes", "integer"),
      field("context.max_window_tokens", "integer"),
      field("context.reserved_overhead_tokens", "integer"),
      field("session.context.mode", "enum"),
      field("session.context.pool_share", "number"),
      field("context.compression_trigger_ratio", "number"),
      field("context.compression_target_ratio", "number"),
      field("context.trace.mode", "enum"),
      field("context.trace.pool_share", "number"),
      field("context.trace.chunk_tokens", "integer", { importance: "advanced" }),
      field("context.trace_branch_factor", "integer", { importance: "advanced" }),
      field("context.trace_min_hot_entries", "integer", { importance: "advanced" }),
      field("context.max_trace_inspect_chars", "integer", { importance: "advanced" }),
      field("context.plan_max_tokens", "integer"),
      field("context.plan_target_ratio", "number"),
      field("agent.timezone", "string", { surface: "behavior" }),
      field("reflection.schedule.enabled", "boolean"),
      field("reflection.schedule.daily_time", "string"),
      field("reflection.archive_root", "string", { importance: "advanced" }),
      field("reflection.archived_workspace_retention_days", "integer"),
      field("reflection.archived_trash_retention_days", "integer"),
      field("action.models.bindings", "object_list", { surface: "action_routing" }),
      field("action.retrieval", "object", { surface: "action_routing" }),
    ],
    document_fields: [],
    rules: { llm: { adapters: [] } },
  } as unknown as ConfigCatalog;
}

const SAVED_BINDINGS: Record<string, JsonValue>[] = [
  {
    consumer: "home.search.select",
    implementation: "llm_task",
    target: { task_profile: "default" },
  },
  {
    consumer: "home.search.rerank",
    implementation: "llm_task",
    target: { task_profile: "default" },
  },
];

const SAVED_RETRIEVAL: Record<string, JsonValue> = {
  "home.search": {
    sources: ["query", "refs"],
    operations: ["select"],
    max_steps: 8,
    query: { channels: ["lexical"] },
    page: { max_items: 50, max_chars: 8000 },
  },
  "memory.search": {
    sources: ["query"],
    operations: ["select", "rerank"],
    query: { channels: ["lexical"] },
  },
};

function makeSaved(): Configuration {
  const fields: Record<string, { value: JsonValue; source: string }> = {
    "loop.cycle.phase1_task_profile": { value: "default", source: TINYSOUL },
    "loop.cycle.phase2_task_profile": { value: "default", source: TINYSOUL },
    "loop.user.max_cycles": { value: 8, source: TINYSOUL },
    "reflection.home.max_cycles": { value: 4, source: TINYSOUL },
    "reflection.memory.max_cycles": { value: 4, source: TINYSOUL },
    "context.max_image_bytes": { value: 1_000_000, source: TINYSOUL },
    "context.max_window_tokens": { value: 100_000, source: TINYSOUL },
    "context.reserved_overhead_tokens": { value: 16_384, source: TINYSOUL },
    "session.context.mode": { value: "pool_share", source: TINYSOUL },
    "session.context.pool_share": { value: 0.25, source: TINYSOUL },
    "context.compression_trigger_ratio": { value: 0.8, source: TINYSOUL },
    "context.compression_target_ratio": { value: 0.5, source: TINYSOUL },
    "context.trace.mode": { value: "pool_share", source: TINYSOUL },
    "context.trace.pool_share": { value: 0.6, source: TINYSOUL },
    "context.trace.chunk_tokens": { value: 4_096, source: TINYSOUL },
    "context.trace_branch_factor": { value: 4, source: TINYSOUL },
    "context.trace_min_hot_entries": { value: 2, source: TINYSOUL },
    "context.max_trace_inspect_chars": { value: 8000, source: TINYSOUL },
    "context.plan_max_tokens": { value: 2048, source: TINYSOUL },
    "context.plan_target_ratio": { value: 0.7, source: TINYSOUL },
    "agent.timezone": { value: "UTC", source: TINYSOUL },
    "reflection.schedule.enabled": { value: true, source: TINYSOUL },
    "reflection.schedule.daily_time": { value: "00:15", source: TINYSOUL },
    "reflection.archive_root": { value: "archive", source: TINYSOUL },
    "reflection.archived_workspace_retention_days": { value: 90, source: TINYSOUL },
    "reflection.archived_trash_retention_days": { value: 14, source: TINYSOUL },
    "llm.tasks.default.models": { value: ["m1"], source: TASKS },
    "llm.tasks.vision.models": { value: ["m1"], source: TASKS },
    "infra.model_services.uses": {
      value: [
        { id: "decision_default", kind: "decision", model_id: "decision" },
        { id: "embed_default", kind: "embedding", model_id: "embed" },
      ],
      source: SERVICES,
    },
    "home.search.embedding_use": { value: "embed_default", source: TINYSOUL },
    "action.models.bindings": { value: SAVED_BINDINGS, source: ROUTING },
    "action.retrieval": { value: SAVED_RETRIEVAL, source: RETRIEVAL },
  };
  const sourceIds = [...new Set(Object.values(fields).map((field) => field.source))];
  return {
    view: "saved",
    generation_id: "gen_saved",
    activity: { state: "idle", can_write: true, can_reload: true, reason: "" },
    pending_reload: false,
    sources: sourceIds.map((id) => ({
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
    fields: Object.fromEntries(
      Object.entries(fields).map(([key, field]) => [
        key,
        { value: field.value, source: field.source, writable: true },
      ]),
    ),
  };
}

// ---------------------------------------------------------------------------
// Actions projection fixture (GET /v2/config/actions?scenario=)
// ---------------------------------------------------------------------------

/** Variant fixture: the select consumer's runtime binding is decision with
 * the owner default threshold expanded (simulating backend expansion). */
function actionsViewExpandedThreshold(scenario: string): Record<string, unknown> {
  const view = actionsView(scenario) as {
    actions: { id: string; model_uses?: { consumer: string; binding: unknown }[] }[];
  };
  for (const action of view.actions) {
    for (const modelUse of action.model_uses ?? []) {
      if (modelUse.consumer === "home.search.select") {
        modelUse.binding = {
          consumer: "home.search.select",
          implementation: "decision",
          target: { use: "decision_default" },
          options: { relevance_threshold: 2 },
        };
      }
    }
  }
  return view as unknown as Record<string, unknown>;
}

function actionsView(scenario: string): Record<string, unknown> {
  const searchAction = {
    id: "home.search",
    domain: "home",
    tool: { description: "Search Home resources", schema: { type: "object" } },
    semantic: {
      use_when: ["find home content"],
      avoid_when: [],
      effects: ["read"],
      examples: [],
    },
    runtime: {
      timeout_seconds: 30,
      timeout_source: "domain",
      parallel_policy: "allowed",
      hooks: { normalize: [], execute: [] },
      trace_mode: "standard",
    },
    execution: { executor: "home.search", options: {} },
    model_uses: [
      {
        consumer: "home.search.select",
        operation: "select",
        implementations: ["llm_task", "decision"],
        options: {
          llm_task: { max_output_tokens: { type: "integer", minimum: 1 } },
          decision: {
            relevance_threshold: { type: "integer", minimum: 0, maximum: 3 },
          },
        },
        embedding_owner: null,
        binding: {
          consumer: "home.search.select",
          implementation: "llm_task",
          target: { task_profile: "default" },
          options: {},
        },
      },
      {
        consumer: "home.search.rerank",
        operation: "rerank",
        implementations: [
          "llm_task",
          "decision",
          "embedding_similarity",
        ],
        options: {},
        embedding_owner: "home",
        binding: {
          consumer: "home.search.rerank",
          implementation: "llm_task",
          target: { task_profile: "default" },
          options: {},
        },
      },
    ],
    retrieval: {
      scope: { type: "string" },
      where: { type: "object" },
      sources: ["query", "refs"],
      operations: ["select"],
      query: { channels: ["lexical"] },
      steps: {
        select: { allowed_context: ["none", "current"], max_input_chars: 64000 },
      },
      max_steps: 8,
      max_snapshot_chars: 4000000,
      page: { max_items: 50, max_chars: 8000 },
    },
    visibility: { default: null, scenarios: {} },
    selection: { enabled: true, source: "default" },
    granted: true,
    supported: true,
    available: true,
    unavailable_reason: null,
    source: null,
  };
  const writeAvailable = scenario === "memory_reflection";
  const writeAction = {
    id: "memory.write",
    domain: "memory",
    tool: { description: "Write a persistent memory document" },
    semantic: { use_when: [], avoid_when: [], effects: [], examples: [] },
    runtime: {
      timeout_seconds: null,
      timeout_source: "none",
      parallel_policy: "exclusive",
      hooks: { normalize: [], execute: [] },
      trace_mode: "standard",
    },
    execution: { executor: "memory.write", options: {} },
    model_uses: [],
    retrieval: null,
    visibility: {
      default: false,
      scenarios: { memory_reflection: true },
    },
    selection: { enabled: writeAvailable, source: "visibility" },
    granted: true,
    supported: true,
    available: writeAvailable,
    unavailable_reason: writeAvailable ? null : "hidden",
    source: null,
  };
  return {
    scenario,
    domains: [
      {
        id: "home",
        description: "Home",
        selection_hint: "",
        runtime: {
          timeout_seconds: 30,
          parallel_policy: "allowed",
          hooks: { normalize: [], execute: [] },
          trace_mode: "standard",
        },
        visibility: { default: null, scenarios: {} },
        available: true,
        action_count: 1,
        source: null,
      },
      {
        id: "memory",
        description: "Memory",
        selection_hint: "",
        runtime: {
          timeout_seconds: null,
          parallel_policy: "exclusive",
          hooks: { normalize: [], execute: [] },
          trace_mode: "standard",
        },
        visibility: { default: null, scenarios: {} },
        available: true,
        action_count: 1,
        source: null,
      },
    ],
    actions: [searchAction, writeAction],
  };
}

const store = () => useConfigDraftStore.getState();

let endpoint: FakeEndpoint;
let container: HTMLDivElement;
let root: Root;

/** Re-apply snapshots with custom bindings as *saved* state (never staged). */
function applySavedBindings(bindings: Record<string, JsonValue>[]): void {
  const saved = makeSaved();
  saved.fields["action.models.bindings"] = { value: bindings, source: ROUTING, writable: true };
  store().applySnapshots({
    saved,
    active: { ...saved, view: "active", generation_id: "gen_active" },
    catalogRaw: makeCatalog(),
    presets: [],
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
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

function setSelectValue(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "value",
  )?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function pressEnter(input: HTMLElement): void {
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(text),
  );
  expect(button, `button containing "${text}"`).toBeDefined();
  return button as HTMLButtonElement;
}

beforeEach(() => {
  resetAppStores();
  resetActionsViewCache();
  endpoint = new FakeEndpoint();
  endpoint.get("/v2/config/actions", (request) =>
    jsonResponse(actionsView(queryOf(request, "scenario") ?? "user")),
  );
  wireConnectedStores(endpoint, makeStatus());
  store().reset();
  store().applySnapshots({
    saved: makeSaved(),
    active: { ...makeSaved(), view: "active", generation_id: "gen_active" },
    catalogRaw: makeCatalog(),
    presets: [],
  });
  useSettingsUiStore.setState({ page: "overview", focusPath: null });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

// ---------------------------------------------------------------------------
// Phase Bindings
// ---------------------------------------------------------------------------

describe("PhaseBindingsPage", () => {
  it("selecting a chain stages the reference edit; the jump focuses the chain", async () => {
    await act(async () => {
      root.render(<PhaseBindingsPage />);
    });
    await flush();

    const select = container.querySelector(
      `select[aria-label="${t("settings.consumerTaskChain", { consumer: "loop.cycle.phase1_task_profile" })}"]`,
    ) as HTMLSelectElement;
    expect(select.value).toBe("default");
    // Draft-created chains would appear too; here both saved chains are listed.
    const labels = [...select.options].map((option) => option.value);
    expect(labels).toContain("vision");

    await act(async () => {
      setSelectValue(select, "vision");
    });
    await flush();
    expect(draftOperations(store())).toEqual([
      {
        op: "set",
        source_id: TINYSOUL,
        path: "loop.cycle.phase1_task_profile",
        value: "vision",
      },
    ]);

    await act(async () => {
      buttonByText(t("settings.openChain")).click();
    });
    expect(useSettingsUiStore.getState().page).toBe("llm-tasks");
    expect(useSettingsUiStore.getState().focusPath).toBe("llm.tasks.vision");
    await act(async () => setSelectValue(select, ""));
    expect(select.selectedOptions[0].textContent).toBe(t("settings.phaseBindings.useDefault"));
    expect(draftOperations(store())).toEqual([
      { op: "delete", source_id: TINYSOUL, path: "loop.cycle.phase1_task_profile" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Actions & Model Uses
// ---------------------------------------------------------------------------

describe("ActionsPage", () => {
  async function renderAndSelect(actionId: string): Promise<void> {
    await act(async () => {
      root.render(<ActionsPage />);
    });
    await flush();
    const item = [...container.querySelectorAll("aside button")].find((button) =>
      button.textContent?.includes(actionId),
    );
    expect(item, `list item ${actionId}`).toBeDefined();
    await act(async () => {
      (item as HTMLButtonElement).click();
    });
    await flush();
  }

  it("switches the binding implementation for one consumer, preserving the others", async () => {
    await renderAndSelect("home.search");

    // Both declared consumers render with their saved binding.
    expect(container.textContent).toContain("home.search.select");
    expect(container.textContent).toContain("home.search.rerank");

    const implementation = container.querySelector(
      `select[aria-label="${t("settings.consumerImplementation", { consumer: "home.search.rerank" })}"]`,
    ) as HTMLSelectElement;
    expect(implementation.value).toBe("llm_task");

    await act(async () => {
      setSelectValue(implementation, "embedding_similarity");
    });
    await flush();

    const operations = draftOperations(store());
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      op: "set",
      source_id: ROUTING,
      path: "action.models.bindings",
    });
    const value = operations[0]?.op === "set" ? operations[0].value : [];
    expect(Array.isArray(value) ? value : []).toEqual([
      SAVED_BINDINGS[0],
      { consumer: "home.search.rerank", implementation: "embedding_similarity" },
    ]);

    // The similarity branch is read-only and points at the owner embedding use.
    expect(container.textContent).toContain("home.search.embedding_use");
    expect(container.textContent).toContain("embed_default");
  });

  it("scenario switching refetches the projection and never touches the draft", async () => {
    await renderAndSelect("memory.write");

    // In the user scenario the deterministic action is hidden and model-free.
    expect(container.textContent).toContain("无需调用模型");
    expect(container.textContent).toContain(t("settings.hiddenReason"));
    expect(draftOperations(store())).toEqual([]);

    endpoint.clear();
    const scenario = container.querySelector(
      `select[aria-label="${t("settings.scenario")}"]`,
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(scenario, "memory_reflection");
    });
    await flush();

    const calls = endpoint.calls("/v2/config/actions");
    expect(calls).toHaveLength(1);
    expect(queryOf(calls[0]!, "scenario")).toBe("memory_reflection");
    // The scenario view changed (memory.write is now available) and no draft appeared.
    expect(draftOperations(store())).toEqual([]);
  });

  it("a decision model binding picks from the kind-filtered uses", async () => {
    await renderAndSelect("home.search");

    const implementation = container.querySelector(
      `select[aria-label="${t("settings.consumerImplementation", { consumer: "home.search.select" })}"]`,
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(implementation, "decision");
    });
    await flush();

    const use = container.querySelector(
      `select[aria-label="${t("settings.consumerDecisionUse", { consumer: "home.search.select" })}"]`,
    ) as HTMLSelectElement;
    const labels = [...use.options].map((option) => option.value);
    expect(labels).toContain("decision_default");
    expect(labels).not.toContain("embed_default");

    await act(async () => {
      setSelectValue(use, "decision_default");
    });
    await flush();
    const operations = draftOperations(store());
    const value = operations[0]?.op === "set" ? operations[0].value : [];
    expect(Array.isArray(value) ? value[0] : null).toEqual({
      consumer: "home.search.select",
      implementation: "decision",
      target: { use: "decision_default" },
    });
  });

  it("picking another task chain stages only the llm_task fields and keeps the other consumer", async () => {
    await renderAndSelect("home.search");

    const chain = container.querySelector(
      `select[aria-label="${t("settings.consumerTaskChain", { consumer: "home.search.select" })}"]`,
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(chain, "vision");
    });
    await flush();

    const operations = draftOperations(store());
    expect(operations).toHaveLength(1);
    const value = operations[0]?.op === "set" ? operations[0].value : [];
    expect(Array.isArray(value) ? value[0] : null).toEqual({
      consumer: "home.search.select",
      implementation: "llm_task",
      target: { task_profile: "vision" },
    });
    expect(Array.isArray(value) ? value[1] : null).toEqual(SAVED_BINDINGS[1]);
  });

  it("a cleared output cap stays cleared through later edits", async () => {
    applySavedBindings([
      {
        consumer: "home.search.select",
        implementation: "llm_task",
        target: { task_profile: "default" },
        options: { max_output_tokens: 4096 },
      },
      SAVED_BINDINGS[1],
    ]);
    await renderAndSelect("home.search");

    const cap = container.querySelector(
      `input[aria-label="${t("settings.maxOutputTokens")}"]`,
    ) as HTMLInputElement;
    expect(cap.value).toBe("4096");
    await act(async () => {
      setInputValue(cap, "");
      pressEnter(cap);
    });
    await flush();

    // Clearing alone drops the option; editing the chain afterwards does not
    // refill it from the running projection.
    const chain = container.querySelector(
      `select[aria-label="${t("settings.consumerTaskChain", { consumer: "home.search.select" })}"]`,
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(chain, "vision");
    });
    await flush();

    const capAfter = container.querySelector(
      `input[aria-label="${t("settings.maxOutputTokens")}"]`,
    ) as HTMLInputElement;
    expect(capAfter.value).toBe("");
    const sets = draftOperations(store()).filter((op) => op.op === "set");
    const value = sets[sets.length - 1]?.value ?? [];
    expect(Array.isArray(value) ? value[0] : null).toEqual({
      consumer: "home.search.select",
      implementation: "llm_task",
      target: { task_profile: "vision" },
    });
  });

  it("switching to decision starts a clean branch; an explicit 0 threshold survives", async () => {
    applySavedBindings([
      {
        consumer: "home.search.select",
        implementation: "llm_task",
        target: { task_profile: "default" },
        options: { max_output_tokens: 4096 },
      },
      SAVED_BINDINGS[1],
    ]);
    await renderAndSelect("home.search");

    const implementation = container.querySelector(
      `select[aria-label="${t("settings.consumerImplementation", { consumer: "home.search.select" })}"]`,
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(implementation, "decision");
    });
    await flush();

    const lastSetValue = () => {
      const sets = draftOperations(store()).filter((op) => op.op === "set");
      return sets[sets.length - 1]?.value ?? [];
    };
    let value = lastSetValue();
    // The new branch carries no llm_task leftovers.
    expect(Array.isArray(value) ? value[0] : null).toEqual({
      consumer: "home.search.select",
      implementation: "decision",
    });

    const use = container.querySelector(
      `select[aria-label="${t("settings.consumerDecisionUse", { consumer: "home.search.select" })}"]`,
    ) as HTMLSelectElement;
    await act(async () => {
      setSelectValue(use, "decision_default");
    });
    await flush();
    value = lastSetValue();
    // An unset threshold is omitted — the owner default applies.
    expect(Array.isArray(value) ? value[0] : null).toEqual({
      consumer: "home.search.select",
      implementation: "decision",
      target: { use: "decision_default" },
    });

    const threshold = container.querySelector(
      `input[aria-label="${t("settings.relevanceThreshold")}"]`,
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(threshold, "0");
      pressEnter(threshold);
    });
    await flush();
    value = lastSetValue();
    // 0 is a valid explicit threshold and is not discarded as empty.
    expect(Array.isArray(value) ? value[0] : null).toEqual({
      consumer: "home.search.select",
      implementation: "decision",
      target: { use: "decision_default" },
      options: { relevance_threshold: 0 },
    });

    const beforeInvalid = value;
    await act(async () => {
      setInputValue(threshold, "4");
      pressEnter(threshold);
    });
    await flush();
    expect(threshold.className).toContain("border-danger");
    expect(lastSetValue()).toEqual(beforeInvalid);
  });

  it("opening the page stages nothing and never shows a false pending badge", async () => {
    // Saved decision binding without a threshold; the running projection has
    // the owner default expanded — that expansion is not a pending change.
    applySavedBindings([
      {
        consumer: "home.search.select",
        implementation: "decision",
        target: { use: "decision_default" },
      },
      SAVED_BINDINGS[1],
    ]);
    endpoint.get("/v2/config/actions", (request) =>
      jsonResponse(actionsViewExpandedThreshold(queryOf(request, "scenario") ?? "user")),
    );
    await renderAndSelect("home.search");

    expect(draftOperations(store())).toEqual([]);
    expect(container.textContent).not.toContain(t("common.modified"));
    expect(container.textContent).not.toContain(t("settings.appliesAfterActivation"));
  });
});

// ---------------------------------------------------------------------------
// Search Policies
// ---------------------------------------------------------------------------

describe("SearchPoliciesPage", () => {
  async function renderPage(): Promise<void> {
    await act(async () => {
      root.render(<SearchPoliciesPage />);
    });
    await flush();
  }

  it("toggling a source stages the whole map preserving the other actions", async () => {
    await renderPage();
    // The first capability (home.search) is selected; its saved sources are query+refs.
    const backlinks = buttonByText("backlinks");
    expect(backlinks.getAttribute("aria-pressed")).toBe("false");

    await act(async () => {
      backlinks.click();
    });
    await flush();

    const operations = draftOperations(store());
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      op: "set",
      source_id: RETRIEVAL,
      path: "action.retrieval",
    });
    const value = operations[0]?.op === "set" ? operations[0].value : null;
    expect(value).toMatchObject({
      "home.search": { sources: ["query", "refs", "backlinks"] },
      "memory.search": SAVED_RETRIEVAL["memory.search"],
    });
  });

  it("never drops the last source and withdraw restores the saved entry", async () => {
    await renderPage();

    // Remove query → refs remains; removing refs as well is refused.
    await act(async () => {
      buttonByText("query").click();
    });
    await flush();
    let value = draftOperations(store())[0];
    expect(value?.op === "set" && value.value).toMatchObject({
      "home.search": { sources: ["refs"] },
    });

    await act(async () => {
      buttonByText("refs").click();
    });
    await flush();
    value = draftOperations(store())[0];
    expect(value?.op === "set" && value.value).toMatchObject({
      "home.search": { sources: ["refs"] },
    });

    // Withdraw restores exactly this action's saved entry.
    await act(async () => {
      container
        .querySelector(`button[aria-label="${t("settings.withdrawPolicy")}"]`)
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(draftOperations(store())).toEqual([]);
  });

  it("expand.search cannot enable the embedding channel", async () => {
    await renderPage();
    const item = [...container.querySelectorAll("aside button")].find((button) =>
      button.textContent?.includes("expand.search"),
    );
    await act(async () => {
      (item as HTMLButtonElement).click();
    });
    await flush();

    // Only lexical is offered for the query channel here.
    const channelButtons = [...container.querySelectorAll("button")].filter(
      (button) =>
        button.textContent === "embedding" &&
        button.getAttribute("aria-pressed") !== null,
    );
    expect(channelButtons).toHaveLength(0);
    // And expand has no backlinks source toggle either.
    const sourceButtons = [...container.querySelectorAll("button")].filter(
      (button) =>
        button.textContent === "backlinks" &&
        button.getAttribute("aria-pressed") !== null,
    );
    expect(sourceButtons).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Budgets and Reflection
// ---------------------------------------------------------------------------

describe("BudgetsPage", () => {
  it("edits and clears the global window through the shared draft", async () => {
    await act(async () => root.render(<ContextPage />));
    const row = container.querySelector('[data-field-path="context.max_window_tokens"]')!;
    const input = row.querySelector<HTMLInputElement>('input[type="number"]')!;
    expect(row.textContent).toContain("tokens");
    expect(row.querySelector('input[type="range"]')).toBeNull();
    expect(input.value).toBe("100000");
    await act(async () => { setInputValue(input, "200000"); pressEnter(input); });
    expect(draftOperations(store())).toEqual([
      { op: "set", source_id: TINYSOUL, path: "context.max_window_tokens", value: 200000 },
    ]);
    await act(async () => { setInputValue(input, ""); pressEnter(input); });
    expect(draftOperations(store())).toEqual([
      { op: "delete", source_id: TINYSOUL, path: "context.max_window_tokens" },
    ]);
  });

  it("commits in-range numbers and rejects out-of-range ones locally", async () => {
    await act(async () => {
      root.render(<PhaseBindingsPage />);
    });
    await flush();

    const input = container.querySelector(
      '[data-field-path="loop.user.max_cycles"] input[type="number"]',
    ) as HTMLInputElement;
    expect(input.value).toBe("8");

    await act(async () => {
      setInputValue(input, "12");
      pressEnter(input);
    });
    await flush();
    expect(draftOperations(store())).toEqual([
      { op: "set", source_id: TINYSOUL, path: "loop.user.max_cycles", value: 12 },
    ]);

    await act(async () => {
      setInputValue(input, "0");
      pressEnter(input);
    });
    await flush();
    expect(container.textContent).toContain(t("settings.validation.minimum", {"value":1}));
    expect(draftOperations(store())).toEqual([
      { op: "set", source_id: TINYSOUL, path: "loop.user.max_cycles", value: 12 },
    ]);
  });

  it("pairs a slider with the exact input and unit for bounded numbers", async () => {
    await act(async () => {
      root.render(<ContextPage />);
    });
    await flush();

    // The compression ratio slider uses a fine step; the image row shows bytes.
    const ratio = container.querySelector(
      '[data-field-path="context.compression_trigger_ratio"] input[type="range"]',
    ) as HTMLInputElement;
    expect(ratio.step).toBe("0.01");
    expect(
      container.querySelector('[data-field-path="context.max_image_bytes"]')
        ?.textContent,
    ).toContain(t("common.bytes"));
  });

  it("restore default deletes the override; unbounded numbers keep a plain input", async () => {
    await act(async () => {
      root.render(<PhaseBindingsPage />);
    });
    await flush();

    const restore = container.querySelector(
      `[data-field-path="loop.user.max_cycles"] button[aria-label="${t("settings.restoreOwnerDefault")}"]`,
    ) as HTMLButtonElement;
    expect(restore.disabled).toBe(false);
    await act(async () => {
      restore.click();
    });
    await flush();
    expect(draftOperations(store())).toEqual([
      { op: "delete", source_id: TINYSOUL, path: "loop.user.max_cycles" },
    ]);
  });

  it("renders a slider from catalog-declared bounds and none without bounds", async () => {
    await act(async () => {
      root.render(
        <>
          <SettingsField path="loop.user.max_cycles" />
          <SettingsField path="context.max_image_bytes" />
        </>,
      );
    });
    await flush();

    // The catalog declares min/max for max_cycles → slider without an override.
    expect(
      container.querySelector(
        '[data-field-path="loop.user.max_cycles"] input[type="range"]',
      ),
    ).not.toBeNull();
    // No declared bounds anywhere → the honest plain number input stays.
    const unbounded = container.querySelector(
      '[data-field-path="context.max_image_bytes"]',
    ) as HTMLElement;
    expect(unbounded.querySelector('input[type="range"]')).toBeNull();
    expect(unbounded.querySelector('input[type="number"]')).not.toBeNull();
  });

  it("renders planned scenario layout on idle, switches scenarios, and previews drafts", async () => {
    endpoint.get("/v2/config/context", (request) => {
      const scenario = queryOf(request, "scenario") ?? "user";
      if (scenario === "memory_reflection") {
        return jsonResponse({
          ...configContext,
          scenario: "memory_reflection",
          segments: [
            ...configContext.segments,
            {
              id: "workspace_archive",
              owner: "workspace",
              slot: "working",
              shape: "state",
              order: 25,
              capabilities: ["inspect"],
              budget: {
                mode: "fixed",
                max_tokens: 3000,
                pool_share: null,
                min_tokens: 0,
                target_ratio: 1,
                global_reclaim: false,
                config: { max_tokens: "workspace.max_context_tokens" },
              },
            },
          ],
        });
      }
      return jsonResponse(configContext);
    });

    await act(async () => {
      root.render(<ContextPage />);
    });
    await flush();

    // Idle defaults to planned/user; saved max_window_tokens (100k) > model window (32.8k) -> 32.8k.
    expect(container.textContent).toContain("32.8k");
    expect(container.querySelector('[data-segment-id="workspace_archive"]')).toBeNull();

    // Lowering max_window_tokens below the model window updates the planned reference immediately.
    const input = container.querySelector<HTMLInputElement>(
      '[data-field-path="context.max_window_tokens"] input[type="number"]',
    )!;
    await act(async () => {
      setInputValue(input, "20000");
      pressEnter(input);
    });
    await flush();
    expect(container.textContent).toContain("20k");
    expect(container.textContent).toContain(t("settings.contextDraftPreview"));

    // Switching to Memory Reflection fetches that scenario's layout and shows workspace_archive.
    const memoryBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === t("context.scenario.memory_reflection"),
    )!;
    await act(async () => {
      memoryBtn.click();
    });
    await flush();
    expect(container.querySelector('[data-segment-id="workspace_archive"]')).not.toBeNull();

    // Reconnecting bumps connection epoch, invalidating cached layouts even for the same generation id.
    const refetchedScenarios: string[] = [];
    endpoint.get("/v2/config/context", (request) => {
      const scenario = queryOf(request, "scenario") ?? "user";
      refetchedScenarios.push(scenario);
      return jsonResponse({
        ...configContext,
        scenario,
        window: {
          ...configContext.window,
          reference_window_tokens: 65536,
          model_limit_tokens: 65536,
          trigger_tokens: 52428,
        },
      });
    });
    await act(async () => {
      wireConnectedStores(endpoint, makeStatus());
    });
    await flush();
    // Both the selected Memory Reflection card and the owner budget sections' User plan refetch once.
    expect(refetchedScenarios.sort()).toEqual(["memory_reflection", "user"]);
    expect(container.textContent).toContain("65.5k");
  });

  it("offers live Turn overview when a Turn is active", async () => {
    endpoint.get("/v2/config/context", () => jsonResponse(configContext));
    endpoint.get("/v2/requests/contract-turn/context", () =>
      jsonResponse(contextOverview),
    );
    wireConnectedStores(
      endpoint,
      makeStatus({ activity: "user_turn", activeTurnId: "contract-turn" }),
    );

    await act(async () => {
      root.render(<ContextPage />);
    });
    await flush();

    // Defaults to Live when an active Turn exists and renders the Turn's used composition.
    expect(container.textContent).toContain("3.7k");
    expect(container.querySelector('[data-testid="context-composition"]')).not.toBeNull();
  });
});

describe("ReflectionPage", () => {
  it("edits the schedule switch and the daily time", async () => {
    await act(async () => {
      root.render(<ReflectionPage />);
    });
    await flush();
    expect(container.textContent).toContain("Home 或 Memory 页面");

    const toggle = container.querySelector(
      '[data-field-path="reflection.schedule.enabled"] button[role="switch"]',
    ) as HTMLButtonElement;
    await act(async () => {
      toggle.click();
    });
    await flush();
    expect(draftOperations(store())).toEqual([
      {
        op: "set",
        source_id: TINYSOUL,
        path: "reflection.schedule.enabled",
        value: false,
      },
    ]);

    const time = container.querySelector(
      'input[aria-label="reflection.schedule.daily_time"]',
    ) as HTMLInputElement;
    expect(time.value).toBe("00:15");
    await act(async () => {
      setInputValue(time, "06:30");
      pressEnter(time);
    });
    await flush();
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: TINYSOUL,
      path: "reflection.schedule.daily_time",
      value: "06:30",
    });
  });

  it("routes agent.timezone to phase-bindings (not preempted by system), stages browser timezone draft, edits archive retention days, and translates catalog/protocol keys", async () => {
    expect(pageForPath("agent.timezone")?.id).toBe("phase-bindings");
    expect(pageForPath("agent.retained_outcomes")?.id).toBe("system");
    expect(pageForPath("reflection.archived_workspace_retention_days")?.id).toBe(
      "reflection",
    );
    expect(pageForPath("reflection.archived_trash_retention_days")?.id).toBe(
      "reflection",
    );

    // Verify zh-CN catalog & protocol error translations
    for (const path of [
      "agent.timezone",
      "reflection.archived_workspace_retention_days",
      "reflection.archived_trash_retention_days",
    ]) {
      const f = store().catalog?.fields.find((entry) => entry.path === path);
      expect(f).toBeDefined();
      expect(localizeField(f!).title).not.toBe(f!.title);
    }
    expect(protocolText("workspace.content_not_archived")).toBeDefined();
    expect(protocolText("workspace.archive_expired")).toBeDefined();
    expect(protocolText("turn.attachment_day_mismatch")).toBeDefined();

    // PhaseBindingsPage edits agent.timezone and supports filling device IANA timezone into draft
    await act(async () => {
      root.render(<PhaseBindingsPage />);
    });
    await flush();
    const tzInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="agent.timezone"]',
    );
    expect(tzInput).not.toBeNull();
    expect(tzInput?.value).toBe("UTC");

    await act(async () => {
      setInputValue(tzInput!, "Asia/Tokyo");
      pressEnter(tzInput!);
    });
    await flush();
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: TINYSOUL,
      path: "agent.timezone",
      value: "Asia/Tokyo",
    });

    const fillBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="fill-device-timezone-btn"]',
    );
    if (fillBtn !== null) {
      await act(async () => {
        fillBtn.click();
      });
      await flush();
      const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (detected && detected !== "UTC") {
        expect(draftOperations(store())).toContainEqual({
          op: "set",
          source_id: TINYSOUL,
          path: "agent.timezone",
          value: detected,
        });
      }
    }

    // ReflectionPage shows active timezone summary and edits retention days
    await act(async () => {
      root.render(<ReflectionPage />);
    });
    await flush();
    expect(container.textContent).toContain("UTC");

    const wsRetention = container.querySelector<HTMLInputElement>(
      '[data-field-path="reflection.archived_workspace_retention_days"] input[type="number"]',
    );
    const trashRetention = container.querySelector<HTMLInputElement>(
      '[data-field-path="reflection.archived_trash_retention_days"] input[type="number"]',
    );
    expect(wsRetention?.value).toBe("90");
    expect(trashRetention?.value).toBe("14");

    await act(async () => {
      setInputValue(wsRetention!, "30");
      pressEnter(wsRetention!);
      setInputValue(trashRetention!, "7");
      pressEnter(trashRetention!);
    });
    await flush();
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: TINYSOUL,
      path: "reflection.archived_workspace_retention_days",
      value: 30,
    });
    expect(draftOperations(store())).toContainEqual({
      op: "set",
      source_id: TINYSOUL,
      path: "reflection.archived_trash_retention_days",
      value: 7,
    });
  });
});
