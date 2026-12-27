import { useCallback, useEffect, useState, type ReactElement } from "react";
import { Clock, FolderOpen, ImageOff, Loader2, X } from "lucide-react";

import { isWorkspaceArchiveExpired } from "../../../api/v2/errors";
import type {
  InteractionAttachmentStatus,
  ResourceLocator,
} from "../../../api/v2/types";
import { t, useI18n } from "../../../i18n";
import { useAppStore } from "../../../store/appStore";
import {
  selectActiveDay,
  useConnectionStore,
} from "../../../store/connectionStore";
import type { EchoAttachmentPreview } from "../../../store/turnStore";
import { formatSize } from "../../../utils/format";
import { useWorkspaceBlobUrl } from "../../resources/blobUrl";
import {
  ImageLightbox,
  type LightboxImageItem,
} from "../../workspace/BlobView";
import { downloadWorkspaceBlob } from "../../workspace/download";
import {
  buildCopySourceRef,
  CopyToWorkspaceModal,
  defaultCopyTargetPath,
} from "../../workspace/modals";
import { useWorkspacePage } from "../../workspace/store";
import { isManagedReadOnlyPath } from "../../workspace/tree";
import type { DraftImageAttachment } from "../composer/composerDraft";

function fileNameFromRef(refOrName: string): string {
  const withoutPrefix = refOrName.replace(
    /^workspace(?:_archive)?:(?:[0-9]{4}-[0-9]{2}-[0-9]{2}\/)?/,
    "",
  );
  const slash = withoutPrefix.lastIndexOf("/");
  return slash >= 0 ? withoutPrefix.slice(slash + 1) : withoutPrefix;
}

function relativePathFromRef(ref: string): string {
  if (ref.startsWith("workspace:")) return ref.slice("workspace:".length);
  const archiveMatch = /^workspace_archive:[0-9]{4}-[0-9]{2}-[0-9]{2}\/(.+)$/.exec(
    ref,
  );
  if (archiveMatch?.[1]) return archiveMatch[1];
  return ref;
}

// ---------------------------------------------------------------------------
// 1. DraftAttachmentTray (Composer & QuestionForm active input tray)
// ---------------------------------------------------------------------------

function DraftTrayTile({
  item,
  index,
  total,
  uploading,
  canReorder,
  isDragTarget,
  onRemove,
  onOpenPreview,
  onUrlChange,
  onDragStartIndex,
  onDragEnterIndex,
  onDragEndTile,
  onDropAtIndex,
}: {
  item: DraftImageAttachment;
  index: number;
  total: number;
  uploading: boolean;
  canReorder: boolean;
  isDragTarget: boolean;
  onRemove: () => void;
  onOpenPreview: () => void;
  onUrlChange: (id: string, url: string | null) => void;
  onDragStartIndex: (idx: number) => void;
  onDragEnterIndex: (idx: number) => void;
  onDragEndTile: () => void;
  onDropAtIndex: (idx: number) => void;
}): ReactElement {
  useI18n();
  const activeDay = useConnectionStore(selectActiveDay);
  const wsDay =
    item.kind === "workspace"
      ? activeDay !== null && item.day === activeDay
        ? null
        : item.day
      : null;
  const wsBlob = useWorkspaceBlobUrl(
    item.kind === "workspace" ? item.ref : null,
    wsDay,
  );
  const previewUrl =
    item.kind === "local"
      ? item.previewUrl || null
      : wsBlob.url;

  useEffect(() => {
    onUrlChange(item.id, previewUrl);
    return () => onUrlChange(item.id, null);
  }, [item.id, previewUrl, onUrlChange]);

  const showAlwaysBadge = total >= 2;
  const isStaleDay =
    item.kind === "workspace" && activeDay !== null && item.day !== activeDay;

  const baseTitle =
    item.size !== undefined
      ? `${item.name} (${formatSize(item.size)})`
      : item.name;
  const originSuffix =
    item.kind === "workspace"
      ? `\n${t("chat.attachment.workspaceRef", { ref: item.ref })}`
      : "";
  const staleSuffix = isStaleDay
    ? `\n⚠ ${t("chat.attachment.staleDayHint", { day: item.day })}`
    : "";

  return (
    <div
      data-testid={`draft-attachment-tile-${index + 1}`}
      data-stale-day={isStaleDay ? "true" : undefined}
      draggable={canReorder && !uploading}
      onDragStart={(event) => {
        if (!canReorder || uploading) return;
        event.dataTransfer.effectAllowed = "move";
        try {
          event.dataTransfer.setData("text/plain", String(index));
        } catch {
          // Ignore restricted synthetic DataTransfer objects in jsdom.
        }
        onDragStartIndex(index);
      }}
      onDragOver={(event) => {
        if (!canReorder || uploading) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        onDragEnterIndex(index);
      }}
      onDrop={(event) => {
        if (!canReorder || uploading) return;
        event.preventDefault();
        event.stopPropagation();
        onDropAtIndex(index);
      }}
      onDragEnd={onDragEndTile}
      className={`group relative h-12 w-12 shrink-0 overflow-hidden rounded-lg border bg-bg-sunken/85 shadow-2xs transition-[border-color,box-shadow,transform] ${
        isDragTarget
          ? "aurora-sheath-calm scale-[1.04] border-accent"
          : isStaleDay
            ? "border-warning ring-1 ring-warning/40"
            : "border-line-strong/80"
      }`}
    >
      {previewUrl ? (
        <button
          type="button"
          onClick={onOpenPreview}
          title={`${baseTitle}${originSuffix}${staleSuffix}`}
          className="block h-full w-full cursor-zoom-in"
        >
          <img
            src={previewUrl}
            alt={item.name}
            draggable={false}
            className="h-full w-full object-cover"
          />
        </button>
      ) : (
        <div
          title={`${baseTitle}${originSuffix}${staleSuffix}`}
          className="flex h-full w-full items-center justify-center text-fg-faint"
        >
          {wsBlob.error ? (
            <ImageOff size={14} />
          ) : (
            <Loader2 size={13} className="animate-spin-slow" />
          )}
        </div>
      )}

      {/* Visual position badge (#1..#8): persistent when >= 2 images, hover on single */}
      <span
        data-testid={`draft-attachment-pos-${index + 1}`}
        className={`pointer-events-none absolute top-0.5 left-0.5 rounded bg-black/65 px-1 py-px font-mono text-[9.5px] leading-3.5 font-medium text-white/92 tabular-nums backdrop-blur-[2px] transition-opacity ${
          showAlwaysBadge
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100"
        }`}
      >
        #{index + 1}
      </span>

      {item.kind === "workspace" && (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute right-0.5 bottom-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded ${
            isStaleDay
              ? "bg-warning text-black"
              : "bg-black/65 text-white/85 backdrop-blur-[2px]"
          }`}
        >
          <FolderOpen size={8.5} />
        </span>
      )}

      {uploading && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
          <Loader2 size={14} className="animate-spin-slow text-white" />
        </div>
      )}

      {!uploading && (
        <button
          type="button"
          data-testid={`draft-attachment-remove-${index + 1}`}
          aria-label={t("chat.composer.removeAttachment", { name: item.name })}
          onClick={onRemove}
          className="absolute top-0.5 right-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-black/70 text-white/85 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 hover:bg-danger hover:text-white [@media(hover:none)]:opacity-100"
        >
          <X size={10} strokeWidth={2.2} />
        </button>
      )}
    </div>
  );
}

export function DraftAttachmentTray({
  items,
  uploading = false,
  onRemove,
  onReorder,
  className = "",
}: {
  items: readonly DraftImageAttachment[];
  uploading?: boolean;
  onRemove: (id: string) => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  className?: string;
}): ReactElement | null {
  const [viewerItemId, setViewerItemId] = useState<string | null>(null);
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const handleUrlChange = useCallback((id: string, url: string | null) => {
    setResolvedUrls((prev) => {
      if (url === null) {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      }
      if (prev[id] === url) return prev;
      return { ...prev, [id]: url };
    });
  }, []);

  if (items.length === 0) return null;

  const readyDraftItems: { id: string; item: LightboxImageItem }[] = [];
  for (const entry of items) {
    const url =
      entry.kind === "local"
        ? entry.previewUrl || resolvedUrls[entry.id]
        : resolvedUrls[entry.id];
    if (!url) continue;
    readyDraftItems.push({
      id: entry.id,
      item: {
        url,
        name: entry.name,
        detail: entry.size !== undefined ? formatSize(entry.size) : "",
      },
    });
  }

  const lightboxIndex =
    viewerItemId !== null
      ? Math.max(
          0,
          readyDraftItems.findIndex((entry) => entry.id === viewerItemId),
        )
      : 0;
  const canReorder = Boolean(onReorder) && items.length >= 2;

  return (
    <>
      <div
        data-testid="draft-attachment-tray"
        className={`animate-fade-in flex flex-wrap items-center gap-2 ${className}`}
      >
        {items.map((item, idx) => (
          <DraftTrayTile
            key={item.id}
            item={item}
            index={idx}
            total={items.length}
            uploading={uploading}
            canReorder={canReorder}
            isDragTarget={
              dragFrom !== null && dragOver === idx && dragFrom !== idx
            }
            onRemove={() => onRemove(item.id)}
            onOpenPreview={() => setViewerItemId(item.id)}
            onUrlChange={handleUrlChange}
            onDragStartIndex={(from) => {
              setDragFrom(from);
              setDragOver(from);
            }}
            onDragEnterIndex={(over) => {
              if (dragFrom !== null) setDragOver(over);
            }}
            onDragEndTile={() => {
              setDragFrom(null);
              setDragOver(null);
            }}
            onDropAtIndex={(targetIdx) => {
              if (dragFrom !== null && dragFrom !== targetIdx) {
                onReorder?.(dragFrom, targetIdx);
              }
              setDragFrom(null);
              setDragOver(null);
            }}
          />
        ))}
      </div>

      {viewerItemId !== null && readyDraftItems.length > 0 && (
        <ImageLightbox
          items={readyDraftItems.map((entry) => entry.item)}
          initialIndex={lightboxIndex}
          onClose={() => setViewerItemId(null)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// 2. InteractionAttachmentGallery (UserBubble, QuestionForm reply, SessionRefPanel)
// ---------------------------------------------------------------------------

interface ResolvedGallerySlot {
  key: string;
  index: number;
  name: string;
  localUrl: string | null;
  workspaceRef: string | null;
  day: string | null;
}

function LoadedSlotTile({
  slot,
  total,
  activeDay,
  onUrlChange,
  onOpen,
}: {
  slot: ResolvedGallerySlot;
  total: number;
  activeDay: string | null;
  onUrlChange: (index: number, url: string | null) => void;
  onOpen: (index: number) => void;
}): ReactElement {
  useI18n();
  const apiDay =
    slot.day !== null && activeDay !== null && slot.day === activeDay
      ? null
      : slot.day;
  const blob = useWorkspaceBlobUrl(
    slot.localUrl === null ? slot.workspaceRef : null,
    apiDay,
  );
  const url = slot.localUrl ?? blob.url;

  useEffect(() => {
    onUrlChange(slot.index, url);
    return () => onUrlChange(slot.index, null);
  }, [slot.index, url, onUrlChange]);

  const single = total === 1;

  if (slot.localUrl === null && blob.error !== null) {
    const expired = isWorkspaceArchiveExpired(blob.rawError);
    const ErrIcon = expired ? Clock : ImageOff;
    const label = expired
      ? t("chat.attachment.expired")
      : t("chat.attachment.unavailable");
    return (
      <div
        data-testid={
          expired
            ? `message-attachment-expired-${slot.index + 1}`
            : `message-attachment-unavailable-${slot.index + 1}`
        }
        className="flex h-20 min-w-[132px] items-center gap-2 rounded-xl border border-line bg-bg-sunken/75 px-3 py-2 text-[11.5px] text-fg-faint"
      >
        {total >= 2 && (
          <span className="rounded bg-bg-elev px-1 py-px font-mono text-[10px] text-fg-muted tabular-nums">
            #{slot.index + 1}
          </span>
        )}
        <ErrIcon size={14} className="shrink-0" />
        <span className="truncate">{label}</span>
      </div>
    );
  }

  if (url === null) {
    return (
      <div
        className={`flex items-center justify-center rounded-xl border border-line bg-bg-sunken/65 text-fg-faint ${
          single ? "h-28 w-40" : "aspect-square w-24"
        }`}
      >
        <Loader2 size={14} className="animate-spin-slow" />
      </div>
    );
  }

  return (
    <button
      type="button"
      data-testid={`message-attachment-${slot.index + 1}`}
      onClick={() => onOpen(slot.index)}
      title={slot.name}
      className={`group relative cursor-zoom-in overflow-hidden rounded-xl border border-line-strong/75 bg-bg-elev shadow-2xs transition-[border-color,transform] hover:border-accent/55 ${
        single
          ? "block max-h-40 max-w-[220px]"
          : "block aspect-square w-24 sm:w-26"
      }`}
    >
      <img
        src={url}
        alt={slot.name}
        className={`transition-transform duration-200 group-hover:scale-[1.02] ${
          single
            ? "max-h-40 max-w-[220px] object-contain"
            : "h-full w-full object-cover"
        }`}
      />
      {total >= 2 && (
        <span className="pointer-events-none absolute top-1 left-1 rounded bg-black/65 px-1.5 py-px font-mono text-[10px] leading-4 font-medium text-white/92 tabular-nums backdrop-blur-[2px]">
          #{slot.index + 1}
        </span>
      )}
    </button>
  );
}

export function InteractionAttachmentGallery({
  attachments,
  locators,
  status,
  fallbackDay = null,
  echoPreviews,
  align = "right",
}: {
  attachments?: readonly string[];
  locators?: readonly ResourceLocator[];
  status?: InteractionAttachmentStatus;
  fallbackDay?: string | null;
  echoPreviews?: readonly EchoAttachmentPreview[];
  align?: "left" | "right";
}): ReactElement | null {
  useI18n();
  const activeDay = useConnectionStore(selectActiveDay);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [copyTarget, setCopyTarget] = useState<{
    sourceRef: string;
    defaultPath: string;
  } | null>(null);
  const [slotUrls, setSlotUrls] = useState<Record<number, string>>({});

  const handleSlotUrlChange = useCallback((idx: number, url: string | null) => {
    setSlotUrls((prev) => {
      if (url === null) {
        if (!(idx in prev)) return prev;
        const next = { ...prev };
        delete next[idx];
        return next;
      }
      if (prev[idx] === url) return prev;
      return { ...prev, [idx]: url };
    });
  }, []);

  const alignClass = align === "right" ? "justify-end" : "justify-start";

  // 1. Expired or unavailable formal status: zero `/v2/workspace/blob` requests!
  const formalCount = Math.max(
    locators?.length ?? 0,
    attachments?.length ?? 0,
  );
  if (
    (!echoPreviews || echoPreviews.length === 0) &&
    formalCount > 0 &&
    (status === "expired" || status === "unavailable")
  ) {
    const isExpired = status === "expired";
    const PlaceholderIcon = isExpired ? Clock : ImageOff;
    const label = isExpired
      ? t("chat.attachment.expired")
      : t("chat.attachment.unavailable");
    return (
      <div
        data-testid={`message-attachments-${status}`}
        className={`flex flex-wrap gap-1.5 ${alignClass}`}
      >
        {Array.from({ length: formalCount }, (_, idx) => {
          const ref = locators?.[idx]?.ref ?? attachments?.[idx] ?? "";
          return (
            <div
              key={`${idx}:${ref}`}
              title={ref || undefined}
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-bg-sunken/75 px-2.5 py-1.5 text-[11.5px] text-fg-faint"
            >
              {formalCount >= 2 && (
                <span className="rounded bg-bg-elev px-1 py-px font-mono text-[10px] text-fg-muted tabular-nums">
                  #{idx + 1}
                </span>
              )}
              <PlaceholderIcon size={12.5} className="shrink-0" />
              <span>{label}</span>
            </div>
          );
        })}
      </div>
    );
  }

  // 2. Build ordered slots from optimistic echo previews or formal locators/attachments.
  const slots: ResolvedGallerySlot[] = [];
  if (echoPreviews && echoPreviews.length > 0) {
    echoPreviews.forEach((p, idx) => {
      slots.push({
        key: `${p.id}:${idx}`,
        index: idx,
        name: p.name || `image-${idx + 1}`,
        localUrl: p.localPreviewUrl,
        workspaceRef: p.workspaceRef,
        day: p.day ?? fallbackDay,
      });
    });
  } else if (formalCount > 0) {
    for (let idx = 0; idx < formalCount; idx += 1) {
      const loc = locators?.[idx];
      const rawRef = loc?.ref ?? attachments?.[idx] ?? "";
      if (!rawRef) continue;
      // Pending inbox items may transiently carry `in_...` ticket ids before freezing;
      // only `workspace:` refs can be read through `/v2/workspace/blob`.
      if (!rawRef.startsWith("workspace:")) {
        continue;
      }
      slots.push({
        key: `${idx}:${rawRef}`,
        index: idx,
        name: fileNameFromRef(rawRef),
        localUrl: null,
        workspaceRef: rawRef,
        day: loc?.day ?? fallbackDay,
      });
    }
  }

  // Pending tickets (`in_...`) that haven't been frozen into `workspace:inputs/...` yet:
  if (
    slots.length === 0 &&
    formalCount > 0 &&
    (!echoPreviews || echoPreviews.length === 0)
  ) {
    return (
      <div className={`flex flex-wrap gap-1.5 ${alignClass}`}>
        <span className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-bg-sunken/75 px-2.5 py-1.5 text-[11.5px] text-fg-muted">
          <span>{t("chat.outline.imageOnly", { count: formalCount })}</span>
        </span>
      </div>
    );
  }

  if (slots.length === 0) return null;

  const totalBadgeCount = Math.max(slots.length, formalCount);

  const gridClass =
    slots.length === 1
      ? `flex ${alignClass}`
      : slots.length >= 4
        ? `grid grid-cols-2 sm:grid-cols-4 gap-1.5 ${align === "right" ? "ml-auto w-fit" : "w-fit"}`
        : `grid grid-cols-2 sm:grid-cols-3 gap-1.5 ${align === "right" ? "ml-auto w-fit" : "w-fit"}`;

  const readyItems: { slot: ResolvedGallerySlot; item: LightboxImageItem }[] =
    [];
  for (const slot of slots) {
    const resolvedUrl = slot.localUrl ?? slotUrls[slot.index] ?? null;
    if (!resolvedUrl) continue;
    const isSlotActive =
      slot.day === null || (activeDay !== null && slot.day === activeDay);
    const apiDay = isSlotActive ? null : slot.day;
    const wsRef = slot.workspaceRef;
    const canOfferCopy =
      wsRef !== null &&
      (!isSlotActive || isManagedReadOnlyPath(relativePathFromRef(wsRef)));
    readyItems.push({
      slot,
      item: {
        url: resolvedUrl,
        name: slot.name,
        detail: slot.day ? slot.day : "",
        onDownload:
          wsRef !== null
            ? () => void downloadWorkspaceBlob(wsRef, apiDay, slot.name)
            : undefined,
        onLocateWorkspace:
          wsRef !== null
            ? () => {
                setViewerIndex(null);
                useAppStore.getState().setActiveTab("workspace");
                useWorkspacePage.getState().openFile({
                  ref: wsRef,
                  day: apiDay,
                  fragment: null,
                });
              }
            : undefined,
        onCopyToToday: canOfferCopy
          ? () => {
              setViewerIndex(null);
              setCopyTarget({
                sourceRef: buildCopySourceRef(wsRef, apiDay),
                defaultPath: defaultCopyTargetPath(relativePathFromRef(wsRef)),
              });
            }
          : undefined,
      },
    });
  }

  const lightboxInitialIdx =
    viewerIndex !== null
      ? Math.max(
          0,
          readyItems.findIndex((entry) => entry.slot.index === viewerIndex),
        )
      : 0;

  return (
    <>
      <div data-testid="message-attachment-gallery" className={gridClass}>
        {slots.map((slot) => (
          <LoadedSlotTile
            key={slot.key}
            slot={slot}
            total={totalBadgeCount}
            activeDay={activeDay}
            onUrlChange={handleSlotUrlChange}
            onOpen={(idx) => setViewerIndex(idx)}
          />
        ))}
      </div>

      {viewerIndex !== null && readyItems.length > 0 && (
        <ImageLightbox
          items={readyItems.map((entry) => entry.item)}
          initialIndex={lightboxInitialIdx}
          onClose={() => setViewerIndex(null)}
        />
      )}

      {copyTarget !== null && (
        <CopyToWorkspaceModal
          sourceRef={copyTarget.sourceRef}
          defaultTargetPath={copyTarget.defaultPath}
          onClose={() => setCopyTarget(null)}
        />
      )}
    </>
  );
}
