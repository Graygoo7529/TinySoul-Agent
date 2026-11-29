// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import contextOverviewFixture from "../../../test/fixtures/contracts/context-overview.json";
import type { ContextOverview } from "../../api/v2/types";
import { resetAppStores } from "../../app/testing";
import { useAppStore } from "../../store/appStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { openSettingsPath, useSettingsUiStore } from "../settings/uiStore";
import { ContextWindowBreakdown } from "./ContextWindowBreakdown";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetAppStores();
  useInspectorStore.getState().close();
  useAppStore.setState({ activeTab: "chat" });
  useSettingsUiStore.setState({ page: "overview", focusPath: null });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAppStores();
  useInspectorStore.getState().close();
});

describe("ContextWindowBreakdown", () => {
  it("renders dual-anchor window telemetry, Home two-layer split, compaction badges, and cross-module settings jumps", async () => {
    const overview = contextOverviewFixture as unknown as ContextOverview;
    await act(async () => {
      root.render(
        <ContextWindowBreakdown
          overview={overview}
          onOpenConfigPath={openSettingsPath}
        />,
      );
    });

    const text = container.textContent ?? "";
    // Used message tokens (3,697 -> 3.7k) and reference window (32,768 -> 32.8k), never adding reserved (16.4k) into used.
    expect(text).toContain("3.7k");
    expect(text).toContain("32.8k");
    expect(text).toContain("26.2k");
    expect(text).toContain("80%");
    // Workspace compaction summary rendered verbatim.
    expect(text).toContain("1 dir collapsed");
    // Home two-layer baseline vs dynamic sub-rows expanded by default.
    expect(text).toContain("2.5k");
    expect(text).toContain("0 / 4.1k");

    // Clicking the Session config button closes Inspector, switches AppStore to "settings", and focuses "session.context.mode".
    const sessionConfigBtn = container.querySelector<HTMLButtonElement>(
      'button[title*="session.context.mode"]',
    );
    expect(sessionConfigBtn).not.toBeNull();
    await act(async () => {
      sessionConfigBtn!.click();
    });
    expect(useAppStore.getState().activeTab).toBe("settings");
    expect(useSettingsUiStore.getState().page).toBe("session");
    expect(useSettingsUiStore.getState().focusPath).toBe(
      "session.context.mode",
    );
  });
});
