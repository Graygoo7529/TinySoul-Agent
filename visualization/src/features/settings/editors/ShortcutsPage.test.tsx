// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { t } from "../../../i18n";
import type { ShortcutSettings, ShortcutsConfig } from "../../../api/v2/presentation";
import {
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../../app/testing";
import {
  SHORTCUT_DEFAULTS,
  findShortcutConflict,
  formatShortcutTokens,
  matchesShortcut,
  recordShortcutFromEvent,
} from "../../../store/shortcutsStore";
import { resetPresentation } from "../presentationController";
import { SETTINGS_GROUPS, searchConfig } from "../pages";
import { ShortcutsPage } from "./ShortcutsPage";
import shortcutsFixture from "../../../../test/fixtures/contracts/presentation-shortcuts.json";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const route = "/v2/presentation/configs/shortcuts";

describe("shortcutsStore chord parsing, matching, and recording", () => {
  it("matches Mod chords cleanly on Windows/Linux and macOS", () => {
    expect(
      matchesShortcut(
        {
          key: "1",
          code: "Digit1",
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        "Mod+1",
        false,
      ),
    ).toBe(true);
    expect(
      matchesShortcut(
        {
          key: "1",
          code: "Digit1",
          ctrlKey: false,
          metaKey: true,
          altKey: false,
          shiftKey: false,
        },
        "Mod+1",
        true,
      ),
    ).toBe(true);
    expect(
      matchesShortcut(
        {
          key: "1",
          code: "Digit1",
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        "",
        false,
      ),
    ).toBe(false);
  });

  it("records valid chords, cancels on bare Escape, and rejects bare non-function keys", () => {
    expect(
      recordShortcutFromEvent(
        {
          key: "Escape",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        false,
      ),
    ).toEqual({ kind: "cancel" });

    expect(
      recordShortcutFromEvent(
        {
          key: "k",
          code: "KeyK",
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
        },
        false,
      ),
    ).toEqual({ kind: "invalid", reason: "modifier_required" });

    expect(
      recordShortcutFromEvent(
        {
          key: "!",
          code: "Digit1",
          ctrlKey: true,
          metaKey: false,
          altKey: false,
          shiftKey: true,
        },
        false,
      ),
    ).toEqual({ kind: "recorded", chord: "Mod+Shift+1" });

    expect(formatShortcutTokens("Mod+Shift+C", false)).toEqual([
      "Ctrl",
      "Shift",
      "C",
    ]);
    expect(formatShortcutTokens("Mod+Shift+C", true)).toEqual([
      "⌘",
      "⇧",
      "C",
    ]);
    expect(
      findShortcutConflict(SHORTCUT_DEFAULTS, "workspace_save", "Mod+1"),
    ).toBe("editor_heading_1");
  });
});

describe("ShortcutsPage", () => {
  let container: HTMLDivElement;
  let root: Root;
  let endpoint: FakeEndpoint;
  let config: ShortcutsConfig;

  beforeEach(() => {
    resetPresentation();
    resetAppStores();
    config = structuredClone(shortcutsFixture) as ShortcutsConfig;
    config.values = { ...config.defaults };
    endpoint = new FakeEndpoint();
    endpoint.get(route, () => jsonResponse(config));
    endpoint.on("PATCH", route, (request) => {
      const { changes } = JSON.parse(request.bodyText!) as {
        changes: Partial<ShortcutSettings>;
      };
      config = { ...config, values: { ...config.values, ...changes } };
      return jsonResponse(config);
    });
    wireConnectedStores(endpoint, makeStatus());
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    resetPresentation();
    resetAppStores();
  });

  it("loads project shortcuts, records custom chords, blocks duplicates, clears, and resets", async () => {
    await act(async () => root.render(<ShortcutsPage />));

    const saveRow = container.querySelector(
      '[data-shortcut-action="workspace_save"]',
    )!;
    expect(saveRow).not.toBeNull();
    const recorderBtn = saveRow.querySelector("button")!;
    expect(recorderBtn.textContent).toContain("S");

    // Click to enter recording mode and press a conflicting chord (Ctrl+1 = H1)
    await act(async () => recorderBtn.click());
    expect(recorderBtn.getAttribute("data-shortcut-recorder")).toBe("true");
    await act(async () => {
      recorderBtn.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "1",
          code: "Digit1",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(saveRow.querySelector('[role="alert"]')?.textContent).toContain(
      t("settings.shortcuts.action.editor_heading_1.label"),
    );
    expect(config.values.workspace_save).toBe("Mod+S");

    // Record a unique chord (Ctrl+Alt+S)
    await act(async () => {
      recorderBtn.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          code: "KeyS",
          ctrlKey: true,
          altKey: true,
          bubbles: true,
        }),
      );
    });
    expect(config.values.workspace_save).toBe("Mod+Alt+S");
    expect(endpoint.calls("/v2/config/apply", "POST")).toHaveLength(0);

    // Clear binding
    const clearBtn = saveRow.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("settings.shortcuts.clear")}"]`,
    )!;
    await act(async () => clearBtn.click());
    expect(config.values.workspace_save).toBe("");

    // Reset all shortcuts back to defaults
    const resetAllBtn = [...container.querySelectorAll("button")].find((btn) =>
      btn.textContent?.includes(t("settings.shortcuts.resetAll")),
    )!;
    await act(async () => resetAllBtn.click());
    expect(config.values.workspace_save).toBe("Mod+S");
  });

  it("places Keyboard Shortcuts above Appearance & Style in the sidebar and indexes shortcuts in global Settings search", () => {
    const interfaceGroup = SETTINGS_GROUPS.find((g) => g.id === "interface");
    expect(interfaceGroup?.pages).toEqual([
      "interface",
      "shortcuts",
      "appearance",
    ]);

    const zhHits = searchConfig(null, "快捷键", 20, "zh-CN");
    expect(zhHits.some((hit) => hit.page === "shortcuts")).toBe(true);
    expect(
      zhHits.find((hit) => hit.page === "shortcuts")?.subtitle,
    ).toBe("presentation/configs/shortcuts.toml");

    const enHits = searchConfig(null, "shortcut", 20, "en-US");
    expect(enHits.some((hit) => hit.page === "shortcuts")).toBe(true);
  });
});
