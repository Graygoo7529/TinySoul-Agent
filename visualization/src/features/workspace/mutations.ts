import { message, type UiText, type MessageId } from "../../i18n/core";
import { protocolText } from "../../i18n";
/**
 * Workspace write operations (plan §10/P06 + v7 PIN / copy).
 *
 * Every write route acts on the active Workspace only. Operations run
 * strictly serialized — the owner commits short operations in order and the
 * page never issues two writes at once. Each success carries the committed
 * record plus the full manifest, which the page installs directly; failures
 * surface as toasts and nothing here fakes a result. There is no
 * digest/revision CAS and no rollback of committed files.
 */

import { useCallback, useRef, useState } from "react";

import type { V2Clients } from "../../api/v2/clients";
import { apiErrorCode, isWorkspaceConflict } from "../../api/v2/errors";
import type {
  WorkspaceManifest,
  WorkspacePinResult,
  WorkspaceResourceRecord,
} from "../../api/v2/types";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import {
  isManagedReadOnlyPath,
  isValidWorkspacePath,
  normalizeWorkspacePath,
} from "./tree";

export type WorkspaceCopyOutcome =
  | {
      ok: true;
      record: WorkspaceResourceRecord;
      manifest: WorkspaceManifest;
      path: string;
    }
  | {
      ok: false;
      conflict: boolean;
      detail: string;
    };

export interface WorkspaceMutations {
  /** A write is in flight; triggers stay disabled until it settles. */
  busy: boolean;
  saveText: (ref: string, text: string) => Promise<WorkspaceResourceRecord | null>;
  createFile: (path: string, initialText?: string) => Promise<string | null>;
  createDirectory: (path: string) => Promise<string | null>;
  move: (ref: string, targetPath: string) => Promise<string | null>;
  copy: (sourceRef: string, targetPath: string) => Promise<WorkspaceCopyOutcome>;
  pin: (
    refs: string[],
    pinned?: boolean,
  ) => Promise<WorkspacePinResult["records"] | null>;
  trash: (ref: string) => Promise<boolean>;
  restore: (trashRef: string) => Promise<boolean>;
  upload: (files: File[], targetDir: string) => Promise<void>;
}

function errorMessage(error: unknown): string {
  const code = apiErrorCode(error);
  if (code !== null) {
    const localized = protocolText(code);
    if (localized !== undefined) return localized;
  }
  return error instanceof Error ? error.message : String(error);
}

function toast(kind: "success" | "error" | "info", text: UiText): void {
  useAppStore.getState().pushToast(kind, text);
}

/**
 * Standalone `POST /v2/workspace/copy` helper shared by `WorkspacePage` and
 * the Chat / Lightbox "Save copy to today's workspace" modal.
 *
 * `409 workspace.conflict` (or client-side read-only `inputs/` destination)
 * returns `{ ok: false, conflict: true }` without firing a duplicate global
 * toast so the modal can display an inline conflict hint.
 */
export async function copyResourceToActiveWorkspace(
  sourceRef: string,
  targetInput: string,
): Promise<WorkspaceCopyOutcome> {
  const path = normalizeWorkspacePath(targetInput);
  if (!isValidWorkspacePath(path)) {
    toast("error", message("workspace.invalidPath", { path: targetInput }));
    return { ok: false, conflict: false, detail: targetInput };
  }
  if (isManagedReadOnlyPath(path)) {
    return { ok: false, conflict: true, detail: path };
  }
  const clients = useConnectionStore.getState().clients;
  if (clients === null) {
    toast("error", message("connection.notConnected"));
    return { ok: false, conflict: false, detail: "not connected" };
  }
  try {
    const result = await clients.workspace.copy({
      source_ref: sourceRef,
      target_ref: `workspace:${path}`,
    });
    return {
      ok: true,
      record: result.record,
      manifest: result.manifest,
      path,
    };
  } catch (error) {
    if (isWorkspaceConflict(error)) {
      return { ok: false, conflict: true, detail: errorMessage(error) };
    }
    const detail = errorMessage(error);
    toast("error", message("workspace.copyFailed", { detail }));
    return { ok: false, conflict: false, detail };
  }
}

/**
 * @param onManifest installs the manifest of a committed write; the page
 * applies it only while viewing the active day.
 */
export function useWorkspaceMutations(
  onManifest: (manifest: WorkspaceManifest) => void,
): WorkspaceMutations {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const manifestRef = useRef(onManifest);
  manifestRef.current = onManifest;

  const execute = useCallback(
    async <T,>(
      thunk: (clients: V2Clients) => Promise<{ manifest: WorkspaceManifest; value: T }>,
      failure: MessageId,
    ): Promise<T | null> => {
      if (busyRef.current) {
        toast("info", message("workspace.operationBusy"));
        return null;
      }
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        toast("error", message("connection.notConnected"));
        return null;
      }
      busyRef.current = true;
      setBusy(true);
      try {
        const result = await thunk(clients);
        manifestRef.current(result.manifest);
        return result.value;
      } catch (error) {
        toast("error", message(failure, { detail: errorMessage(error) }));
        return null;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [],
  );

  const checkedPath = useCallback((input: string): string | null => {
    const path = normalizeWorkspacePath(input);
    if (!isValidWorkspacePath(path)) {
      toast("error", message("workspace.invalidPath", { path: input }));
      return null;
    }
    return path;
  }, []);

  const saveText = useCallback(
    (ref: string, text: string) =>
      execute(
        async (clients) => {
          const result = await clients.workspace.writeText({
            ref,
            text,
            overwrite: true,
          });
          return { manifest: result.manifest, value: result.record };
        },
        "workspace.saveFailed",
      ),
    [execute],
  );

  const createFile = useCallback(
    async (input: string, initialText = ""): Promise<string | null> => {
      const path = checkedPath(input);
      if (path === null) return null;
      const record = await execute(
        async (clients) => {
          const result = await clients.workspace.writeText({
            ref: `workspace:${path}`,
            text: initialText,
            overwrite: false,
          });
          return { manifest: result.manifest, value: result.record };
        },
        "workspace.createFileFailed",
      );
      return record === null ? null : path;
    },
    [execute, checkedPath],
  );

  const createDirectory = useCallback(
    async (input: string): Promise<string | null> => {
      const path = checkedPath(input);
      if (path === null) return null;
      const record = await execute(
        async (clients) => {
          const result = await clients.workspace.createDirectory({
            ref: `workspace:${path}`,
          });
          return { manifest: result.manifest, value: result.record };
        },
        "workspace.createDirectoryFailed",
      );
      return record === null ? null : path;
    },
    [execute, checkedPath],
  );

  const move = useCallback(
    async (ref: string, targetInput: string): Promise<string | null> => {
      const target = checkedPath(targetInput);
      if (target === null) return null;
      const record = await execute(
        async (clients) => {
          const result = await clients.workspace.move({
            source_ref: ref,
            target_ref: `workspace:${target}`,
          });
          return { manifest: result.manifest, value: result.record };
        },
        "workspace.moveFailed",
      );
      return record === null ? null : target;
    },
    [execute, checkedPath],
  );

  const copy = useCallback(
    async (sourceRef: string, targetInput: string): Promise<WorkspaceCopyOutcome> => {
      if (busyRef.current) {
        toast("info", message("workspace.operationBusy"));
        return { ok: false, conflict: false, detail: "busy" };
      }
      busyRef.current = true;
      setBusy(true);
      try {
        const outcome = await copyResourceToActiveWorkspace(sourceRef, targetInput);
        if (outcome.ok) {
          manifestRef.current(outcome.manifest);
        }
        return outcome;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [],
  );

  const pin = useCallback(
    (refs: string[], pinned?: boolean) =>
      execute(
        async (clients) => {
          const result = await clients.workspace.pin({ refs, pinned });
          return { manifest: result.manifest, value: result.records };
        },
        "workspace.pinFailed",
      ),
    [execute],
  );

  const trash = useCallback(
    async (ref: string): Promise<boolean> => {
      const result = await execute(
        async (clients) => {
          const outcome = await clients.workspace.trash({ ref });
          return { manifest: outcome.manifest, value: true };
        },
        "workspace.trashFailed",
      );
      return result === true;
    },
    [execute],
  );

  const restore = useCallback(
    async (trashRef: string): Promise<boolean> => {
      const result = await execute(
        async (clients) => {
          const outcome = await clients.workspace.restore({ trash_ref: trashRef });
          return { manifest: outcome.manifest, value: true };
        },
        "workspace.restoreFailed",
      );
      return result === true;
    },
    [execute],
  );

  const upload = useCallback(
    async (files: File[], targetDir: string): Promise<void> => {
      if (busyRef.current) {
        toast("info", message("workspace.operationBusy"));
        return;
      }
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        toast("error", message("connection.notConnected"));
        return;
      }
      busyRef.current = true;
      setBusy(true);
      let uploaded = 0;
      const failed: string[] = [];
      try {
        for (const file of files) {
          const relative =
            targetDir === "" ? file.name : `${targetDir}/${file.name}`;
          if (!isValidWorkspacePath(relative)) {
            failed.push(`${file.name} (invalid path)`);
            continue;
          }
          try {
            const result = await clients.workspace.writeBlob(
              { ref: `workspace:${relative}`, overwrite: false },
              file,
            );
            manifestRef.current(result.manifest);
            uploaded += 1;
          } catch (error) {
            failed.push(`${file.name} (${errorMessage(error)})`);
          }
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      if (failed.length === 0) {
        toast("success", message("workspace.uploaded", { count: uploaded }));
      } else {
        toast(
          "error",
          message("workspace.uploadFailed", {
            count: failed.length,
            total: files.length,
            detail: failed.join(", "),
          }),
        );
      }
    },
    [],
  );

  return {
    busy,
    saveText,
    createFile,
    createDirectory,
    move,
    copy,
    pin,
    trash,
    restore,
    upload,
  };
}
