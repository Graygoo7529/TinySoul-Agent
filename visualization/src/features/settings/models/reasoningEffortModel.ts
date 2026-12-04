import { create } from "zustand";

import type { V2Clients } from "../../../api/v2/clients";
import { hasApiCode, isTinySoulApiError } from "../../../api/v2/errors";
import type {
  Configuration,
  JsonValue,
  ReasoningEffortOverridePatch,
  RuntimeReasoningEfforts,
} from "../../../api/v2/types";
import { message, protocolText, t } from "../../../i18n";
import { useAppStore } from "../../../store/appStore";
import {
  adapterOptionAvailable,
  adapterRule,
  optionsForAdapter,
  type SettingsCatalog,
} from "../draft/catalog";
import { isPlainRecord } from "../draft/model";
import { registerConfigResetHook } from "../draft/store";
import { setDeepValue } from "./collectionDrafts";

type TranslateFn = typeof t;

/** Map standard reasoning effort levels to concise localized labels; custom strings stay intact. */
export function formatEffortLabel(
  effort: string | null,
  translate: TranslateFn = t,
): string {
  if (effort === null || effort === "") return translate("chat.effort.default");
  switch (effort) {
    case "none":
      return translate("chat.effort.none");
    case "minimal":
      return translate("chat.effort.minimal");
    case "low":
      return translate("chat.effort.low");
    case "medium":
      return translate("chat.effort.medium");
    case "high":
      return translate("chat.effort.high");
    case "xhigh":
      return translate("chat.effort.xhigh");
    case "max":
      return translate("chat.effort.max");
    default:
      return effort;
  }
}

/** Whether an active model entry has selectable effort levels in the Composer slider. */
export function isModelEffortAdjustable(
  choices: readonly string[],
  baseline: string | null,
): boolean {
  return choices.length >= 2 || (choices.length === 1 && baseline === null);
}

/** Extract `llm.tasks.<id>.reasoning_efforts` as a clean string map. */
export function readTaskReasoningEfforts(
  value: Record<string, JsonValue>,
): Record<string, string> {
  const raw = value.reasoning_efforts;
  if (!isPlainRecord(raw)) return {};
  const result: Record<string, string> = {};
  for (const [modelId, effort] of Object.entries(raw)) {
    if (typeof effort === "string" && effort.trim() !== "") {
      result[modelId] = effort;
    }
  }
  return result;
}

/**
 * Candidate effort choices for a saved or draft model in Settings (`LlmTaskChainsPage`).
 *
 * Active Composer controls always read `store.choices[modelId]` from the backend;
 * this helper serves unapplied Settings drafts where new/edited models only exist locally.
 */
export function draftModelEffortChoices(
  catalog: SettingsCatalog | null,
  modelValue: Record<string, JsonValue>,
): string[] {
  const adapter = typeof modelValue.adapter === "string" ? modelValue.adapter : "";
  const adapterOptions = isPlainRecord(modelValue.adapter_options)
    ? modelValue.adapter_options
    : {};
  const variant =
    typeof adapterOptions.variant === "string" ? adapterOptions.variant : "";

  const declaredRaw = isPlainRecord(adapterOptions.choices)
    ? adapterOptions.choices.reasoning_effort
    : undefined;
  const declared = Array.isArray(declaredRaw)
    ? declaredRaw.filter(
        (item): item is string => typeof item === "string" && item.trim() !== "",
      )
    : null;

  let base: string[];
  if (catalog !== null && catalog.adapterRules.length > 0) {
    const specs = optionsForAdapter(catalog, adapter, variant);
    const spec = specs.find((option) => option.id === "reasoning_effort");
    if (
      spec === undefined ||
      spec.fixed ||
      !adapterOptionAvailable(spec, adapterOptions)
    ) {
      return [];
    }
    if (
      adapterRule(catalog, adapter)?.apiMode === "google-generate-content" &&
      adapterOptions.thinking_budget_tokens !== undefined
    ) {
      return [];
    }
    base = declared ?? spec.choices;
  } else {
    base = declared ?? [];
  }

  if (base.length === 0) return [];
  const rules = Array.isArray(adapterOptions.choice_rules)
    ? adapterOptions.choice_rules
    : [];

  const unique: string[] = [];
  for (const candidate of base) {
    if (unique.includes(candidate)) continue;
    let compatible = true;
    for (const rule of rules) {
      if (
        !isPlainRecord(rule) ||
        !isPlainRecord(rule.when) ||
        !isPlainRecord(rule.choices)
      ) {
        continue;
      }
      const matchesWhen = Object.entries(rule.when).every(([key, expected]) =>
        (key === "reasoning_effort" ? candidate : adapterOptions[key]) === expected,
      );
      if (!matchesWhen) continue;
      for (const [constrainedKey, allowed] of Object.entries(rule.choices)) {
        if (!Array.isArray(allowed)) continue;
        const current =
          constrainedKey === "reasoning_effort"
            ? candidate
            : adapterOptions[constrainedKey];
        if (current !== undefined && !allowed.includes(current)) {
          compatible = false;
          break;
        }
      }
      if (!compatible) break;
    }
    if (compatible) unique.push(candidate);
  }
  return unique;
}

// ---------------------------------------------------------------------------
// Active generation chain projection for the Chat Composer
// ---------------------------------------------------------------------------

export interface ActiveChainModelEffort {
  modelId: string;
  /** 1-based position inside `llm.tasks.<profile>.models`. */
  position: number;
  choices: string[];
  modelDefault: string | null;
  taskBaseline: string | null;
  /** Persistent baseline (`taskBaseline ?? modelDefault`) when not live-overridden. */
  baseline: string | null;
  liveOverride: string | null;
  /** Effective effort (`liveOverride ?? baseline`; `null` means remote provider default). */
  effectiveEffort: string | null;
  adjustable: boolean;
}

export interface ActiveEffortChain {
  profile: string;
  roleLabel: string;
  roleSubtitle: string | null;
  primary: ActiveChainModelEffort;
  fallbacks: ActiveChainModelEffort[];
  hasLiveOverride: boolean;
  hasFallbackOverride: boolean;
}

function projectObjectsFromConfiguration(
  config: Configuration,
  root: string,
): Record<string, Record<string, JsonValue>> {
  const prefix = `${root}.`;
  const result: Record<string, Record<string, JsonValue>> = {};
  for (const [path, entry] of Object.entries(config.fields)) {
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const dot = rest.indexOf(".");
    if (dot <= 0) {
      if (rest !== "" && isPlainRecord(entry.value)) {
        result[rest] = { ...(result[rest] ?? {}), ...entry.value };
      }
      continue;
    }
    const id = rest.slice(0, dot);
    const subpath = rest.slice(dot + 1);
    if (subpath === "") continue;
    const target = result[id] ?? {};
    setDeepValue(target, subpath, entry.value);
    result[id] = target;
  }
  return result;
}

/** Resolve ordered `allow_effort_override` task chains from the active generation. */
export function resolveActiveEffortChains(
  active: Configuration | null,
  supported: boolean,
  choicesMap: Record<string, string[]>,
  overridesMap: Record<string, Record<string, string>>,
  translate: TranslateFn = t,
): ActiveEffortChain[] {
  if (!supported || active === null) return [];

  const tasks = projectObjectsFromConfiguration(active, "llm.tasks");
  const models = projectObjectsFromConfiguration(active, "llm.models");

  const phase1Field = active.fields["loop.cycle.phase1_task_profile"]?.value;
  const phase2Field = active.fields["loop.cycle.phase2_task_profile"]?.value;
  const phase1Profile =
    typeof phase1Field === "string" && phase1Field !== ""
      ? phase1Field
      : "frame-phase1";
  const phase2Profile =
    typeof phase2Field === "string" && phase2Field !== ""
      ? phase2Field
      : "frame-phase2";

  const candidateIds = Object.keys(tasks).filter((profile) => {
    const task = tasks[profile];
    return task !== undefined && task.allow_effort_override === true;
  });

  const priorityRank = (profile: string): number => {
    if (profile === phase1Profile) return 0;
    if (profile === phase2Profile) return 1;
    if (profile === "llm-action") return 2;
    return 3;
  };

  candidateIds.sort((left, right) => {
    const rankDiff = priorityRank(left) - priorityRank(right);
    return rankDiff !== 0 ? rankDiff : left.localeCompare(right);
  });

  const chains: ActiveEffortChain[] = [];
  for (const profile of candidateIds) {
    const task = tasks[profile]!;
    const rawModels = task.models;
    const modelIds = Array.isArray(rawModels)
      ? rawModels.filter(
          (id): id is string => typeof id === "string" && id.trim() !== "",
        )
      : [];
    if (modelIds.length === 0) continue;

    const taskEfforts = readTaskReasoningEfforts(task);
    const profileOverrides = overridesMap[profile] ?? {};

    const entries: ActiveChainModelEffort[] = modelIds.map((modelId, index) => {
      const modelSpec = models[modelId] ?? {};
      const modelDefault =
        typeof modelSpec.reasoning_effort === "string" &&
        modelSpec.reasoning_effort.trim() !== ""
          ? modelSpec.reasoning_effort
          : null;
      const taskBaseline = taskEfforts[modelId] ?? null;
      const baseline = taskBaseline ?? modelDefault;
      const choices = choicesMap[modelId] ?? [];
      const liveOverride = profileOverrides[modelId] ?? null;
      const effectiveEffort = liveOverride ?? baseline;
      return {
        modelId,
        position: index + 1,
        choices,
        modelDefault,
        taskBaseline,
        baseline,
        liveOverride,
        effectiveEffort,
        adjustable: isModelEffortAdjustable(choices, baseline),
      };
    });

    if (!entries.some((entry) => entry.adjustable)) continue;

    let roleLabel = profile;
    let roleSubtitle: string | null = null;
    if (profile === phase1Profile && profile === phase2Profile) {
      roleLabel = "Phase 1/2";
      roleSubtitle = `${translate("chat.effort.phase1Role")} · ${translate("chat.effort.phase2Role")}`;
    } else if (profile === phase1Profile) {
      roleLabel = "Phase 1";
      roleSubtitle = translate("chat.effort.phase1Role");
    } else if (profile === phase2Profile) {
      roleLabel = "Phase 2";
      roleSubtitle = translate("chat.effort.phase2Role");
    } else if (profile === "llm-action") {
      roleLabel = "Action";
      roleSubtitle = translate("chat.effort.actionRole");
    }

    const [primary, ...fallbacks] = entries;
    if (primary === undefined) continue;
    const hasFallbackOverride = fallbacks.some(
      (item) => item.liveOverride !== null,
    );
    chains.push({
      profile,
      roleLabel,
      roleSubtitle,
      primary,
      fallbacks,
      hasLiveOverride: primary.liveOverride !== null || hasFallbackOverride,
      hasFallbackOverride,
    });
  }

  return chains;
}

// ---------------------------------------------------------------------------
// Runtime effort Zustand store (Generation-scoped, memory-only)
// ---------------------------------------------------------------------------

export interface RuntimeEffortState {
  generationId: string | null;
  supported: boolean;
  choices: Record<string, string[]>;
  overrides: Record<string, Record<string, string>>;
  pending: boolean;

  applyResponse: (response: RuntimeReasoningEfforts) => void;
  syncFromActiveRuntime: (generationId: string | null, llmRuntime: unknown) => void;
  syncUnsupported: (generationId: string | null) => void;
  patchOverrides: (
    clients: V2Clients,
    patches: ReasoningEffortOverridePatch[],
    reloadActive?: () => Promise<unknown>,
  ) => Promise<boolean>;
  clearOverrides: (
    clients: V2Clients,
    profile?: string,
    reloadActive?: () => Promise<unknown>,
  ) => Promise<boolean>;
  reset: () => void;
}

function decodeChoicesMap(raw: unknown): Record<string, string[]> {
  if (!isPlainRecord(raw)) return {};
  const result: Record<string, string[]> = {};
  for (const [modelId, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    result[modelId] = list.filter(
      (item): item is string => typeof item === "string" && item !== "",
    );
  }
  return result;
}

function decodeOverridesMap(
  raw: unknown,
): Record<string, Record<string, string>> {
  if (!isPlainRecord(raw)) return {};
  const result: Record<string, Record<string, string>> = {};
  for (const [profile, modelMap] of Object.entries(raw)) {
    if (!isPlainRecord(modelMap)) continue;
    const clean: Record<string, string> = {};
    for (const [modelId, effort] of Object.entries(modelMap)) {
      if (typeof effort === "string" && effort !== "") {
        clean[modelId] = effort;
      }
    }
    if (Object.keys(clean).length > 0) result[profile] = clean;
  }
  return result;
}

function applyOptimisticPatches(
  current: Record<string, Record<string, string>>,
  patches: ReasoningEffortOverridePatch[],
): Record<string, Record<string, string>> {
  const next: Record<string, Record<string, string>> = {};
  for (const [profile, entries] of Object.entries(current)) {
    next[profile] = { ...entries };
  }
  for (const item of patches) {
    const profileMap = { ...(next[item.profile] ?? {}) };
    if (item.effort === null || item.effort === "") {
      delete profileMap[item.model_id];
    } else {
      profileMap[item.model_id] = item.effort;
    }
    if (Object.keys(profileMap).length === 0) {
      delete next[item.profile];
    } else {
      next[item.profile] = profileMap;
    }
  }
  return next;
}

function describeEffortError(error: unknown): string {
  if (isTinySoulApiError(error)) {
    const known = protocolText(error.code);
    return known !== undefined ? `${known} (${error.message})` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

const initialRuntimeEffortData = {
  generationId: null as string | null,
  supported: false,
  choices: {} as Record<string, string[]>,
  overrides: {} as Record<string, Record<string, string>>,
  pending: false,
};

export const useRuntimeEffortStore = create<RuntimeEffortState>()((set, get) => ({
  ...initialRuntimeEffortData,

  applyResponse: (response) =>
    set({
      generationId: response.generation_id,
      supported: response.supported === true,
      choices: decodeChoicesMap(response.choices),
      overrides: decodeOverridesMap(response.overrides),
      pending: false,
    }),

  syncFromActiveRuntime: (generationId, llmRuntime) => {
    if (!isPlainRecord(llmRuntime)) {
      set({
        generationId,
        supported: false,
        choices: {},
        overrides: {},
        pending: false,
      });
      return;
    }
    set({
      generationId,
      supported: llmRuntime.reasoning_effort_control === true,
      choices: decodeChoicesMap(llmRuntime.reasoning_effort_choices),
      overrides: decodeOverridesMap(llmRuntime.reasoning_effort_overrides),
      pending: false,
    });
  },

  syncUnsupported: (generationId) =>
    set({
      generationId,
      supported: false,
      choices: {},
      overrides: {},
      pending: false,
    }),

  patchOverrides: async (clients, patches, reloadActive) => {
    if (patches.length === 0) return true;
    const snapshot = get();
    if (snapshot.generationId === null || snapshot.generationId === "") {
      return false;
    }
    const previousOverrides = snapshot.overrides;
    set({
      overrides: applyOptimisticPatches(previousOverrides, patches),
      pending: true,
    });
    try {
      const response = await clients.health.patchReasoningEfforts(
        snapshot.generationId,
        patches,
      );
      get().applyResponse(response);
      return true;
    } catch (error) {
      set({ overrides: previousOverrides, pending: false });
      if (isTinySoulApiError(error)) {
        if (hasApiCode(error, "runtime.generation_mismatch")) {
          if (reloadActive !== undefined) await reloadActive();
          useAppStore
            .getState()
            .pushToast("info", message("chat.effort.generationRefreshed"));
          return false;
        }
        if (hasApiCode(error, "runtime.effort_control_unavailable")) {
          set({ supported: false, choices: {}, overrides: {} });
          return false;
        }
      }
      useAppStore
        .getState()
        .pushToast(
          "error",
          message("chat.effort.updateFailed", {
            detail: describeEffortError(error),
          }),
        );
      return false;
    }
  },

  clearOverrides: async (clients, profile, reloadActive) => {
    const snapshot = get();
    if (snapshot.generationId === null || snapshot.generationId === "") {
      return false;
    }
    const previousOverrides = snapshot.overrides;
    const optimistic =
      profile === undefined
        ? {}
        : Object.fromEntries(
            Object.entries(previousOverrides).filter(([key]) => key !== profile),
          );
    set({ overrides: optimistic, pending: true });
    try {
      const response = await clients.health.clearReasoningEfforts(
        snapshot.generationId,
        profile,
      );
      get().applyResponse(response);
      return true;
    } catch (error) {
      set({ overrides: previousOverrides, pending: false });
      if (isTinySoulApiError(error)) {
        if (hasApiCode(error, "runtime.generation_mismatch")) {
          if (reloadActive !== undefined) await reloadActive();
          useAppStore
            .getState()
            .pushToast("info", message("chat.effort.generationRefreshed"));
          return false;
        }
        if (hasApiCode(error, "runtime.effort_control_unavailable")) {
          set({ supported: false, choices: {}, overrides: {} });
          return false;
        }
      }
      useAppStore
        .getState()
        .pushToast(
          "error",
          message("chat.effort.updateFailed", {
            detail: describeEffortError(error),
          }),
        );
      return false;
    }
  },

  reset: () => set({ ...initialRuntimeEffortData }),
}));

registerConfigResetHook(() => {
  useRuntimeEffortStore.getState().reset();
});
