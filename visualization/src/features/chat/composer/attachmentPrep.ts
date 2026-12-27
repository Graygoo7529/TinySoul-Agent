import { message } from "../../../i18n/core";
import { useAppStore } from "../../../store/appStore";
import { useConnectionStore } from "../../../store/connectionStore";
import type { EchoAttachmentPreview } from "../../../store/turnStore";
import { formatSize } from "../../../utils/format";
import { activeValue } from "../../settings/draft/model";
import { useConfigDraftStore } from "../../settings/draft/store";
import { clientsFor } from "../turnShared";
import {
  DEFAULT_MAX_BATCH_IMAGE_BYTES,
  DEFAULT_MAX_IMAGE_BYTES,
  MAX_COMPOSER_ATTACHMENTS,
  type AddLocalFilesOptions,
  type AttachmentRejectReason,
  type DraftImageAttachment,
  type StagedUploadTicket,
} from "./composerDraft";

/** Read active `workspace.max_image_bytes` from config snapshot (default 5 MiB). */
export function activeMaxImageBytes(): number {
  const raw = activeValue(
    useConfigDraftStore.getState().active,
    "workspace.max_image_bytes",
  );
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? raw
    : DEFAULT_MAX_IMAGE_BYTES;
}

/** Read active `context.max_image_bytes` cumulative batch budget (default 10 MiB). */
export function activeContextMaxImageBytes(): number {
  const raw = activeValue(
    useConfigDraftStore.getState().active,
    "context.max_image_bytes",
  );
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0
    ? raw
    : DEFAULT_MAX_BATCH_IMAGE_BYTES;
}

/** Push a gentle localized toast explaining why a file could not be attached. */
export function notifyAttachmentRejection(
  reason: AttachmentRejectReason,
  file: { name: string; size: number },
  maxBytes: number,
  totalBytes?: number,
): void {
  const pushToast = useAppStore.getState().pushToast;
  switch (reason) {
    case "limit":
      pushToast(
        "info",
        message("chat.attachment.limitExceeded", {
          max: MAX_COMPOSER_ATTACHMENTS,
        }),
      );
      break;
    case "type":
      pushToast(
        "error",
        message("chat.attachment.unsupportedType", {
          name: file.name || "file",
        }),
      );
      break;
    case "size":
      pushToast(
        "error",
        message("chat.attachment.tooLarge", {
          name: file.name || "image",
          size: formatSize(file.size),
          max: formatSize(maxBytes),
        }),
      );
      break;
    case "batch_size":
      pushToast(
        "error",
        message("chat.attachment.batchTooLarge", {
          name: file.name || "image",
          total: formatSize(totalBytes ?? file.size),
          max: formatSize(maxBytes),
        }),
      );
      break;
    case "empty":
      pushToast(
        "error",
        message("chat.attachment.emptyFile", {
          name: file.name || "image",
        }),
      );
      break;
  }
}

export function composerAttachmentOptions(): AddLocalFilesOptions {
  return {
    maxBytes: activeMaxImageBytes(),
    maxBatchBytes: activeContextMaxImageBytes(),
    onReject: notifyAttachmentRejection,
  };
}

export type PreparedAttachmentsOutcome =
  | {
      ok: true;
      tokens: string[];
      attachmentDay: string;
      previews: EchoAttachmentPreview[];
    }
  | {
      ok: false;
      dayMismatch: boolean;
      batchTooLarge?: boolean;
      aborted: boolean;
      detail: string;
    };

/**
 * Prepare an ordered batch of up to 8 `DraftImageAttachment`s for submission:
 * - Reuses same-day, same-epoch staged upload tickets on retries (`0` redundant uploads);
 * - Direct-references active Workspace images (`workspace:<path>`) with `0` uploads;
 * - Enforces a single common `attachment_day` across the entire batch;
 * - Never submits a partial batch if any upload fails or crosses a day boundary.
 */
export async function prepareDraftAttachments(
  epoch: number,
  items: readonly DraftImageAttachment[],
  options?: {
    onUpdateStaged?: (
      id: string,
      staged: StagedUploadTicket | undefined,
    ) => void;
  },
): Promise<PreparedAttachmentsOutcome> {
  const clients = clientsFor(epoch);
  if (clients === null) {
    return {
      ok: false,
      dayMismatch: false,
      aborted: true,
      detail: "Disconnected",
    };
  }
  const batchLimit = activeContextMaxImageBytes();
  const totalKnownBytes = items.reduce(
    (sum, entry) => sum + (entry.size ?? 0),
    0,
  );
  if (batchLimit > 0 && totalKnownBytes > batchLimit) {
    const lastItem = items[items.length - 1];
    return {
      ok: false,
      dayMismatch: false,
      batchTooLarge: true,
      aborted: false,
      detail: `${formatSize(totalKnownBytes)} > ${formatSize(batchLimit)}${lastItem ? ` (${lastItem.name})` : ""}`,
    };
  }
  const activeDay = useConnectionStore.getState().status?.active_day ?? null;
  const tokens: string[] = [];
  const previews: EchoAttachmentPreview[] = [];
  let commonDay: string | null = null;

  for (const item of items) {
    if (clientsFor(epoch) === null) {
      return {
        ok: false,
        dayMismatch: false,
        aborted: true,
        detail: "Connection changed",
      };
    }
    if (item.kind === "workspace") {
      if (activeDay !== null && item.day !== activeDay) {
        return {
          ok: false,
          dayMismatch: true,
          aborted: false,
          detail: "Workspace attachment day mismatch",
        };
      }
      if (commonDay !== null && commonDay !== item.day) {
        return {
          ok: false,
          dayMismatch: true,
          aborted: false,
          detail: "Mixed attachment days",
        };
      }
      commonDay = item.day;
      tokens.push(item.ref);
      previews.push({
        id: item.id,
        submissionToken: item.ref,
        name: item.name,
        localPreviewUrl: null,
        workspaceRef: item.ref,
        day: item.day,
      });
      continue;
    }

    // Local image file: reuse cached ticket when same connection epoch & day.
    let ticket: StagedUploadTicket | undefined = item.staged;
    if (
      ticket === undefined ||
      ticket.epoch !== epoch ||
      (activeDay !== null && ticket.day !== activeDay) ||
      (commonDay !== null && ticket.day !== commonDay)
    ) {
      try {
        const uploaded = await clients.workspace.uploadInputImage(item.file);
        ticket = { ticket: uploaded.ticket, day: uploaded.day, epoch };
        options?.onUpdateStaged?.(item.id, ticket);
      } catch (error) {
        return {
          ok: false,
          dayMismatch: false,
          aborted: clientsFor(epoch) === null,
          detail: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const latestActiveDay =
      useConnectionStore.getState().status?.active_day ?? activeDay;
    if (
      (latestActiveDay !== null && ticket.day !== latestActiveDay) ||
      (commonDay !== null && ticket.day !== commonDay)
    ) {
      return {
        ok: false,
        dayMismatch: true,
        aborted: false,
        detail: "Day rolled over while staging attachments",
      };
    }
    commonDay = ticket.day;
    tokens.push(ticket.ticket);
    previews.push({
      id: item.id,
      submissionToken: ticket.ticket,
      name: item.name,
      localPreviewUrl: item.previewUrl,
      workspaceRef: null,
      day: ticket.day,
    });
  }

  if (commonDay === null) {
    return {
      ok: false,
      dayMismatch: false,
      aborted: false,
      detail: "No attachments",
    };
  }

  return {
    ok: true,
    tokens,
    attachmentDay: commonDay,
    previews,
  };
}
