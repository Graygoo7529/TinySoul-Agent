// @vitest-environment jsdom
import { t } from "../../../i18n";
/**
 * Data & Knowledge page tests: the embedding_use reference picker (draft-aware,
 * embedding-kind only), Home two-layer budget controls, and SessionPage's
 * SegmentBudgetControl (`pool_share` <-> `fixed` with default `max_tokens` staging).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import configContext from "../../../../test/fixtures/contracts/config-context.json";
import type { Configuration, JsonValue } from "../../../api/v2/types";
import {
  errorResponse,
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../../app/testing";
import { draftOperations, useConfigDraftStore } from "../draft/store";
import { useSettingsUiStore } from "../uiStore";
import { HomePage } from "./HomePage";
import { SessionPage } from "./SessionPage";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const MAIN_SOURCE = "project:tinysoul.toml";

function makeCatalog(): Record<string, unknown> {
  const field = (path: string, valueKind: string) => ({
    path,
    surface: path.split(".")[0],
    group: "g",
    title: path.split(".").pop(),
    description: "",
    value_kind: valueKind,
    importance: "primary",
    credential_reference: false,
  });
  return {
    surfaces: [],
    field_groups: [],
    collections: [],
    fields: [
      field("home.max_skill_catalog_tokens", "integer"),
      field("home.context.mode", "enum"),
      field("home.context.pool_share", "number"),
      field("home.context.target_ratio", "number"),
      field("home.context.min_tokens", "integer"),
      field("home.context.max_tokens", "integer"),
      field("home.search.embedding_use", "string"),
      field("home.search.scan_limit", "integer"),
      field("session.context.mode", "enum"),
      field("session.context.pool_share", "number"),
      field("session.context.target_ratio", "number"),
      field("session.context.min_tokens", "integer"),
      field("session.context.max_tokens", "integer"),
      field("session.max_inspect_chars", "integer"),
    ],
    document_fields: [],
  };
}

function makeSaved(): Configuration {
  const uses = [
    { id: "emb-main", kind: "embedding", model_id: "m1" },
    { id: "decision-1", kind: "decision", model_id: "m2" },
  ];
  const fields: Record<string, { value: JsonValue; source: string }> = {
    "infra.model_services.uses": { value: uses, source: MAIN_SOURCE },
    "home.max_skill_catalog_tokens": { value: 4096, source: MAIN_SOURCE },
    "home.context.mode": { value: "pool_share", source: MAIN_SOURCE },
    "home.context.pool_share": { value: 0.15, source: MAIN_SOURCE },
    "home.search.scan_limit": { value: 1000, source: MAIN_SOURCE },
    "session.context.mode": { value: "pool_share", source: MAIN_SOURCE },
    "session.context.pool_share": { value: 0.25, source: MAIN_SOURCE },
    "session.max_inspect_chars": { value: 8192, source: MAIN_SOURCE },
  };
  return {
    view: "saved",
    generation_id: "gen_saved",
    activity: { state: "idle", can_write: true, can_reload: true, reason: "" },
    pending_reload: false,
    sources: [
      {
        id: MAIN_SOURCE,
        kind: "project_toml",
        path: "tinysoul.toml",
        exists: true,
        writable: true,
        values: {
          "infra.model_services.uses": uses,
          "home.max_skill_catalog_tokens": 4096,
          "home.context.mode": "pool_share",
          "home.context.pool_share": 0.15,
          "home.search.scan_limit": 1000,
          "session.context.mode": "pool_share",
          "session.context.pool_share": 0.25,
          "session.max_inspect_chars": 8192,
        },
      },
    ],
    fields: Object.fromEntries(
      Object.entries(fields).map(([key, item]) => [
        key,
        { value: item.value, source: item.source, writable: true },
      ]),
    ),
  };
}

const store = () => useConfigDraftStore.getState();

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  resetAppStores();
  store().reset();
  store().applySnapshots({
    saved: makeSaved(),
    active: makeSaved(),
    catalogRaw: makeCatalog() as never,
    presets: [],
  });
  endpoint = new FakeEndpoint();
  endpoint.get("/v2/config/context", () => jsonResponse(configContext));
  wireConnectedStores(endpoint, makeStatus({ generationId: "generation_1" }));
  useSettingsUiStore.setState({ page: "home", focusPath: null });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  resetAppStores();
});

describe("HomePage embedding_use picker & two-layer budget", () => {
  function useSelect(): HTMLSelectElement {
    const row = container.querySelector(
      '[data-field-path="home.search.embedding_use"]',
    );
    expect(row).not.toBeNull();
    const select = row!.querySelector("select");
    expect(select).not.toBeNull();
    return select as HTMLSelectElement;
  }

  it("renders two-layer Home budget and commits selected embedding_use id", async () => {
    await act(async () => {
      root.render(<HomePage />);
    });
    await flush();

    expect(
      container.querySelector('[data-field-path="home.max_skill_catalog_tokens"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-field-path="home.context.mode"]'),
    ).not.toBeNull();

    const select = useSelect();
    const labels = [...select.options].map((option) => option.textContent);
    expect(labels.some((label) => label?.includes("emb-main"))).toBe(true);
    expect(labels.some((label) => label?.includes("decision-1"))).toBe(false);

    const setter = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(select, "emb-main");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(draftOperations(store())).toEqual([
      {
        op: "set",
        source_id: MAIN_SOURCE,
        path: "home.search.embedding_use",
        value: "emb-main",
      },
    ]);

    // Choosing "Not set" again records a delete (no-op against the source).
    await act(async () => {
      setter?.call(select, "");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(draftOperations(store())).toEqual([]);
  });

  it("sees a use created in the same draft", async () => {
    const baseline = makeSaved().fields["infra.model_services.uses"]
      .value as JsonValue[];
    store().setValue(MAIN_SOURCE, "infra.model_services.uses", [
      ...baseline,
      { id: "emb-new", kind: "embedding", model_id: "m9" },
    ]);

    await act(async () => {
      root.render(<HomePage />);
    });
    await flush();

    const labels = [...useSelect().options].map((option) => option.textContent);
    expect(labels.some((label) => label?.includes("emb-new"))).toBe(true);
  });
});

describe("SessionPage SegmentBudgetControl", () => {
  it("seeds max_tokens from the activated layout when switching to fixed mode and jumps to Context overview", async () => {
    await act(async () => {
      root.render(<SessionPage />);
    });
    await flush();

    expect(
      container.querySelector('[data-field-path="session.context.mode"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-field-path="session.context.pool_share"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain(t("settings.derivedBudget.lead"));

    const fixedButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes(t("settings.segmentBudget.mode.fixed")),
    );
    expect(fixedButton).toBeDefined();
    await act(async () => {
      fixedButton!.click();
    });
    await flush();

    // Switching to fixed when max_tokens was unset seeds 24576 from the activated layout's declared spec.
    expect(draftOperations(store())).toEqual([
      {
        op: "set",
        source_id: MAIN_SOURCE,
        path: "session.context.max_tokens",
        value: 24576,
      },
      {
        op: "set",
        source_id: MAIN_SOURCE,
        path: "session.context.mode",
        value: "fixed",
      },
    ]);
    expect(
      container.querySelector('[data-field-path="session.context.pool_share"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-field-path="session.context.max_tokens"]'),
    ).not.toBeNull();

    const jump = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(t("settings.openContextWindow")),
    );
    expect(jump).toBeDefined();
    await act(async () => {
      jump!.click();
    });
    expect(useSettingsUiStore.getState().page).toBe("context");
    expect(useSettingsUiStore.getState().focusPath).toBeNull();
  });

  it("keeps max_tokens empty and warns honestly when the layout is unavailable", async () => {
    endpoint.get("/v2/config/context", () =>
      errorResponse(409, "service.unavailable"),
    );
    await act(async () => {
      root.render(<SessionPage />);
    });
    await flush();

    const fixedButton = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes(t("settings.segmentBudget.mode.fixed")),
    );
    await act(async () => {
      fixedButton!.click();
    });
    await flush();

    expect(draftOperations(store())).toEqual([
      {
        op: "set",
        source_id: MAIN_SOURCE,
        path: "session.context.mode",
        value: "fixed",
      },
    ]);
    expect(container.textContent).toContain(t("context.note.missingCap"));
  });
});
