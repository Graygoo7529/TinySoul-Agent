import { t, useI18n, message } from "../../i18n";
/**
 * Text resource read and edit (plan §10/P06).
 *
 * Renders the single unified document header alongside FilePanel's breadcrumb
 * identity and resource actions, supports per-line Muted Mist syntax highlighting
 * in `LineView` (with `#L` fragment scrolling/highlighting), structured preview
 * toggles for `.json` (`JsonTree`), `.mmd`/`.mermaid` (`MermaidBlock`) and `.svg`,
 * wide editorial Markdown margins, and configurable `workspace_save` /
 * `workspace_toggle_edit` shortcuts.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Eye,
  Loader2,
  Pencil,
  RotateCcw,
  Save,
  X,
} from "lucide-react";

import type { WorkspaceResourceRecord } from "../../api/v2/types";
import { isWorkspaceContentNotArchived } from "../../api/v2/errors";
import { Markdown } from "../../components/markdown/Markdown";
import { MermaidBlock } from "../../components/markdown/blocks/MermaidBlock";
import { MarkdownEditor } from "../../components/markdown/editor/MarkdownEditor";
import {
  highlightLinesToHtml,
  languageForFilename,
} from "../../components/markdown/highlightCode";
import { Button } from "../../components/ui/Button";
import { JsonTree } from "../../components/ui/JsonTree";
import { Tabs } from "../../components/ui/Tabs";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import {
  currentShortcuts,
  formatShortcutInline,
  isRecordingShortcutTarget,
  matchesShortcut,
  useShortcuts,
} from "../../store/shortcutsStore";
import { useUiPrefs } from "../../store/uiPrefsStore";
import { parseLineFragment } from "../resources/reference";
import { WorkspaceResourceHeader } from "./FilePanel";
import {
  extractWorkspaceOutline,
  reattachFrontmatter,
  splitFrontmatter,
  type WorkspaceOutlineItem,
} from "./outlineModel";
import { ProjectLensCard } from "./ProjectLensCard";
import { useWorkspacePage, workspaceDraftKey } from "./store";
import type { WorkspaceMutations } from "./mutations";
import { isProjectMarkdownPath } from "./tree";
import { useWorkspaceText } from "./useWorkspaceText";

type EditorView = "edit" | "preview" | "source";
type StructuredKind = "json" | "mermaid" | "svg" | null;

function detectStructuredKind(record: WorkspaceResourceRecord): StructuredKind {
  const suffix = record.suffix.toLowerCase();
  const media = record.media_type.toLowerCase();
  if (suffix === ".json" || media === "application/json") return "json";
  if (suffix === ".mmd" || suffix === ".mermaid") return "mermaid";
  if (suffix === ".svg" || media === "image/svg+xml") return "svg";
  return null;
}

export function TextFileView({
  ref,
  day,
  isActive,
  isReadOnly = false,
  fragment,
  record,
  records = [],
  reloadToken,
  mutations,
  headerIdentity,
  fileActions,
  externalBanner,
  onSaved,
  onConsumeFragment,
  onSelectWorkspaceRef,
  onContentNotArchived,
}: {
  ref: string;
  day: string | null;
  isActive: boolean;
  isReadOnly?: boolean;
  fragment: string | null;
  record: WorkspaceResourceRecord;
  records?: readonly WorkspaceResourceRecord[];
  reloadToken: number;
  mutations: WorkspaceMutations;
  headerIdentity: ReactNode;
  fileActions: ReactNode;
  externalBanner?: ReactNode;
  onSaved: (record: WorkspaceResourceRecord) => void;
  onConsumeFragment: () => void;
  onSelectWorkspaceRef?: (targetRef: string) => void;
  onContentNotArchived?: () => void;
}): ReactElement {
  useI18n();
  const { theme, reducedMotion } = useUiPrefs();
  const shortcuts = useShortcuts();
  const [retry, setRetry] = useState(0);
  const text = useWorkspaceText(ref, day, reloadToken + retry);
  const draftKey = workspaceDraftKey(day, ref);
  const draft = useWorkspacePage((s) => s.drafts[draftKey]);
  const setDraft = useWorkspacePage((s) => s.setDraft);
  const editing = draft !== undefined;
  const bodyRootRef = useRef<HTMLDivElement | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const [outlineHighlightLine, setOutlineHighlightLine] = useState<number | null>(
    null,
  );
  const [debouncedDraft, setDebouncedDraft] = useState<string | undefined>(draft);

  useEffect(() => {
    if (!editing) {
      setDebouncedDraft(undefined);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedDraft(draft);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [editing, draft]);

  const suffixLower = record.suffix.toLowerCase();
  const isMarkdown =
    record.media_type === "text/markdown" ||
    suffixLower === ".md" ||
    suffixLower === ".markdown";
  const structuredKind = useMemo(() => detectStructuredKind(record), [record]);
  const highlightLang = useMemo(
    () => languageForFilename(record.relative_path, record.media_type),
    [record.relative_path, record.media_type],
  );

  const [structuredRendered, setStructuredRendered] = useState(
    () => structuredKind === "mermaid" || structuredKind === "svg",
  );
  const isProjectDoc = isProjectMarkdownPath(record.relative_path) || record.project != null;
  const [editorView, setEditorView] = useState<EditorView>(() =>
    isProjectDoc ? "source" : "edit",
  );

  useEffect(() => {
    setStructuredRendered(structuredKind === "mermaid" || structuredKind === "svg");
    setEditorView(isProjectDoc ? "source" : "edit");
    setOutlineHighlightLine(null);
  }, [ref, structuredKind, isProjectDoc]);

  useEffect(() => {
    if (text.rawError && isWorkspaceContentNotArchived(text.rawError)) {
      onContentNotArchived?.();
    }
  }, [text.rawError, onContentNotArchived]);

  useEffect(() => {
    if (fragment !== null) setOutlineHighlightLine(null);
  }, [fragment]);

  const effectiveText = editing ? (debouncedDraft ?? draft ?? "") : text.text;
  const outlineItems = useMemo(
    () =>
      extractWorkspaceOutline({
        text: effectiveText,
        isMarkdown,
        suffix: record.suffix,
        mediaType: record.media_type,
      }).items,
    [effectiveText, isMarkdown, record.suffix, record.media_type],
  );
  const outlineItemsRef = useRef<WorkspaceOutlineItem[]>(outlineItems);
  outlineItemsRef.current = outlineItems;

  const flashOutlineTarget = useCallback((el: HTMLElement) => {
    el.setAttribute("data-outline-flash", "true");
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      el.removeAttribute("data-outline-flash");
      flashTimerRef.current = null;
    }, 1100);
  }, []);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
      useWorkspacePage.getState().setActiveDocument(null);
      useWorkspacePage.getState().setActiveControllers(null);
    },
    [],
  );

  useEffect(() => {
    useWorkspacePage.getState().setActiveDocument({
      ref,
      day,
      relativePath: record.relative_path,
      mediaType: record.media_type,
      suffix: record.suffix,
      isMarkdown,
      text: effectiveText,
      loading: text.loading,
      complete: editing || text.complete,
      hasMore: !editing && text.next !== null,
      loadingMore: text.loadingMore,
    });
  }, [
    ref,
    day,
    record.relative_path,
    record.media_type,
    record.suffix,
    isMarkdown,
    effectiveText,
    text.loading,
    editing,
    text.complete,
    text.next,
    text.loadingMore,
  ]);

  const targetRootKey = useMemo(
    () =>
      fragment !== null && fragment.startsWith("root/")
        ? fragment.slice("root/".length)
        : null,
    [fragment],
  );
  const targetLines = useMemo(() => parseLineFragment(fragment), [fragment]);
  const targetHeadingSlug = useMemo(
    () =>
      fragment !== null &&
      fragment !== "" &&
      targetRootKey === null &&
      targetLines === null &&
      isMarkdown
        ? fragment
        : null,
    [fragment, targetRootKey, targetLines, isMarkdown],
  );
  const lines = useMemo(() => text.text.split("\n"), [text.text]);
  const highlightedLines = useMemo(
    () => highlightLinesToHtml(text.text, highlightLang),
    [text.text, highlightLang],
  );

  const parsedJson = useMemo(() => {
    const raw = editing ? draft : text.text;
    if (structuredKind !== "json" || raw === undefined || raw.trim() === "") {
      return { ok: false as const, value: null };
    }
    try {
      return { ok: true as const, value: JSON.parse(raw) as unknown };
    } catch {
      return { ok: false as const, value: null };
    }
  }, [structuredKind, editing, draft, text.text]);

  const hasLoadedHeadingTarget = useMemo(
    () =>
      targetHeadingSlug !== null &&
      outlineItems.some((item) => item.slug === targetHeadingSlug),
    [targetHeadingSlug, outlineItems],
  );

  // Pull pages until a `#L…` or `#heading-slug` target is covered.
  useEffect(() => {
    if (text.next === null || text.complete) return;
    if (text.loading || text.loadingMore || text.error !== null) return;
    if (targetLines !== null) {
      if (lines.length >= targetLines.endLine) return;
      text.loadMore();
      return;
    }
    if (targetHeadingSlug !== null && !editing && !hasLoadedHeadingTarget) {
      text.loadMore();
    }
  }, [
    targetLines,
    targetHeadingSlug,
    editing,
    hasLoadedHeadingTarget,
    text.next,
    text.complete,
    text.loading,
    text.loadingMore,
    text.error,
    lines.length,
    text.loadMore,
  ]);

  const scrolledRef = useRef<string | null>(null);
  useEffect(() => {
    if (targetRootKey !== null && !editing) {
      const key = `${day ?? ""}|${ref}#root/${targetRootKey}`;
      if (scrolledRef.current === key) return;
      const rootEl =
        document.getElementById(`ws-project-root-${targetRootKey}`) ??
        bodyRootRef.current?.querySelector<HTMLElement>(
          '[data-testid="ws-project-lens-card"]',
        ) ??
        null;
      if (rootEl !== null) {
        rootEl.scrollIntoView({ block: "center" });
        scrolledRef.current = key;
      }
      return;
    }
    if (targetLines !== null) {
      const key = `${day ?? ""}|${ref}#${fragment ?? ""}`;
      if (scrolledRef.current === key) return;
      if (lines.length < targetLines.startLine) return;
      const element = document.getElementById(`ws-line-${targetLines.startLine}`);
      if (element !== null) {
        element.scrollIntoView({ block: "center" });
        scrolledRef.current = key;
      }
      return;
    }
    if (targetHeadingSlug !== null && !editing) {
      const key = `${day ?? ""}|${ref}#${targetHeadingSlug}`;
      if (scrolledRef.current === key) return;
      const root = bodyRootRef.current;
      if (root === null) return;
      const candidates = root.querySelectorAll<HTMLElement>("[data-heading-slug]");
      for (const el of candidates) {
        if (el.dataset.headingSlug === targetHeadingSlug) {
          el.scrollIntoView({ block: "start" });
          flashOutlineTarget(el);
          scrolledRef.current = key;
          break;
        }
      }
    }
  }, [
    targetRootKey,
    targetLines,
    targetHeadingSlug,
    editing,
    lines.length,
    day,
    ref,
    fragment,
    flashOutlineTarget,
  ]);

  const canEdit = isActive && !isReadOnly && text.editable;

  const startEdit = useCallback(
    async (preferView?: EditorView): Promise<void> => {
      if (!canEdit) return;
      const openWithSource = (content: string) => {
        const nextView =
          preferView ??
          (isProjectDoc || splitFrontmatter(content).frontmatter !== null
            ? "source"
            : "edit");
        setEditorView(nextView);
        setDraft(draftKey, content);
      };
      if (text.complete) {
        openWithSource(text.text);
        return;
      }
      const clients = useConnectionStore.getState().clients;
      if (clients === null) return;
      try {
        const page = await clients.workspace.resource({
          ref,
          day: day ?? undefined,
          full: true,
        });
        openWithSource(page.text);
      } catch (error) {
        useAppStore
          .getState()
          .pushToast(
            "error",
            message("workspace.editReadFailed", {
              detail: error instanceof Error ? error.message : String(error),
            }),
          );
      }
    },
    [canEdit, isProjectDoc, text.complete, text.text, setDraft, draftKey, ref, day],
  );

  const save = useCallback(async (): Promise<void> => {
    if (draft === undefined) return;
    const committed = await mutations.saveText(ref, draft);
    if (committed !== null) {
      setDraft(draftKey, null);
      onSaved(committed);
    }
  }, [draft, mutations, ref, setDraft, draftKey, onSaved]);

  const canPreviewWhileEditing =
    isMarkdown || highlightLang !== null || structuredKind !== null;

  // Configurable Workspace shortcuts (`workspace_save`, `workspace_toggle_edit`).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isRecordingShortcutTarget(event.target)) return;
      const active = currentShortcuts();
      if (editing && matchesShortcut(event, active.workspace_save)) {
        event.preventDefault();
        void save();
        return;
      }
      if (isActive && matchesShortcut(event, active.workspace_toggle_edit)) {
        event.preventDefault();
        if (!editing) {
          if (canEdit) void startEdit();
        } else if (draft === text.text) {
          setDraft(draftKey, null);
        } else if (canPreviewWhileEditing) {
          const defaultEditTab: EditorView =
            isProjectDoc || splitFrontmatter(draft ?? "").frontmatter !== null
              ? "source"
              : "edit";
          setEditorView((current) =>
            current === "preview" ? defaultEditTab : "preview",
          );
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editing,
    isActive,
    canEdit,
    isProjectDoc,
    text.text,
    draft,
    draftKey,
    canPreviewWhileEditing,
    save,
    startEdit,
    setDraft,
  ]);

  const canRenderStructured =
    !isMarkdown &&
    structuredKind !== null &&
    text.complete &&
    targetLines === null &&
    (structuredKind !== "json" || parsedJson.ok);

  const showStructuredView =
    !editing && canRenderStructured && structuredRendered;
  const showLines =
    !editing &&
    !showStructuredView &&
    (!isMarkdown || targetLines !== null);

  const markdownOrigin = useMemo(
    () => ({ ref, day: day ?? undefined }),
    [ref, day],
  );

  const computeScrollSnapshot = useCallback(() => {
    const root = bodyRootRef.current;
    const scrollEl =
      root?.querySelector<HTMLElement>("[data-ws-scroll-root], .md-editor") ??
      null;
    const items = outlineItemsRef.current;
    if (scrollEl === null) {
      useWorkspacePage.getState().setScrollState({
        scrollable: false,
        progress: 0,
        activeOutlineId: items[0]?.id ?? null,
      });
      return;
    }
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const scrollable = maxScroll > 6;
    const progress = scrollable
      ? Math.min(100, Math.max(0, Math.round((scrollEl.scrollTop / maxScroll) * 100)))
      : 0;

    let activeOutlineId: string | null = items[0]?.id ?? null;
    if (items.length > 0 && scrollable && scrollEl.scrollTop > 8) {
      if (progress >= 99) {
        activeOutlineId = items[items.length - 1]!.id;
      } else {
        const mode = scrollEl.dataset.wsScrollRoot;
        const topThreshold = scrollEl.getBoundingClientRect().top + 92;
        if (mode === "markdown") {
          const headings =
            scrollEl.querySelectorAll<HTMLElement>("[data-heading-line]");
          let matchedLine: number | null = null;
          for (const h of headings) {
            if (h.getBoundingClientRect().top <= topThreshold) {
              const parsed = Number.parseInt(h.dataset.headingLine ?? "", 10);
              if (!Number.isNaN(parsed)) matchedLine = parsed;
            } else {
              break;
            }
          }
          if (matchedLine !== null) {
            const hit = items.find((it) => it.line === matchedLine);
            if (hit !== undefined) activeOutlineId = hit.id;
          }
        } else if (scrollEl.classList.contains("md-editor")) {
          const headings = scrollEl.querySelectorAll<HTMLElement>(
            "h1, h2, h3, h4, h5, h6",
          );
          let matchedIdx = 0;
          headings.forEach((h, idx) => {
            if (h.getBoundingClientRect().top <= topThreshold) {
              matchedIdx = idx;
            }
          });
          activeOutlineId =
            items[Math.min(matchedIdx, items.length - 1)]?.id ??
            items[0]!.id;
        } else if (mode === "lines") {
          for (const item of items) {
            const lineEl = scrollEl.querySelector<HTMLElement>(
              `#ws-line-${item.line}`,
            );
            if (
              lineEl !== null &&
              lineEl.getBoundingClientRect().top <= topThreshold
            ) {
              activeOutlineId = item.id;
            }
          }
        } else if (mode === "textarea") {
          const approxLine = Math.max(1, Math.floor(scrollEl.scrollTop / 21.5) + 3);
          for (const item of items) {
            if (item.line <= approxLine) activeOutlineId = item.id;
            else break;
          }
        }
      }
    }

    useWorkspacePage.getState().setScrollState({
      scrollable,
      progress,
      activeOutlineId,
    });
  }, []);

  // Capture-phase passive scroll tracking + resize sync for reading progress & Scroll-Spy.
  useEffect(() => {
    const root = bodyRootRef.current;
    if (root === null) return;
    let frame: number | null = null;
    const scheduleMeasure = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        computeScrollSnapshot();
      });
    };
    const onScrollCapture = (event: Event) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.hasAttribute("data-ws-scroll-root") ||
          target.classList.contains("md-editor"))
      ) {
        scheduleMeasure();
      }
    };
    root.addEventListener("scroll", onScrollCapture, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", scheduleMeasure);
    scheduleMeasure();
    return () => {
      root.removeEventListener("scroll", onScrollCapture, true);
      window.removeEventListener("resize", scheduleMeasure);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [
    computeScrollSnapshot,
    text.loading,
    editing,
    editorView,
    showStructuredView,
    showLines,
    outlineItems,
  ]);

  const scrollToTop = useCallback(() => {
    const scrollEl =
      bodyRootRef.current?.querySelector<HTMLElement>(
        "[data-ws-scroll-root], .md-editor",
      ) ?? null;
    if (scrollEl === null) return;
    const behavior: ScrollBehavior = reducedMotion ? "instant" : "smooth";
    if (typeof scrollEl.scrollTo === "function") {
      scrollEl.scrollTo({ top: 0, behavior });
    } else {
      scrollEl.scrollTop = 0;
    }
  }, [reducedMotion]);

  const navigateToOutlineItem = useCallback(
    (item: WorkspaceOutlineItem) => {
      const root = bodyRootRef.current;
      if (root === null) return;
      const scrollEl = root.querySelector<HTMLElement>(
        "[data-ws-scroll-root], .md-editor",
      );
      if (scrollEl === null) return;
      const behavior: ScrollBehavior = reducedMotion ? "instant" : "smooth";
      const mode = scrollEl.dataset.wsScrollRoot;

      if (mode === "markdown") {
        let targetEl = scrollEl.querySelector<HTMLElement>(
          `[data-heading-line="${item.line}"]`,
        );
        if (targetEl === null && item.slug) {
          for (const candidate of scrollEl.querySelectorAll<HTMLElement>(
            "[data-heading-slug]",
          )) {
            if (candidate.dataset.headingSlug === item.slug) {
              targetEl = candidate;
              break;
            }
          }
        }
        if (targetEl !== null) {
          targetEl.scrollIntoView({ behavior, block: "start" });
          flashOutlineTarget(targetEl);
        }
      } else if (scrollEl.classList.contains("md-editor")) {
        const headings = scrollEl.querySelectorAll<HTMLElement>(
          "h1, h2, h3, h4, h5, h6",
        );
        const targetEl = headings[item.headingIndex ?? 0];
        if (targetEl !== undefined) {
          targetEl.scrollIntoView({ behavior, block: "start" });
          flashOutlineTarget(targetEl);
        }
      } else if (mode === "lines") {
        setOutlineHighlightLine(item.line);
        const lineEl = scrollEl.querySelector<HTMLElement>(
          `#ws-line-${item.line}`,
        );
        lineEl?.scrollIntoView({ behavior, block: "center" });
      } else if (
        mode === "textarea" &&
        scrollEl instanceof HTMLTextAreaElement
      ) {
        const val = scrollEl.value;
        let offset = 0;
        let curLine = 1;
        while (curLine < item.line && offset < val.length) {
          const nl = val.indexOf("\n", offset);
          if (nl < 0) {
            offset = val.length;
            break;
          }
          offset = nl + 1;
          curLine += 1;
        }
        scrollEl.focus();
        try {
          scrollEl.setSelectionRange(offset, offset);
        } catch {
          // Ignore non-standard textarea implementations.
        }
        const totalLines = Math.max(1, val.split("\n").length);
        const targetTop = Math.max(
          0,
          ((item.line - 1) / totalLines) * scrollEl.scrollHeight -
            scrollEl.clientHeight * 0.28,
        );
        if (typeof scrollEl.scrollTo === "function") {
          scrollEl.scrollTo({ top: targetTop, behavior });
        } else {
          scrollEl.scrollTop = targetTop;
        }
      } else if (mode === "structured") {
        for (const keyEl of scrollEl.querySelectorAll<HTMLElement>(".jt-key")) {
          const cleaned = keyEl.textContent?.replace(/^"|"$/g, "") ?? "";
          if (cleaned === item.title) {
            keyEl.scrollIntoView({ behavior, block: "center" });
            flashOutlineTarget(keyEl);
            break;
          }
        }
      }

      const cur = useWorkspacePage.getState().scrollState;
      useWorkspacePage.getState().setScrollState({
        ...cur,
        activeOutlineId: item.id,
      });
    },
    [reducedMotion, flashOutlineTarget],
  );

  useEffect(() => {
    useWorkspacePage.getState().setActiveControllers({
      navigateToOutlineItem,
      scrollToTop,
      loadMore: text.loadMore,
    });
  }, [navigateToOutlineItem, scrollToTop, text.loadMore]);

  const headerLeft = (
    <>
      {headerIdentity}
      {targetLines !== null && (
        <span className="flex items-center gap-1.5 text-[11px] text-accent">
          <span>
            {t("workspace.lines")} {targetLines.startLine}
            {targetLines.endLine !== targetLines.startLine &&
              `–${targetLines.endLine}`}
          </span>
          {isMarkdown && (
            <button
              type="button"
              className="hover:underline"
              onClick={onConsumeFragment}
            >
              {t("workspace.showRendered")}
            </button>
          )}
        </span>
      )}
      {text.truncated && (
        <span className="text-[11px] text-fg-faint">
          {t("workspace.truncatedPage")}
        </span>
      )}
    </>
  );

  const editButtonTitle = shortcuts.workspace_toggle_edit
    ? `${t("common.edit")} (${formatShortcutInline(shortcuts.workspace_toggle_edit)})`
    : t("common.edit");

  const headerRight = editing ? (
    <>
      {isMarkdown ? (
        <Tabs<EditorView>
          items={[
            { value: "edit", label: t("workspace.editorEdit") },
            { value: "preview", label: t("workspace.editorPreview") },
            { value: "source", label: t("workspace.editorSource") },
          ]}
          value={editorView}
          onChange={setEditorView}
        />
      ) : canPreviewWhileEditing ? (
        <Tabs<EditorView>
          items={[
            { value: "edit", label: t("workspace.editorEdit") },
            { value: "preview", label: t("workspace.editorPreview") },
          ]}
          value={editorView === "source" ? "edit" : editorView}
          onChange={setEditorView}
        />
      ) : null}
      <Button
        variant="ghost"
        size="xs"
        onClick={() => setDraft(draftKey, null)}
      >
        <X size={12} />
        {t("common.discard")}
      </Button>
      <Button
        variant="primary"
        size="xs"
        loading={mutations.busy}
        onClick={() => void save()}
      >
        <Save size={12} />
        {t("common.save")}
      </Button>
    </>
  ) : (
    <>
      {canRenderStructured && (
        <Button
          variant="ghost"
          size="xs"
          className={structuredRendered ? "bg-hover text-fg" : ""}
          onClick={() => setStructuredRendered((value) => !value)}
        >
          <Eye size={12} />
          {structuredRendered
            ? t("workspace.editorSource")
            : t("workspace.rendered")}
        </Button>
      )}
      {canEdit && (
        <Button
          variant="outline"
          size="xs"
          title={editButtonTitle}
          className="aurora-sheath btn-aurora-action px-2.5"
          onClick={() => void startEdit()}
        >
          <Pencil size={12} />
          {t("common.edit")}
        </Button>
      )}
      <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-line" />
      {fileActions}
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceResourceHeader left={headerLeft} right={headerRight} />
      {externalBanner}

      {text.error !== null && (
        <div className="flex items-center gap-2 border-b border-line bg-danger-soft px-4 py-2 text-[12px] text-danger">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">{text.error}</span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setRetry((n) => n + 1)}
          >
            <RotateCcw size={12} />
            {t("common.retry")}
          </Button>
        </div>
      )}

      <div ref={bodyRootRef} className="flex min-h-0 flex-1 flex-col">
      {text.loading ? (
        <div className="flex flex-1 items-center justify-center text-fg-faint">
          <Loader2 size={16} className="animate-spin-slow" />
        </div>
      ) : editing ? (
        <div className="flex min-h-0 flex-1">
          {(!isMarkdown && editorView !== "preview") || editorView === "source" ? (
            <textarea
              data-ws-scroll-root="textarea"
              value={draft}
              onChange={(event) => setDraft(draftKey, event.target.value)}
              spellCheck={false}
              aria-label={t("workspace.fileEditor")}
              style={{ fontSize: "var(--code-font-size, 13px)" }}
              className="ws-reading-veil min-h-0 min-w-0 flex-1 resize-none bg-transparent px-[clamp(28px,5vw,60px)] py-6 font-mono leading-[1.65] text-(--code-fg) caret-accent outline-none"
            />
          ) : isMarkdown && editorView === "edit" ? (
            (() => {
              const split = splitFrontmatter(draft);
              return (
                <MarkdownEditor
                  value={split.body}
                  onChange={(markdown) =>
                    setDraft(
                      draftKey,
                      reattachFrontmatter(split.frontmatter, markdown),
                    )
                  }
                  onSaveShortcut={() => void save()}
                  ariaLabel={t("workspace.fileEditor")}
                />
              );
            })()
          ) : isMarkdown ? (
            <div
              data-ws-scroll-root="markdown"
              className="doc-reading-scroll min-h-0 min-w-0 flex-1 overflow-y-auto"
            >
              <div className="reading-column mx-auto w-full max-w-[78ch]">
                <Markdown origin={markdownOrigin}>{draft}</Markdown>
              </div>
            </div>
          ) : structuredKind !== null &&
            (structuredKind !== "json" || parsedJson.ok) ? (
            <StructuredResourceView
              kind={structuredKind}
              source={draft}
              parsedJson={parsedJson.value}
              theme={theme}
            />
          ) : (
            <div
              data-ws-scroll-root="lines"
              className="ws-reading-veil min-h-0 min-w-0 flex-1 overflow-auto px-7 py-5"
            >
              <LineView
                lines={draft.split("\n")}
                highlightedLines={highlightLinesToHtml(draft, highlightLang)}
                highlight={
                  outlineHighlightLine !== null
                    ? {
                        startLine: outlineHighlightLine,
                        endLine: outlineHighlightLine,
                      }
                    : { startLine: 0, endLine: 0 }
                }
              />
            </div>
          )}
        </div>
      ) : showStructuredView ? (
        <StructuredResourceView
          kind={structuredKind}
          source={text.text}
          parsedJson={parsedJson.value}
          theme={theme}
        />
      ) : showLines ? (
        <div
          data-ws-scroll-root="lines"
          className="ws-reading-veil min-h-0 flex-1 overflow-auto px-7 py-5"
        >
          <LineView
            lines={lines}
            highlightedLines={highlightedLines}
            highlight={
              targetLines ??
              (outlineHighlightLine !== null
                ? {
                    startLine: outlineHighlightLine,
                    endLine: outlineHighlightLine,
                  }
                : { startLine: 0, endLine: 0 })
            }
          />
          {text.complete && text.text === "" && (
            <div className="px-3 py-2 text-[12px] text-fg-faint">
              {t("workspace.emptyFile")}
            </div>
          )}
        </div>
      ) : (
        <div
          data-ws-scroll-root="markdown"
          className="doc-reading-scroll min-h-0 flex-1 overflow-y-auto"
        >
          <div className="reading-column mx-auto w-full max-w-[78ch]">
            {record.project != null && (
              <ProjectLensCard
                projectRef={ref}
                project={record.project}
                isActive={isActive}
                highlightedRootKey={targetRootKey}
                records={records}
                onSelectWorkspaceRef={onSelectWorkspaceRef}
                onEditSource={canEdit ? () => void startEdit("source") : undefined}
              />
            )}
            <Markdown origin={markdownOrigin}>{text.text}</Markdown>
          </div>
        </div>
      )}
      </div>

      {!editing && !text.loading && text.next !== null && (
        <div className="border-t border-line px-4 py-2">
          <Button
            variant="outline"
            size="xs"
            loading={text.loadingMore}
            onClick={text.loadMore}
          >
            {t("common.showMore")}
          </Button>
        </div>
      )}
    </div>
  );
}

function StructuredResourceView({
  kind,
  source,
  parsedJson,
  theme,
}: {
  kind: StructuredKind;
  source: string;
  parsedJson: unknown;
  theme: "light" | "dark";
}): ReactElement | null {
  if (kind === "json") {
    return (
      <div
        data-ws-scroll-root="structured"
        className="ws-reading-veil min-h-0 flex-1 overflow-auto px-6 py-5"
      >
        <div className="mx-auto max-w-5xl">
          <JsonTree value={parsedJson} defaultDepth={2} />
        </div>
      </div>
    );
  }
  if (kind === "mermaid") {
    return (
      <div
        data-ws-scroll-root="structured"
        className="doc-reading-scroll min-h-0 flex-1 overflow-auto"
      >
        <div className="mx-auto max-w-4xl">
          <MermaidBlock source={source} theme={theme} />
        </div>
      </div>
    );
  }
  if (kind === "svg") {
    const svgDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(source)}`;
    return (
      <div
        data-ws-scroll-root="structured"
        className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6"
      >
        <div className="rounded-xl border border-line bg-bg-elev p-5 shadow-card">
          <img
            src={svgDataUrl}
            alt="SVG preview"
            className="max-h-[72vh] max-w-full object-contain"
          />
        </div>
      </div>
    );
  }
  return null;
}

function LineView({
  lines,
  highlightedLines,
  highlight,
}: {
  lines: string[];
  highlightedLines?: string[] | null;
  highlight: { startLine: number; endLine: number };
}): ReactElement {
  return (
    <div
      className="font-mono leading-[1.65]"
      style={{ fontSize: "var(--code-font-size, 13px)" }}
    >
      {lines.map((line, index) => {
        const number = index + 1;
        const hit =
          number >= highlight.startLine && number <= highlight.endLine;
        const htmlLine = highlightedLines?.[index];
        return (
          <div
            key={number}
            id={`ws-line-${number}`}
            className={`flex rounded-sm px-1 ${
              hit
                ? "bg-accent-soft/70"
                : "hover:bg-hover/40"
            }`}
          >
            <span className="mr-3.5 w-11 shrink-0 select-none border-r border-line/65 pr-3 text-right text-fg-faint/80 tabular-nums">
              {number}
            </span>
            {htmlLine !== undefined && line !== "" ? (
              <span
                className="ws-code-line min-w-0 whitespace-pre-wrap break-words text-(--code-fg)"
                dangerouslySetInnerHTML={{ __html: htmlLine }}
              />
            ) : (
              <span className="ws-code-line min-w-0 whitespace-pre-wrap break-words text-(--code-fg)">
                {line === "" ? " " : line}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
