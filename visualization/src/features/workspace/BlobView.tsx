import { t, useI18n } from "../../i18n";
/**
 * Non-text workspace resources (plan §10/P06 + F2/F4 multi-image gallery).
 *
 * Images embed through the authenticated blob client (Object URL). Every
 * other binary kind — documents, audio, video, unknown — shows its manifest
 * metadata plus a real download; the page never fakes playback of media it
 * cannot embed.
 *
 * Clicking an embedded image opens a fullscreen viewer (the same overlay
 * language as Modal: dark backdrop, Esc, click-away): wheel zooms 0.25x–4x
 * anchored at the cursor, pointer drag pans, double-click or the reset button
 * returns to fit, `← / →` roams across multi-image sets, and optional actions
 * locate the image in Workspace or copy it into today's editable Workspace.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  CopyPlus,
  Download,
  File as FileIcon,
  FolderOpen,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";

import { isWorkspaceContentNotArchived } from "../../api/v2/errors";
import type { WorkspaceResourceRecord } from "../../api/v2/types";
import { Button, IconButton } from "../../components/ui/Button";
import { useWorkspaceBlobUrl } from "../resources/blobUrl";
import { formatSize } from "../../utils/format";
import { downloadWorkspaceBlob } from "./download";
import { mediaTypeLabel } from "./tree";

export interface LightboxImageItem {
  url: string;
  name: string;
  detail: string;
  onDownload?: () => void;
  onLocateWorkspace?: () => void;
  onCopyToToday?: () => void;
}

export function BlobView({
  ref,
  day,
  record,
  onContentNotArchived,
  onCopyToToday,
}: {
  /** Fragment-free `workspace:` ref. */
  ref: string;
  /** Archive binding; null reads the active day. */
  day: string | null;
  record: WorkspaceResourceRecord;
  onContentNotArchived?: () => void;
  onCopyToToday?: () => void;
}): ReactElement {
  useI18n();
  if (record.media_type.startsWith("image/")) {
    return (
      <ImageBlob
        ref={ref}
        day={day}
        record={record}
        onContentNotArchived={onContentNotArchived}
        onCopyToToday={onCopyToToday}
      />
    );
  }
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="w-full max-w-md space-y-4 rounded-xl border border-line bg-bg-elev px-5 py-5">
        <div className="flex items-center gap-3">
          <FileIcon size={22} className="shrink-0 text-fg-faint" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium" title={record.relative_path}>
              {record.relative_path}
            </div>
            <div className="text-[11px] text-fg-faint">{record.kind}</div>
          </div>
        </div>
        <dl className="space-y-1.5 text-[12px]">
          <MetadataRow label={t("workspace.mediaType")} value={record.media_type} />
          <MetadataRow label={t("workspace.size")} value={formatSize(record.size)} />
        </dl>
        <div className="text-[11px] leading-4 text-fg-faint">
          {t("workspace.downloadHint")}
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void downloadWorkspaceBlob(ref, day, fileName(record))}
        >
          <Download size={13} />
          {t("settings.download")}
        </Button>
      </div>
    </div>
  );
}

function ImageBlob({
  ref,
  day,
  record,
  onContentNotArchived,
  onCopyToToday,
}: {
  ref: string;
  day: string | null;
  record: WorkspaceResourceRecord;
  onContentNotArchived?: () => void;
  onCopyToToday?: () => void;
}): ReactElement {
  useI18n();
  const blob = useWorkspaceBlobUrl(ref, day);
  const [viewerOpen, setViewerOpen] = useState(false);

  useEffect(() => {
    if (blob.rawError && isWorkspaceContentNotArchived(blob.rawError)) {
      onContentNotArchived?.();
    }
  }, [blob.rawError, onContentNotArchived]);

  if (blob.error !== null) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="flex max-w-md items-center gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-warning">
          <AlertTriangle size={13} className="shrink-0" />
          {t("workspace.imageFailed")}
          {blob.error}
        </div>
      </div>
    );
  }
  if (blob.url === null) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-fg-faint">
        <Loader2 size={16} className="animate-spin-slow" />
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-4 py-1.5 text-[11px] text-fg-faint">
        <span title={record.media_type}>{mediaTypeLabel(record.media_type)}</span>
        <span>·</span>
        <span>{formatSize(record.size)}</span>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="xs"
          onClick={() => void downloadWorkspaceBlob(ref, day, fileName(record))}
        >
          <Download size={12} />
          {t("settings.download")}
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        <img
          src={blob.url}
          alt={record.relative_path}
          title={t("workspace.zoomImage")}
          onClick={() => setViewerOpen(true)}
          className="max-h-full max-w-full cursor-zoom-in object-contain hover:outline-2 hover:outline-accent/60 hover:outline-solid hover:outline-offset-2"
        />
      </div>
      {viewerOpen && (
        <ImageLightbox
          url={blob.url}
          name={fileName(record)}
          detail={`${mediaTypeLabel(record.media_type) ?? record.media_type} · ${formatSize(record.size)}`}
          onDownload={() => void downloadWorkspaceBlob(ref, day, fileName(record))}
          onCopyToToday={
            onCopyToToday
              ? () => {
                  setViewerOpen(false);
                  onCopyToToday();
                }
              : undefined
          }
          onClose={() => setViewerOpen(false)}
        />
      )}
    </div>
  );
}

const LIGHTBOX_MIN_ZOOM = 0.25;
const LIGHTBOX_MAX_ZOOM = 4;
const LIGHTBOX_ZOOM_STEP = 1.25;
/** Below this pointer travel a press is a click, not a drag. */
const LIGHTBOX_CLICK_SLOP = 4;

/**
 * Fullscreen image viewer sharing Modal's overlay language (dark backdrop,
 * Esc, click-away). Supports both single-image props (`url`, `name`, `detail`,
 * `onDownload`) and multi-image gallery sets (`items`, `initialIndex`) with
 * `← / →` roaming, Workspace locate, and 1-click Copy to Today's Workspace.
 */
export function ImageLightbox({
  url,
  name,
  detail,
  onDownload,
  onLocateWorkspace,
  onCopyToToday,
  items,
  initialIndex = 0,
  onClose,
}: {
  /** Single-image Object URL (ignored when `items` is non-empty). */
  url?: string;
  name?: string;
  /** e.g. "PNG 图片 · 84.2 KB". */
  detail?: string;
  onDownload?: () => void;
  onLocateWorkspace?: () => void;
  onCopyToToday?: () => void;
  /** Optional multi-image gallery items. */
  items?: readonly LightboxImageItem[];
  initialIndex?: number;
  onClose: () => void;
}): ReactElement {
  useI18n();
  const galleryItems: readonly LightboxImageItem[] =
    items && items.length > 0
      ? items
      : [
          {
            url: url ?? "",
            name: name ?? "",
            detail: detail ?? "",
            onDownload,
            onLocateWorkspace,
            onCopyToToday,
          },
        ];

  const [activeIndex, setActiveIndex] = useState(() =>
    Math.min(galleryItems.length - 1, Math.max(0, initialIndex)),
  );
  // zoom and pan live in one state so batched wheel events compose.
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const dragStart = useRef<{
    px: number;
    py: number;
    ox: number;
    oy: number;
    onImage: boolean;
  } | null>(null);

  const safeIndex = Math.min(galleryItems.length - 1, Math.max(0, activeIndex));
  const current = galleryItems[safeIndex]!;
  const multi = galleryItems.length > 1;

  const reset = useCallback(() => {
    setView({ zoom: 1, x: 0, y: 0 });
  }, []);

  const stepIndex = useCallback(
    (delta: number) => {
      if (galleryItems.length <= 1) return;
      setActiveIndex(
        (idx) => (idx + delta + galleryItems.length) % galleryItems.length,
      );
      setView({ zoom: 1, x: 0, y: 0 });
    },
    [galleryItems.length],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const modals = document.querySelectorAll("[data-top-modal]");
      if (
        modals.length > 0 &&
        modals[modals.length - 1] !== overlayRef.current
      ) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (multi && event.key === "ArrowLeft") {
        event.preventDefault();
        stepIndex(-1);
      } else if (multi && event.key === "ArrowRight") {
        event.preventDefault();
        stepIndex(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, multi, stepIndex]);

  const applyWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const el = viewRef.current;
    if (el === null) return;
    const rect = el.getBoundingClientRect();
    const cx = event.clientX - rect.left - rect.width / 2;
    const cy = event.clientY - rect.top - rect.height / 2;
    setView((prev) => {
      const next = Math.min(
        LIGHTBOX_MAX_ZOOM,
        Math.max(
          LIGHTBOX_MIN_ZOOM,
          prev.zoom *
            (event.deltaY < 0 ? LIGHTBOX_ZOOM_STEP : 1 / LIGHTBOX_ZOOM_STEP),
        ),
      );
      if (next === prev.zoom) return prev;
      return {
        zoom: next,
        x: cx - ((cx - prev.x) / prev.zoom) * next,
        y: cy - ((cy - prev.y) / prev.zoom) * next,
      };
    });
  };

  const lightbox = (
    <div
      ref={overlayRef}
      data-top-modal="lightbox"
      className="animate-fade-in fixed inset-0 z-(--z-lightbox) flex flex-col bg-black/82 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label={t("workspace.viewImage", { name: current.name })}
    >
      <div className="flex items-center gap-2 border-b border-white/12 bg-black/45 px-4 py-2 text-[11px] text-white/65">
        {multi && (
          <span
            data-testid="lightbox-counter"
            className="shrink-0 rounded-full border border-white/15 bg-white/10 px-2 py-0.5 font-mono text-[10.5px] text-white/85 tabular-nums"
          >
            {safeIndex + 1} / {galleryItems.length}
          </span>
        )}
        <span
          className="truncate text-[12.5px] font-medium text-white/90"
          title={current.name}
        >
          {current.name}
        </span>
        {current.detail !== "" && (
          <span className="shrink-0">{current.detail}</span>
        )}
        <span className="flex-1" />

        {current.onLocateWorkspace && (
          <IconButton
            label={t("workspace.locateInWorkspace")}
            className="h-7 w-7 text-white/70 hover:bg-white/10 hover:text-white"
            onClick={current.onLocateWorkspace}
          >
            <FolderOpen size={13} />
          </IconButton>
        )}
        {current.onCopyToToday && (
          <IconButton
            label={t("workspace.copyToToday")}
            className="h-7 w-7 text-white/70 hover:bg-white/10 hover:text-white"
            onClick={current.onCopyToToday}
          >
            <CopyPlus size={13} />
          </IconButton>
        )}

        <span className="w-11 shrink-0 text-center font-mono text-[10px] tabular-nums">
          {Math.round(view.zoom * 100)}%
        </span>
        <IconButton
          label={t("workspace.resetZoom")}
          className="h-7 w-7 text-white/70 hover:bg-white/10 hover:text-white"
          onClick={reset}
        >
          <RotateCcw size={13} />
        </IconButton>
        {current.onDownload && (
          <IconButton
            label={t("settings.download")}
            className="h-7 w-7 text-white/70 hover:bg-white/10 hover:text-white"
            onClick={current.onDownload}
          >
            <Download size={13} />
          </IconButton>
        )}
        <IconButton
          label={t("common.close")}
          className="h-7 w-7 text-white/70 hover:bg-white/10 hover:text-white"
          onClick={onClose}
        >
          <X size={14} />
        </IconButton>
      </div>

      <div
        ref={viewRef}
        className={`relative min-h-0 flex-1 touch-none overflow-hidden ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        onWheel={applyWheel}
        onDoubleClick={reset}
        onPointerDown={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("[data-lightbox-nav]")
          ) {
            return;
          }
          event.currentTarget.setPointerCapture?.(event.pointerId);
          dragStart.current = {
            px: event.clientX,
            py: event.clientY,
            ox: view.x,
            oy: view.y,
            onImage: event.target !== event.currentTarget,
          };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const start = dragStart.current;
          if (start === null) return;
          setView((prev) => ({
            ...prev,
            x: start.ox + event.clientX - start.px,
            y: start.oy + event.clientY - start.py,
          }));
        }}
        onPointerUp={(event) => {
          const start = dragStart.current;
          if (start === null) return;
          dragStart.current = null;
          setDragging(false);
          event.currentTarget.releasePointerCapture?.(event.pointerId);
          const moved = Math.hypot(
            event.clientX - start.px,
            event.clientY - start.py,
          );
          if (!start.onImage && moved < LIGHTBOX_CLICK_SLOP) onClose();
        }}
        onPointerCancel={() => {
          dragStart.current = null;
          setDragging(false);
        }}
      >
        {multi && (
          <button
            type="button"
            data-lightbox-nav="prev"
            aria-label={t("workspace.prevImage")}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => stepIndex(-1)}
            className="absolute top-1/2 left-3 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white/80 backdrop-blur-sm transition-colors hover:bg-white/15 hover:text-white"
          >
            <ChevronLeft size={18} />
          </button>
        )}

        <img
          src={current.url}
          alt={current.name}
          draggable={false}
          className="absolute top-1/2 left-1/2 max-h-[85%] max-w-[90%] object-contain select-none"
          style={{
            transform: `translate(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px)) scale(${view.zoom})`,
          }}
        />

        {multi && (
          <button
            type="button"
            data-lightbox-nav="next"
            aria-label={t("workspace.nextImage")}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => stepIndex(1)}
            className="absolute top-1/2 right-3 z-10 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/45 text-white/80 backdrop-blur-sm transition-colors hover:bg-white/15 hover:text-white"
          >
            <ChevronRight size={18} />
          </button>
        )}
      </div>

      {galleryItems.length >= 3 && (
        <div
          data-testid="lightbox-filmstrip"
          className="flex items-center justify-center gap-1.5 border-t border-white/10 bg-black/45 px-4 py-1.5 overflow-x-auto"
        >
          {galleryItems.map((entry, idx) => {
            const active = idx === safeIndex;
            return (
              <button
                key={`${idx}:${entry.name}`}
                type="button"
                data-testid={`lightbox-filmstrip-item-${idx + 1}`}
                aria-label={`${idx + 1} / ${galleryItems.length} · ${entry.name}`}
                onClick={() => {
                  setActiveIndex(idx);
                  setView({ zoom: 1, x: 0, y: 0 });
                }}
                className={`relative h-8 w-8 shrink-0 overflow-hidden rounded-md border transition-opacity ${
                  active
                    ? "aurora-sheath-calm border-white/75 opacity-100 ring-1 ring-white/40"
                    : "border-white/15 opacity-55 hover:opacity-90"
                }`}
              >
                <img
                  src={entry.url}
                  alt={entry.name}
                  className="h-full w-full object-cover"
                />
                <span className="pointer-events-none absolute bottom-0 right-0 rounded-tl bg-black/70 px-0.5 font-mono text-[8.5px] leading-3 text-white/90 tabular-nums">
                  {idx + 1}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-center gap-4 border-t border-white/10 bg-black/35 px-3 py-1.5 text-[10px] text-white/50">
        {multi && <span>{t("workspace.arrowSwitchImages")}</span>}
        <span>{t("workspace.scrollZoom")}</span>
        <span>{t("workspace.dragPan")}</span>
        <span>{t("workspace.doubleClickReset")}</span>
        <span>{t("workspace.escapeClose")}</span>
      </div>
    </div>
  );

  const portalRoot =
    typeof document !== "undefined" ? document.getElementById("root") : null;
  return portalRoot !== null ? createPortal(lightbox, portalRoot) : lightbox;
}

function MetadataRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="w-20 shrink-0 text-fg-faint">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-fg-muted">{value}</dd>
    </div>
  );
}

function fileName(record: WorkspaceResourceRecord): string {
  const path = record.relative_path;
  const slash = path.lastIndexOf("/");
  return slash < 0 ? path : path.slice(slash + 1);
}
