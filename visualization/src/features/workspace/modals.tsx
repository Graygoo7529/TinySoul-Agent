import { message, t, useI18n } from "../../i18n";
/**
 * Workspace path modals (new file, new folder, move / rename target, and
 * non-destructive `copy` to today's active workspace).
 */

import { useState, type ReactElement } from "react";
import { AlertTriangle } from "lucide-react";

import type {
  WorkspaceManifest,
  WorkspaceResourceRecord,
} from "../../api/v2/types";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { useAppStore } from "../../store/appStore";
import {
  copyResourceToActiveWorkspace,
  type WorkspaceCopyOutcome,
} from "./mutations";
import { useWorkspacePage } from "./store";
import { isManagedReadOnlyPath } from "./tree";

/** Single-path form (new file, new folder, move target). */
export function PathInputModal({
  title,
  label,
  initial = "",
  placeholder,
  submitLabel,
  busy,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  submitLabel: string;
  busy: boolean;
  onSubmit: (path: string) => void;
  onClose: () => void;
}): ReactElement {
  useI18n();
  const [value, setValue] = useState(initial);
  return (
    <Modal title={title} onClose={onClose} width="max-w-md">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim() !== "") onSubmit(value.trim());
        }}
      >
        <label className="block space-y-1">
          <span className="text-[12px] text-fg-muted">{label}</span>
          <input
            // eslint-disable-next-line jsx-a11y/no-autofocus -- modal form focus
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={placeholder}
            className="h-8 w-full rounded-lg border border-line bg-bg px-3 font-mono text-[12.5px] outline-none focus:border-accent"
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("runtime.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={value.trim() === ""}
          >
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Default target path when copying a managed input or archived file into
 * today's editable workspace: `inputs/<file>` maps to `assets/<file>`, while
 * non-`inputs/` archived paths preserve their relative path.
 */
export function defaultCopyTargetPath(relativePath: string): string {
  const cleaned = relativePath.replace(/^\/+/, "");
  if (isManagedReadOnlyPath(cleaned)) {
    const slash = cleaned.lastIndexOf("/");
    const fileName = slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
    return `assets/${fileName || "copy"}`;
  }
  return cleaned;
}

/** Build the `source_ref` accepted by `POST /v2/workspace/copy`. */
export function buildCopySourceRef(
  ref: string,
  archivedDay: string | null,
): string {
  if (ref.startsWith("workspace_archive:")) return ref;
  const relative = ref.startsWith("workspace:")
    ? ref.slice("workspace:".length)
    : ref;
  return archivedDay !== null
    ? `workspace_archive:${archivedDay}/${relative}`
    : `workspace:${relative}`;
}

/**
 * Shared modal for "Save copy to today's workspace" across:
 * 1) Active-day read-only `inputs/` files,
 * 2) Archived-day readable files (`v5/v6` or `v7 stored`),
 * 3) Chat bubble `ImageLightbox` toolbar.
 */
export function CopyToWorkspaceModal({
  sourceRef,
  defaultTargetPath,
  runCopy = copyResourceToActiveWorkspace,
  onCopied,
  onClose,
}: {
  sourceRef: string;
  defaultTargetPath: string;
  runCopy?: (sourceRef: string, targetPath: string) => Promise<WorkspaceCopyOutcome>;
  onCopied?: (result: {
    record: WorkspaceResourceRecord;
    manifest: WorkspaceManifest;
    path: string;
  }) => void;
  onClose: () => void;
}): ReactElement {
  useI18n();
  const [value, setValue] = useState(defaultTargetPath);
  const [submitting, setSubmitting] = useState(false);
  const [conflictHint, setConflictHint] = useState(false);

  const handleSubmit = async () => {
    const trimmed = value.trim();
    if (trimmed === "" || submitting) return;
    setSubmitting(true);
    setConflictHint(false);
    try {
      const result = await runCopy(sourceRef, trimmed);
      if (result.ok) {
        if (runCopy === copyResourceToActiveWorkspace) {
          useWorkspacePage.getState().publishExternalManifest(result.manifest);
        }
        onCopied?.(result);
        useAppStore
          .getState()
          .pushToast(
            "success",
            message("workspace.copySuccess", { path: result.path }),
            {
              label: message("workspace.copyOpenNew"),
              onClick: () => {
                useAppStore.getState().setActiveTab("workspace");
                useWorkspacePage.getState().openFile({
                  day: null,
                  ref: result.record.ref,
                  fragment: null,
                });
              },
            },
          );
        onClose();
        return;
      }
      if (result.conflict) {
        setConflictHint(true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title={t("workspace.copyToTodayTitle")}
      onClose={onClose}
      width="max-w-md"
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="truncate rounded-md border border-line/70 bg-bg-sunken/70 px-2.5 py-1.5 font-mono text-[11px] text-fg-faint">
          {sourceRef}
        </div>

        <label className="block space-y-1">
          <span className="text-[12px] text-fg-muted">
            {t("workspace.copyTargetLabel")}
          </span>
          <input
            // eslint-disable-next-line jsx-a11y/no-autofocus -- modal form focus
            autoFocus
            data-testid="ws-copy-target-input"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              if (conflictHint) setConflictHint(false);
            }}
            placeholder="assets/example.png"
            className={`h-8 w-full rounded-lg border bg-bg px-3 font-mono text-[12.5px] outline-none ${
              conflictHint
                ? "border-warning focus:border-warning"
                : "border-line focus:border-accent"
            }`}
          />
        </label>

        {conflictHint && (
          <div
            data-testid="ws-copy-conflict-hint"
            className="flex items-center gap-1.5 rounded-lg border border-warning/30 bg-warning-soft px-2.5 py-1.5 text-[11.5px] text-warning"
          >
            <AlertTriangle size={12.5} className="shrink-0" />
            <span>{t("workspace.copyConflictHint")}</span>
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("runtime.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={submitting}
            disabled={value.trim() === ""}
          >
            {t("workspace.copySubmit")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
