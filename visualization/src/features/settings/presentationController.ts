import { message } from "../../i18n";
/** One project-scoped read/save flow shared by the shell and settings page. */
import type { ShortcutSettings } from "../../api/v2/presentation";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import {
  ALL_SHORTCUT_KEYS,
  initialShortcutsState,
  SHORTCUT_DEFAULTS,
  useShortcutsStore,
  type ShortcutActionId,
} from "../../store/shortcutsStore";
import {
  initialUiPrefsState,
  prefsFromApi,
  prefsPatchToApi,
  useUiPrefsStore,
  type UiPrefs,
} from "../../store/uiPrefsStore";

let readRequest: AbortController | null = null;
let writeRequest: AbortController | null = null;
let shortcutsReadRequest: AbortController | null = null;
let shortcutsWriteRequest: AbortController | null = null;

function current(epoch: number, request: AbortController): boolean {
  return !request.signal.aborted && useConnectionStore.getState().epoch === epoch;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function resetPresentation(): void {
  readRequest?.abort();
  writeRequest?.abort();
  shortcutsReadRequest?.abort();
  shortcutsWriteRequest?.abort();
  readRequest = null;
  writeRequest = null;
  shortcutsReadRequest = null;
  shortcutsWriteRequest = null;
  useUiPrefsStore.setState(initialUiPrefsState());
  useShortcutsStore.setState(initialShortcutsState());
}

export async function refreshInterface(discardPending = false): Promise<void> {
  const { clients, epoch, phase, unreachable } = useConnectionStore.getState();
  const state = useUiPrefsStore.getState();
  if (!clients || phase !== "connected" || unreachable || state.saving) return;
  if (!discardPending && Object.keys(state.pending).length > 0) return;
  readRequest?.abort();
  const request = new AbortController();
  readRequest = request;
  useUiPrefsStore.setState({ phase: "loading", loadError: null });
  try {
    const document = await clients.presentation.configuration({ signal: request.signal });
    if (!current(epoch, request)) return;
    useUiPrefsStore.setState({
      saved: prefsFromApi(document.values),
      defaults: prefsFromApi(document.defaults),
      pending: {},
      phase: "ready",
      saveError: null,
    });
  } catch (error) {
    if (!current(epoch, request)) return;
    useUiPrefsStore.setState({ phase: "error", loadError: errorMessage(error) });
  } finally {
    if (readRequest === request) readRequest = null;
  }
}

export function updateInterface(changes: Partial<UiPrefs>): void {
  const connection = useConnectionStore.getState();
  const state = useUiPrefsStore.getState();
  if (connection.phase !== "connected" || connection.unreachable || state.phase !== "ready") return;
  useUiPrefsStore.setState({ pending: { ...state.pending, ...changes } });
  if (!state.saveError) void savePendingInterface();
}

export const INTERFACE_PREF_KEYS: readonly (keyof UiPrefs)[] = [
  "locale",
  "density",
  "reducedMotion",
];

export const APPEARANCE_PREF_KEYS: readonly (keyof UiPrefs)[] = [
  "theme",
  "componentStyle",
  "backdrop",
  "backdropMotion",
  "chromeStyle",
  "fontSans",
  "fontProse",
  "fontSize",
  "codeFontSize",
  "lineHeight",
  "paragraphSpacing",
  "fontMono",
];

export function setInterfacePref<K extends keyof UiPrefs>(key: K, value: UiPrefs[K]): void {
  updateInterface({ [key]: value });
}

export function resetInterfacePrefs(keys: readonly (keyof UiPrefs)[]): void {
  const defaults = useUiPrefsStore.getState().defaults;
  const patch: Partial<UiPrefs> = {};
  for (const key of keys) {
    (patch as Record<string, unknown>)[key] = defaults[key];
  }
  updateInterface(patch);
}

export async function retryInterfaceSave(): Promise<void> {
  useUiPrefsStore.setState({ saveError: null });
  await savePendingInterface();
}

async function savePendingInterface(): Promise<void> {
  const { clients, epoch, phase, unreachable } = useConnectionStore.getState();
  const initial = useUiPrefsStore.getState();
  if (!clients || phase !== "connected" || unreachable || initial.phase !== "ready" || initial.saving) return;
  if (Object.keys(initial.pending).length === 0) return;
  const request = new AbortController();
  writeRequest = request;
  useUiPrefsStore.setState({ saving: true });
  try {
    while (current(epoch, request)) {
      const sent = useUiPrefsStore.getState().pending;
      if (Object.keys(sent).length === 0) break;
      const document = await clients.presentation.saveConfiguration(prefsPatchToApi(sent), { signal: request.signal });
      if (!current(epoch, request)) return;
      const pending = { ...useUiPrefsStore.getState().pending };
      for (const key of Object.keys(sent) as (keyof UiPrefs)[]) {
        if (pending[key] === sent[key]) delete pending[key];
      }
      useUiPrefsStore.setState({ saved: prefsFromApi(document.values), pending, saveError: null });
    }
  } catch (error) {
    if (!current(epoch, request)) return;
    const detail = errorMessage(error);
    useUiPrefsStore.setState({ saveError: detail });
    useAppStore.getState().pushToast("error", message("presentation.saveFailed", { detail }), {
      label: message("settings.retrySaving"),
      onClick: () => {
        if (useConnectionStore.getState().epoch === epoch) void retryInterfaceSave();
      },
    });
  } finally {
    if (writeRequest === request) {
      writeRequest = null;
      useUiPrefsStore.setState({ saving: false });
    }
  }
}

export async function refreshShortcuts(discardPending = false): Promise<void> {
  const { clients, epoch, phase, unreachable } = useConnectionStore.getState();
  const state = useShortcutsStore.getState();
  if (!clients || phase !== "connected" || unreachable || state.saving) return;
  if (!discardPending && Object.keys(state.pending).length > 0) return;
  shortcutsReadRequest?.abort();
  const request = new AbortController();
  shortcutsReadRequest = request;
  useShortcutsStore.setState({ phase: "loading", loadError: null });
  try {
    const document = await clients.presentation.shortcuts({ signal: request.signal });
    if (!current(epoch, request)) return;
    useShortcutsStore.setState({
      saved: { ...SHORTCUT_DEFAULTS, ...document.values },
      defaults: { ...SHORTCUT_DEFAULTS, ...document.defaults },
      pending: {},
      phase: "ready",
      saveError: null,
    });
  } catch (error) {
    if (!current(epoch, request)) return;
    useShortcutsStore.setState({ phase: "error", loadError: errorMessage(error) });
  } finally {
    if (shortcutsReadRequest === request) shortcutsReadRequest = null;
  }
}

export function updateShortcuts(changes: Partial<ShortcutSettings>): void {
  const connection = useConnectionStore.getState();
  const state = useShortcutsStore.getState();
  if (connection.phase !== "connected" || connection.unreachable || state.phase !== "ready") return;
  useShortcutsStore.setState({ pending: { ...state.pending, ...changes } });
  if (!state.saveError) void savePendingShortcuts();
}

export function setShortcut(key: ShortcutActionId, chord: string): void {
  updateShortcuts({ [key]: chord });
}

export function resetShortcut(key: ShortcutActionId): void {
  const defaults = useShortcutsStore.getState().defaults;
  updateShortcuts({ [key]: defaults[key] });
}

export function resetAllShortcuts(): void {
  const defaults = useShortcutsStore.getState().defaults;
  const patch: Partial<ShortcutSettings> = {};
  for (const key of ALL_SHORTCUT_KEYS) {
    patch[key] = defaults[key];
  }
  updateShortcuts(patch);
}

export async function retryShortcutsSave(): Promise<void> {
  useShortcutsStore.setState({ saveError: null });
  await savePendingShortcuts();
}

async function savePendingShortcuts(): Promise<void> {
  const { clients, epoch, phase, unreachable } = useConnectionStore.getState();
  const initial = useShortcutsStore.getState();
  if (!clients || phase !== "connected" || unreachable || initial.phase !== "ready" || initial.saving) return;
  if (Object.keys(initial.pending).length === 0) return;
  const request = new AbortController();
  shortcutsWriteRequest = request;
  useShortcutsStore.setState({ saving: true });
  try {
    while (current(epoch, request)) {
      const sent = useShortcutsStore.getState().pending;
      if (Object.keys(sent).length === 0) break;
      const document = await clients.presentation.saveShortcuts(sent, { signal: request.signal });
      if (!current(epoch, request)) return;
      const pending = { ...useShortcutsStore.getState().pending };
      for (const key of Object.keys(sent) as ShortcutActionId[]) {
        if (pending[key] === sent[key]) delete pending[key];
      }
      useShortcutsStore.setState({
        saved: { ...SHORTCUT_DEFAULTS, ...document.values },
        pending,
        saveError: null,
      });
    }
  } catch (error) {
    if (!current(epoch, request)) return;
    const detail = errorMessage(error);
    useShortcutsStore.setState({ saveError: detail });
    useAppStore.getState().pushToast("error", message("presentation.saveFailed", { detail }), {
      label: message("settings.retrySaving"),
      onClick: () => {
        if (useConnectionStore.getState().epoch === epoch) void retryShortcutsSave();
      },
    });
  } finally {
    if (shortcutsWriteRequest === request) {
      shortcutsWriteRequest = null;
      useShortcutsStore.setState({ saving: false });
    }
  }
}
