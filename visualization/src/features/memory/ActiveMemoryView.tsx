import { t, useI18n } from "../../i18n";
/**
 * Active Memory.md reader (center, plan §12).
 *
 * Pages the active day's Memory.md (or an archive day when the selector
 * binds one). Missing and empty stay distinct facts: an archive day without
 * a Memory.md is "not archived", a read failure is "unavailable", and a
 * present but empty Memory.md is "nothing recorded yet". Reading never
 * writes; changes to the active memory happen in the conversation.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  CalendarDays,
  Check,
  Copy,
  FileWarning,
  Loader2,
  RotateCcw,
} from "lucide-react";

import type {
  ContentFragment,
  HomeContentItem,
  ResourceLocator,
} from "../../api/v2/types";
import type { JsonValue } from "../../api/v2/json";
import { apiErrorCode } from "../../api/v2/errors";
import { nextContinuation } from "../../api/v2/pagination";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { useConnectionStore } from "../../store/connectionStore";
import { decodeContentChunk } from "../resources/ChunkedMarkdown";
import { ChunkedMarkdown } from "../resources/ChunkedMarkdown";
import { useOwnerPage } from "../resources/useOwnerPage";
import { useMemoryPage } from "./store";

/** Active Memory.md page metadata: the bound day and its locator. */
interface ActiveMemoryMetadata {
  day: string | null;
  locator: ResourceLocator | null;
}

/**
 * The /memory/active envelope with its items converted to content chunks at
 * the boundary (the wire type is a plain page.json envelope).
 */
interface ActiveMemoryPageView {
  items: HomeContentItem[];
  next_continuation?: string | null;
  content_fragment?: ContentFragment | null;
  metadata?: { [key: string]: unknown } | null;
}

function decodeActiveMetadata(page: ActiveMemoryPageView): ActiveMemoryMetadata {
  const metadata = page.metadata;
  if (metadata === null || metadata === undefined) {
    return { day: null, locator: null };
  }
  const day = typeof metadata.day === "string" ? metadata.day : null;
  const locator =
    typeof metadata.locator === "object" && metadata.locator !== null
      ? (metadata.locator as ResourceLocator)
      : null;
  return { day, locator };
}

export function ActiveMemoryView({ epoch }: { epoch: number }): ReactElement {
  useI18n();
  const activeDay = useMemoryPage((s) => s.activeDay);
  const fragment = useMemoryPage((s) => s.activeFragment);
  const page = useOwnerPage<
    HomeContentItem,
    ActiveMemoryPageView,
    ActiveMemoryMetadata
  >(
    async (token, signal) => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        throw new Error("Not connected to a backend.");
      }
      const envelope = await clients.memory.active(
        {
          day: activeDay ?? undefined,
          continuation: token ?? undefined,
        },
        { signal },
      );
      return {
        // Undecodable chunks are dropped, as in the owner catalogs; an
        // oversized bodies arrive as readable slices with coverage.
        items: envelope.items
          .map((item: JsonValue) => decodeContentChunk(item))
          .filter((item): item is HomeContentItem => item !== null),
        next_continuation: envelope.next_continuation ?? null,
        content_fragment: envelope.content_fragment ?? null,
        metadata: envelope.metadata ?? null,
      };
    },
    nextContinuation,
    decodeActiveMetadata,
    [epoch, activeDay],
  );

  const boundDay = page.metadata?.day ?? activeDay;
  const locatorRef =
    typeof page.metadata?.locator?.ref === "string" &&
    page.metadata.locator.ref !== ""
      ? page.metadata.locator.ref
      : null;
  const [copiedRef, setCopiedRef] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopiedRef(false);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [locatorRef, activeDay]);

  const handleCopyRef = () => {
    if (locatorRef === null) return;
    void navigator.clipboard?.writeText(locatorRef).catch(() => undefined);
    setCopiedRef(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedRef(false);
      copyTimerRef.current = null;
    }, 1400);
  };

  const errorCode = apiErrorCode(page.error);
  const errorMessage =
    page.error instanceof Error ? page.error.message : String(page.error ?? "");
  // An empty Memory.md still delivers one empty chunk (the document exists);
  // content presence is decided by text, not by the chunk count.
  const hasContent = page.items.some((item) => item.text.trim() !== "");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="header-glint flex items-start gap-2 border-b border-line bg-bg-sidebar/45 px-5 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium">
            <CalendarDays size={13} className="shrink-0 text-fg-faint" />
            {t("memory.active")}<Badge tone={activeDay === null ? "accent" : "yellow"}>
              {activeDay === null
                ? boundDay !== null
                  ? t("memory.activeDate", { day: boundDay })
                  : t("memory.activeDay")
                : t("memory.archivedDate", { day: activeDay })}
            </Badge>
            {locatorRef !== null && (
              <>
                <span
                  className="max-w-full truncate rounded border border-line/60 bg-bg-sunken px-1.5 py-px font-mono text-[11px] font-normal text-fg-muted"
                  title={locatorRef}
                >
                  {locatorRef}
                </span>
                <button
                  type="button"
                  onClick={handleCopyRef}
                  aria-label={t("workspace.copyRef", { ref: locatorRef })}
                  title={t("workspace.copyRef", { ref: locatorRef })}
                  className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-fg-faint transition-colors hover:bg-hover hover:text-fg focus-ring"
                >
                  {copiedRef ? (
                    <Check size={11} className="shrink-0 text-success" />
                  ) : (
                    <Copy size={11} className="shrink-0" />
                  )}
                </button>
              </>
            )}
          </div>
          <div className="mt-0.5 text-[11px] text-fg-faint">
            {t("memory.activeHint")}</div>
        </div>
      </div>

      {page.loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[12px] text-fg-faint">
          <Loader2 size={15} className="animate-spin-slow" />
          {t("memory.loadingActive")}</div>
      ) : errorCode === "resource.not_found" ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<FileWarning size={24} />}
            title={t("memory.archivedMemoryDay")}
            description={
              activeDay !== null
                ? t("memory.noArchive", { day: activeDay })
                : t("memory.noActiveBinding")
            }
          />
        </div>
      ) : page.error !== null && !hasContent ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<AlertTriangle size={24} />}
            title={
              errorCode === "resource.unavailable"
                ? t("memory.unavailable")
                : t("memory.readFailed")
            }
            description={errorMessage}
            action={
              <Button variant="outline" size="sm" onClick={page.reload}>
                <RotateCcw size={13} />
                {t("common.retry")}</Button>
            }
          />
        </div>
      ) : !hasContent ? (
        // Empty is a fact of the document, distinct from missing above.
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            title={t("memory.nothingRecordedYet")}
            description={t("memory.activeMemoryMdExistsButContentDay")}
          />
        </div>
      ) : (
        <div className="doc-reading-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="reading-column mx-auto w-full max-w-[78ch]">
          <ChunkedMarkdown
            items={page.items}
            fragment={fragment}
            origin={{ ref: "memory:current", day: boundDay ?? undefined }}
          />
          </div>
        </div>
      )}

      {page.error !== null && hasContent && (
        <div className="flex items-center gap-2 border-t border-line bg-danger-soft px-4 py-2 text-[12px] text-danger">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">{errorMessage}</span>
          <Button variant="ghost" size="xs" onClick={page.reload}>
            <RotateCcw size={12} />
            {t("common.retry")}</Button>
        </div>
      )}

      {!page.loading && page.next !== null && (
        <div className="border-t border-line px-4 py-2">
          <Button
            variant="outline"
            size="xs"
            loading={page.loadingMore}
            onClick={page.loadMore}
          >
            {t("common.showMore")}</Button>
        </div>
      )}
    </div>
  );
}
