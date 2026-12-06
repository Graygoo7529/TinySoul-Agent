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
  isRecordingShortcutTarget,
  matchesShortcut,
} from "../../store/shortcutsStore";
import { useUiPrefs } from "../../store/uiPrefsStore";
import { parseLineFragment } from "../resources/reference";
import { WorkspaceResourceHeader } from "./FilePanel";
import { useWorkspacePage, workspaceDraftKey } from "./store";
import type { WorkspaceMutations } from "./mutations";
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
  fragment,
  record,
  reloadToken,
  mutations,
  headerIdentity,
  fileActions,
  externalBanner,
  onSaved,
  onConsumeFragment,
}: {
  ref: string;
  day: string | null;
  isActive: boolean;
  fragment: string | null;
  record: WorkspaceResourceRecord;
  reloadToken: number;
  mutations: WorkspaceMutations;
  headerIdentity: ReactNode;
  fileActions: ReactNode;
  externalBanner?: ReactNode;
  onSaved: (record: WorkspaceResourceRecord) => void;
  onConsumeFragment: () => void;
}): ReactElement {
  useI18n();
  const { theme } = useUiPrefs();
  const [retry, setRetry] = useState(0);
  const text = useWorkspaceText(ref, day, reloadToken + retry);
  const draftKey = workspaceDraftKey(day, ref);
  const draft = useWorkspacePage((s) => s.drafts[draftKey]);
  const setDraft = useWorkspacePage((s) => s.setDraft);
  const editing = draft !== undefined;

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

  const [sourceView, setSourceView] = useState(false);
  const [structuredRendered, setStructuredRendered] = useState(
    () => structuredKind === "mermaid" || structuredKind === "svg",
  );
  const [editorView, setEditorView] = useState<EditorView>("edit");

  useEffect(() => {
    setSourceView(false);
    setStructuredRendered(structuredKind === "mermaid" || structuredKind === "svg");
    setEditorView("edit");
  }, [ref, structuredKind]);

  const targetLines = useMemo(() => parseLineFragment(fragment), [fragment]);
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

  // Pull pages until a `#L…` target is covered.
  useEffect(() => {
    if (targetLines === null) return;
    if (text.next === null || text.complete) return;
    if (lines.length >= targetLines.endLine) return;
    if (text.loading || text.loadingMore || text.error !== null) return;
    text.loadMore();
  }, [
    targetLines,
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
    if (targetLines === null) return;
    const key = `${day ?? ""}|${ref}#${fragment ?? ""}`;
    if (scrolledRef.current === key) return;
    if (lines.length < targetLines.startLine) return;
    const element = document.getElementById(`ws-line-${targetLines.startLine}`);
    if (element !== null) {
      element.scrollIntoView({ block: "center" });
      scrolledRef.current = key;
    }
  }, [targetLines, lines.length, day, ref, fragment]);

  const startEdit = useCallback(async (): Promise<void> => {
    if (!isActive || !text.editable) return;
    if (text.complete) {
      setDraft(draftKey, text.text);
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
      setDraft(draftKey, page.text);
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
  }, [isActive, text.editable, text.complete, text.text, setDraft, draftKey, ref, day]);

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
          if (text.editable) void startEdit();
        } else if (draft === text.text) {
          setDraft(draftKey, null);
        } else if (canPreviewWhileEditing) {
          setEditorView((current) => (current === "edit" ? "preview" : "edit"));
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editing,
    isActive,
    text.editable,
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
    (sourceView || !isMarkdown || targetLines !== null);

  const markdownOrigin = useMemo(
    () => ({ ref, day: day ?? undefined }),
    [ref, day],
  );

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
              onClick={() => {
                setSourceView(false);
                onConsumeFragment();
              }}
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
      {isMarkdown && targetLines === null && (
        <Button
          variant="ghost"
          size="xs"
          className={sourceView ? "bg-hover text-fg" : ""}
          onClick={() => setSourceView((value) => !value)}
        >
          <Eye size={12} />
          {sourceView ? t("workspace.rendered") : t("workspace.editorSource")}
        </Button>
      )}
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
      {isActive && text.editable && (
        <Button variant="outline" size="xs" onClick={() => void startEdit()}>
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

      {text.loading ? (
        <div className="flex flex-1 items-center justify-center text-fg-faint">
          <Loader2 size={16} className="animate-spin-slow" />
        </div>
      ) : editing ? (
        <div className="flex min-h-0 flex-1">
          {(!isMarkdown && editorView !== "preview") || editorView === "source" ? (
            <textarea
              value={draft}
              onChange={(event) => setDraft(draftKey, event.target.value)}
              spellCheck={false}
              aria-label={t("workspace.fileEditor")}
              style={{ fontSize: "var(--code-font-size, 13px)" }}
              className="min-h-0 min-w-0 flex-1 resize-none bg-bg px-6 py-5 font-mono leading-[1.65] text-(--code-fg) outline-none"
            />
          ) : isMarkdown && editorView === "edit" ? (
            <MarkdownEditor
              value={draft}
              onChange={(markdown) => setDraft(draftKey, markdown)}
              onSaveShortcut={() => void save()}
              ariaLabel={t("workspace.fileEditor")}
            />
          ) : isMarkdown ? (
            <div className="doc-reading-scroll min-h-0 min-w-0 flex-1 overflow-y-auto">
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
            <div className="min-h-0 min-w-0 flex-1 overflow-auto px-5 py-4">
              <LineView
                lines={draft.split("\n")}
                highlightedLines={highlightLinesToHtml(draft, highlightLang)}
                highlight={{ startLine: 0, endLine: 0 }}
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
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          <LineView
            lines={lines}
            highlightedLines={highlightedLines}
            highlight={targetLines ?? { startLine: 0, endLine: 0 }}
          />
          {text.complete && text.text === "" && (
            <div className="px-3 py-2 text-[12px] text-fg-faint">
              {t("workspace.emptyFile")}
            </div>
          )}
        </div>
      ) : (
        <div className="doc-reading-scroll min-h-0 flex-1 overflow-y-auto">
          <div className="reading-column mx-auto w-full max-w-[78ch]">
            <Markdown origin={markdownOrigin}>{text.text}</Markdown>
          </div>
        </div>
      )}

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
      <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
        <div className="mx-auto max-w-5xl">
          <JsonTree value={parsedJson} defaultDepth={2} />
        </div>
      </div>
    );
  }
  if (kind === "mermaid") {
    return (
      <div className="doc-reading-scroll min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-4xl">
          <MermaidBlock source={source} theme={theme} />
        </div>
      </div>
    );
  }
  if (kind === "svg") {
    const svgDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(source)}`;
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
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
            <span className="w-11 shrink-0 select-none pr-3.5 text-right text-fg-faint/80 tabular-nums">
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
