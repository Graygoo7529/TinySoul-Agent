// @vitest-environment jsdom
import { t } from "../../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { FakeEndpoint, jsonResponse, makeStatus, resetAppStores, wireConnectedStores } from "../../../app/testing";
import type { InterfaceSettings, PresentationConfig } from "../../../api/v2/presentation";
import {
  applyUiPrefsToDocument, REDUCED_MOTION_CLASS, UI_PREFS_DEFAULTS, useUiPrefsStore,
} from "../../../store/uiPrefsStore";
import { resetPresentation } from "../presentationController";
import { AppearancePage } from "./AppearancePage";
import { InterfacePage } from "./InterfacePage";
import fixture from "../../../../test/fixtures/contracts/presentation-config.json";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const route = "/v2/presentation/configs/interface";
let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let config: PresentationConfig;

beforeEach(() => {
  localStorage.clear();
  resetPresentation();
  resetAppStores();
  config = structuredClone(fixture) as PresentationConfig;
  config.values = { ...config.defaults };
  endpoint = new FakeEndpoint();
  endpoint.get(route, () => jsonResponse(config));
  endpoint.on("PATCH", route, (request) => {
    const { changes } = JSON.parse(request.bodyText!) as { changes: Partial<InterfaceSettings> };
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

async function click(text: string) {
  const button = [...container.querySelectorAll("button")].find((item) => item.textContent === text);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it("projects shared typography, component style and motion into the document", () => {
  const target = document.createElement("html");
  applyUiPrefsToDocument(
    { ...UI_PREFS_DEFAULTS, componentStyle: "luminous", fontSize: 16, density: "compact", reducedMotion: true },
    target,
  );
  expect(target.style.getPropertyValue("--ui-font-size")).toBe("16px");
  expect(target.style.getPropertyValue("--ui-density")).toBe("0.85");
  expect(target.getAttribute("data-ui-style")).toBe("luminous");
  expect(target.classList.contains(REDUCED_MOTION_CLASS)).toBe(true);
  applyUiPrefsToDocument({ ...UI_PREFS_DEFAULTS, componentStyle: "minimal", fontMono: "cascadia" }, target);
  expect(target.style.getPropertyValue("--font-mono")).toContain("Cascadia Code");
  expect(target.getAttribute("data-ui-style")).toBe("minimal");
  expect(target.classList.contains(REDUCED_MOTION_CLASS)).toBe(false);
});

it("saves theme, component style and typography on AppearancePage and scopes reset to appearance keys", async () => {
  config.values = { ...config.defaults, locale: "en-US", density: "compact" };
  await act(async () => root.render(<AppearancePage />));
  await click(t("settings.theme.dark", undefined, "en-US"));
  expect(config.values.theme).toBe("dark");
  const luminousRadio = container.querySelector('[data-style-option="luminous"]') as HTMLButtonElement | null;
  expect(luminousRadio).not.toBeNull();
  await act(async () => luminousRadio!.click());
  expect(config.values.component_style).toBe("luminous");
  const select = container.querySelector("select")!;
  await act(async () => {
    select.value = "serif";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(config.values.font_sans).toBe("serif");
  expect(container.textContent).toContain(t("settings.savedToProject", undefined, "en-US"));
  expect(localStorage.getItem("tinysoul-ui-prefs")).toBeNull();
  expect(endpoint.calls("/v2/config/apply", "POST")).toHaveLength(0);

  // Scoped appearance reset restores theme/style/fonts while preserving interface locale & density.
  await click(t("settings.resetAppearanceDefaults", undefined, "en-US"));
  expect(config.values.theme).toBe(config.defaults.theme);
  expect(config.values.component_style).toBe(config.defaults.component_style);
  expect(config.values.font_sans).toBe(config.defaults.font_sans);
  expect(config.values.locale).toBe("en-US");
  expect(config.values.density).toBe("compact");
  expect(useUiPrefsStore.getState().pending).toEqual({});
});

it("saves language, density and motion on InterfacePage and scopes reset to interface keys", async () => {
  config.values = { ...config.defaults, theme: "dark", component_style: "minimal" };
  await act(async () => root.render(<InterfacePage />));
  await click("English");
  expect(config.values.locale).toBe("en-US");
  expect(useUiPrefsStore.getState().saved.locale).toBe("en-US");
  await click(t("settings.density.compact", undefined, "en-US"));
  await act(async () => {
    (container.querySelector("[role='switch']") as HTMLButtonElement).click();
  });
  expect(config.values.density).toBe("compact");
  expect(config.values.reduced_motion).toBe(true);

  // Scoped interface reset restores locale/density/motion while preserving appearance theme & style.
  await click(t("settings.resetProjectInterfaceDefaults", undefined, "en-US"));
  expect(config.values.locale).toBe(config.defaults.locale);
  expect(config.values.density).toBe(config.defaults.density);
  expect(config.values.reduced_motion).toBe(config.defaults.reduced_motion);
  expect(config.values.theme).toBe("dark");
  expect(config.values.component_style).toBe("minimal");
});

it("keeps disconnected controls disabled on both InterfacePage and AppearancePage without uploading defaults", async () => {
  resetAppStores();
  await act(async () => root.render(<AppearancePage />));
  expect(container.querySelector("fieldset")?.disabled).toBe(true);
  await click("深色");
  expect(endpoint.calls(route, "PATCH")).toHaveLength(0);
  expect(container.textContent).toContain("连接项目后");

  await act(async () => root.render(<InterfacePage />));
  expect(container.querySelector("fieldset")?.disabled).toBe(true);
  await click("English");
  expect(endpoint.calls(route, "PATCH")).toHaveLength(0);
});
