// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import configViews from "../../../../test/fixtures/contracts/config-views.json";
import {
  bodyJson,
  errorResponse,
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  queryOf,
  resetAppStores,
  wireConnectedStores,
} from "../../../app/testing";
import type { Configuration, JsonValue } from "../../../api/v2/types";
import { resolveText, t } from "../../../i18n";
import { useAppStore } from "../../../store/appStore";
import { useConfigDraftStore } from "../../settings/draft/store";
import { useRuntimeEffortStore } from "../../settings/models/reasoningEffortModel";
import { ReasoningEffortEntry } from "./ReasoningEffortEntry";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;

interface MockRuntimeSetup {
  generationId?: string;
  supported?: boolean;
  choices?: Record<string, string[]>;
  overrides?: Record<string, Record<string, string>>;
  fields?: Record<string, JsonValue>;
}

function makeActiveConfig(setup: MockRuntimeSetup = {}): Configuration {
  const base = structuredClone(
    (configViews as { active: Configuration }).active,
  );
  const generationId = setup.generationId ?? "gen_1";
  const defaultFields: Record<string, JsonValue> = {
    "loop.cycle.phase1_task_profile": "frame-phase1",
    "loop.cycle.phase2_task_profile": "frame-phase2",
    "llm.models.gemini-hydrogen.reasoning_effort": "high",
    "llm.models.gemini-neon.reasoning_effort": "high",
    // Remote-default model without explicit ModelSpec.reasoning_effort:
    "llm.models.claude-opus.adapter": "anthropic-messages",
    // Fixed-mode model without selectable choices:
    "llm.models.deepseek-pro.adapter": "deepseek",
    "llm.tasks.frame-phase1.models": ["gemini-hydrogen"],
    "llm.tasks.frame-phase1.allow_effort_override": true,
    "llm.tasks.frame-phase2.models": ["gemini-neon", "claude-opus", "deepseek-pro"],
    "llm.tasks.frame-phase2.allow_effort_override": true,
    "llm.tasks.llm-action.models": ["claude-opus"],
    "llm.tasks.llm-action.allow_effort_override": true,
    ...(setup.fields ?? {}),
  };

  base.generation_id = generationId;
  base.fields = Object.fromEntries(
    Object.entries(defaultFields).map(([key, value]) => [
      key,
      { value, source: "project:configs/llm/tasks.toml", writable: true },
    ]),
  );
  base.runtime = {
    generation_id: generationId,
    llm: {
      reasoning_effort_control: setup.supported ?? true,
      reasoning_effort_choices: setup.choices ?? {
        "gemini-hydrogen": ["minimal", "low", "medium", "high"],
        "gemini-neon": ["minimal", "low", "medium", "high"],
        "claude-opus": ["low", "medium", "high", "max"],
      },
      reasoning_effort_overrides: setup.overrides ?? {},
    },
  };
  return base;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function click(node: Element | null | undefined): Promise<void> {
  expect(node).not.toBeNull();
  expect(node).toBeDefined();
  await act(async () => {
    node!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

async function pressKey(node: Element, key: string): Promise<void> {
  await act(async () => {
    node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

beforeEach(() => {
  resetAppStores();
  useAppStore.setState({ activeTab: "chat", toasts: [] });
  useConfigDraftStore.getState().reset();
  endpoint = new FakeEndpoint();
  endpoint.get("/v2/config/catalog", () =>
    jsonResponse({
      surfaces: [],
      field_groups: [],
      collections: [],
      fields: [],
      document_fields: [],
    }),
  );
  endpoint.get("/v2/config/presets", () => jsonResponse({ presets: [] }));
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

async function mountWith(setup: MockRuntimeSetup = {}): Promise<void> {
  const active = makeActiveConfig(setup);
  const saved = (configViews as { saved: Configuration }).saved;
  endpoint.get("/v2/config", (request) =>
    jsonResponse(
      new URL(request.url).searchParams.get("view") === "active"
        ? active
        : saved,
    ),
  );
  wireConnectedStores(endpoint, makeStatus({ generationId: active.generation_id }));
  await act(async () => {
    root.render(<ReasoningEffortEntry />);
  });
  await flush();
}

describe("ReasoningEffortEntry", () => {
  it("hides completely when effort control is unsupported or no task chain allows overrides", async () => {
    await mountWith({ supported: false });
    expect(container.querySelector("[data-slot='reasoning-effort-entry']")).toBeNull();

  await act(async () => {
    useConfigDraftStore.getState().reset();
  });
  await mountWith({
    supported: true,
    fields: {
      "llm.tasks.frame-phase1.allow_effort_override": false,
      "llm.tasks.frame-phase2.allow_effort_override": false,
      "llm.tasks.llm-action.allow_effort_override": false,
    },
  });
    expect(container.querySelector("[data-slot='reasoning-effort-entry']")).toBeNull();
  });

  it("renders multi-chain sliders, preserves honest remote-default state, aligns fallback chevrons, and patches/clears overrides", async () => {
    let liveOverrides: Record<string, Record<string, string>> = {};
    const choices = {
      "gemini-hydrogen": ["minimal", "low", "medium", "high"],
      "gemini-neon": ["minimal", "low", "medium", "high"],
      "claude-opus": ["low", "medium", "high", "max"],
    };
    endpoint.on("PATCH", "/v2/runtime/reasoning-efforts", (req) => {
      const body = bodyJson(req) as {
        generation_id: string;
        overrides: { profile: string; model_id: string; effort: string | null }[];
      };
      for (const item of body.overrides) {
        const current = { ...(liveOverrides[item.profile] ?? {}) };
        if (item.effort === null) delete current[item.model_id];
        else current[item.model_id] = item.effort;
        if (Object.keys(current).length === 0) delete liveOverrides[item.profile];
        else liveOverrides[item.profile] = current;
      }
      return jsonResponse({
        generation_id: "gen_1",
        supported: true,
        choices,
        overrides: liveOverrides,
      });
    });
    endpoint.on("DELETE", "/v2/runtime/reasoning-efforts", () => {
      liveOverrides = {};
      return jsonResponse({
        generation_id: "gen_1",
        supported: true,
        choices,
        overrides: {},
      });
    });

    await mountWith();
    const trigger = container.querySelector<HTMLButtonElement>(
      "[data-slot='reasoning-effort-entry'] > button",
    )!;
    expect(trigger).not.toBeNull();
    expect(trigger.textContent?.trim()).toBe("");
    expect(trigger.getAttribute("data-overridden")).toBe("false");
    expect(trigger.className).not.toContain("effort-override-sheath");

    await click(trigger);
    await flush();

    // Ordered as Phase 1 -> Phase 2 -> Action
    const chainRows = [...container.querySelectorAll("[data-chain-profile]")];
    expect(chainRows.map((el) => el.getAttribute("data-chain-profile"))).toEqual([
      "frame-phase1",
      "frame-phase2",
      "llm-action",
    ]);

    // Alignment guarantee: Phase 2 has fallbacks (`open-fallbacks`), Phase 1 & Action render `fallback-spacer`
    expect(chainRows[0]!.querySelector("[data-slot='fallback-spacer']")).not.toBeNull();
    expect(chainRows[1]!.querySelector("[data-slot='open-fallbacks']")).not.toBeNull();
    expect(chainRows[2]!.querySelector("[data-slot='fallback-spacer']")).not.toBeNull();

    // `llm-action` uses `claude-opus` with no explicit default -> shows `默认` without false thumb or fill!
    const actionRow = chainRows[2]!;
    expect(
      actionRow.querySelector("[data-slot='effort-value-label']")?.textContent,
    ).toBe(t("chat.effort.default"));
    expect(actionRow.querySelector("[data-slot='slider-fill']")).toBeNull();
    expect(actionRow.querySelector("[data-slot='slider-thumb']")).toBeNull();

    // Step Phase 1 (`gemini-hydrogen`, baseline `high`) left via keyboard -> `medium`
    const phase1Slider = chainRows[0]!.querySelector('[role="slider"]')!;
    await pressKey(phase1Slider, "ArrowLeft");
    await flush();

    expect(endpoint.calls("/v2/runtime/reasoning-efforts", "PATCH")).toHaveLength(1);
    expect(bodyJson(endpoint.calls("/v2/runtime/reasoning-efforts", "PATCH")[0]!)).toEqual({
      generation_id: "gen_1",
      overrides: [{ profile: "frame-phase1", model_id: "gemini-hydrogen", effort: "medium" }],
    });
    expect(
      chainRows[0]!.querySelector("[data-slot='effort-value-label']")?.textContent,
    ).toBe(t("chat.effort.medium"));
    expect(
      chainRows[0]!.querySelector("[data-baseline-anchor='true']")?.getAttribute("data-choice"),
    ).toBe("high");

    // Stepping back right to baseline `high` sends `effort: null` (removing override!)
    await pressKey(phase1Slider, "ArrowRight");
    await flush();
    expect(bodyJson(endpoint.calls("/v2/runtime/reasoning-efforts", "PATCH")[1]!)).toEqual({
      generation_id: "gen_1",
      overrides: [{ profile: "frame-phase1", model_id: "gemini-hydrogen", effort: null }],
    });

    // Override Phase 2 primary (`gemini-neon` -> `minimal`) AND open fallbacks sub-panel
    const phase2Slider = chainRows[1]!.querySelector('[role="slider"]')!;
    await pressKey(phase2Slider, "Home");
    await flush();
    expect(useRuntimeEffortStore.getState().overrides["frame-phase2"]?.["gemini-neon"]).toBe("minimal");

    await click(chainRows[1]!.querySelector("[data-slot='open-fallbacks']"));
    await flush();
    const fallbackRows = [...container.querySelectorAll("[data-fallback-model]")];
    expect(fallbackRows.map((el) => el.getAttribute("data-fallback-model"))).toEqual([
      "claude-opus",
      "deepseek-pro",
    ]);
    // `#3 deepseek-pro` shows `固定推理模式`
    expect(fallbackRows[1]!.textContent).toContain(t("chat.effort.fixedMode"));

    // Override fallback `#2 claude-opus` to `max` (`End`)
    await pressKey(fallbackRows[0]!.querySelector('[role="slider"]')!, "End");
    await flush();
    expect(useRuntimeEffortStore.getState().overrides["frame-phase2"]).toEqual({
      "gemini-neon": "minimal",
      "claude-opus": "max",
    });

    // Sub-panel reset (`reset-fallback-efforts`) sends PATCH `effort: null` ONLY for `claude-opus`, keeping primary `gemini-neon: "minimal"`!
    await click(container.querySelector("[data-slot='reset-fallback-efforts']"));
    await flush();
    const patchCalls = endpoint.calls("/v2/runtime/reasoning-efforts", "PATCH");
    const lastPatch = bodyJson(patchCalls[patchCalls.length - 1]!);
    expect(lastPatch).toEqual({
      generation_id: "gen_1",
      overrides: [{ profile: "frame-phase2", model_id: "claude-opus", effort: null }],
    });
    expect(useRuntimeEffortStore.getState().overrides["frame-phase2"]).toEqual({
      "gemini-neon": "minimal",
    });

    // Return to primary view via `‹`, verify trigger wears `.effort-override-sheath` when closed, then reset all via DELETE
    await click(container.querySelector("[data-slot='back-to-primary']"));
    await flush();
    await click(trigger); // close popover to inspect calm sheath class
    expect(trigger.getAttribute("data-overridden")).toBe("true");
    expect(trigger.className).toContain("effort-override-sheath");

    await click(trigger); // re-open and clear all
    await flush();
    await click(container.querySelector("[data-slot='reset-all-efforts']"));
    await flush();
    const deleteCalls = endpoint.calls("/v2/runtime/reasoning-efforts", "DELETE");
    expect(deleteCalls).toHaveLength(1);
    expect(queryOf(deleteCalls[0]!, "generation_id")).toBe("gen_1");
    expect(useRuntimeEffortStore.getState().overrides).toEqual({});
  });

  it("self-heals on 409 runtime.generation_mismatch by reloading active configuration", async () => {
    let activeGen = "gen_1";
    const saved = (configViews as { saved: Configuration }).saved;
    endpoint.get("/v2/config", (request) =>
      jsonResponse(
        new URL(request.url).searchParams.get("view") === "active"
          ? makeActiveConfig({ generationId: activeGen })
          : saved,
      ),
    );
    endpoint.on("PATCH", "/v2/runtime/reasoning-efforts", () => {
      activeGen = "gen_2";
      return errorResponse(409, "runtime.generation_mismatch", {
        active_generation_id: "gen_2",
      });
    });

    wireConnectedStores(endpoint, makeStatus({ generationId: "gen_1" }));
    await act(async () => {
      root.render(<ReasoningEffortEntry />);
    });
    await flush();

    await click(
      container.querySelector("[data-slot='reasoning-effort-entry'] > button"),
    );
    await flush();
    const slider = container.querySelector('[role="slider"]')!;
    await pressKey(slider, "ArrowLeft");
    await flush();

    expect(useRuntimeEffortStore.getState().generationId).toBe("gen_2");
    expect(useRuntimeEffortStore.getState().overrides).toEqual({});
    expect(resolveText(useAppStore.getState().toasts[0]!.text, "zh-CN")).toBe(
      t("chat.effort.generationRefreshed"),
    );
  });
});
