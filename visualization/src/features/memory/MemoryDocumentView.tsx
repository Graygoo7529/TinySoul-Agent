import { t, useI18n } from "../../i18n";
/**
 * Persistent Memory document reader (center, plan §12).
 *
 * Pages one persistent document (daily/entity/concept/fact/note). A redirect
 * keeps the original document on screen and offers an explicit "open the
 * target" entry — the target's body never silently replaces the original.
 * Missing and empty stay distinct facts. The document's metadata installs
 * direct refs and the redirect chain for the References panel; the page
 * itself never saves persistent Memory.
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  FileText,
  FileWarning,
  Link2,
  Loader2,
  RotateCcw,
} from "lucide-react";

import type {
  MemoryContentItem,
  MemoryDocumentMetadata,
  MemoryDocumentPage,
} from "../../api/v2/types";
import { apiErrorCode } from "../../api/v2/errors";
import { nextContinuation } from "../../api/v2/pagination";
import { Badge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { useConnectionStore } from "../../store/connectionStore";
import { ChunkedMarkdown, directReferences, isReferenceItem } from "../resources/ChunkedMarkdown";
import { useOwnerPage } from "../resources/useOwnerPage";
import { memoryStatusMeta } from "./catalogModel";
import { dailyDayFromRef } from "./constellationModel";
import { memoryKindMeta } from "./kindMeta";
import { useMemoryPage } from "./store";

export function MemoryDocumentView({
  epoch,
  ref,
  fragment,
  currentActiveDay = null,
}: {
  epoch: number;
  ref: string;
  fragment: string | null;
  currentActiveDay?: string | null;
}): ReactElement {
  useI18n();
  const rightPanel = useMemoryPage((s) => s.rightPanel);
  const page = useOwnerPage<
    MemoryContentItem,
    MemoryDocumentPage,
    MemoryDocumentMetadata
  >(
    (token, signal) => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.memory.document(
        { ref, continuation: token ?? undefined },
        { signal },
      );
    },
    nextContinuation,
    (page) =>
      page.metadata ?? {
        kind: "",
        status: "",
        display: ref,
        resolution_chain: [ref],
        locator: { ref },
      },
    [epoch, ref],
  );

  // The References panel and redirect banner read the document facts from
  // the page store.
  const metadata = page.metadata;
  const directRefs = useMemo(() => directReferences(page.items), [page.items]);
  useEffect(() => {
    if (metadata === null) return;
    useMemoryPage.getState().setCurrentDocument(directRefs, {
      kind: metadata.kind,
      status: metadata.status,
      display: metadata.display,
      resolutionChain: metadata.resolution_chain ?? [],
    });
  }, [metadata, directRefs]);

  const redirectTarget =
    metadata !== null && metadata.resolution_chain.length > 1
      ? metadata.resolution_chain[metadata.resolution_chain.length - 1]!
      : null;
  const errorCode = apiErrorCode(page.error);
  const errorMessage =
    page.error instanceof Error ? page.error.message : String(page.error ?? "");
  // An empty document still delivers one empty chunk (it exists); content
  // presence is decided by text, not by the chunk count.
  const hasContent = page.items.some((item) => item.text.trim() !== "");
  const kind = metadata === null ? null : memoryKindMeta(metadata.kind);
  const status = metadata === null ? null : memoryStatusMeta(metadata.status);
  const KindIcon = kind?.icon;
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
  }, [ref]);

  const handleCopyRef = () => {
    void navigator.clipboard?.writeText(ref).catch(() => undefined);
    setCopiedRef(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedRef(false);
      copyTimerRef.current = null;
    }, 1400);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="header-glint flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-line bg-bg-sidebar/45 px-4 py-0.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-[11px] text-fg-faint">
          <div className="truncate text-[13px] font-medium text-fg" title={ref}>
            {metadata?.display ?? ref}
          </div>
          {kind !== null && KindIcon !== undefined && metadata?.kind !== "" && (
            <Badge tone={kind.tone}><KindIcon size={11} />{kind.label}</Badge>
          )}
          {status !== null &&
            metadata?.status !== "" &&
            metadata?.status !== "active" && (
              <Badge tone={status.tone}>{status.label}</Badge>
            )}
          <span
            className="max-w-full truncate rounded border border-line/60 bg-bg-sunken px-1.5 py-px font-mono text-fg-muted"
            title={ref}
          >
            {ref}
          </span>
          <button
            type="button"
            onClick={handleCopyRef}
            aria-label={t("workspace.copyRef", { ref })}
            title={t("workspace.copyRef", { ref })}
            className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-fg-faint transition-colors hover:bg-hover hover:text-fg focus-ring"
          >
            {copiedRef ? (
              <Check size={11} className="shrink-0 text-success" />
            ) : (
              <Copy size={11} className="shrink-0" />
            )}
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {(() => {
            const dailyDay = dailyDayFromRef(ref);
            if (dailyDay === null) return null;
            return (
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  useMemoryPage
                    .getState()
                    .openActiveMemory(
                      dailyDay === currentActiveDay ? null : dailyDay,
                    )
                }
              >
                <FileText size={12} className="text-fg-faint" />
                {t("memory.viewRawActiveMemory")}
              </Button>
            );
          })()}
          <IconButton
            label={t("home.referencesBacklinks")}
            className="h-7 w-7"
            active={rightPanel === "references"}
            onClick={() =>
              useMemoryPage
                .getState()
                .setRightPanel(rightPanel === "references" ? "none" : "references")
            }
          >
            <Link2 size={14} />
          </IconButton>
        </div>
      </div>

      {redirectTarget !== null && (
        <div className="flex items-center gap-2 border-b border-line bg-warning-soft px-4 py-2 text-[12px] text-warning">
          <ArrowRight size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">
            {t("memory.redirectPrefix")}{" "}
            <span className="font-mono text-[11px]">{redirectTarget}</span>{t("memory.redirectHint")}</span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => useMemoryPage.getState().select(redirectTarget)}
          >
            {t("memory.openTarget")}</Button>
        </div>
      )}

      {page.loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[12px] text-fg-faint">
          <Loader2 size={15} className="animate-spin-slow" />
          {t("common.loadingDocument")}</div>
      ) : errorCode === "resource.not_found" ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<FileWarning size={24} />}
            title={t("memory.documentMissing")}
            description={
              <>
                <span className="font-mono text-[11px]">{ref}</span> {t("memory.missingHint")}</>
            }
          />
        </div>
      ) : page.error !== null && !hasContent ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<AlertTriangle size={24} />}
            title={t("home.documentRead")}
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
            title={t("home.documentEmpty")}
            description={
              <>
                <span className="font-mono text-[11px]">{ref}</span> {t("memory.emptyHint")}</>
            }
          />
        </div>
      ) : (
        <div className="doc-reading-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="reading-column mx-auto w-full max-w-[78ch]">
            <ChunkedMarkdown items={page.items.filter((item) => !isReferenceItem(item))} fragment={fragment} origin={{ ref }} />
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
