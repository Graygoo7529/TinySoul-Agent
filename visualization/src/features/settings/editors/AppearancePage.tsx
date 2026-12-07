import { useEffect, useMemo, useState } from "react";
import { Check, Sparkles } from "lucide-react";

import { useI18n } from "../../../i18n";
import { highlightCodeToHtml } from "../../../components/markdown/highlightCode";
import { SectionCard } from "../../../components/ui/Card";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { StageBackdropFx } from "../../../components/ui/StageBackdropFx";
import {
  CODE_FONT_SIZE_RANGE,
  FONT_SIZE_RANGE,
  LINE_HEIGHT_RANGE,
  PARAGRAPH_SPACING_RANGE,
  type BackdropChoice,
  type BackdropMotionChoice,
  type ChromeStyleChoice,
  type ComponentStyleChoice,
  type MonoFontChoice,
  type ProseFontChoice,
  type SansFontChoice,
  type ThemeMode,
} from "../../../store/uiPrefsStore";
import { inputChrome } from "../fieldChrome";
import {
  APPEARANCE_PREF_KEYS,
  resetInterfacePrefs,
  setInterfacePref,
  updateInterface,
} from "../presentationController";
import { SettingsPageBody } from "./draftCompositeControls";
import {
  PrefRow,
  PresentationSyncBanner,
  usePresentationPageState,
} from "./InterfacePage";

/**
 * Shared project appearance & style settings (`外观与风格`): theme, quick
 * harmony presets, three orthogonal composable surface slots (`component_style`,
 * `backdrop` + `backdrop_motion`, `chrome_style`), UI vs document/prose
 * typography, code font, and reading rhythm, backed by `PresentationService`
 * (`presentation/configs/interface.toml`).
 */

const SANS_OPTIONS: readonly SansFontChoice[] = [
  "noto_serif",
  "inter",
  "system",
  "serif",
];

const PROSE_OPTIONS: readonly ProseFontChoice[] = [
  "noto_serif",
  "inherit",
  "inter",
  "system",
  "serif",
];

const MONO_OPTIONS: readonly MonoFontChoice[] = [
  "jetbrains",
  "system",
  "cascadia",
];

const THEME_OPTIONS: { value: ThemeMode; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const COMPONENT_STYLES: readonly ComponentStyleChoice[] = [
  "luminous",
  "etched",
  "minimal",
];

const STAGE_BACKDROPS: readonly BackdropChoice[] = [
  "starfield",
  "aurora",
  "blueprint",
  "plain",
];

const BACKDROP_MOTIONS: readonly BackdropMotionChoice[] = [
  "off",
  "subtle",
  "vivid",
];

const CHROME_STYLES: readonly ChromeStyleChoice[] = [
  "starfield",
  "aurora",
  "blueprint",
  "plain",
];

interface HarmonyPreset {
  id: "stellar" | "cyber" | "aurora" | "ink";
  componentStyle: ComponentStyleChoice;
  backdrop: BackdropChoice;
  backdropMotion: BackdropMotionChoice;
  chromeStyle: ChromeStyleChoice;
  swatchClass: string;
}

const HARMONY_PRESETS: readonly HarmonyPreset[] = [
  {
    id: "stellar",
    componentStyle: "luminous",
    backdrop: "starfield",
    backdropMotion: "subtle",
    chromeStyle: "starfield",
    swatchClass: "bg-gradient-to-br from-indigo-400 via-violet-400 to-sky-400",
  },
  {
    id: "cyber",
    componentStyle: "etched",
    backdrop: "blueprint",
    backdropMotion: "subtle",
    chromeStyle: "blueprint",
    swatchClass: "bg-gradient-to-br from-teal-400 via-cyan-400 to-emerald-400",
  },
  {
    id: "aurora",
    componentStyle: "luminous",
    backdrop: "aurora",
    backdropMotion: "subtle",
    chromeStyle: "aurora",
    swatchClass: "bg-gradient-to-br from-indigo-400 via-sky-400 to-purple-400",
  },
  {
    id: "ink",
    componentStyle: "minimal",
    backdrop: "plain",
    backdropMotion: "off",
    chromeStyle: "plain",
    swatchClass: "bg-gradient-to-br from-zinc-400 to-zinc-600",
  },
];

export function AppearancePage() {
  const { t } = useI18n();
  const { prefs, state, connected, disabled } = usePresentationPageState();

  return (
    <SettingsPageBody>
      <PresentationSyncBanner connected={connected} state={state} disabled={disabled} />

      <fieldset
        disabled={disabled}
        className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0 disabled:opacity-50"
      >
        <SectionCard
          title={t("settings.appearanceAndStyle")}
          description={t("settings.appearanceAndStyleDescription")}
        >
          <PrefRow
            label={t("settings.theme")}
            description={t("settings.themeOfTheWholeInterface")}
          >
            <SegmentedControl
              ariaLabel={t("settings.theme")}
              layoutId="appearance-theme"
              items={THEME_OPTIONS.map((option) => ({
                value: option.value,
                label:
                  option.value === "light"
                    ? t("settings.theme.light")
                    : t("settings.theme.dark"),
              }))}
              value={prefs.theme}
              onChange={(next) => setInterfacePref("theme", next)}
            />
          </PrefRow>

          {/* Quick Harmony Presets */}
          <div className="mt-3 border-t border-line/70 pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                  <Sparkles size={13} className="text-accent" />
                  <span>{t("settings.harmonyPresets")}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-fg-muted">
                  {t("settings.harmonyPresetsDescription")}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {HARMONY_PRESETS.map((preset) => {
                  const active =
                    prefs.componentStyle === preset.componentStyle &&
                    prefs.backdrop === preset.backdrop &&
                    prefs.backdropMotion === preset.backdropMotion &&
                    prefs.chromeStyle === preset.chromeStyle;
                  const label = t(`settings.preset.${preset.id}.label`);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      data-harmony-preset={preset.id}
                      onClick={() =>
                        updateInterface({
                          componentStyle: preset.componentStyle,
                          backdrop: preset.backdrop,
                          backdropMotion: preset.backdropMotion,
                          chromeStyle: preset.chromeStyle,
                        })
                      }
                      className={`relative inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium transition-[border-color,background-color,color,box-shadow] duration-150 focus-ring ${
                        active
                          ? "aurora-sheath-calm bg-bg-elev text-fg dark:bg-white/[0.05]"
                          : "border-line bg-bg-elev/70 text-fg-muted enabled:hover:border-line-strong enabled:hover:bg-hover/50 enabled:hover:text-fg"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`h-2 w-2 rounded-full ${preset.swatchClass}`}
                      />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Slot 1: Cards & Chat Bubbles */}
          <div className="mt-3.5 border-t border-line/70 pt-3.5">
            <div className="mb-2.5">
              <div className="text-[13px] font-medium text-fg">
                {t("settings.componentStyle")}
              </div>
              <div className="mt-0.5 text-[11px] text-fg-muted">
                {t("settings.componentStyleDescription")}
              </div>
            </div>
            <div
              role="radiogroup"
              aria-label={t("settings.componentStyle")}
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
            >
              {COMPONENT_STYLES.map((style) => {
                const selected = prefs.componentStyle === style;
                const label = t(`settings.style.${style}.label`);
                const desc = t(`settings.style.${style}.desc`);
                return (
                  <button
                    key={style}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-style-option={style}
                    onClick={() => {
                      if (!selected) setInterfacePref("componentStyle", style);
                    }}
                    className={`group relative flex flex-col overflow-hidden rounded-xl border p-2.5 text-left transition-[border-color,box-shadow,background-color] duration-150 focus-ring ${
                      selected
                        ? "aurora-sheath-calm bg-bg-elev dark:bg-white/[0.03]"
                        : "border-line bg-bg-elev enabled:hover:border-line-strong enabled:hover:bg-hover/40"
                    }`}
                  >
                    <StyleMiniature style={style} />
                    <div className="mt-2.5 flex w-full items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold text-fg">
                        {label}
                      </span>
                      <RadioIndicator selected={selected} />
                    </div>
                    <span className="mt-1 line-clamp-2 text-[11px] leading-4 text-fg-muted">
                      {desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Slot 2: Full-App Stage Backdrop + Motion */}
          <div className="mt-3.5 border-t border-line/70 pt-3.5">
            <div className="mb-2.5 flex flex-wrap items-start justify-between gap-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-fg">
                  {t("settings.stageBackdrop")}
                </div>
                <div className="mt-0.5 text-[11px] text-fg-muted">
                  {t("settings.stageBackdropDescription")}
                </div>
              </div>
              <div
                data-motion-control
                className={`flex shrink-0 items-center gap-2 transition-opacity ${
                  prefs.backdrop === "plain" || prefs.reducedMotion ? "opacity-55" : ""
                }`}
              >
                <span className="text-[11.5px] text-fg-muted">
                  {t("settings.backdropMotion")}
                </span>
                <SegmentedControl
                  ariaLabel={t("settings.backdropMotion")}
                  layoutId="appearance-backdrop-motion"
                  items={BACKDROP_MOTIONS.map((motion) => ({
                    value: motion,
                    label: t(`settings.motion.${motion}`),
                  }))}
                  value={prefs.backdropMotion}
                  onChange={(next) => setInterfacePref("backdropMotion", next)}
                />
              </div>
            </div>
            <div
              role="radiogroup"
              aria-label={t("settings.stageBackdrop")}
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-4"
            >
              {STAGE_BACKDROPS.map((backdrop) => {
                const selected = prefs.backdrop === backdrop;
                const label = t(`settings.backdrop.${backdrop}.label`);
                const desc = t(`settings.backdrop.${backdrop}.desc`);
                return (
                  <button
                    key={backdrop}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={desc}
                    data-backdrop-option={backdrop}
                    onClick={() => {
                      if (!selected) setInterfacePref("backdrop", backdrop);
                    }}
                    className={`group relative flex flex-col overflow-hidden rounded-xl border p-2.5 text-left transition-[border-color,box-shadow,background-color] duration-150 focus-ring ${
                      selected
                        ? "aurora-sheath-calm bg-bg-elev dark:bg-white/[0.03]"
                        : "border-line bg-bg-elev enabled:hover:border-line-strong enabled:hover:bg-hover/40"
                    }`}
                  >
                    <BackdropMiniature backdrop={backdrop} />
                    <div className="mt-2 flex w-full items-center justify-between gap-1.5">
                      <span className="truncate text-[12.5px] font-semibold text-fg">
                        {label}
                      </span>
                      <RadioIndicator selected={selected} small />
                    </div>
                    <span className="mt-0.5 line-clamp-2 text-[10.5px] leading-3.5 text-fg-muted">
                      {desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Slot 3: Sidebars & Headers Chrome */}
          <div className="mt-3.5 border-t border-line/70 pt-3.5">
            <div className="mb-2.5">
              <div className="text-[13px] font-medium text-fg">
                {t("settings.chromeStyle")}
              </div>
              <div className="mt-0.5 text-[11px] text-fg-muted">
                {t("settings.chromeStyleDescription")}
              </div>
            </div>
            <div
              role="radiogroup"
              aria-label={t("settings.chromeStyle")}
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-4"
            >
              {CHROME_STYLES.map((chrome) => {
                const selected = prefs.chromeStyle === chrome;
                const label = t(`settings.chrome.${chrome}.label`);
                const desc = t(`settings.chrome.${chrome}.desc`);
                return (
                  <button
                    key={chrome}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={desc}
                    data-chrome-option={chrome}
                    onClick={() => {
                      if (!selected) setInterfacePref("chromeStyle", chrome);
                    }}
                    className={`group relative flex flex-col overflow-hidden rounded-xl border p-2.5 text-left transition-[border-color,box-shadow,background-color] duration-150 focus-ring ${
                      selected
                        ? "aurora-sheath-calm bg-bg-elev dark:bg-white/[0.03]"
                        : "border-line bg-bg-elev enabled:hover:border-line-strong enabled:hover:bg-hover/40"
                    }`}
                  >
                    <ChromeMiniature chrome={chrome} />
                    <div className="mt-2 flex w-full items-center justify-between gap-1.5">
                      <span className="truncate text-[12.5px] font-semibold text-fg">
                        {label}
                      </span>
                      <RadioIndicator selected={selected} small />
                    </div>
                    <span className="mt-0.5 line-clamp-2 text-[10.5px] leading-3.5 text-fg-muted">
                      {desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </SectionCard>

        <SectionCard
          title={t("settings.typography")}
          description={t("settings.readingFontsSizeAndLineHeightAcrossTheApp")}
        >
          <div className="divide-y divide-line/70">
            <PrefRow
              label={t("settings.interfaceFont")}
              description={t("settings.interfaceFontDescription")}
              preview={<FontPreview family="var(--font-sans)" mono={false} />}
            >
              <SelectControl
                ariaLabel={t("settings.interfaceFont")}
                options={SANS_OPTIONS.map((value) => ({
                  value,
                  label: t(
                    `settings.font.${value}` as
                      | "settings.font.inter"
                      | "settings.font.system"
                      | "settings.font.noto_serif"
                      | "settings.font.serif",
                  ),
                }))}
                value={prefs.fontSans}
                onChange={(next) => setInterfacePref("fontSans", next)}
              />
            </PrefRow>

            <PrefRow
              label={t("settings.documentFont")}
              description={t("settings.documentFontDescription")}
              preview={<FontPreview family="var(--font-prose)" mono={false} />}
            >
              <SelectControl
                ariaLabel={t("settings.documentFont")}
                options={PROSE_OPTIONS.map((value) => ({
                  value,
                  label: t(
                    `settings.font.${value}` as
                      | "settings.font.noto_serif"
                      | "settings.font.inherit"
                      | "settings.font.inter"
                      | "settings.font.system"
                      | "settings.font.serif",
                  ),
                }))}
                value={prefs.fontProse}
                onChange={(next) => setInterfacePref("fontProse", next)}
              />
            </PrefRow>

            <PrefRow
              label={t("settings.codeFont")}
              preview={<FontPreview family="var(--font-mono)" mono />}
            >
              <SelectControl
                ariaLabel={t("settings.codeFont")}
                options={MONO_OPTIONS.map((value) => ({
                  value,
                  label:
                    value === "jetbrains"
                      ? t("settings.font.jetbrains")
                      : value === "system"
                        ? t("settings.font.monoSystem")
                        : t("settings.font.cascadia"),
                }))}
                value={prefs.fontMono}
                onChange={(next) => setInterfacePref("fontMono", next)}
              />
            </PrefRow>

            <PrefRow
              label={t("settings.fontSize")}
              description={`${FONT_SIZE_RANGE.min}–${FONT_SIZE_RANGE.max}px`}
            >
              <NumberControl
                ariaLabel={t("settings.fontSize")}
                value={prefs.fontSize}
                min={FONT_SIZE_RANGE.min}
                max={FONT_SIZE_RANGE.max}
                unit="px"
                onChange={(next) => setInterfacePref("fontSize", next)}
              />
            </PrefRow>

            <PrefRow
              label={t("settings.codeFontSize")}
              description={t("settings.codeFontSizeDescription", {
                range: `${CODE_FONT_SIZE_RANGE.min}–${CODE_FONT_SIZE_RANGE.max}`,
              })}
            >
              <NumberControl
                ariaLabel={t("settings.codeFontSize")}
                value={prefs.codeFontSize}
                min={CODE_FONT_SIZE_RANGE.min}
                max={CODE_FONT_SIZE_RANGE.max}
                unit="px"
                onChange={(next) => setInterfacePref("codeFontSize", next)}
              />
            </PrefRow>

            <PrefRow
              label={t("settings.lineHeight")}
              description={t("settings.proseLineHeightDescription", {
                range: `${LINE_HEIGHT_RANGE.min}–${LINE_HEIGHT_RANGE.max}`,
              })}
            >
              <NumberControl
                ariaLabel={t("settings.lineHeight")}
                value={prefs.lineHeight}
                min={LINE_HEIGHT_RANGE.min}
                max={LINE_HEIGHT_RANGE.max}
                step={0.04}
                onChange={(next) => setInterfacePref("lineHeight", next)}
              />
            </PrefRow>

            <PrefRow
              label={t("settings.paragraphSpacing")}
              description={t("settings.paragraphSpacingDescription", {
                range: `${PARAGRAPH_SPACING_RANGE.min}–${PARAGRAPH_SPACING_RANGE.max}`,
              })}
            >
              <NumberControl
                ariaLabel={t("settings.paragraphSpacing")}
                value={prefs.paragraphSpacing}
                min={PARAGRAPH_SPACING_RANGE.min}
                max={PARAGRAPH_SPACING_RANGE.max}
                step={0.05}
                unit="em"
                onChange={(next) => setInterfacePref("paragraphSpacing", next)}
              />
            </PrefRow>
          </div>

          <ProseRhythmPreview />
        </SectionCard>

        <div className="flex justify-end">
          <button
            type="button"
            className="h-8 rounded-lg border border-line bg-bg-elev px-3 text-[13px] font-medium text-fg hover:border-line-strong hover:bg-hover"
            onClick={() => resetInterfacePrefs(APPEARANCE_PREF_KEYS)}
          >
            {t("settings.resetAppearanceDefaults")}
          </button>
        </div>
      </fieldset>
    </SettingsPageBody>
  );
}

function RadioIndicator({
  selected,
  small = false,
}: {
  selected: boolean;
  small?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={`flex shrink-0 items-center justify-center rounded-full border transition-colors ${
        small ? "h-3.5 w-3.5" : "h-4 w-4"
      } ${
        selected
          ? "border-accent bg-accent text-white"
          : "border-line-strong bg-bg text-transparent"
      }`}
    >
      <Check size={small ? 9 : 10} strokeWidth={3} />
    </span>
  );
}

function FontPreview({ family, mono }: { family: string; mono: boolean }) {
  return (
    <div
      className="mt-1.5 rounded-md border border-line/60 bg-bg-sunken/70 px-2.5 py-1 text-[13px] text-fg-muted"
      style={{ fontFamily: family }}
    >
      {mono
        ? "const answer = await agent.think()"
        : "The quick brown fox · 温润澄明，行稳致远 123"}
    </div>
  );
}

const PREVIEW_CODE_SAMPLE = `async def run_cycle(turn_id: str, max_steps: int = 4) -> dict[str, object]:
    plan = await context.prepare(turn_id, budget=max_steps)
    return {"turn": turn_id, "ready": plan.is_valid}`;

function ProseRhythmPreview() {
  const { t } = useI18n();
  const highlightedSample = useMemo(
    () => highlightCodeToHtml(PREVIEW_CODE_SAMPLE, "python"),
    [],
  );
  return (
    <div className="mt-3.5 rounded-xl border border-line bg-bg-sunken/55 p-4">
      <div className="mb-2 text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
        {t("settings.prosePreviewTitle")}
      </div>
      <div className="prose-preview-stage studio-stage relative overflow-hidden rounded-lg border border-line/85 bg-bg px-5 py-4">
        <StageBackdropFx />
        <div className="md-body relative z-[1]">
          <p>
            {t("settings.prosePreviewP1").split("：").length === 2 ? (
              <>
                <strong>{t("settings.prosePreviewP1").split("：")[0]}：</strong>
                {t("settings.prosePreviewP1").split("：")[1]}
              </>
            ) : t("settings.prosePreviewP1").split(": ").length === 2 ? (
              <>
                <strong>{t("settings.prosePreviewP1").split(": ")[0]}: </strong>
                {t("settings.prosePreviewP1").split(": ")[1]}
              </>
            ) : (
              t("settings.prosePreviewP1")
            )}
          </p>
          <p>
            {t("settings.prosePreviewP2").split("workspace:notes.md").map((part, idx, arr) =>
              idx < arr.length - 1 ? (
                <span key={idx}>
                  {part}
                  <code className="ref-chip-link">workspace:notes.md</code>
                </span>
              ) : (
                <span key={idx}>{part}</span>
              ),
            )}
          </p>
          <div className="md-code-wrap">
            <div className="md-code-head">
              <span className="md-code-lang">python</span>
            </div>
            <pre className="md-code-pre">
              {highlightedSample !== null ? (
                <code
                  className="language-python"
                  dangerouslySetInnerHTML={{ __html: highlightedSample }}
                />
              ) : (
                <code className="language-python">{PREVIEW_CODE_SAMPLE}</code>
              )}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}

function BackdropMiniature({ backdrop }: { backdrop: BackdropChoice }) {
  const surfaceClass =
    backdrop === "aurora"
      ? "backdrop-mini-aurora"
      : backdrop === "starfield"
        ? "backdrop-mini-starfield"
        : backdrop === "blueprint"
          ? "backdrop-mini-blueprint"
          : "";
  return (
    <div
      aria-hidden
      className={`${surfaceClass} relative flex h-13 w-full flex-col justify-between overflow-hidden rounded-lg border border-line bg-bg px-2 py-1.5`}
    >
      <span className="style-mini-aurora-rim pointer-events-none absolute inset-x-2 top-0 h-px opacity-75" />
      <div className="ml-auto h-2 w-8 rounded-full rounded-tr-[2px] border border-accent/30 bg-accent-soft/80" />
      <div className="mx-auto flex w-4/5 items-center justify-between rounded-[5px] border border-line-strong/80 bg-bg-elev/85 px-1.5 py-1 backdrop-blur-[2px]">
        <div className="h-1 w-1/2 rounded-full bg-fg-muted/55" />
        <div className="h-1.5 w-1.5 rounded-[2px] bg-accent/80" />
      </div>
    </div>
  );
}

function ChromeMiniature({ chrome }: { chrome: ChromeStyleChoice }) {
  const chromeClass =
    chrome === "starfield"
      ? "chrome-mini-starfield"
      : chrome === "aurora"
        ? "chrome-mini-aurora"
        : chrome === "blueprint"
          ? "chrome-mini-blueprint"
          : "";
  return (
    <div
      aria-hidden
      className="relative flex h-13 w-full flex-col overflow-hidden rounded-lg border border-line bg-bg"
    >
      {/* Top header bezel */}
      <div
        className={`${chromeClass} flex h-3.5 shrink-0 items-center justify-between border-b border-line bg-bg-sidebar px-1.5`}
      >
        <div className="flex items-center gap-1">
          <span className="h-1.5 w-1.5 rounded-full bg-accent/75" />
          <span className="h-1 w-7 rounded-full bg-fg/45" />
        </div>
        <span className="h-1 w-4 rounded-full bg-fg-faint/45" />
      </div>
      {/* Left sidebar bezel + recessed main stage */}
      <div className="flex min-h-0 flex-1">
        <div
          className={`${chromeClass} flex w-8 shrink-0 flex-col gap-1 border-r border-line bg-bg-sidebar p-1.5`}
        >
          <span className="h-1 w-full rounded-full bg-accent/55" />
          <span className="h-1 w-4/5 rounded-full bg-fg-muted/35" />
          <span className="h-1 w-3/5 rounded-full bg-fg-faint/30" />
        </div>
        <div className="flex flex-1 items-end justify-center p-1.5">
          <div className="h-2 w-4/5 rounded-[3px] border border-line/70 bg-bg-elev/70" />
        </div>
      </div>
    </div>
  );
}

function StyleMiniature({ style }: { style: ComponentStyleChoice }) {
  if (style === "etched") {
    return (
      <div
        aria-hidden
        className="style-mini-etched relative flex h-16 w-full flex-col justify-between overflow-hidden rounded-lg border border-line bg-bg p-2"
      >
        <div className="ml-auto h-2.5 w-12 rounded-full rounded-tr-[2px] border border-accent/35 bg-accent-soft" />
        <div className="style-mini-etched-plate relative rounded-[4px] border border-line-strong/70 bg-bg-sunken px-2.5 py-2">
          <div className="h-1.5 w-4/5 rounded-full bg-fg/65" />
          <div className="mt-1.5 flex items-center gap-1">
            <div className="h-1.5 w-1/2 rounded-full bg-fg-muted/55" />
            <div className="h-2 w-1 rounded-[1px] bg-emerald-400/90" />
          </div>
        </div>
      </div>
    );
  }
  if (style === "luminous") {
    return (
      <div
        aria-hidden
        className="style-mini-luminous relative flex h-16 w-full flex-col justify-between overflow-hidden rounded-lg border border-line bg-bg p-2"
      >
        <div className="ml-auto h-2.5 w-12 rounded-full rounded-tr-[2px] border border-accent/30 bg-accent-soft/80 shadow-xs" />
        <div className="style-mini-luminous-card relative overflow-hidden rounded-lg border border-accent/20 bg-bg-elev px-2.5 py-2">
          <span className="style-mini-aurora-rim pointer-events-none absolute inset-x-0 top-0 h-[1.5px]" />
          <div className="h-1.5 w-4/5 rounded-full bg-fg/70" />
          <div className="mt-1.5 flex items-center gap-1">
            <div className="h-1.5 w-3/5 rounded-full bg-fg-muted/55" />
            <div className="h-2 w-[2px] rounded-full bg-accent" />
          </div>
        </div>
      </div>
    );
  }
  return (
    <div
      aria-hidden
      className="relative flex h-16 w-full flex-col justify-between overflow-hidden rounded-lg border border-line bg-bg p-2"
    >
      <div className="ml-auto h-2.5 w-12 rounded-full rounded-tr-[2px] border border-line bg-bg-sunken" />
      <div className="relative py-1.5 pl-2.5">
        <span className="pointer-events-none absolute top-1 bottom-1 left-0.5 w-[2px] rounded-full bg-gradient-to-b from-accent/70 to-line-strong/40" />
        <div className="h-1.5 w-4/5 rounded-full bg-fg/70" />
        <div className="mt-1.5 flex items-center gap-1">
          <div className="h-1.5 w-1/2 rounded-full bg-fg-muted/50" />
          <div className="h-2 w-[1.5px] bg-accent/85" />
        </div>
      </div>
    </div>
  );
}

function SelectControl<T extends string>({
  ariaLabel,
  options,
  value,
  onChange,
}: {
  ariaLabel?: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <select
      aria-label={ariaLabel}
      className={`${inputChrome} w-64 text-[12.5px]`}
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function NumberControl({
  ariaLabel,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  ariaLabel?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (next: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const parsed = Number(text);
    if (!text.trim() || !Number.isFinite(parsed)) {
      setText(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, step === 1 ? Math.round(parsed) : Number(parsed.toFixed(2))));
    setText(String(clamped));
    if (clamped !== value) onChange(clamped);
  };
  return (
    <span className="flex items-center gap-1.5">
      <input
        aria-label={ariaLabel}
        type="number"
        className={`${inputChrome} w-24 text-right font-mono`}
        value={text}
        min={min}
        max={max}
        step={step}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            setText(String(value));
          }
        }}
      />
      <span className="w-5 text-left text-[11px] text-fg-faint">{unit ?? ""}</span>
    </span>
  );
}
