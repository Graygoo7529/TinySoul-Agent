import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Extension, type Editor } from "@tiptap/core";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Code2, Quote, Sigma, Table2, type LucideIcon } from "lucide-react";

import { useI18n, type MessageId } from "../../../i18n";
import {
  currentShortcuts,
  formatShortcutInline,
  isRecordingShortcutTarget,
  matchesShortcut,
  useShortcuts,
} from "../../../store/shortcutsStore";
import { DollarMath, RichCodeBlock } from "./editorBlocks";

export type SlashBlockId = "code" | "math" | "quote" | "table";

interface SlashMenuItemDef {
  id: SlashBlockId;
  labelKey: MessageId;
  descKey: MessageId;
  keywords: readonly string[];
  icon: LucideIcon;
  shortcutKey?: "editor_code_block" | "editor_math_block" | "editor_blockquote";
}

export const SLASH_MENU_ITEMS: readonly SlashMenuItemDef[] = [
  {
    id: "code",
    labelKey: "workspace.slash.code.label",
    descKey: "workspace.slash.code.desc",
    keywords: ["code", "python", " fence", "代码"],
    icon: Code2,
    shortcutKey: "editor_code_block",
  },
  {
    id: "math",
    labelKey: "workspace.slash.math.label",
    descKey: "workspace.slash.math.desc",
    keywords: ["math", "formula", "latex", "katex", "公式", "数学"],
    icon: Sigma,
    shortcutKey: "editor_math_block",
  },
  {
    id: "quote",
    labelKey: "workspace.slash.quote.label",
    descKey: "workspace.slash.quote.desc",
    keywords: ["quote", "blockquote", "引用"],
    icon: Quote,
    shortcutKey: "editor_blockquote",
  },
  {
    id: "table",
    labelKey: "workspace.slash.table.label",
    descKey: "workspace.slash.table.desc",
    keywords: ["table", "grid", "表格"],
    icon: Table2,
  },
];

interface SlashMenuState {
  /** Document position of the leading `/`. */
  from: number;
  /** Current end position of `/query`. */
  to: number;
  query: string;
  left: number;
  top: number;
}

function executeSlashBlock(
  editor: Editor,
  blockId: SlashBlockId,
  range?: { from: number; to: number },
): void {
  if (blockId === "code") {
    const chain = editor.chain().focus();
    if (range) chain.deleteRange(range);
    chain
      .insertContent({
        type: "codeBlock",
        attrs: { language: "python", fenceStyle: "fence" },
      })
      .run();
    return;
  }
  if (blockId === "math") {
    const chain = editor.chain().focus();
    if (range) chain.deleteRange(range);
    chain
      .insertContent([
        {
          type: "codeBlock",
          attrs: { language: "math", fenceStyle: "dollar" },
          content: [{ type: "text", text: "E = mc^2" }],
        },
        { type: "paragraph" },
      ])
      .run();
    return;
  }
  if (blockId === "quote") {
    const chain = editor.chain().focus();
    if (range) chain.deleteRange(range);
    chain.toggleBlockquote().run();
    return;
  }
  if (blockId === "table") {
    const chain = editor.chain().focus();
    if (range) chain.deleteRange(range);
    chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
  }
}

/**
 * WYSIWYG Markdown editor for workspace documents (TipTap 3 + GFM tables +
 * `$$` math blocks + calm matte-glass code blocks + `/` slash command menu +
 * configurable `Mod+1/2/3` heading shortcuts).
 */
export function MarkdownEditor({
  value,
  onChange,
  onSaveShortcut,
  ariaLabel,
}: {
  value: string;
  onChange: (markdown: string) => void;
  /** Save shortcut inside the editor triggers the same save as the toolbar. */
  onSaveShortcut: () => void;
  ariaLabel: string;
}) {
  const { t } = useI18n();
  const shortcuts = useShortcuts();
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSaveShortcut);
  onSaveRef.current = onSaveShortcut;
  const lastEmittedRef = useRef(value);
  const slashHintText = t("workspace.slash.emptyHint");
  const slashHintRef = useRef(slashHintText);
  slashHintRef.current = slashHintText;

  const [slash, setSlash] = useState<SlashMenuState | null>(null);
  const slashRef = useRef<SlashMenuState | null>(null);
  const slashArmedRef = useRef(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const selectedIndexRef = useRef(0);
  const editorRef = useRef<Editor | null>(null);

  const updateSelected = useCallback((next: number) => {
    selectedIndexRef.current = next;
    setSelectedIndex(next);
  }, []);

  const closeSlash = useCallback(() => {
    if (slashRef.current === null) return;
    slashRef.current = null;
    setSlash(null);
  }, []);

  const filterItems = useCallback(
    (query: string) => {
      const q = query.trim().toLowerCase();
      if (q === "") return SLASH_MENU_ITEMS;
      return SLASH_MENU_ITEMS.filter((item) => {
        const label = t(item.labelKey).toLowerCase();
        const desc = t(item.descKey).toLowerCase();
        return (
          label.includes(q) ||
          desc.includes(q) ||
          item.keywords.some((kw) => kw.toLowerCase().includes(q))
        );
      });
    },
    [t],
  );

  const filterItemsRef = useRef(filterItems);
  filterItemsRef.current = filterItems;

  const insertSlashChoice = useCallback(
    (id: SlashBlockId) => {
      const ed = editorRef.current;
      const activeSlash = slashRef.current;
      if (!ed || !activeSlash) return;
      closeSlash();
      executeSlashBlock(ed, id, { from: activeSlash.from, to: activeSlash.to });
    },
    [closeSlash],
  );

  const slashHintExtension = useMemo(
    () =>
      Extension.create({
        name: "tinysoulSlashPlaceholder",
        addProseMirrorPlugins() {
          return [
            new Plugin({
              props: {
                decorations(state) {
                  if (!state.selection.empty) return DecorationSet.empty;
                  const { $from } = state.selection;
                  if (
                    $from.depth !== 1 ||
                    $from.parent.type.name !== "paragraph" ||
                    $from.parent.content.size !== 0
                  ) {
                    return DecorationSet.empty;
                  }
                  const docEmpty =
                    state.doc.childCount === 1 &&
                    state.doc.firstChild === $from.parent;
                  return DecorationSet.create(state.doc, [
                    Decoration.node($from.before(1), $from.after(1), {
                      "data-slash-placeholder": slashHintRef.current,
                      ...(docEmpty ? { "data-doc-empty": "true" } : {}),
                    }),
                  ]);
                },
              },
            }),
          ];
        },
      }),
    [],
  );

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        codeBlock: false,
      }),
      RichCodeBlock,
      TableKit,
      DollarMath,
      slashHintExtension,
      Markdown.configure({
        markedOptions: { gfm: true },
      }),
    ],
    [slashHintExtension],
  );

  const syncSlashFromState = useCallback(
    (ed: Editor) => {
      const active = slashRef.current;
      if (active === null) return;
      const { selection, doc } = ed.state;
      if (!selection.empty || selection.from < active.from + 1) {
        closeSlash();
        return;
      }
      const $pos = doc.resolve(selection.from);
      if (
        $pos.parent.type.name !== "paragraph" ||
        $pos.start() !== active.from
      ) {
        closeSlash();
        return;
      }
      const text = doc.textBetween(active.from, selection.from, "\n", "\0");
      if (!text.startsWith("/") || /\s/.test(text.slice(1))) {
        closeSlash();
        return;
      }
      const query = text.slice(1);
      const next: SlashMenuState = {
        ...active,
        to: selection.from,
        query,
      };
      slashRef.current = next;
      setSlash(next);
      const matches = filterItemsRef.current(query);
      if (selectedIndexRef.current >= matches.length) {
        updateSelected(0);
      }
    },
    [closeSlash, updateSelected],
  );

  const editor = useEditor({
    extensions,
    content: value,
    contentType: "markdown",
    autofocus: "start",
    onUpdate: ({ editor: current, transaction }) => {
      const md = current.getMarkdown();
      lastEmittedRef.current = md;
      onChangeRef.current(md);

      if (slashRef.current === null && slashArmedRef.current && transaction.docChanged) {
        slashArmedRef.current = false;
        const { selection, doc } = current.state;
        if (selection.empty) {
          const $pos = doc.resolve(selection.from);
          if (
            $pos.parent.type.name === "paragraph" &&
            $pos.parent.textContent === "/" &&
            selection.from === $pos.start() + 1
          ) {
            let left = 48;
            let top = 96;
            try {
              const coords = current.view.coordsAtPos(selection.from);
              left = Math.max(12, Math.min(coords.left, window.innerWidth - 284));
              top = Math.min(coords.bottom + 8, window.innerHeight - 230);
            } catch {
              // jsdom layout fallback
            }
            const opened: SlashMenuState = {
              from: $pos.start(),
              to: selection.from,
              query: "",
              left,
              top,
            };
            slashRef.current = opened;
            setSlash(opened);
            updateSelected(0);
            return;
          }
        }
      }

      syncSlashFromState(current);
    },
    onSelectionUpdate: ({ editor: current }) => {
      syncSlashFromState(current);
    },
    onBlur: () => {
      closeSlash();
    },
    editorProps: {
      attributes: {
        class: "md-editor md-body",
        role: "textbox",
        "aria-label": ariaLabel,
        "aria-multiline": "true",
      },
      handleTextInput: (view, _from, _to, text) => {
        if (!view.composing && text === "/") {
          slashArmedRef.current = true;
        } else {
          slashArmedRef.current = false;
        }
        return false;
      },
      handleKeyDown: (view, event) => {
        if (view.composing || event.isComposing || isRecordingShortcutTarget(event.target)) {
          return false;
        }
        if (
          event.key === "/" &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey
        ) {
          slashArmedRef.current = true;
        }

        // 1. Slash menu navigation when open
        if (slashRef.current !== null) {
          const items = filterItemsRef.current(slashRef.current.query);
          if (event.key === "Escape") {
            event.preventDefault();
            closeSlash();
            return true;
          }
          if (items.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            const delta = event.key === "ArrowDown" ? 1 : items.length - 1;
            updateSelected((selectedIndexRef.current + delta) % items.length);
            return true;
          }
          if (items.length > 0 && (event.key === "Enter" || event.key === "Tab")) {
            event.preventDefault();
            const chosen = items[selectedIndexRef.current] ?? items[0];
            if (chosen !== undefined) {
              insertSlashChoice(chosen.id);
            }
            return true;
          }
        }

        // 2. Configurable project shortcuts (Save, H1/H2/H3, Code, Math, Quote)
        const active = currentShortcuts();
        const ed = editorRef.current;
        if (matchesShortcut(event, active.workspace_save)) {
          event.preventDefault();
          onSaveRef.current();
          return true;
        }
        if (ed !== null) {
          if (matchesShortcut(event, active.editor_heading_1)) {
            event.preventDefault();
            closeSlash();
            ed.chain().focus().toggleHeading({ level: 1 }).run();
            return true;
          }
          if (matchesShortcut(event, active.editor_heading_2)) {
            event.preventDefault();
            closeSlash();
            ed.chain().focus().toggleHeading({ level: 2 }).run();
            return true;
          }
          if (matchesShortcut(event, active.editor_heading_3)) {
            event.preventDefault();
            closeSlash();
            ed.chain().focus().toggleHeading({ level: 3 }).run();
            return true;
          }
          if (matchesShortcut(event, active.editor_code_block)) {
            event.preventDefault();
            closeSlash();
            ed.chain().focus().toggleCodeBlock().run();
            return true;
          }
          if (matchesShortcut(event, active.editor_math_block)) {
            event.preventDefault();
            closeSlash();
            executeSlashBlock(ed, "math");
            return true;
          }
          if (matchesShortcut(event, active.editor_blockquote)) {
            event.preventDefault();
            closeSlash();
            ed.chain().focus().toggleBlockquote().run();
            return true;
          }
        }

        return false;
      },
    },
  });

  editorRef.current = editor;

  // External value changes (load / undo / source-mode round-trip) replace content.
  useEffect(() => {
    if (editor === null) return;
    if (value !== lastEmittedRef.current && editor.getMarkdown() !== value) {
      lastEmittedRef.current = value;
      editor.commands.setContent(value, { contentType: "markdown" });
    }
  }, [editor, value]);

  useEffect(() => () => editor?.destroy(), [editor]);

  // Dismiss slash menu on outside pointerdown, scroll, or window resize.
  useEffect(() => {
    if (slash === null) return;
    const onPointerDown = (event: Event) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.closest("[data-slash-menu]")
      ) {
        closeSlash();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("scroll", closeSlash, true);
    window.addEventListener("resize", closeSlash);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("scroll", closeSlash, true);
      window.removeEventListener("resize", closeSlash);
    };
  }, [slash !== null, closeSlash]);

  const filteredItems = useMemo(
    () => (slash !== null ? filterItems(slash.query) : []),
    [slash, filterItems],
  );

  const portalRoot =
    typeof document !== "undefined"
      ? (document.getElementById("root") ?? document.body)
      : null;

  const slashMenu =
    slash !== null ? (
      <div
        role="menu"
        data-slash-menu="true"
        aria-label={t("workspace.slash.menuTitle")}
        style={{ position: "fixed", left: slash.left, top: slash.top }}
        onMouseDown={(event) => event.preventDefault()}
        className="slash-menu-card glass-elev shadow-pop animate-glass-in z-(--z-toast) w-68 rounded-xl border border-line p-1.5"
      >
        <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px] font-medium text-fg-faint">
          <span>{t("workspace.slash.menuTitle")}</span>
          <kbd className="rounded border border-line bg-bg/70 px-1 py-px font-mono text-[10px]">
            Esc
          </kbd>
        </div>

        {filteredItems.length === 0 ? (
          <div className="px-2.5 py-2.5 text-[12px] text-fg-faint">
            {t("workspace.slash.noMatch")}
          </div>
        ) : (
          <div className="space-y-0.5">
            {filteredItems.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === selectedIndex;
              const hint = item.shortcutKey
                ? formatShortcutInline(shortcuts[item.shortcutKey])
                : "";
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  data-slash-item={item.id}
                  onMouseEnter={() => updateSelected(idx)}
                  onClick={() => insertSlashChoice(item.id)}
                  className={`relative flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                    active
                      ? "aurora-sheath-calm bg-bg-elev text-fg dark:bg-white/[0.045]"
                      : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
                  }`}
                >
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border ${
                      active
                        ? "border-accent/40 bg-bg-elev text-accent"
                        : "border-line bg-bg/70 text-fg-muted"
                    }`}
                  >
                    <Icon size={14} strokeWidth={1.75} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-medium text-fg">
                        {t(item.labelKey)}
                      </span>
                      {hint !== "" && (
                        <span className="shrink-0 font-mono text-[10px] text-fg-faint">
                          {hint}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-[11px] text-fg-faint">
                      {t(item.descKey)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    ) : null;

  return (
    <>
      <EditorContent editor={editor} className="md-editor-host" />
      {slashMenu !== null && portalRoot !== null
        ? createPortal(slashMenu, portalRoot)
        : slashMenu}
    </>
  );
}
