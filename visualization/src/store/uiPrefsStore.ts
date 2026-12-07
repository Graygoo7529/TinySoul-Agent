/** Shared project interface values and their unconfirmed local edits. */
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { InterfaceSettings } from "../api/v2/presentation";

export type ThemeMode = InterfaceSettings["theme"];
export type ComponentStyleChoice = InterfaceSettings["component_style"];
export type BackdropChoice = InterfaceSettings["backdrop"];
export type BackdropMotionChoice = InterfaceSettings["backdrop_motion"];
export type ChromeStyleChoice = InterfaceSettings["chrome_style"];
export type LocaleChoice = InterfaceSettings["locale"];
export type SansFontChoice = InterfaceSettings["font_sans"];
export type ProseFontChoice = InterfaceSettings["font_prose"];
export type MonoFontChoice = InterfaceSettings["font_mono"];
export type DensityChoice = InterfaceSettings["density"];

export interface UiPrefs {
  locale: LocaleChoice;
  theme: ThemeMode;
  componentStyle: ComponentStyleChoice;
  backdrop: BackdropChoice;
  backdropMotion: BackdropMotionChoice;
  chromeStyle: ChromeStyleChoice;
  fontSans: SansFontChoice;
  fontProse: ProseFontChoice;
  fontMono: MonoFontChoice;
  fontSize: number;
  codeFontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  density: DensityChoice;
  reducedMotion: boolean;
}

/** Rendering defaults before connecting; never automatically uploaded. */
export const UI_PREFS_DEFAULTS: UiPrefs = {
  locale: "zh-CN",
  theme: "dark",
  componentStyle: "luminous",
  backdrop: "starfield",
  backdropMotion: "subtle",
  chromeStyle: "starfield",
  fontSans: "noto_serif",
  fontProse: "noto_serif",
  fontMono: "jetbrains",
  fontSize: 15,
  codeFontSize: 13,
  lineHeight: 1.7,
  paragraphSpacing: 0.75,
  density: "comfortable",
  reducedMotion: false,
};
export const FONT_SIZE_RANGE = { min: 12, max: 18 } as const;
export const CODE_FONT_SIZE_RANGE = { min: 11, max: 18 } as const;
export const LINE_HEIGHT_RANGE = { min: 1.3, max: 2.0 } as const;
export const PARAGRAPH_SPACING_RANGE = { min: 0.25, max: 1.4 } as const;

export interface UiPrefsState {
  saved: UiPrefs;
  defaults: UiPrefs;
  pending: Partial<UiPrefs>;
  phase: "idle" | "loading" | "ready" | "error";
  loadError: string | null;
  saving: boolean;
  saveError: string | null;
}

export function initialUiPrefsState(): UiPrefsState {
  return {
    saved: { ...UI_PREFS_DEFAULTS },
    defaults: { ...UI_PREFS_DEFAULTS },
    pending: {},
    phase: "idle",
    loadError: null,
    saving: false,
    saveError: null,
  };
}

export const useUiPrefsStore = create<UiPrefsState>()(initialUiPrefsState);

export function useUiPrefs(): UiPrefs {
  return useUiPrefsStore(useShallow((state) => ({ ...state.saved, ...state.pending })));
}

export function prefsFromApi(values: InterfaceSettings): UiPrefs {
  return {
    locale: values.locale,
    theme: values.theme,
    componentStyle: values.component_style ?? "luminous",
    backdrop: values.backdrop ?? "starfield",
    backdropMotion: values.backdrop_motion ?? "subtle",
    chromeStyle: values.chrome_style ?? "starfield",
    fontSans: values.font_sans,
    fontProse: values.font_prose ?? "noto_serif",
    fontMono: values.font_mono,
    fontSize: values.font_size,
    codeFontSize: values.code_font_size ?? 13,
    lineHeight: values.line_height,
    paragraphSpacing: values.paragraph_spacing ?? 0.75,
    density: values.density,
    reducedMotion: values.reduced_motion,
  };
}

export function prefsPatchToApi(patch: Partial<UiPrefs>): Partial<InterfaceSettings> {
  return {
    ...(patch.locale !== undefined && { locale: patch.locale }),
    ...(patch.theme !== undefined && { theme: patch.theme }),
    ...(patch.componentStyle !== undefined && { component_style: patch.componentStyle }),
    ...(patch.backdrop !== undefined && { backdrop: patch.backdrop }),
    ...(patch.backdropMotion !== undefined && { backdrop_motion: patch.backdropMotion }),
    ...(patch.chromeStyle !== undefined && { chrome_style: patch.chromeStyle }),
    ...(patch.fontSans !== undefined && { font_sans: patch.fontSans }),
    ...(patch.fontProse !== undefined && { font_prose: patch.fontProse }),
    ...(patch.fontMono !== undefined && { font_mono: patch.fontMono }),
    ...(patch.fontSize !== undefined && { font_size: patch.fontSize }),
    ...(patch.codeFontSize !== undefined && { code_font_size: patch.codeFontSize }),
    ...(patch.lineHeight !== undefined && { line_height: patch.lineHeight }),
    ...(patch.paragraphSpacing !== undefined && { paragraph_spacing: patch.paragraphSpacing }),
    ...(patch.density !== undefined && { density: patch.density }),
    ...(patch.reducedMotion !== undefined && { reduced_motion: patch.reducedMotion }),
  };
}

// ---------------------------------------------------------------------------
// Applying preferences to the document
// ---------------------------------------------------------------------------

const SANS_STACKS: Record<SansFontChoice, string> = {
  inter:
    '"Inter Variable", "Inter", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  system:
    'system-ui, -apple-system, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif',
  noto_serif:
    '"Noto Serif SC", Georgia, "Songti SC", "STSong", "SimSun", serif',
  serif: 'Georgia, "Times New Roman", "Songti SC", "SimSun", serif',
};

const PROSE_STACKS: Record<Exclude<ProseFontChoice, "inherit">, string> = {
  noto_serif: SANS_STACKS.noto_serif,
  inter: SANS_STACKS.inter,
  system: SANS_STACKS.system,
  serif: SANS_STACKS.serif,
};

const MONO_STACKS: Record<MonoFontChoice, string> = {
  jetbrains:
    '"JetBrains Mono Variable", "JetBrains Mono", "Cascadia Code", Consolas, monospace',
  system: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  cascadia: '"Cascadia Code", ui-monospace, Consolas, monospace',
};

const DENSITY_SCALE: Record<DensityChoice, number> = {
  compact: 0.85,
  comfortable: 1,
  roomy: 1.18,
};

/** Reduced-motion class toggled on the document root; index.css consumes it. */
export const REDUCED_MOTION_CLASS = "ui-reduced-motion";

/**
 * Push the preferences onto the document: CSS custom properties consumed by
 * index.css (separating UI controls from document/prose typography, line height,
 * and paragraph spacing), plus reduced-motion and the three composable surface
 * slots (`data-ui-style`, `data-backdrop` + `data-backdrop-motion`, `data-chrome-style`).
 */
export function applyUiPrefsToDocument(
  prefs: UiPrefs,
  target?: {
    style: CSSStyleDeclaration;
    classList: DOMTokenList;
    dataset?: DOMStringMap;
    setAttribute?: (name: string, value: string) => void;
  },
): void {
  const element =
    target ?? (document.documentElement as HTMLElement);
  const resolvedProseKey =
    prefs.fontProse === "inherit" ? prefs.fontSans : prefs.fontProse;
  const proseStack =
    prefs.fontProse === "inherit"
      ? SANS_STACKS[prefs.fontSans]
      : PROSE_STACKS[prefs.fontProse];
  const backdrop = prefs.backdrop ?? "starfield";
  const chromeStyle = prefs.chromeStyle ?? "starfield";
  const effectiveMotion: BackdropMotionChoice =
    prefs.reducedMotion || backdrop === "plain"
      ? "off"
      : (prefs.backdropMotion ?? "subtle");
  element.style.setProperty("--font-sans", SANS_STACKS[prefs.fontSans]);
  element.style.setProperty("--font-prose", proseStack);
  element.style.setProperty("--font-mono", MONO_STACKS[prefs.fontMono]);
  element.style.setProperty("--ui-font-size", `${prefs.fontSize}px`);
  element.style.setProperty("--code-font-size", `${prefs.codeFontSize}px`);
  element.style.setProperty("--prose-line-height", String(prefs.lineHeight));
  element.style.setProperty("--prose-paragraph-gap", `${prefs.paragraphSpacing}em`);
  element.style.setProperty("--ui-density", String(DENSITY_SCALE[prefs.density]));
  element.classList.toggle(REDUCED_MOTION_CLASS, prefs.reducedMotion);
  if (element.setAttribute !== undefined) {
    element.setAttribute("data-ui-style", prefs.componentStyle);
    element.setAttribute("data-backdrop", backdrop);
    element.setAttribute("data-backdrop-motion", effectiveMotion);
    element.setAttribute("data-chrome-style", chromeStyle);
    element.setAttribute("data-ui-font", prefs.fontSans);
    element.setAttribute("data-prose-font", resolvedProseKey);
  } else if (element.dataset !== undefined) {
    element.dataset.uiStyle = prefs.componentStyle;
    element.dataset.backdrop = backdrop;
    element.dataset.backdropMotion = effectiveMotion;
    element.dataset.chromeStyle = chromeStyle;
    element.dataset.uiFont = prefs.fontSans;
    element.dataset.proseFont = resolvedProseKey;
  }
}
