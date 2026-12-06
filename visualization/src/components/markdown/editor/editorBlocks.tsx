/**
 * Interactive block NodeViews and ProseMirror syntax-highlighting decorations
 * for `MarkdownEditor` (`codeBlock` with language selector + live Muted Mist
 * syntax coloring, and `math` formula block with live KaTeX preview & `$$`
 * serialization).
 */

import { useMemo, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Extension } from "@tiptap/core";
import CodeBlock from "@tiptap/extension-code-block";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
} from "@tiptap/react";
import katex from "katex";
import { X } from "lucide-react";

import { useI18n } from "../../../i18n";
import {
  SUPPORTED_CODE_LANGUAGES,
  highlightCodeToHtml,
} from "../highlightCode";

const CODE_HIGHLIGHT_KEY = new PluginKey("tinysoulCodeHighlight");

function decodeHtmlEntityLength(entity: string): number {
  if (entity.startsWith("&#x") || entity.startsWith("&#X")) {
    const codePoint = Number.parseInt(entity.slice(3, -1), 16);
    return Number.isFinite(codePoint) && codePoint > 0xffff ? 2 : 1;
  }
  if (entity.startsWith("&#")) {
    const codePoint = Number.parseInt(entity.slice(2, -1), 10);
    return Number.isFinite(codePoint) && codePoint > 0xffff ? 2 : 1;
  }
  return 1;
}

/**
 * Convert `highlight.js` HTML output into inline ProseMirror `Decoration`s
 * aligned to UTF-16 code units inside a `codeBlock` node.
 */
function buildBlockDecorations(
  doc: ProseMirrorNode,
): DecorationSet {
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    const language = (node.attrs.language as string | undefined) ?? "";
    if (language === "" || language === "math") return false;
    const source = node.textContent;
    if (source === "") return false;
    const html = highlightCodeToHtml(source, language);
    if (html === null) return false;

    const basePos = pos + 1;
    const maxOffset = node.content.size;
    const stack: { cls: string; start: number }[] = [];
    let charOffset = 0;
    let lastIndex = 0;
    const tokenRe =
      /<span\b[^>]*class="([^"]+)"[^>]*>|<\/span>|&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z0-9]+);/g;
    let match: RegExpExecArray | null;

    while ((match = tokenRe.exec(html)) !== null) {
      if (match.index > lastIndex) {
        charOffset += match.index - lastIndex;
      }
      const token = match[0];
      if (token.startsWith("<span")) {
        stack.push({ cls: match[1] ?? "", start: charOffset });
      } else if (token === "</span>") {
        const entry = stack.pop();
        if (
          entry !== undefined &&
          entry.cls !== "" &&
          charOffset > entry.start &&
          charOffset <= maxOffset
        ) {
          decorations.push(
            Decoration.inline(basePos + entry.start, basePos + charOffset, {
              class: entry.cls,
            }),
          );
        }
      } else {
        charOffset += decodeHtmlEntityLength(token);
      }
      lastIndex = match.index + token.length;
    }

    return false;
  });

  return DecorationSet.create(doc, decorations);
}

function MathFormulaCard({
  text,
  fenceStyle,
  onReplace,
  onRemove,
  onUndo,
  onRedo,
}: {
  text: string;
  fenceStyle: string;
  onReplace: (next: string) => void;
  onRemove: () => void;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const { t } = useI18n();
  const html = useMemo(
    () =>
      katex.renderToString(text.trim() || "\\quad", {
        displayMode: true,
        throwOnError: false,
        trust: false,
        strict: "ignore",
      }),
    [text],
  );

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) onRedo();
      else onUndo();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      event.stopPropagation();
      onRedo();
    }
  };

  const rows = Math.min(8, Math.max(2, text.split("\n").length));

  return (
    <section
      aria-label={t("workspace.editor.formulaLabel")}
      className="cb-frame group my-3"
    >
      <div className="cb-frame-header">
        <span className="cb-frame-label inline-flex items-center gap-1.5">
          <span className="font-serif italic text-accent">ƒx</span>
          <span>
            {t("workspace.editor.formulaLabel")} ·{" "}
            {fenceStyle === "dollar" ? "$$" : "math"}
          </span>
        </span>
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("workspace.editor.deleteBlock")}
          title={t("workspace.editor.deleteBlock")}
          className="inline-flex h-5.5 w-5.5 items-center justify-center rounded text-fg-faint opacity-65 transition-opacity hover:bg-hover hover:text-fg hover:opacity-100"
        >
          <X size={12.5} />
        </button>
      </div>
      <div
        className="cb-math"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <div className="border-t border-(--code-block-border) bg-bg/45 px-4 py-2.5">
        <textarea
          aria-label={t("workspace.editor.formulaInput")}
          value={text}
          rows={rows}
          spellCheck={false}
          onChange={(event) => onReplace(event.target.value)}
          onKeyDown={handleKeyDown}
          style={{ fontSize: "var(--code-font-size, 13px)" }}
          className="block w-full resize-y bg-transparent font-mono leading-[1.6] text-(--code-fg) outline-none placeholder:text-fg-faint"
          placeholder="E = mc^2"
        />
      </div>
    </section>
  );
}

function RichCodeBlockNodeView(props: ReactNodeViewProps) {
  const { t } = useI18n();
  const { node, editor, getPos, updateAttributes, deleteNode, selected } = props;
  const language = (node.attrs.language as string | undefined) ?? "";
  const fenceStyle = (node.attrs.fenceStyle as string | undefined) ?? "fence";

  const replaceNodeText = (nextText: string) => {
    const pos = getPos();
    if (pos === undefined) return;
    const current = editor.state.doc.nodeAt(pos);
    if (!current) return;
    const tr = editor.state.tr.replaceWith(
      pos + 1,
      pos + 1 + current.content.size,
      nextText ? editor.schema.text(nextText) : [],
    );
    editor.view.dispatch(tr);
  };

  const removeBlock = () => {
    editor.view.dispatch(closeHistory(editor.state.tr));
    deleteNode();
  };

  if (language === "math") {
    return (
      <NodeViewWrapper
        className={selected ? "ProseMirror-selectednode" : undefined}
      >
        <div contentEditable={false}>
          <MathFormulaCard
            text={node.textContent}
            fenceStyle={fenceStyle}
            onReplace={replaceNodeText}
            onRemove={removeBlock}
            onUndo={() => editor.commands.undo()}
            onRedo={() => editor.commands.redo()}
          />
        </div>
        <NodeViewContent style={{ display: "none" }} />
      </NodeViewWrapper>
    );
  }

  const hasKnownLanguage = SUPPORTED_CODE_LANGUAGES.some(
    (opt) => opt.value === language,
  );

  return (
    <NodeViewWrapper
      className={`md-code-wrap group ${selected ? "ProseMirror-selectednode" : ""}`}
    >
      <div contentEditable={false} className="md-code-head">
        <select
          aria-label={t("workspace.editor.codeLanguage")}
          value={language}
          onChange={(event) =>
            updateAttributes({ language: event.target.value })
          }
          className="md-code-lang cursor-pointer rounded bg-transparent pr-1 outline-none transition-colors hover:text-fg focus:text-fg"
        >
          {!hasKnownLanguage && language !== "" && (
            <option value={language} className="bg-bg-elev text-fg">
              {language}
            </option>
          )}
          {SUPPORTED_CODE_LANGUAGES.map((opt) => (
            <option
              key={opt.value}
              value={opt.value}
              className="bg-bg-elev text-fg"
            >
              {opt.value === "" ? "code" : opt.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={removeBlock}
          aria-label={t("workspace.editor.deleteBlock")}
          title={t("workspace.editor.deleteBlock")}
          className="inline-flex h-5.5 w-5.5 items-center justify-center rounded text-fg-faint opacity-0 transition-opacity group-hover:opacity-75 hover:bg-hover hover:text-fg hover:opacity-100 focus:opacity-100"
        >
          <X size={12.5} />
        </button>
      </div>
      <pre className="md-code-pre md-editor-code-pre">
        <NodeViewContent />
      </pre>
    </NodeViewWrapper>
  );
}

/** Block-level `$$ ... $$` Markdown tokenizer mapped onto `codeBlock` (`language="math"`). */
export const DollarMath = Extension.create({
  name: "dollarMath",
  markdownTokenizer: {
    name: "dollarMath",
    level: "block",
    start: (src: string) => src.indexOf("$$"),
    tokenize(src: string) {
      const match = /^\$\$[ \t]*\r?\n([\s\S]*?)\r?\n\$\$[ \t]*(?:\r?\n|$)/.exec(
        src,
      );
      return match
        ? { type: "dollarMath", raw: match[0], text: match[1] ?? "" }
        : undefined;
    },
  },
  parseMarkdown: (token, helpers) =>
    helpers.createNode(
      "codeBlock",
      { language: "math", fenceStyle: "dollar" },
      token.text ? [helpers.createTextNode(token.text)] : [],
    ),
});

export const RichCodeBlock = CodeBlock.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fenceStyle: {
        default: "fence",
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(RichCodeBlockNodeView);
  },
  addProseMirrorPlugins() {
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        key: CODE_HIGHLIGHT_KEY,
        state: {
          init: (_, { doc }) => buildBlockDecorations(doc),
          apply: (tr, oldSet) =>
            tr.docChanged ? buildBlockDecorations(tr.doc) : oldSet,
        },
        props: {
          decorations(state) {
            return CODE_HIGHLIGHT_KEY.getState(state);
          },
        },
      }),
    ];
  },
  renderMarkdown(node) {
    const text = (node.content || [])
      .map((child) => child.text || "")
      .join("");
    const language = (node.attrs?.language as string | undefined) ?? "";
    if (language === "math" && node.attrs?.fenceStyle === "dollar") {
      return `$$\n${text}\n$$`;
    }
    const longest = Math.max(
      2,
      ...(text.match(/`+/g) || []).map((run) => run.length),
    );
    const fence = "`".repeat(longest + 1);
    return `${fence}${language}\n${text}\n${fence}`;
  },
});
