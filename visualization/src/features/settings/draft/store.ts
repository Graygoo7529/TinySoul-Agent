import type { UiText } from "../../../i18n/core";
import { t } from "../../../i18n";
/**
 * The shared ConfigDraft store (implementation plan §15): one zustand store
 * holds the formal snapshots (saved / active / catalog / presets), the local
 * atomic drafts, staleness marks and the apply lifecycle. All Agent settings
 * pages share it; drafts survive leaving the settings tab and are never
 * persisted to localStorage (credentials stay memory-only).
 */

import { create } from "zustand";

import type {
  ConfigActivity,
  ConfigCatalog,
  Configuration,
  JsonObject,
  JsonValue,
  PresetSummary,
  RuntimeStatus,
} from "../../../api/v2/types";
import {
  applyDelete,
  applySet,
  buildOperations,
  draftKey,
  rebaseOnSaved,
  resetAtomEntries,
  resetDraftEntries,
  savedValue,
  isFieldDraft,
  type DraftEntry,
  type DraftRef,
} from "./model";
import {
  decodeCatalog,
  validateDrafts,
  type FieldIssue,
  type SettingsCatalog,
} from "./catalog";

export type ConfigLoadPhase = "idle" | "loading" | "ready" | "error";

/**
 * Classified apply/reload outcome on failure. `config-invalid` with a key
 * locates one config object; without a key it is a batch error.
 * `activation-unavailable` (409) and `uncertain` (network/ambiguous result)
 * always keep the draft.
 */
export type ApplyFailure =
  | {
      kind: "config-invalid";
      key: string | null;
      message: string;
      details: JsonObject;
    }
  | { kind: "request-invalid"; message: string; details: JsonObject }
  | { kind: "activation-unavailable"; message: string }
  | { kind: "activation-failed"; message: string; details: JsonObject }
  | { kind: "api-error"; code: string; message: string; details: JsonObject }
  | { kind: "uncertain"; message: UiText };

export interface ConfigSnapshot {
  saved: Configuration;
  active: Configuration;
  catalog: SettingsCatalog;
  presets: PresetSummary[];
}

export interface ConfigDraftState {
  saved: Configuration | null;
  active: Configuration | null;
  catalog: SettingsCatalog | null;
  presets: PresetSummary[] | null;
  loadPhase: ConfigLoadPhase;
  loadError: string | null;

  drafts: Record<string, DraftEntry>;
  /** Dirty keys whose saved baseline moved underneath them. */
  stale: Record<string, true>;

  applyPhase: "idle" | "applying" | "reloading";
  applyFailure: ApplyFailure | null;
  /** cleanup_diagnostics of the last successful apply/reload (informational). */
  cleanupDiagnostics: JsonValue[] | null;

  // --- draft editing -------------------------------------------------------
  setValue: (sourceId: string, path: string, value: JsonValue) => void;
  /** Stage creation of a new project TOML source before its model values. */
  createSource: (sourceId: string, includeSourceId?: string | null) => void;
  deleteValue: (sourceId: string, path: string) => void;
  /**
   * Record delete drafts for refs whose ownership the caller has already
   * established (e.g. subtreeDeleteRefs for a collection object root). Unlike
   * deleteValue this skips the leaf-ownership check: a project source holds an
   * object through its flattened leaves, never through the root path itself.
   */
  deleteRefs: (refs: DraftRef[]) => void;
  /** Withdraw exactly the listed draft keys; other pages' edits stay. */
  resetEntries: (keys: string[]) => void;
  /**
   * Withdraw only the owned entries inside one shared collection atom,
   * keeping other pages' entries in the same atom (see model.resetAtomEntries).
   */
  resetEntriesWithin: (
    sourceId: string,
    path: string,
    options: {
      owns: (entryKey: string, entry: JsonValue) => boolean;
      entryKey?: (entry: JsonValue) => string | null;
    },
  ) => void;
  discardAll: () => void;
  /** Resolve a stale mark: adopt the new baseline (drop the draft) or keep the local value. */
  resolveStale: (key: string, action: "adopt" | "keep") => void;

  // --- controller-facing lifecycle -----------------------------------------
  setLoading: () => void;
  failLoading: (error: string) => void;
  /** Install fresh snapshots; dirty drafts are rebased, never reset. */
  applySnapshots: (input: {
    saved: Configuration;
    active: Configuration;
    catalogRaw: ConfigCatalog;
    presets: PresetSummary[];
  }) => void;
  /** Keep loaded config `activity` aligned with live RuntimeStatus transitions. */
  syncRuntimeActivity: (status: RuntimeStatus) => void;
  beginApply: (phase: "applying" | "reloading") => void;
  /** Apply succeeded with state=active: drop exactly the submitted drafts. */
  completeApply: (
    submittedKeys: string[],
    cleanupDiagnostics: JsonValue[] | null,
  ) => void;
  failApply: (failure: ApplyFailure) => void;
  clearApplyFailure: () => void;
  dismissCleanupDiagnostics: () => void;

  /** Full reset on disconnect / project switch. */
  reset: () => void;
}

const initialState = {
  saved: null as Configuration | null,
  active: null as Configuration | null,
  catalog: null as SettingsCatalog | null,
  presets: null as PresetSummary[] | null,
  loadPhase: "idle" as ConfigLoadPhase,
  loadError: null as string | null,
  drafts: {} as Record<string, DraftEntry>,
  stale: {} as Record<string, true>,
  applyPhase: "idle" as ConfigDraftState["applyPhase"],
  applyFailure: null as ApplyFailure | null,
  cleanupDiagnostics: null as JsonValue[] | null,
};

const resetHooks = new Set<() => void>();

/** Register a companion store reset so `useConfigDraftStore.getState().reset()` clears coupled runtime state. */
export function registerConfigResetHook(fn: () => void): void {
  resetHooks.add(fn);
}

export const useConfigDraftStore = create<ConfigDraftState>()((set) => ({
  ...initialState,

  setValue: (sourceId, path, value) =>
    set((state) => {
      const drafts = applySet(state.drafts, state.saved, { sourceId, path }, value);
      if (drafts === state.drafts) return state;
      const stale = { ...state.stale };
      delete stale[draftKey({ sourceId, path })];
      return { drafts, stale };
    }),

  createSource: (sourceId, includeSourceId = null) =>
    set((state) => {
      const key = JSON.stringify(["source", sourceId]);
      if (state.saved?.sources.some((source) => source.id === sourceId)) return state;
      if (state.drafts[key]?.op.op === "create_source") return state;
      let drafts = { ...state.drafts };
      let appendedInclude = false;
      if (includeSourceId !== null) {
        const ref = { sourceId: includeSourceId, path: "config.include" };
        const existing = drafts[draftKey(ref)];
        const include = existing?.op.op === "set" ? existing.op.value : savedValue(state.saved, ref.path);
        const paths = Array.isArray(include) ? include : [];
        const relative = sourceId.replace(/^project:/, "");
        if (!paths.includes(relative)) {
          drafts = applySet(drafts, state.saved, ref, [...paths, relative]);
          appendedInclude = true;
        }
      }
      drafts[key] = {
        key, sourceId, op: { op: "create_source" },
        ...(appendedInclude && includeSourceId !== null ? { includeSourceId } : {}),
      };
      return { drafts };
    }),

  deleteValue: (sourceId, path) =>
    set((state) => {
      const drafts = applyDelete(state.drafts, state.saved, { sourceId, path });
      if (drafts === state.drafts) return state;
      const stale = { ...state.stale };
      delete stale[draftKey({ sourceId, path })];
      return { drafts, stale };
    }),

  deleteRefs: (refs) =>
    set((state) => {
      if (refs.length === 0) return state;
      const drafts = { ...state.drafts };
      const stale = { ...state.stale };
      for (const ref of refs) {
        const key = draftKey(ref);
        // The caller established ownership (subtreeDeleteRefs); a delete
        // replaces any pending set at the same identity.
        drafts[key] = { key, ...ref, op: { op: "delete" } };
        delete stale[key];
      }
      return { drafts, stale };
    }),

  resetEntries: (keys) =>
    set((state) => {
      const drafts = resetDraftEntries(state.drafts, state.saved, keys);
      const stale = Object.fromEntries(
        Object.entries(state.stale).filter(([key]) => drafts[key] !== undefined),
      );
      return { drafts, stale };
    }),

  resetEntriesWithin: (sourceId, path, options) =>
    set((state) => {
      const drafts = resetAtomEntries(
        state.drafts,
        state.saved,
        { sourceId, path },
        options,
      );
      if (drafts === state.drafts) return state;
      const key = draftKey({ sourceId, path });
      const stale = { ...state.stale };
      if (drafts[key] === undefined) delete stale[key];
      return { drafts, stale };
    }),

  discardAll: () => set({ drafts: {}, stale: {} }),

  resolveStale: (key, action) =>
    set((state) => {
      const stale = { ...state.stale };
      delete stale[key];
      if (action === "keep") return { stale };
      const drafts = resetDraftEntries(state.drafts, state.saved, [key]);
      return { drafts, stale: Object.fromEntries(Object.entries(stale).filter(([id]) => drafts[id] !== undefined)) };
    }),

  setLoading: () => set({ loadPhase: "loading", loadError: null }),

  failLoading: (error) =>
    set((state) => ({
      // A failed refresh keeps the last good snapshots on screen; without any
      // snapshot the page falls back to a full error state.
      loadPhase: state.saved === null ? "error" : "ready",
      loadError: error,
    })),

  applySnapshots: ({ saved, active, catalogRaw, presets }) =>
    set((state) => {
      const rebased = rebaseOnSaved(state.saved, saved, state.drafts, state.stale);
      return {
        saved,
        active,
        catalog: decodeCatalog(catalogRaw),
        presets,
        loadPhase: "ready",
        loadError: null,
        drafts: rebased.drafts,
        stale: rebased.stale,
      };
    }),

  syncRuntimeActivity: (status) =>
    set((state) => {
      const nextSaved =
        state.saved !== null
          ? withDerivedActivity(state.saved, status)
          : null;
      const nextActive =
        state.active !== null
          ? withDerivedActivity(state.active, status)
          : null;
      if (nextSaved === state.saved && nextActive === state.active) {
        return state;
      }
      return { saved: nextSaved, active: nextActive };
    }),

  beginApply: (phase) =>
    set({ applyPhase: phase, applyFailure: null }),

  completeApply: (submittedKeys, cleanupDiagnostics) =>
    set((state) => {
      const submitted = new Set(submittedKeys);
      const drafts = Object.fromEntries(
        Object.entries(state.drafts).filter(([key]) => !submitted.has(key)),
      );
      const stale = Object.fromEntries(
        Object.entries(state.stale).filter(([key]) => !submitted.has(key)),
      );
      return {
        drafts,
        stale,
        applyPhase: "idle",
        applyFailure: null,
        cleanupDiagnostics:
          cleanupDiagnostics !== null && cleanupDiagnostics.length > 0
            ? cleanupDiagnostics
            : null,
      };
    }),

  failApply: (failure) => set({ applyPhase: "idle", applyFailure: failure }),

  clearApplyFailure: () => set({ applyFailure: null }),

  dismissCleanupDiagnostics: () => set({ cleanupDiagnostics: null }),

  reset: () => {
    set({ ...initialState });
    for (const hook of resetHooks) hook();
  },
}));

// ---------------------------------------------------------------------------
// Selectors and derived views
// ---------------------------------------------------------------------------

export function selectDraftCount(state: ConfigDraftState): number {
  return Object.keys(state.drafts).length;
}

export function selectStaleCount(state: ConfigDraftState): number {
  return Object.keys(state.stale).length;
}

/** The tri-state of one config identity: local draft, saved baseline, running value. */
export interface EntryView {
  sourceId: string;
  path: string;
  draft: DraftEntry | null;
  saved: JsonValue | undefined;
  active: JsonValue | undefined;
  stale: boolean;
}

export function entryView(state: ConfigDraftState, ref: DraftRef): EntryView {
  const key = draftKey(ref);
  return {
    sourceId: ref.sourceId,
    path: ref.path,
    draft: state.drafts[key] ?? null,
    saved: savedValue(state.saved, ref.path),
    active: state.active?.fields[ref.path]?.value,
    stale: state.stale[key] === true,
  };
}

/** The value a form should display: draft when dirty, else the saved baseline. */
export function displayValue(state: ConfigDraftState, ref: DraftRef): JsonValue | undefined {
  const view = entryView(state, ref);
  return view.draft?.op.op === "set" ? view.draft.op.value : view.saved;
}

/**
 * The projected effective key set: saved fields overlaid with the drafts —
 * a `set` adds/replaces, a `delete` removes the key when the draft's source
 * supplied the effective value (lower-priority fallbacks are unknowable from
 * the projection). Used for local reference validation and for reference
 * pickers so they see objects created in the same draft.
 */
export function projectedKeys(state: ConfigDraftState): Set<string> {
  const keys = new Set(Object.keys(state.saved?.fields ?? {}));
  for (const entry of Object.values(state.drafts)) {
    if (!isFieldDraft(entry)) continue;
    if (entry.op.op === "set") {
      keys.add(entry.path);
    } else {
      // A delete removes the whole subtree at its path (keys owned by the
      // draft's source), matching the backend's delete semantics.
      for (const key of [...keys]) {
        if (key !== entry.path && !key.startsWith(`${entry.path}.`)) continue;
        if (state.saved?.fields[key]?.source === entry.sourceId) keys.delete(key);
      }
    }
  }
  return keys;
}

/** Local field issues for the current drafts (advisory; apply is authoritative). */
export function draftIssues(state: ConfigDraftState): FieldIssue[] {
  return validateDrafts(state.catalog, state.drafts, projectedKeys(state));
}

/** Operations for apply / preset capture, in deterministic order. */
export function draftOperations(state: ConfigDraftState) {
  return buildOperations(state.drafts);
}

/** Whether the apply/reload action is currently available, and why not. */
export function activationBlocker(state: ConfigDraftState): string | null {
  if (state.applyPhase !== "idle") {
    return state.applyPhase === "applying"
      ? t("settings.applying")
      : t("settings.reloading");
  }
  const activity = state.saved?.activity ?? state.active?.activity;
  if (activity === undefined || activity === null) {
    return t("settings.statusNotLoaded");
  }
  if (!activity.can_reload) {
    return activityReasonText(activity.reason);
  }
  return null;
}

export function activityReasonText(reason: string): string {
  switch (reason) {
    case "turn_active":
      return t("settings.agentBusy");
    case "activation_active":
      return t("settings.activationBusy");
    case "runtime_active":
      return t("settings.runtimeBusy");
    default:
      return reason !== "" ? reason : t("settings.activationUnavailable");
  }
}

/**
 * Project live `RuntimeStatus` onto an already-loaded `ConfigActivity` without
 * losing `ConfigController`'s own `can_write` flag (mirrors backend
 * `ConfigController.status()` + `builder.py` activity callback).
 */
export function deriveConfigActivity(
  base: ConfigActivity,
  status: RuntimeStatus,
): ConfigActivity {
  const canWrite = base.can_write !== false;
  const liveState = !status.ready
    ? "unavailable"
    : status.runtime.queued_request_ids.length > 0
      ? "queued"
      : status.runtime.active_request_id !== null && status.runtime.activity === "idle"
        ? "user_turn"
        : status.runtime.activity || "idle";
  const canReload = canWrite && liveState === "idle";
  const reason = canReload
    ? ""
    : !canWrite && base.reason !== ""
      ? base.reason
      : deriveActivityReason(liveState);
  if (
    base.state === liveState &&
    base.can_write === canWrite &&
    base.can_reload === canReload &&
    base.reason === reason
  ) {
    return base;
  }
  return {
    ...base,
    state: liveState,
    can_write: canWrite,
    can_reload: canReload,
    reason,
  };
}

function deriveActivityReason(activity: string): string {
  if (
    activity === "user_turn" ||
    activity === "reflection_turn" ||
    activity === "daily_transition"
  ) {
    return "turn_active";
  }
  if (activity === "config_activation") {
    return "activation_active";
  }
  return "runtime_active";
}

function withDerivedActivity(
  config: Configuration,
  status: RuntimeStatus,
): Configuration {
  const nextActivity = deriveConfigActivity(config.activity, status);
  return nextActivity === config.activity
    ? config
    : { ...config, activity: nextActivity };
}
