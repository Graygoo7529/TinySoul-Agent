/**
 * `json` fenced block: structured JsonTree view of the parsed value inside
 * the shared framed block chrome, with one-click expand/collapse (for nested
 * structures) and source toggle. Invalid JSON never reaches here — the
 * registration's parse fails and the fence stays a plain code block.
 */
import { useMemo, useState } from "react";

import { useI18n } from "../../../i18n";
import { JsonTree } from "../../ui/JsonTree";
import { CopyButton } from "../../ui/CopyButton";
import { highlightCodeToHtml } from "../highlightCode";
import type { CodeBlockRenderProps } from "../codeBlockRegistry";

function hasNestedCollection(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const items = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
  return items.some((child) => {
    if (child === null || typeof child !== "object") return false;
    return Array.isArray(child)
      ? child.length > 0
      : Object.keys(child as Record<string, unknown>).length > 0;
  });
}

export function JsonCodeBlock({ parsed, source }: CodeBlockRenderProps<unknown>) {
  const { t } = useI18n();
  const [view, setView] = useState<"tree" | "source">("tree");
  const [treeMode, setTreeMode] = useState<{ rev: number; expanded: boolean }>({
    rev: 0,
    expanded: true,
  });
  const nested = useMemo(() => hasNestedCollection(parsed), [parsed]);
  const highlightedHtml = useMemo(
    () => (view === "source" ? highlightCodeToHtml(source, "json") : null),
    [view, source],
  );

  return (
    <div className="md-code-wrap">
      <div className="md-code-head">
        <span className="md-code-lang">json</span>
        <span className="flex items-center gap-1">
          {view === "tree" && nested && (
            <button
              type="button"
              className="cb-frame-toggle"
              onClick={() =>
                setTreeMode((prev) => ({
                  rev: prev.rev + 1,
                  expanded: !prev.expanded,
                }))
              }
            >
              {treeMode.expanded ? t("resources.collapseAll") : t("resources.expandAll")}
            </button>
          )}
          <button
            type="button"
            className="cb-frame-toggle"
            onClick={() => setView((current) => (current === "tree" ? "source" : "tree"))}
          >
            {view === "tree" ? t("resources.viewSource") : t("resources.viewTree")}
          </button>
          <CopyButton label={t("common.copy")} className="md-code-copy" text={() => source} />
        </span>
      </div>
      {view === "tree" ? (
        <div className="md-json-view">
          <JsonTree
            key={treeMode.rev}
            value={parsed}
            defaultExpanded={treeMode.expanded}
            defaultDepth={1}
            framed={false}
          />
        </div>
      ) : (
        <pre className="md-code-pre">
          {highlightedHtml !== null ? (
            <code
              className="language-json"
              dangerouslySetInnerHTML={{ __html: highlightedHtml }}
            />
          ) : (
            <code className="language-json">{source}</code>
          )}
        </pre>
      )}
    </div>
  );
}
