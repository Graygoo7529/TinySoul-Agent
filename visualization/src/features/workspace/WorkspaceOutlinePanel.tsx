import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  Check,
  Copy,
  FileCode2,
  ListTree,
  Loader2,
  Search,
} from "lucide-react";

import { IconButton } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { useI18n } from "../../i18n";
import {
  extractWorkspaceOutline,
  type WorkspaceOutlineItem,
} from "./outlineModel";
import { useWorkspacePage } from "./store";

/**
 * Live structural outline panel of the Workspace sidebar (`[大纲 | 文件 | 回收站]`).
 *
 * Consumes the in-memory `activeDocument` projection from `TextFileView` (zero
 * duplicate HTTP requests), renders normalized CommonMark `H1–H6` hierarchies
 * or lightweight code/config symbol trees, tracks Scroll-Spy active sections,
 * jumps across all four Workspace view modes, and offers 1-click section
 * reference copying (`workspace:<path>#<slug>` or `#L<line>`).
 */
export function WorkspaceOutlinePanel({
  searchOpen,
  searchTooltip,
  onToggleSearch,
}: {
  searchOpen: boolean;
  searchTooltip: string;
  onToggleSearch: () => void;
}): ReactElement {
  const { t } = useI18n();
  const selectedRef = useWorkspacePage((s) => s.ref);
  const activeDoc = useWorkspacePage((s) => s.activeDocument);
  const activeOutlineId = useWorkspacePage(
    (s) => s.scrollState.activeOutlineId,
  );
  const controllers = useWorkspacePage((s) => s.activeControllers);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const outline = useMemo(() => {
    if (activeDoc === null) return null;
    return extractWorkspaceOutline({
      text: activeDoc.text,
      isMarkdown: activeDoc.isMarkdown,
      suffix: activeDoc.suffix,
      mediaType: activeDoc.mediaType,
    });
  }, [activeDoc]);

  // Keep the active Scroll-Spy entry gently visible inside the sidebar list.
  useEffect(() => {
    if (activeOutlineId === null || listRef.current === null) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(
      `[data-outline-id="${activeOutlineId}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [activeOutlineId]);

  const fileName = useMemo(() => {
    if (activeDoc === null) return null;
    const parts = activeDoc.relativePath.split("/").filter(Boolean);
    return parts[parts.length - 1] ?? activeDoc.relativePath;
  }, [activeDoc]);

  const handleCopyItemRef = (item: WorkspaceOutlineItem) => {
    if (activeDoc === null) return;
    const fullRef =
      activeDoc.day !== null
        ? `workspace_archive:${activeDoc.day}/${activeDoc.relativePath}#${item.refFragment}`
        : `${activeDoc.ref}#${item.refFragment}`;
    void navigator.clipboard?.writeText(fullRef).catch(() => undefined);
    setCopiedId(item.id);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedId(null);
      copyTimerRef.current = null;
    }, 1300);
  };

  const countLabel =
    outline !== null && outline.items.length > 0
      ? outline.mode === "markdown"
        ? t("workspace.outlineSectionsCount", { count: outline.items.length })
        : t("workspace.outlineSymbolsCount", { count: outline.items.length })
      : null;

  return (
    <div
      data-testid="workspace-outline-panel"
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Row 2: 34px micro-header aligned with Files tab's secondary toolbar */}
      <div className="flex h-8.5 shrink-0 items-center justify-between gap-1.5 border-b border-line/70 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
          <span className="shrink-0 font-medium text-fg-muted">
            {t("workspace.outlineTitle")}
          </span>
          {fileName !== null && (
            <>
              <span aria-hidden="true" className="text-fg-faint/60">
                ·
              </span>
              <span
                className="truncate text-fg-faint"
                title={activeDoc?.relativePath}
              >
                {fileName}
              </span>
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {countLabel !== null && (
            <span className="px-1 font-mono text-[10.5px] text-fg-faint tabular-nums">
              {countLabel}
            </span>
          )}
          <IconButton
            label={t("workspace.search")}
            title={searchTooltip}
            active={searchOpen}
            onClick={onToggleSearch}
          >
            <Search size={14} strokeWidth={1.65} />
          </IconButton>
        </div>
      </div>

      {/* Body */}
      {selectedRef === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <EmptyState
            icon={<ListTree size={21} />}
            title={t("workspace.outlineTitle")}
            description={t("workspace.outlineNoFile")}
          />
        </div>
      ) : activeDoc === null ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <EmptyState
            icon={<FileCode2 size={21} />}
            title={t("workspace.outlineTitle")}
            description={t("workspace.outlineUnsupported")}
          />
        </div>
      ) : activeDoc.loading ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-fg-faint">
          <Loader2 size={15} className="animate-spin-slow" />
        </div>
      ) : outline === null || outline.mode === "unsupported" ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <EmptyState
            icon={<FileCode2 size={21} />}
            title={t("workspace.outlineTitle")}
            description={t("workspace.outlineUnsupported")}
          />
        </div>
      ) : outline.items.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <EmptyState
            icon={<ListTree size={21} />}
            title={t("workspace.outlineTitle")}
            description={t("workspace.outlineEmpty")}
          />
        </div>
      ) : (
        <nav
          aria-label={t("workspace.outlineTitle")}
          className="min-h-0 flex-1 overflow-y-auto px-2 py-2 select-none"
        >
          <ul
            ref={listRef}
            className="ml-1.5 space-y-0.5 border-l border-line/70"
          >
            {outline.items.map((item) => {
              const active = activeOutlineId === item.id;
              const copied = copiedId === item.id;
              const indentPx = 10 + item.depth * 11;
              const copyTargetRef =
                activeDoc.day !== null
                  ? `workspace_archive:${activeDoc.day}/${activeDoc.relativePath}#${item.refFragment}`
                  : `${activeDoc.ref}#${item.refFragment}`;

              return (
                <li key={item.id}>
                  <div
                    data-outline-id={item.id}
                    style={{ paddingLeft: `${indentPx}px` }}
                    className={`group -ml-px flex items-center gap-1 rounded-r-md border-l-2 pr-1 transition-colors ${
                      active
                        ? "border-accent bg-active/65 text-fg"
                        : "border-transparent text-fg-muted hover:border-line-strong hover:bg-hover/65 hover:text-fg"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => controllers?.navigateToOutlineItem(item)}
                      title={
                        outline.mode === "symbols"
                          ? `${item.title} (L${item.line})`
                          : item.title
                      }
                      className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left"
                    >
                      {item.badge !== undefined && (
                        <span className="shrink-0 rounded bg-bg-sunken/80 px-1 py-px font-mono text-[9.5px] text-accent/85 dark:bg-white/[0.045]">
                          {item.badge}
                        </span>
                      )}
                      <span
                        className={`truncate ${
                          item.depth === 0
                            ? "text-[12.5px] font-medium"
                            : "text-[12px]"
                        } ${active ? "text-accent" : ""}`}
                      >
                        {item.title}
                      </span>
                    </button>

                    {outline.mode === "symbols" && !copied && (
                      <span className="shrink-0 font-mono text-[10px] text-fg-faint/75 tabular-nums group-hover:hidden">
                        L{item.line}
                      </span>
                    )}

                    <button
                      type="button"
                      aria-label={t("workspace.outlineCopySectionRef", {
                        ref: copyTargetRef,
                      })}
                      title={t("workspace.outlineCopySectionRef", {
                        ref: copyTargetRef,
                      })}
                      onClick={(event) => {
                        event.stopPropagation();
                        handleCopyItemRef(item);
                      }}
                      className={`shrink-0 items-center justify-center rounded p-1 ${
                        copied
                          ? "inline-flex text-success"
                          : "hidden text-fg-faint hover:bg-hover hover:text-fg focus-visible:inline-flex group-hover:inline-flex"
                      }`}
                    >
                      {copied ? (
                        <Check size={11.5} strokeWidth={2} />
                      ) : (
                        <Copy size={11.5} strokeWidth={1.7} />
                      )}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </nav>
      )}

      {activeDoc !== null && activeDoc.hasMore && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line/75 px-3 py-1.5 text-[11px] text-fg-faint">
          <span className="truncate">{t("workspace.outlinePartialHint")}</span>
          <button
            type="button"
            disabled={activeDoc.loadingMore}
            onClick={() => controllers?.loadMore()}
            className="shrink-0 font-medium text-accent transition-colors hover:text-accent-strong disabled:opacity-45"
          >
            {activeDoc.loadingMore ? "…" : t("workspace.outlineLoadMore")}
          </button>
        </div>
      )}
    </div>
  );
}
