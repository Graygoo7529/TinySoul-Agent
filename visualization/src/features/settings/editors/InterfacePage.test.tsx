// @vitest-environment jsdom
import { t } from "../../../i18n";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { FakeEndpoint, jsonResponse, makeStatus, resetAppStores, wireConnectedStores } from "../../../app/testing";
import type { InterfaceSettings, PresentationConfig } from "../../../api/v2/presentation";
import { useAppStore } from "../../../store/appStore";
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
  useAppStore.setState({ autoHideTopBar: false, closeToTray: true });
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

it("projects UI vs prose typography, paragraph spacing, component style, chat backdrop and motion into the document", () => {
  expect(UI_PREFS_DEFAULTS.theme).toBe("dark");
  expect(UI_PREFS_DEFAULTS.componentStyle).toBe("luminous");
  expect(UI_PREFS_DEFAULTS.chatBackdrop).toBe("follow");
  expect(UI_PREFS_DEFAULTS.fontSans).toBe("noto_serif");
  expect(UI_PREFS_DEFAULTS.fontProse).toBe("noto_serif");
  expect(UI_PREFS_DEFAULTS.fontSize).toBe(15);
  expect(UI_PREFS_DEFAULTS.codeFontSize).toBe(13);
  expect(UI_PREFS_DEFAULTS.lineHeight).toBe(1.7);
  const target = document.createElement("html");
  applyUiPrefsToDocument(
    {
      ...UI_PREFS_DEFAULTS,
      componentStyle: "etched",
      chatBackdrop: "follow",
      fontSans: "inter",
      fontProse: "noto_serif",
      fontSize: 16,
      codeFontSize: 14,
      lineHeight: 1.75,
      paragraphSpacing: 0.9,
      density: "compact",
      reducedMotion: true,
    },
    target,
  );
  expect(target.style.getPropertyValue("--font-sans")).toContain("Inter");
  expect(target.style.getPropertyValue("--font-prose")).toContain("Noto Serif SC");
  expect(target.style.getPropertyValue("--ui-font-size")).toBe("16px");
  expect(target.style.getPropertyValue("--code-font-size")).toBe("14px");
  expect(target.style.getPropertyValue("--prose-line-height")).toBe("1.75");
  expect(target.style.getPropertyValue("--prose-paragraph-gap")).toBe("0.9em");
  expect(target.style.getPropertyValue("--ui-density")).toBe("0.85");
  expect(target.getAttribute("data-ui-style")).toBe("etched");
  expect(target.getAttribute("data-chat-backdrop")).toBe("blueprint");
  expect(target.getAttribute("data-chat-backdrop-pref")).toBe("follow");
  expect(target.getAttribute("data-ui-font")).toBe("inter");
  expect(target.getAttribute("data-prose-font")).toBe("noto_serif");
  expect(target.classList.contains(REDUCED_MOTION_CLASS)).toBe(true);

  applyUiPrefsToDocument(
    {
      ...UI_PREFS_DEFAULTS,
      componentStyle: "minimal",
      chatBackdrop: "starfield",
      fontSans: "system",
      fontProse: "inherit",
      fontMono: "cascadia",
    },
    target,
  );
  expect(target.style.getPropertyValue("--font-prose")).toBe(target.style.getPropertyValue("--font-sans"));
  expect(target.style.getPropertyValue("--font-mono")).toContain("Cascadia Code");
  expect(target.getAttribute("data-ui-style")).toBe("minimal");
  expect(target.getAttribute("data-chat-backdrop")).toBe("starfield");
  expect(target.getAttribute("data-chat-backdrop-pref")).toBe("starfield");
  expect(target.getAttribute("data-prose-font")).toBe("system");
  expect(target.classList.contains(REDUCED_MOTION_CLASS)).toBe(false);
});

it("saves theme, component style, chat backdrop, UI/document fonts and spacing on AppearancePage and scopes reset to appearance keys", async () => {
  config.values = { ...config.defaults, locale: "en-US", density: "compact" };
  await act(async () => root.render(<AppearancePage />));
  await click(t("settings.theme.light", undefined, "en-US"));
  expect(config.values.theme).toBe("light");
  const etchedRadio = container.querySelector('[data-style-option="etched"]') as HTMLButtonElement | null;
  expect(etchedRadio).not.toBeNull();
  await act(async () => etchedRadio!.click());
  expect(config.values.component_style).toBe("etched");
  const starfieldRadio = container.querySelector('[data-backdrop-option="starfield"]') as HTMLButtonElement | null;
  expect(starfieldRadio).not.toBeNull();
  await act(async () => starfieldRadio!.click());
  expect(config.values.chat_backdrop).toBe("starfield");

  const uiFontSelect = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${t("settings.interfaceFont", undefined, "en-US")}"]`,
  )!;
  const docFontSelect = container.querySelector<HTMLSelectElement>(
    `select[aria-label="${t("settings.documentFont", undefined, "en-US")}"]`,
  )!;
  await act(async () => {
    uiFontSelect.value = "serif";
    uiFontSelect.dispatchEvent(new Event("change", { bubbles: true }));
    docFontSelect.value = "inherit";
    docFontSelect.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(config.values.font_sans).toBe("serif");
  expect(config.values.font_prose).toBe("inherit");
  expect(container.textContent).toContain(t("settings.savedToProject", undefined, "en-US"));
  expect(localStorage.getItem("tinysoul-ui-prefs")).toBeNull();
  expect(endpoint.calls("/v2/config/apply", "POST")).toHaveLength(0);

  const codeSizeInput = container.querySelector<HTMLInputElement>(
    `input[aria-label="${t("settings.codeFontSize", undefined, "en-US")}"]`,
  )!;
  expect(codeSizeInput.value).toBe("13");
  await act(async () => {
    codeSizeInput.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(codeSizeInput, "15");
    codeSizeInput.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    codeSizeInput.blur();
  });
  expect(config.values.code_font_size).toBe(15);

  // Scoped appearance reset restores theme/style/backdrop/fonts/codeFontSize while preserving interface locale & density.
  await click(t("settings.resetAppearanceDefaults", undefined, "en-US"));
  expect(config.values.theme).toBe(config.defaults.theme);
  expect(config.values.component_style).toBe(config.defaults.component_style);
  expect(config.values.chat_backdrop).toBe(config.defaults.chat_backdrop);
  expect(config.values.font_sans).toBe(config.defaults.font_sans);
  expect(config.values.font_prose).toBe(config.defaults.font_prose);
  expect(config.values.code_font_size).toBe(13);
  expect(config.values.locale).toBe("en-US");
  expect(config.values.density).toBe("compact");
  expect(useUiPrefsStore.getState().pending).toEqual({});
});

it("saves language, density, motion and local topbar auto-hide on InterfacePage", async () => {
  config.values = { ...config.defaults, theme: "light", component_style: "minimal" };
  await act(async () => root.render(<InterfacePage />));
  await click("English");
  expect(config.values.locale).toBe("en-US");
  expect(useUiPrefsStore.getState().saved.locale).toBe("en-US");
  await click(t("settings.density.compact", undefined, "en-US"));
  const switches = [...container.querySelectorAll<HTMLButtonElement>("[role='switch']")];
  await act(async () => {
    switches[0]!.click();
  });
  expect(config.values.density).toBe("compact");
  expect(config.values.reduced_motion).toBe(true);

  // Device-local auto-hide top bar switch updates appStore without patching PresentationService
  const autoHideSwitch = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${t("settings.autoHideTopBar", undefined, "en-US")}"]`,
  )!;
  expect(autoHideSwitch.getAttribute("aria-checked")).toBe("false");
  await act(async () => autoHideSwitch.click());
  expect(useAppStore.getState().autoHideTopBar).toBe(true);

  // Scoped interface reset restores locale/density/motion while preserving appearance theme & style.
  await click(t("settings.resetProjectInterfaceDefaults", undefined, "en-US"));
  expect(config.values.locale).toBe(config.defaults.locale);
  expect(config.values.density).toBe(config.defaults.density);
  expect(config.values.reduced_motion).toBe(config.defaults.reduced_motion);
  expect(config.values.theme).toBe("light");
  expect(config.values.component_style).toBe("minimal");
});

it("keeps disconnected controls disabled on both InterfacePage and AppearancePage without uploading defaults", async () => {
  resetAppStores();
  await act(async () => root.render(<AppearancePage />));
  expect(container.querySelector("fieldset")?.disabled).toBe(true);
  await click("浅色");
  expect(endpoint.calls(route, "PATCH")).toHaveLength(0);
  expect(container.textContent).toContain("连接项目后");

  await act(async () => root.render(<InterfacePage />));
  expect(container.querySelector("fieldset")?.disabled).toBe(true);
  await click("English");
  expect(endpoint.calls(route, "PATCH")).toHaveLength(0);
});
