import { useI18n, message, resolveText, effectiveLocale, type UiText } from "../../../i18n";
/**
 * Shared project interface settings (language, layout density, motion, local
 * data directory, and presentation assets), saved independently of Agent
 * configuration via `PresentationService`.
 */

import { useEffect, useState, type ReactNode } from "react";

import { SectionCard } from "../../../components/ui/Card";
import { StatusPill } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { isTauri } from "@tauri-apps/api/core";
import {
  chooseDataDir,
  listLocal,
  localStoreState,
  openDataDir,
  subscribeLocalStore,
  type LocalStoreState,
} from "../../../app/localStore/localStore";
import { useAppStore } from "../../../store/appStore";
import { useConnectionStore } from "../../../store/connectionStore";
import {
  useUiPrefsStore,
  useUiPrefs,
  type LocaleChoice,
  type DensityChoice,
  type UiPrefsState,
} from "../../../store/uiPrefsStore";
import { SettingsPageBody } from "./draftCompositeControls";
import {
  INTERFACE_PREF_KEYS,
  refreshInterface,
  resetInterfacePrefs,
  retryInterfaceSave,
  setInterfacePref,
} from "../presentationController";
import { PresentationAssets } from "./PresentationAssets";

const DENSITY_OPTIONS: readonly DensityChoice[] = ["compact", "comfortable", "roomy"];

export function usePresentationPageState() {
  const prefs = useUiPrefs();
  const state = useUiPrefsStore();
  const connected = useConnectionStore((s) => s.phase === "connected" && !s.unreachable);
  const epoch = useConnectionStore((s) => s.epoch);
  useEffect(() => {
    if (connected) void refreshInterface();
  }, [connected, epoch]);
  const disabled = !connected || state.phase !== "ready";
  return { prefs, state, connected, disabled };
}

export function PresentationSyncBanner({
  connected,
  state,
  disabled,
}: {
  connected: boolean;
  state: UiPrefsState;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="rounded-lg border border-line bg-bg-elev px-3.5 py-2.5 text-[12px] leading-5 text-fg-muted">
      {t("settings.savedInThisProjectThisInterfaceUpdatesImmediatelyOther")}
      <div className="mt-2 flex flex-wrap items-center gap-3" aria-live="polite">
        <span>
          {!connected
            ? t("settings.connectToEditSharedInterfaceSettings")
            : state.phase === "loading"
              ? t("settings.loadingInterfaceSettings")
              : state.loadError
                ? t("settings.interfaceSettingsCouldNotBeLoaded")
                : state.saving
                  ? t("settings.savingInterfaceSettings")
                  : state.saveError
                    ? t("settings.interfaceSettingsCouldNotBeSaved")
                    : state.phase === "ready"
                      ? t("settings.savedToProject")
                      : t("settings.waitingForInterfaceSettings")}
        </span>
        <button
          type="button"
          className="text-accent disabled:opacity-40"
          disabled={!connected || state.saving || state.phase === "loading"}
          onClick={() => void refreshInterface(Object.keys(state.pending).length > 0)}
        >
          {Object.keys(state.pending).length > 0
            ? t("settings.discardChangesAndReload")
            : t("settings.refresh")}
        </button>
        {state.saveError && (
          <button
            type="button"
            className="text-accent disabled:opacity-40"
            disabled={disabled || state.saving}
            onClick={() => void retryInterfaceSave()}
          >
            {t("settings.retrySaving")}
          </button>
        )}
      </div>
      {(state.loadError || state.saveError) && (
        <p className="mt-1 text-danger" role="alert">
          {state.loadError ?? state.saveError}
        </p>
      )}
    </div>
  );
}

export function PrefRow({
  label,
  description,
  preview,
  children,
}: {
  label: string;
  description?: string;
  preview?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-fg">{label}</div>
        {description !== undefined && (
          <div className="mt-0.5 text-[11px] text-fg-muted">{description}</div>
        )}
        {preview}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function InterfacePage() {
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
          title={t("settings.language")}
          description={t("settings.languageDescription")}
        >
          <PrefRow label={t("settings.language")}>
            <SegmentedControl
              ariaLabel={t("settings.language")}
              layoutId="interface-locale"
              items={[
                { value: "zh-CN" as LocaleChoice, label: t("settings.locale.zhCN") },
                { value: "en-US" as LocaleChoice, label: t("settings.locale.enUS") },
              ]}
              value={prefs.locale}
              onChange={(next) => setInterfacePref("locale", next)}
            />
          </PrefRow>
        </SectionCard>

        <SectionCard
          title={t("settings.layoutMotion")}
          description={t("settings.spacingDensityAndAnimationBehavior")}
        >
          <PrefRow label={t("settings.density")}>
            <SegmentedControl
              ariaLabel={t("settings.density")}
              layoutId="interface-density"
              items={DENSITY_OPTIONS.map((density) => ({
                value: density,
                label: t(
                  `settings.density.${density}` as
                    | "settings.density.compact"
                    | "settings.density.comfortable"
                    | "settings.density.roomy",
                ),
              }))}
              value={prefs.density}
              onChange={(next) => setInterfacePref("density", next)}
            />
          </PrefRow>
          <PrefRow
            label={t("settings.reduceMotion")}
            description={t("settings.minimizesAnimationsAndTransitionsAcrossTheInterface")}
          >
            <PreferenceSwitch
              on={prefs.reducedMotion}
              onChange={(next) => setInterfacePref("reducedMotion", next)}
            />
          </PrefRow>
        </SectionCard>

        <div className="flex justify-end">
          <button
            type="button"
            className="h-8 rounded-lg border border-line bg-bg-elev px-3 text-[13px] font-medium text-fg hover:border-line-strong hover:bg-hover"
            onClick={() => resetInterfacePrefs(INTERFACE_PREF_KEYS)}
          >
            {t("settings.resetProjectInterfaceDefaults")}
          </button>
        </div>
      </fieldset>

      <WindowShellSection />

      <LocalDataSection />

      <PresentationAssets />
    </SettingsPageBody>
  );
}

function WindowShellSection() {
  const { t } = useI18n();
  const autoHideTopBar = useAppStore((s) => s.autoHideTopBar);
  const setAutoHideTopBar = useAppStore((s) => s.setAutoHideTopBar);
  const closeToTray = useAppStore((s) => s.closeToTray);
  const setCloseToTray = useAppStore((s) => s.setCloseToTray);
  const desktop = isTauri();

  return (
    <SectionCard
      title={t("settings.windowAndShell")}
      description={t("settings.windowAndShellDescription")}
    >
      <div className="divide-y divide-line/70">
        <PrefRow
          label={t("settings.autoHideTopBar")}
          description={t("settings.autoHideTopBarDescription")}
        >
          <PreferenceSwitch
            ariaLabel={t("settings.autoHideTopBar")}
            on={autoHideTopBar}
            onChange={setAutoHideTopBar}
          />
        </PrefRow>
        <PrefRow
          label={t("settings.closeToTray")}
          description={
            desktop
              ? t("settings.closeToTrayDescription")
              : t("settings.closeToTrayBrowserHint")
          }
        >
          <PreferenceSwitch
            ariaLabel={t("settings.closeToTray")}
            on={closeToTray}
            disabled={!desktop}
            onChange={setCloseToTray}
          />
        </PrefRow>
      </div>
    </SectionCard>
  );
}

function PreferenceSwitch({
  ariaLabel,
  on,
  disabled = false,
  onChange,
}: {
  ariaLabel?: string;
  on: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={ariaLabel}
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-5.5 w-10 shrink-0 rounded-full transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-45 ${
        on ? "bg-accent" : "bg-line-strong"
      }`}
    >
      <span
        className={`absolute left-0 top-0.5 h-4.5 w-4.5 rounded-full bg-white shadow transition-transform ${
          on ? "translate-x-5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Local data directory
// ---------------------------------------------------------------------------

/** Local data directory section: where this device's frontend data lives
 *  (connection profile, UI state), with open/change affordances. The browser
 *  case is labeled honestly as browser storage. */
function LocalDataSection() {
  const { t } = useI18n();
  const [store, setStore] = useState<LocalStoreState>(() => localStoreState());
  const [keys, setKeys] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<UiText | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () =>
      subscribeLocalStore(() => {
        setStore(localStoreState());
        void listLocal().then(setKeys);
      }),
    [],
  );
  useEffect(() => {
    void listLocal().then(setKeys);
  }, [store]);

  const choose = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const result = await chooseDataDir();
      if (result.kind === "loaded") {
        window.location.reload();
        return;
      }
      if (result.kind === "copied") {
        setNote(message("settings.localDataCopied", { count: result.keys }));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SectionCard
      title={t("settings.localData")}
      description={t("settings.localDataDescription")}
      actions={
        store.mode === "tauri" ? (
          <StatusPill variant="ready">{t("settings.localDataEnabled")}</StatusPill>
        ) : (
          <StatusPill variant="info">{t("settings.localDataBrowserMode")}</StatusPill>
        )
      }
    >
      <div className="space-y-2 text-[12.5px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-fg">{t("settings.localDataCurrentDir")}</div>
            <div className="mt-0.5 text-[11px] text-fg-faint">
              {store.mode === "tauri" ? t("settings.localDataAtomic") : t("settings.localDataBrowserHint")}
            </div>
          </div>
          <div className="max-w-full truncate font-mono text-[11.5px] text-fg-muted">
            {store.dir ?? t("settings.localDataBrowserMode")}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-fg">{t("settings.localDataSaved")}</div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-fg-faint">{t("settings.localDataItemsCount", { count: keys.length })}</span>
            {isTauri() && store.mode === "tauri" && (
              <Button variant="ghost" size="xs" onClick={() => void openDataDir()}>
                {t("settings.localDataOpen")}
              </Button>
            )}
            {isTauri() && (
              <Button variant="ghost" size="xs" loading={busy} onClick={() => void choose()}>
                {store.mode === "tauri" ? t("settings.localDataChange") : t("settings.localDataChoose")}
              </Button>
            )}
          </div>
        </div>
        {!isTauri() && (
          <div className="text-[11px] text-fg-faint">{t("settings.localDataDesktopHint")}</div>
        )}
        {isTauri() && (
          <div className="text-[11px] text-fg-faint">{t("settings.localDataChooseHint")}</div>
        )}
        {note !== null && <div className="text-[11px] text-success">{resolveText(note, effectiveLocale())}</div>}
        {error !== null && (
          <div className="text-[11px] text-danger">{t("settings.localDataChooseFailed", { detail: error })}</div>
        )}
      </div>
    </SectionCard>
  );
}
