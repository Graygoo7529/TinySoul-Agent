// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { t } from "../../i18n";
import { resetAppStores } from "../../app/testing";
import { useAppStore } from "../../store/appStore";
import { TopBar } from "./TopBar";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe("TopBar auto-hide and hover reveal", () => {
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

  it("collapses to zero-height overlay when auto-hidden and slides out on top-edge hover", async () => {
    await act(async () => root.render(<TopBar />));
    expect(container.querySelector("[data-testid='topbar-hover-zone']")).toBeNull();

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

    // Pointer entering the top-edge strip reveals the frosted-glass header
    await act(async () => {
      hoverZone.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(header.className).toContain("opacity-100");

    // Leaving the header hides it smoothly after the dismiss delay
    await act(async () => {
      header.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(header.className).toContain("opacity-0");

    // Pinning restores docked mode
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
});
