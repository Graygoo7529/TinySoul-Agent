// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import contextLayoutFixture from "../../../../test/fixtures/contracts/config-context.json";
import sessionOverviewFixture from "../../../../test/fixtures/contracts/session-context-overview.json";
import {
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../../app/testing";
import { t } from "../../../i18n";
import { useInspectorStore } from "../../../store/inspectorStore";
import { ContextUsageRing } from "./ContextUsageRing";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;

async function flush(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  resetAppStores();
  useInspectorStore.getState().close();
  endpoint = new FakeEndpoint();
  endpoint.get("/v2/config/context", () =>
    jsonResponse(structuredClone(contextLayoutFixture)),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
  resetAppStores();
  useInspectorStore.getState().close();
});

describe("ContextUsageRing", () => {
  it("renders a clean empty-track ring when no turn has run yet", async () => {
    endpoint.get("/v2/context/session", () =>
      jsonResponse({
        available: false,
        state: "empty",
        generation_id: "gen_1",
        scenario: "user",
        day: "2026-11-30",
      }),
    );
    wireConnectedStores(endpoint, makeStatus());

    await act(async () => {
      root.render(<ContextUsageRing />);
    });
    await flush();

    expect(container.querySelector('[data-testid="context-ring-arc"]')).toBeNull();
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toContain("0 /");

    act(() => {
      button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      vi.advanceTimersByTime(150);
    });
    const popover = container.querySelector('[data-testid="context-ring-popover"]');
    expect(popover?.textContent).toContain(t("context.stateEmpty"));
  });

  it("renders usage arc, hover breakdown popover, and toggles Session Context drawer on click", async () => {
    endpoint.get("/v2/context/session", () =>
      jsonResponse(structuredClone(sessionOverviewFixture)),
    );
    wireConnectedStores(endpoint, makeStatus());

    await act(async () => {
      root.render(<ContextUsageRing />);
    });
    await flush();

    expect(container.querySelector('[data-testid="context-ring-arc"]')).not.toBeNull();
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toContain("1.2k / 32.8k");

    act(() => {
      button.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      vi.advanceTimersByTime(150);
    });
    const popover = container.querySelector('[data-testid="context-ring-popover"]');
    expect(popover?.textContent).toContain(t("context.stateFinal"));
    expect(popover?.textContent).toContain("1.2k");
    expect(popover?.textContent).toContain("32.8k");

    // Clicking toggles the Session Context drawer
    act(() => {
      button.click();
    });
    expect(useInspectorStore.getState().entries[0]?.key).toBe("context:session");
    act(() => {
      button.click();
    });
    expect(useInspectorStore.getState().entries).toHaveLength(0);
  });
});
