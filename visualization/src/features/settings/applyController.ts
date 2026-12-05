import { message } from "../../i18n/core";
/**
 * Async settings flows (implementation plan §15): initial/refresh loads, the
 * batch apply and the saved-candidate reload. Controllers are module-level
 * functions like the chat turnController; the draft store holds the state.
 *
 * Result semantics (docs/endpoint/configuration.md):
 * - apply/reload success is `state=active`: the submitted drafts are cleared,
 *   snapshots are re-read, and `cleanup_diagnostics` is reported separately —
 *   it never turns the outcome back into "not applied".
 * - Every pre-publish failure keeps the local drafts. `config.invalid` with a
 *   structured details.key locates one config object; without a key the batch
 *   error is shown as-is (the message is never parsed for field names).
 * - 409 config.activation_unavailable keeps the draft and explains.
 * - A network failure leaves the result unknown: the draft is kept and the UI
 *   suggests re-reading the formal status instead of blindly re-applying.
 */

import type { V2Clients } from "../../api/v2/clients";
import {
  configErrorKey,
  hasApiCode,
  isTinySoulApiError,
} from "../../api/v2/errors";
import type { Configuration, JsonValue, RuntimeStatus } from "../../api/v2/types";
import { useAppStore } from "../../store/appStore";
import { buildOperations, isPlainRecord } from "./draft/model";
import {
  registerConfigResetHook,
  useConfigDraftStore,
  type ApplyFailure,
} from "./draft/store";
import { useRuntimeEffortStore } from "./models/reasoningEffortModel";

async function syncRuntimeEfforts(
  clients: V2Clients,
  initialActive: Configuration,
): Promise<Configuration> {
  let active = initialActive;
  const runtime = active.runtime;
  if (isPlainRecord(runtime)) {
    const runtimeGenId =
      typeof runtime.generation_id === "string" ? runtime.generation_id : null;
    if (runtimeGenId === null || runtimeGenId === active.generation_id) {
      useRuntimeEffortStore
        .getState()
        .syncFromActiveRuntime(active.generation_id || null, runtime.llm);
      return active;
    }
    // Concurrent generation switch between config.view("active") and runtime_status():
    // re-read both until they belong to the same generation (bounded to one retry).
    const freshActive = await clients.config.get("active");
    active = freshActive;
    const freshRuntime = freshActive.runtime;
    if (
      isPlainRecord(freshRuntime) &&
      freshRuntime.generation_id === freshActive.generation_id
    ) {
      useRuntimeEffortStore
        .getState()
        .syncFromActiveRuntime(freshActive.generation_id, freshRuntime.llm);
      return active;
    }
  }

  if (active.generation_id !== "") {
    const efforts = await clients.health.getReasoningEfforts().catch(() => null);
    if (efforts !== null) {
      if (efforts.generation_id !== active.generation_id) {
        active = await clients.config.get("active");
      }
      if (efforts.generation_id === active.generation_id) {
        useRuntimeEffortStore.getState().applyResponse(efforts);
        return active;
      }
    }
  }

  useRuntimeEffortStore
    .getState()
    .syncUnsupported(active.generation_id || null);
  return active;
}

/** Load (or refresh) saved + active views, the catalog and the plan list. */
export async function loadConfig(clients: V2Clients): Promise<boolean> {
  const store = useConfigDraftStore.getState();
  const statusBeforeLoad = latestRuntimeStatus;
  store.setLoading();
  try {
    const [saved, rawActive, catalog, presetList] = await Promise.all([
      clients.config.get("saved"),
      clients.config.get("active"),
      clients.config.catalog(),
      clients.config.listPresets(),
    ]);
    const active = await syncRuntimeEfforts(clients, rawActive);
    useConfigDraftStore.getState().applySnapshots({
      saved,
      active,
      catalogRaw: catalog,
      presets: presetList.presets,
    });
    if (latestRuntimeStatus !== null && latestRuntimeStatus !== statusBeforeLoad) {
      useConfigDraftStore.getState().syncRuntimeActivity(latestRuntimeStatus);
    }
    return true;
  } catch (error) {
    useConfigDraftStore.getState().failLoading(describeError(error));
    return false;
  }
}

// The clients identity the current snapshots were loaded for. The Composer
// quick entry mounts outside the settings shell, so a same-connection remount
// must not refetch, while a new connection (new clients object) must — the
// settings tab may have been unmounted across the disconnect and missed its
// store reset.
let snapshotsLoadedFor: V2Clients | null = null;
let latestRuntimeStatus: RuntimeStatus | null = null;

registerConfigResetHook(() => {
  snapshotsLoadedFor = null;
  latestRuntimeStatus = null;
});

/** Drop connection-scoped config snapshots, drafts and live effort overrides. */
export function resetConfigConnectionState(): void {
  snapshotsLoadedFor = null;
  latestRuntimeStatus = null;
  useConfigDraftStore.getState().reset();
}

/** Synchronize loaded config reload-availability with a fresh RuntimeStatus. */
export function syncConfigActivityFromStatus(status: RuntimeStatus): void {
  latestRuntimeStatus = status;
  useConfigDraftStore.getState().syncRuntimeActivity(status);
}

/**
 * Sync live effort state immediately from the new generation's RuntimeStatus,
 * and refresh formal config snapshots if this connection has already mounted a
 * config consumer (Settings or Composer quick entry).
 */
export function syncConfigOnGenerationChange(
  clients: V2Clients,
  status: RuntimeStatus,
): void {
  useRuntimeEffortStore
    .getState()
    .syncFromActiveRuntime(status.runtime.generation_id || null, status.runtime.llm);
  if (
    snapshotsLoadedFor === clients ||
    useConfigDraftStore.getState().loadPhase !== "idle"
  ) {
    snapshotsLoadedFor = clients;
    void loadConfig(clients);
  }
}

/** Load the shared config snapshots once per connection (idempotent). */
export function ensureConfigLoaded(clients: V2Clients): void {
  if (snapshotsLoadedFor === clients) return;
  if (useConfigDraftStore.getState().loadPhase === "loading") return;
  snapshotsLoadedFor = clients;
  void loadConfig(clients).then((ok) => {
    // A failed load is retried on the next mount.
    if (!ok && snapshotsLoadedFor === clients) snapshotsLoadedFor = null;
  });
}

/** Apply every local draft as one batch. */
export async function applyDrafts(clients: V2Clients): Promise<void> {
  const store = useConfigDraftStore.getState();
  if (store.applyPhase !== "idle") return;
  const operations = buildOperations(store.drafts);
  if (operations.length === 0) return;
  const submittedKeys = Object.keys(store.drafts);
  store.beginApply("applying");
  let result;
  try {
    result = await clients.config.apply({ operations });
  } catch (error) {
    useConfigDraftStore.getState().failApply(classifyApplyError(error));
    return;
  }
  if (result.state !== "active") {
    // apply is specified to publish atomically; anything else is ambiguous —
    // keep the drafts and let the user re-check the formal status.
    useConfigDraftStore.getState().failApply({
      kind: "uncertain",
      message:
        message("settings.applyUncertain"),
    });
    return;
  }
  await finishActivation(clients, submittedKeys, result.cleanup_diagnostics ?? null);
  useAppStore
    .getState()
    .pushToast(
      "success",
      message("settings.applied"),
    );
}

/** Activate the already-saved candidate (POST /config/reload). */
export async function reloadSaved(clients: V2Clients): Promise<void> {
  const store = useConfigDraftStore.getState();
  if (store.applyPhase !== "idle") return;
  store.beginApply("reloading");
  let result;
  try {
    result = await clients.config.reload();
  } catch (error) {
    useConfigDraftStore.getState().failApply(classifyApplyError(error));
    return;
  }
  if (result.state !== "active") {
    useConfigDraftStore.getState().failApply({
      kind: "uncertain",
      message:
        message("settings.applyUncertain"),
    });
    return;
  }
  await finishActivation(clients, [], result.cleanup_diagnostics ?? null);
  useAppStore.getState().pushToast("success", message("settings.savedActivated"));
}

/**
 * Successful activation: clear exactly the submitted drafts (edits made while
 * the request was in flight survive), then re-read status/config/catalog so
 * the pages render the new generation's truth. A failed re-read keeps the
 * applied state and only surfaces a load error.
 */
async function finishActivation(
  clients: V2Clients,
  submittedKeys: string[],
  cleanupDiagnostics: JsonValue[] | null,
): Promise<void> {
  useConfigDraftStore.getState().completeApply(submittedKeys, cleanupDiagnostics);
  await loadConfig(clients);
}

/** Map a caught error to the stable failure classification. */
export function classifyApplyError(error: unknown): ApplyFailure {
  if (isTinySoulApiError(error)) {
    if (hasApiCode(error, "config.invalid")) {
      return {
        kind: "config-invalid",
        key: configErrorKey(error),
        message: error.message,
        details: error.details,
      };
    }
    if (hasApiCode(error, "config.activation_unavailable")) {
      return { kind: "activation-unavailable", message: error.message };
    }
    if (hasApiCode(error, "config.activation_failed")) {
      return {
        kind: "activation-failed",
        message: error.message,
        details: error.details,
      };
    }
    if (hasApiCode(error, "request.invalid")) {
      return {
        kind: "request-invalid",
        message: error.message,
        details: error.details,
      };
    }
    return {
      kind: "api-error",
      code: error.code,
      message: error.message,
      details: error.details,
    };
  }
  return {
    kind: "uncertain",
    message:
      message("settings.applyUncertain"),
  };
}

function describeError(error: unknown): string {
  if (isTinySoulApiError(error)) return `${error.code}: ${error.message}`;
  if (error instanceof Error) return error.message;
  return String(error);
}
