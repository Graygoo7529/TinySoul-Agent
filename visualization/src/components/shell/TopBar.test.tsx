// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../../i18n";
import {
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { NavRail } from "./NavRail";
import { TopBar } from "./TopBar";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("TopBar and NavRail shell controls", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    resetAppStores();
    useAppStore.setState({ autoHideTopBar: false });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    resetAppStores();
  });

  it("collapses TopBar to zero-height overlay when auto-hidden and slides out on top-edge hover without host clutter", async () => {
    await act(async () => root.render(<TopBar />));
    expect(container.querySelector("[data-testid='topbar-hover-zone']")).toBeNull();
    expect(container.querySelector(`button[aria-label="${t("shell.restartBackend")}"]`)).toBeNull();
    expect(container.querySelector(`button[aria-label="${t("shell.logout")}"]`)).toBeNull();

    const toggleBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("shell.autoHideTopBar")}"]`,
    )!;
    expect(toggleBtn).not.toBeNull();
    await act(async () => toggleBtn.click());

    expect(useAppStore.getState().autoHideTopBar).toBe(true);
    const hoverZone = container.querySelector<HTMLElement>("[data-testid='topbar-hover-zone']")!;
    const header = container.querySelector<HTMLElement>("header")!;
    expect(hoverZone).not.toBeNull();
    expect(header.className).toContain("opacity-0");

    await act(async () => {
      hoverZone.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(header.className).toContain("opacity-100");

    await act(async () => {
      header.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(header.className).toContain("opacity-0");

    await act(async () => {
      hoverZone.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    const pinBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("shell.pinTopBar")}"]`,
    )!;
    await act(async () => pinBtn.click());
    expect(useAppStore.getState().autoHideTopBar).toBe(false);
    expect(container.querySelector("[data-testid='topbar-hover-zone']")).toBeNull();
  });

  it("hosts Restart Backend and Log Out in NavRail's bottom-left frosted popover", async () => {
    const endpoint = new FakeEndpoint();
    wireConnectedStores(endpoint, makeStatus());
    await act(async () => root.render(<NavRail />));

    const trigger = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("shell.hostAndConnection")}"]`,
    )!;
    expect(trigger).not.toBeNull();
    expect(container.querySelector('[role="menu"]')).toBeNull();

    await act(async () => trigger.click());
    const menu = container.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    expect(menu.textContent).toContain("http://127.0.0.1");

    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain(t("shell.restartBackend"));
    expect(items[1]?.textContent).toContain(t("shell.logout"));

    // Clicking Restart Backend opens confirmation modal instead of firing immediately
    await act(async () => items[0]!.click());
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(container.textContent).toContain(t("shell.restartTitle"));
    const cancelBtn = [...container.querySelectorAll("button")].find(
      (btn) => btn.textContent === t("common.cancel"),
    )!;
    await act(async () => cancelBtn.click());
    expect(container.textContent).not.toContain(t("shell.restartTitle"));

    // Clicking Log Out disconnects cleanly
    await act(async () => trigger.click());
    const logoutItem = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')][1]!;
    await act(async () => logoutItem.click());
    expect(useConnectionStore.getState().phase).toBe("idle");
  });

  it("opens the luminous ReflectionDialog from TopBar with context-aware default tab", async () => {
    const endpoint = new FakeEndpoint();
    wireConnectedStores(endpoint, makeStatus({ activeDay: "2026-09-29" }));
    endpoint.get("/v2/reflection", () =>
      jsonResponse({
        availability: {
          checked_day: "2026-09-29",
          home_pending: true,
          home_change_count: 3,
          home_skill_memory_count: 0,
          memory_pending: true,
          memory_days: ["2026-09-28"],
          missing_daily_days: ["2026-09-28"],
          next_before: null,
          scanned_days: 2,
        },
      }),
    );

    useAppStore.setState({ activeTab: "memory" });
    await act(async () => root.render(<TopBar />));

    const organizeBtn = container.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("shell.organize")}"]`,
    )!;
    expect(organizeBtn).not.toBeNull();
    expect(organizeBtn.querySelector("svg.lucide-sparkles")).not.toBeNull();

    await act(async () => organizeBtn.click());
    await act(async () => {
      await Promise.resolve();
    });

    // Opened while on Memory tab -> defaults to Memory reflection with aurora action button
    const startBtn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes(t("resources.startMemoryReflection")),
    )!;
    expect(startBtn).toBeDefined();
    expect(startBtn.className).toContain("aurora-sheath");
    expect(startBtn.className).toContain("btn-aurora-action");
  });
});
