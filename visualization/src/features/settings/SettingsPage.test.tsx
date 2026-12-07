// @vitest-environment jsdom
import { localizeField, t } from "../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import configContext from "../../../test/fixtures/contracts/config-context.json";
import configViews from "../../../test/fixtures/contracts/config-views.json";
import presetFixture from "../../../test/fixtures/contracts/preset.json";
import {
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { useConfigDraftStore } from "./draft/store";
import { useSettingsUiStore } from "./uiStore";
import { SETTINGS_GROUPS } from "./pages";
import { SettingsPage } from "./SettingsPage";
import { SettingsPlaceholderPage } from "./SettingsPlaceholderPage";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG = {
  surfaces: [
    { id: "execution", title: "Execution", description: "Shell and scripts" },
  ],
  field_groups: [
    {
      id: "execution.general",
      surface: "execution",
      title: "General",
      description: "",
    },
  ],
  collections: [],
  fields: [
    {
      path: "execution.enabled",
      surface: "execution",
      group: "execution.general",
      title: "Execution Enabled",
      description: "Register the execution domain.",
      value_kind: "boolean",
      importance: "primary",
      credential_reference: false,
    },
  ],
  document_fields: [],
};

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;

function text(): string {
  return container.textContent ?? "";
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  resetAppStores();
  useConfigDraftStore.getState().reset();
  useSettingsUiStore.setState({
    page: "overview",
    focusPath: null,
  });
  endpoint = new FakeEndpoint();
  endpoint.get("/v2/config/catalog", () => jsonResponse(CATALOG));
  endpoint.get("/v2/config/context", () => jsonResponse(configContext));
  endpoint.get("/v2/config/presets", () =>
    jsonResponse({ presets: [presetFixture] }),
  );
  const views = configViews as { saved: unknown; active: unknown };
  endpoint.get("/v2/config", (request) =>
    jsonResponse(
      new URL(request.url).searchParams.get("view") === "active"
        ? views.active
        : views.saved,
    ),
  );
  wireConnectedStores(endpoint, makeStatus());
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

describe("SettingsPage shell", () => {
  it("renders the six groups, the interface entry and the overview after loading", async () => {
    await act(async () => {
      root.render(<SettingsPage />);
    });
    await flush();

    for (const group of SETTINGS_GROUPS) {
      expect(text()).toContain(t(`settings.group.${group.id}`));
    }
    expect(text()).toContain(t("settings.overview.running"));
    expect(text()).toContain("Balanced"); // preset summary
    expect(text()).toContain(t("settings.bottom.noChanges"));
    expect(container.querySelector(".settings-shell > .contents > .settings-footer-area")).not.toBeNull();
  });

  it("renders the run-plans page from the overview group", async () => {
    endpoint.get("/v2/config/presets/", () => jsonResponse(presetFixture));
    await act(async () => {
      root.render(<SettingsPage />);
    });
    await flush();

    const button = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(t("settings.page.plans.title")),
    );
    expect(button).toBeDefined();
    await act(async () => {
      button?.click();
    });
    await flush();
    expect(useSettingsUiStore.getState().page).toBe("plans");
    expect(text()).toContain(t("settings.newPlan"));
    expect(text()).toContain(t("settings.planContent"));
    expect(text()).toContain(t("settings.planChanges"));
    expect(text()).toContain("Balanced");
  });

  it("keeps an honest fallback component for pages without an implementation", async () => {
    await act(async () => {
      root.render(<SettingsPlaceholderPage page="plans" />);
    });
    await flush();
    expect(text()).toContain(t("settings.pageUnavailable"));
    expect(text()).toContain(t("settings.group.overview"));
  });

  it("routes catalog search hits to their owning page", async () => {
    await act(async () => {
      root.render(<SettingsPage />);
    });
    await flush();

    const input = container.querySelector(
      `input[placeholder="${t("settings.nav.searchPlaceholder")}"]`,
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    await act(async () => {
      setInputValue(input!, "execution");
    });
    const hit = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(localizeField(useConfigDraftStore.getState().catalog!.fields[0]).title),
    );
    expect(hit).toBeDefined();
    await act(async () => {
      hit?.click();
    });
    await flush();
    expect(useSettingsUiStore.getState().page).toBe("execution");
    // The target page consumed the focus request and highlighted the field.
    expect(
      container.querySelector('[data-field-path="execution.enabled"]'),
    ).not.toBeNull();
    expect(useSettingsUiStore.getState().focusPath).toBeNull();
  });

  it("owns dotenv drafts on the credentials page (count, locate, reset)", async () => {
    await act(async () => {
      root.render(<SettingsPage />);
    });
    await flush();

    // Stage one credential value: the draft path is the bare variable name.
    await act(async () => {
      useConfigDraftStore
        .getState()
        .setValue("dotenv", "OPENAI_API_KEY", "sk-test");
    });
    await flush();

    // The nav count lands on the Credentials page.
    const navRow = [...container.querySelectorAll("nav button")].find((item) =>
      item.textContent?.includes(t("settings.page.credentials.title")),
    );
    expect(navRow?.textContent).toContain("1");

    // The overview local-changes list locates the entry to its owning page.
    const locate = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "OPENAI_API_KEY",
    );
    expect(locate).toBeDefined();
    await act(async () => {
      locate?.click();
    });
    await flush();
    expect(useSettingsUiStore.getState().page).toBe("credentials");

    // The page keeps its own Discard button as the equivalent path…
    expect(text()).toContain(`${t("common.discard")}1 ${t("settings.credentialChanges")}`);

    // …and the bottom bar reset now withdraws the credentials draft.
    const reset = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes(t("settings.bottom.resetPage")),
    ) as HTMLButtonElement | undefined;
    expect(reset).toBeDefined();
    expect(reset!.disabled).toBe(false);
    await act(async () => {
      reset!.click();
    });
    await flush();
    expect(Object.keys(useConfigDraftStore.getState().drafts)).toHaveLength(0);
    expect(
      [...container.querySelectorAll("nav button")].find((item) =>
        item.textContent?.includes(t("settings.page.credentials.title")),
      )?.textContent,
    ).not.toContain("1");
  });

  it("expands the raw structured details of an apply failure", async () => {
    await act(async () => {
      root.render(<SettingsPage />);
    });
    await flush();

    await act(async () => {
      useConfigDraftStore.getState().failApply({
        kind: "config-invalid",
        key: "execution.enabled",
        message: "not a boolean",
        details: { key: "execution.enabled", expected: "boolean", got: "maybe" },
      });
    });
    await flush();
    expect(text()).toContain(t("settings.overview.failure.configInvalid"));
    expect(text()).not.toContain('"expected"');

    const toggle = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === t("settings.overview.showDetails"),
    );
    expect(toggle).toBeDefined();
    await act(async () => {
      toggle?.click();
    });
    await flush();
    expect(text()).toContain('"expected"');
    expect(text()).toContain('"boolean"');

    // Failures without structured details offer no expander.
    await act(async () => {
      useConfigDraftStore.getState().failApply({
        kind: "activation-unavailable",
        message: "busy",
      });
    });
    await flush();
    expect(
      [...container.querySelectorAll("button")].find(
        (item) => item.textContent === t("settings.overview.showDetails"),
      ),
    ).toBeUndefined();
  });

  it("navigates to AppearancePage under Interface & appearance without rendering Agent draft bar, and routes presentation searches", async () => {
    endpoint.get("/v2/presentation/configs/interface", () =>
      jsonResponse({
        id: "interface",
        path: "configs/interface.toml",
        values: {
          locale: "zh-CN",
          theme: "light",
          component_style: "etched",
          backdrop: "starfield",
          backdrop_motion: "subtle",
          chrome_style: "starfield",
          font_sans: "inter",
          font_mono: "jetbrains",
          font_size: 14,
          line_height: 1.6,
          density: "comfortable",
          reduced_motion: false,
        },
        defaults: {
          locale: "zh-CN",
          theme: "light",
          component_style: "etched",
          backdrop: "starfield",
          backdrop_motion: "subtle",
          chrome_style: "starfield",
          font_sans: "inter",
          font_mono: "jetbrains",
          font_size: 14,
          line_height: 1.6,
          density: "comfortable",
          reduced_motion: false,
        },
      }),
    );

    await act(async () => {
      root.render(<SettingsPage />);
    });
    await flush();

    const navButtons = [...container.querySelectorAll<HTMLButtonElement>("nav button")];
    const interfaceIdx = navButtons.findIndex((item) =>
      item.textContent?.includes(t("settings.page.interface.title")),
    );
    const shortcutsIdx = navButtons.findIndex((item) =>
      item.textContent?.includes(t("settings.page.shortcuts.title")),
    );
    const appearanceIdx = navButtons.findIndex((item) =>
      item.textContent?.includes(t("settings.page.appearance.title")),
    );
    expect(interfaceIdx).toBeGreaterThanOrEqual(0);
    expect(shortcutsIdx).toBe(interfaceIdx + 1);
    expect(appearanceIdx).toBe(shortcutsIdx + 1);

    await act(async () => {
      navButtons[appearanceIdx]!.click();
    });
    await flush();
    expect(useSettingsUiStore.getState().page).toBe("appearance");
    expect(container.querySelector('[data-style-option="etched"]')).not.toBeNull();
    expect(
      container.querySelector(".settings-shell > .contents > .settings-footer-area"),
    ).toBeNull();

    // Search for a presentation term routes directly to AppearancePage
    await act(async () => {
      useSettingsUiStore.getState().setPage("overview");
    });
    const input = container.querySelector(
      `input[placeholder="${t("settings.nav.searchPlaceholder")}"]`,
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(input, "luminous");
    });
    const hit = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((item) =>
      item.textContent?.includes(t("settings.componentStyle")),
    );
    expect(hit).toBeDefined();
    await act(async () => {
      hit!.click();
    });
    await flush();
    expect(useSettingsUiStore.getState().page).toBe("appearance");

    // Search for stage backdrop ("深空星辰") and chrome style ("星雾磨砂") both route to AppearancePage
    await act(async () => {
      useSettingsUiStore.getState().setPage("overview");
      setInputValue(input, "深空星辰");
    });
    const backdropHit = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((item) =>
      item.textContent?.includes(t("settings.stageBackdrop")),
    );
    expect(backdropHit).toBeDefined();
    await act(async () => {
      backdropHit!.click();
    });
    await flush();
    expect(useSettingsUiStore.getState().page).toBe("appearance");

    await act(async () => {
      useSettingsUiStore.getState().setPage("overview");
      setInputValue(input, "星雾磨砂");
    });
    const chromeHit = [...container.querySelectorAll<HTMLButtonElement>("nav button")].find((item) =>
      item.textContent?.includes(t("settings.chromeStyle")),
    );
    expect(chromeHit).toBeDefined();
    await act(async () => {
      chromeHit!.click();
    });
    await flush();
    expect(useSettingsUiStore.getState().page).toBe("appearance");
  });
});

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
