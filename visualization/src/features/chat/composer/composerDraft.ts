import { create } from "zustand";
import { randomId } from "../../../utils/randomId";

export const MAX_COMPOSER_ATTACHMENTS = 8;
export const DEFAULT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const DEFAULT_MAX_BATCH_IMAGE_BYTES = 10 * 1024 * 1024;
export const ACCEPTED_IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

const ACCEPTED_IMAGE_SUFFIXES = [".png", ".jpg", ".jpeg", ".gif", ".webp"];

export function isSupportedImageFile(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (ACCEPTED_IMAGE_MEDIA_TYPES.has(mime)) return true;
  if (mime === "" || mime === "application/octet-stream") {
    const lower = file.name.toLowerCase();
    return ACCEPTED_IMAGE_SUFFIXES.some((ext) => lower.endsWith(ext));
  }
  return false;
}

/** Extract image `File`s from a paste `DataTransfer` (handling both `items` and `files`). */
export function extractClipboardImages(
  clipboardData: DataTransfer | null | undefined,
): File[] {
  if (!clipboardData) return [];
  const results: File[] = [];
  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i += 1) {
      const item = clipboardData.items[i];
      if (!item || item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file && (file.type.startsWith("image/") || isSupportedImageFile(file))) {
        results.push(file);
      }
    }
    if (results.length > 0) return results;
  }
  if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i += 1) {
      const file = clipboardData.files[i];
      if (file && (file.type.startsWith("image/") || isSupportedImageFile(file))) {
        results.push(file);
      }
    }
  }
  return results;
}

export interface StagedUploadTicket {
  ticket: string;
  day: string;
  epoch: number;
}

export type DraftImageAttachment =
  | {
      id: string;
      kind: "local";
      file: File;
      name: string;
      size: number;
      mediaType: string;
      previewUrl: string;
      staged?: StagedUploadTicket;
    }
  | {
      id: string;
      kind: "workspace";
      ref: string;
      day: string;
      name: string;
      size?: number;
      mediaType?: string;
    };

export type AttachmentRejectReason =
  | "limit"
  | "type"
  | "size"
  | "batch_size"
  | "empty";

export interface AddLocalFilesOptions {
  maxBytes?: number;
  maxBatchBytes?: number;
  onReject?: (
    reason: AttachmentRejectReason,
    file: { name: string; size: number },
    maxBytes: number,
    totalBytes?: number,
  ) => void;
}

export function createSafeObjectUrl(file: Blob): string {
  if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    return URL.createObjectURL(file);
  }
  return "";
}

export function revokeSafeObjectUrl(url: string | null | undefined): void {
  if (
    url &&
    url.startsWith("blob:") &&
    typeof URL !== "undefined" &&
    typeof URL.revokeObjectURL === "function"
  ) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already-revoked URLs in non-browser environments.
    }
  }
}

/** Shared composer draft for chat, multimodal image inputs, and resource references; filling it never sends. */
export interface ComposerDraftState {
  draft: string;
  attachments: DraftImageAttachment[];
  focusSeq: number;
  setDraft: (draft: string) => void;
  appendDraft: (addition: string) => void;
  addLocalFiles: (
    files: readonly File[],
    options?: AddLocalFilesOptions,
  ) => number;
  addWorkspaceImage: (
    item: {
      ref: string;
      day: string;
      name: string;
      size?: number;
      mediaType?: string;
    },
    options?: {
      maxBytes?: number;
      maxBatchBytes?: number;
      onLimit?: () => void;
      onReject?: AddLocalFilesOptions["onReject"];
    },
  ) => boolean;
  removeAttachment: (id: string, options?: { revokeUrl?: boolean }) => void;
  reorderAttachments: (fromIndex: number, toIndex: number) => void;
  setAttachmentStaged: (
    id: string,
    staged: StagedUploadTicket | undefined,
  ) => void;
  clearStagedTickets: () => void;
  /** Transfer current attachments out (e.g. to an optimistic OutgoingEcho) without revoking blob URLs yet. */
  takeAttachments: () => DraftImageAttachment[];
  restoreAttachments: (items: DraftImageAttachment[]) => void;
  clearAttachments: () => void;
  resetDraft: () => void;
  requestFocus: () => void;
}

export const useComposerDraft = create<ComposerDraftState>()((set, get) => ({
  draft: "",
  attachments: [],
  focusSeq: 0,
  setDraft: (draft) => set({ draft }),
  appendDraft: (addition) =>
    set((state) => {
      if (addition.trim() === "") return state;
      const base = state.draft.replace(/\s+$/, "");
      const incoming = addition.replace(/^\n+/, "");
      return {
        draft: base.length > 0 ? `${base}\n\n${incoming}` : incoming,
      };
    }),
  addLocalFiles: (files, options) => {
    const maxBytes =
      options?.maxBytes && options.maxBytes > 0
        ? options.maxBytes
        : DEFAULT_MAX_IMAGE_BYTES;
    const maxBatchBytes =
      options?.maxBatchBytes && options.maxBatchBytes > 0
        ? options.maxBatchBytes
        : 0;
    let added = 0;
    const nextItems: DraftImageAttachment[] = [...get().attachments];
    let runningBytes = nextItems.reduce(
      (sum, entry) => sum + (entry.size ?? 0),
      0,
    );
    for (const file of files) {
      if (nextItems.length >= MAX_COMPOSER_ATTACHMENTS) {
        options?.onReject?.("limit", file, maxBytes);
        continue;
      }
      if (!isSupportedImageFile(file)) {
        options?.onReject?.("type", file, maxBytes);
        continue;
      }
      if (file.size <= 0) {
        options?.onReject?.("empty", file, maxBytes);
        continue;
      }
      if (file.size > maxBytes) {
        options?.onReject?.("size", file, maxBytes);
        continue;
      }
      if (maxBatchBytes > 0 && runningBytes + file.size > maxBatchBytes) {
        options?.onReject?.(
          "batch_size",
          file,
          maxBatchBytes,
          runningBytes + file.size,
        );
        continue;
      }
      nextItems.push({
        id: randomId(),
        kind: "local",
        file,
        name: file.name || "image.png",
        size: file.size,
        mediaType: file.type || "image/png",
        previewUrl: createSafeObjectUrl(file),
      });
      runningBytes += file.size;
      added += 1;
    }
    if (added > 0) {
      set({ attachments: nextItems });
    }
    return added;
  },
  addWorkspaceImage: (item, options) => {
    const current = get().attachments;
    const maxBytes =
      options?.maxBytes && options.maxBytes > 0
        ? options.maxBytes
        : DEFAULT_MAX_IMAGE_BYTES;
    const maxBatchBytes =
      options?.maxBatchBytes && options.maxBatchBytes > 0
        ? options.maxBatchBytes
        : 0;
    const fileInfo = { name: item.name, size: item.size ?? 0 };
    if (current.length >= MAX_COMPOSER_ATTACHMENTS) {
      options?.onLimit?.();
      if (!options?.onLimit) {
        options?.onReject?.("limit", fileInfo, maxBytes);
      }
      return false;
    }
    if (item.size !== undefined) {
      if (item.size <= 0) {
        options?.onReject?.("empty", fileInfo, maxBytes);
        return false;
      }
      if (item.size > maxBytes) {
        options?.onReject?.("size", fileInfo, maxBytes);
        return false;
      }
      const runningBytes = current.reduce(
        (sum, entry) => sum + (entry.size ?? 0),
        0,
      );
      if (maxBatchBytes > 0 && runningBytes + item.size > maxBatchBytes) {
        options?.onReject?.(
          "batch_size",
          fileInfo,
          maxBatchBytes,
          runningBytes + item.size,
        );
        return false;
      }
    }
    set({
      attachments: [
        ...current,
        {
          id: randomId(),
          kind: "workspace",
          ref: item.ref,
          day: item.day,
          name: item.name,
          size: item.size,
          mediaType: item.mediaType,
        },
      ],
    });
    return true;
  },
  removeAttachment: (id, options) =>
    set((state) => {
      const target = state.attachments.find((item) => item.id === id);
      if (
        target &&
        target.kind === "local" &&
        options?.revokeUrl !== false
      ) {
        revokeSafeObjectUrl(target.previewUrl);
      }
      return {
        attachments: state.attachments.filter((item) => item.id !== id),
      };
    }),
  reorderAttachments: (fromIndex, toIndex) =>
    set((state) => {
      const list = state.attachments;
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= list.length ||
        toIndex >= list.length
      ) {
        return state;
      }
      const next = [...list];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return state;
      next.splice(toIndex, 0, moved);
      return { attachments: next };
    }),
  setAttachmentStaged: (id, staged) =>
    set((state) => ({
      attachments: state.attachments.map((item) =>
        item.id === id && item.kind === "local"
          ? { ...item, staged }
          : item,
      ),
    })),
  clearStagedTickets: () =>
    set((state) => ({
      attachments: state.attachments.map((item) =>
        item.kind === "local" ? { ...item, staged: undefined } : item,
      ),
    })),
  takeAttachments: () => {
    const taken = get().attachments;
    set({ attachments: [] });
    return taken;
  },
  restoreAttachments: (items) =>
    set((state) => {
      if (items.length === 0) return state;
      const existingIds = new Set(state.attachments.map((a) => a.id));
      const all = [
        ...items.filter((a) => !existingIds.has(a.id)),
        ...state.attachments,
      ];
      for (const dropped of all.slice(MAX_COMPOSER_ATTACHMENTS)) {
        if (dropped.kind === "local") revokeSafeObjectUrl(dropped.previewUrl);
      }
      return { attachments: all.slice(0, MAX_COMPOSER_ATTACHMENTS) };
    }),
  clearAttachments: () =>
    set((state) => {
      for (const item of state.attachments) {
        if (item.kind === "local") revokeSafeObjectUrl(item.previewUrl);
      }
      return { attachments: [] };
    }),
  resetDraft: () =>
    set((state) => {
      for (const item of state.attachments) {
        if (item.kind === "local") revokeSafeObjectUrl(item.previewUrl);
      }
      return { draft: "", attachments: [], focusSeq: 0 };
    }),
  requestFocus: () => set((state) => ({ focusSeq: state.focusSeq + 1 })),
}));
