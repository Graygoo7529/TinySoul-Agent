import { t, useI18n } from "../../i18n";
/**
 * Home content reader (center, plan §11).
 *
 * Pages one resource's {ref, text} chunks in the selected view (effective or
 * actual) and renders them through the chunked Markdown reader; the document
 * metadata installs its direct refs for the References panel. Reading never
 * changes the model-side load state, and a missing/invalid resource stays a
 * clear fact — a non-text resource shows its reference and the actually
 * supported operations (copy, quote, references), never a fake download.
 */

import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  FileWarning,
  Link2,
  Loader2,
  RotateCcw,
} from "lucide-react";

import type {
  HomeContentItem,
  HomeContentMetadata,
  HomeContentPage,
  HomeView,
} from "../../api/v2/types";
import { apiErrorCode } from "../../api/v2/errors";
import { nextContinuation } from "../../api/v2/pagination";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { useConnectionStore } from "../../store/connectionStore";
import { ChunkedMarkdown, directReferences, isReferenceItem } from "../resources/ChunkedMarkdown";
import { useOwnerPage } from "../resources/useOwnerPage";
import { useHomePage } from "./store";

interface HomeTypeBadge {
  label: string;
  tone: BadgeTone;
}

function homeTypeBadge(ref: string): HomeTypeBadge | null {
  if (ref.startsWith("home:top/skills/")) return { label: "Skill", tone: "purple" };
  if (ref.startsWith("home:top/agent/")) return { label: "Agent", tone: "accent" };
  if (ref.startsWith("home:mount/domain/")) return { label: t("home.domainGuidance"), tone: "blue" };
  if (ref.startsWith("home:mount/action/")) return { label: t("home.actionGuidance"), tone: "teal" };
  return null;
}

function homeSemanticTitle(ref: string, items: HomeContentItem[]): string {
  const text = items.filter((item) => !isReferenceItem(item)).map((item) => item.text).join("\n").replace(/\r\n/g, "\n");
  const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)?.[1];
  const title = frontmatter?.match(/^title:\s*(.+)\s*$/m)?.[1]?.trim();
  if (title) return title.replace(/^(['"])(.*)\1$/, "$2");
  const heading = text.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (heading) return heading;
  if (ref.startsWith("home:mount/action/")) return ref.slice("home:mount/action/".length) || ref;
  if (ref.startsWith("home:mount/domain/")) return ref.slice("home:mount/domain/".length) || ref;
  const parts = ref.split("/").filter(Boolean);
  const fallback = parts[parts.length - 1];
  return fallback && !fallback.includes(":") ? fallback : ref;
}

export function HomeContentView({
  epoch,
  ref,
  view,
  fragment,
}: {
  epoch: number;
  ref: string;
  view: HomeView;
  fragment: string | null;
}): ReactElement {
  useI18n();
  const rightPanel = useHomePage((s) => s.rightPanel);
  const page = useOwnerPage<HomeContentItem, HomeContentPage, HomeContentMetadata>(
    (token, signal) => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.home.content(
        { ref, view, continuation: token ?? undefined },
        { signal },
      );
    },
    nextContinuation,
    (page) =>
      page.metadata ?? { locator: { ref, view } },
    [epoch, ref, view],
  );

  // The References panel reads the current document's direct refs from here.
  const directRefs = useMemo(() => directReferences(page.items), [page.items]);
  useEffect(() => {
    if (page.metadata === null) return;
    useHomePage.getState().setCurrentDirectRefs(directRefs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.metadata, directRefs]);

  const errorCode = apiErrorCode(page.error);
  const errorMessage =
    page.error instanceof Error ? page.error.message : String(page.error ?? "");
  const semanticTitle = homeSemanticTitle(ref, page.items);
  const typeBadge = homeTypeBadge(ref);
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
      <div className="header-glint flex items-start gap-2 border-b border-line bg-bg-sidebar/45 px-5 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium" title={ref}>
            {semanticTitle}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-faint">
            <Badge tone={view === "effective" ? "accent" : "gray"}>
              {view === "actual" ? t("home.actual") : t("home.effective")}
            </Badge>
            {typeBadge !== null && <Badge tone={typeBadge.tone}>{typeBadge.label}</Badge>}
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
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            label={t("home.referencesBacklinks")}
            active={rightPanel === "references"}
            onClick={() =>
              useHomePage
                .getState()
                .setRightPanel(rightPanel === "references" ? "none" : "references")
            }
          >
            <Link2 size={15} />
          </IconButton>
        </div>
      </div>

      {page.loading ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-[12px] text-fg-faint">
          <Loader2 size={15} className="animate-spin-slow" />
          {t("common.loadingDocument")}</div>
      ) : errorCode === "resource.invalid" ? (
        // Not UTF-8 text: show the reference and the supported operations,
        // never a disguised Workspace download.
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<FileWarning size={24} />}
            title={t("home.readableText")}
            description={
              <>
                <span className="font-mono text-[11px]">{ref}</span> {t("home.binaryHint")}</>
            }
          />
        </div>
      ) : errorCode === "resource.not_found" ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            icon={<FileWarning size={24} />}
            title={t("home.notInView", { view })}
            description={
              <>
                <span className="font-mono text-[11px]">{ref}</span> {t("home.missingInView", { view })} {view === "actual" && t("home.checkEffective")}
              </>
            }
          />
        </div>
      ) : page.error !== null && page.items.length === 0 ? (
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
      ) : page.items.length === 0 ? (
        // Empty is a fact of the document, distinct from missing above.
        <div className="flex flex-1 items-center justify-center p-6">
          <EmptyState
            title={t("home.documentEmpty")}
            description={
              <>
                <span className="font-mono text-[11px]">{ref}</span> {t("home.emptyInView", { view })}
              </>
            }
          />
        </div>
      ) : (
        <div className="doc-reading-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="reading-column mx-auto w-full max-w-[78ch]">
          <ChunkedMarkdown
            items={page.items.filter((item) => !isReferenceItem(item))}
            fragment={fragment}
            origin={{ ref, homeView: view }}
          />
          </div>
        </div>
      )}

      {page.error !== null && page.items.length > 0 && (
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
