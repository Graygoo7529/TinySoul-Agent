import { useI18n } from "../../i18n";
import { useState } from "react";
import { ChevronRight } from "lucide-react";

/**
 * Collapsible, syntax-colored JSON tree. Colors come from the `--jt-*`
 * semantic tokens harmonized with the Muted Mist syntax palette. Every row
 * reserves a fixed-width `.jt-gutter` so sibling keys align along a crisp
 * vertical axis regardless of whether individual rows are expandable; nested
 * levels render a hairline guide rail directly beneath the parent chevron.
 *
 * `framed` defaults to `true` for standalone inspector/settings panels (using
 * the shared calm code well) and may be set to `false` inside framed Markdown
 * `json` blocks (`.md-json-view`) to avoid double borders.
 */
export function JsonTree({
  value,
  defaultExpanded = true,
  defaultDepth = 1,
  maxStringLength = 240,
  framed = true,
}: {
  value: unknown;
  defaultExpanded?: boolean;
  defaultDepth?: number;
  maxStringLength?: number;
  framed?: boolean;
}) {
  return (
    <div className="json-tree" data-framed={framed ? "true" : "false"}>
      <JsonNode
        name={undefined}
        indexLabel={undefined}
        value={value}
        depth={0}
        defaultExpanded={defaultExpanded}
        defaultDepth={defaultDepth}
        maxStringLength={maxStringLength}
      />
    </div>
  );
}

interface NodeProps {
  name: string | undefined;
  indexLabel: string | undefined;
  value: unknown;
  depth: number;
  defaultExpanded: boolean;
  defaultDepth: number;
  maxStringLength: number;
}

/** Inline preview of the first entries for a collapsed node. */
function peekEntries(entries: readonly (readonly [string, unknown])[], isArray: boolean): string {
  const parts = entries
    .slice(0, 2)
    .map(([key, item]) => `${isArray ? "" : `${JSON.stringify(key)}: `}${peekValue(item)}`);
  const suffix = entries.length > 2 ? ", …" : "";
  return parts.join(", ") + suffix;
}

function peekValue(value: unknown): string {
  if (typeof value === "string") {
    return JSON.stringify(value.length > 18 ? `${value.slice(0, 18)}…` : value);
  }
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return Array.isArray(value) ? "[…]" : "{…}";
}

function JsonNode({
  name,
  indexLabel,
  value,
  depth,
  defaultExpanded,
  defaultDepth,
  maxStringLength,
}: NodeProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(defaultExpanded || depth < defaultDepth);
  const isObject = value !== null && typeof value === "object";
  const isArray = Array.isArray(value);
  const entries = isObject
    ? isArray
      ? value.map((v, i) => [String(i), v] as const)
      : Object.entries(value as Record<string, unknown>)
    : [];

  const keyLabel =
    name !== undefined ? (
      <span className="jt-key">{JSON.stringify(name)}</span>
    ) : indexLabel !== undefined ? (
      <span className="jt-index">{indexLabel}</span>
    ) : null;

  if (!isObject) {
    return (
      <div className="jt-row">
        <span className="jt-gutter" aria-hidden />
        <span className="jt-content">
          {keyLabel}
          {keyLabel && <span className="jt-punct">: </span>}
          <Primitive value={value} maxStringLength={maxStringLength} />
        </span>
      </div>
    );
  }

  const openBracket = isArray ? "[" : "{";
  const closeBracket = isArray ? "]" : "}";

  if (entries.length === 0) {
    return (
      <div className="jt-row">
        <span className="jt-gutter" aria-hidden />
        <span className="jt-content">
          {keyLabel}
          {keyLabel && <span className="jt-punct">: </span>}
          <span className="jt-punct">
            {openBracket}
            {closeBracket}
          </span>
        </span>
      </div>
    );
  }

  const summary = isArray
    ? t("settings.arrayItems", { count: entries.length })
    : t("settings.objectKeys", { count: entries.length });

  return (
    <div className="jt-branch">
      <div
        onClick={() => setOpen(!open)}
        className="jt-row jt-expandable cursor-pointer select-none"
      >
        <span className="jt-gutter" aria-hidden>
          <ChevronRight size={11} className={`jt-toggle ${open ? "open" : ""}`} />
        </span>
        <span className="jt-content">
          {keyLabel}
          {keyLabel && <span className="jt-punct">: </span>}
          <span className="jt-punct">{openBracket}</span>
          {!open && (
            <span className="jt-peek"> {peekEntries(entries, isArray)} </span>
          )}
          {!open && <span className="jt-punct">{closeBracket}</span>}
          {!open && <span className="jt-count"> · {summary}</span>}
        </span>
      </div>
      {open && (
        <>
          <div className="jt-children">
            {entries.map(([k, v]) => (
              <JsonNode
                key={k}
                name={isArray ? undefined : k}
                indexLabel={isArray ? k : undefined}
                value={v}
                depth={depth + 1}
                defaultExpanded={defaultExpanded}
                defaultDepth={defaultDepth}
                maxStringLength={maxStringLength}
              />
            ))}
          </div>
          <div className="jt-row jt-close">
            <span className="jt-gutter" aria-hidden />
            <span className="jt-content">
              <span className="jt-punct">{closeBracket}</span>
            </span>
          </div>
        </>
      )}
    </div>
  );
}

function Primitive({
  value,
  maxStringLength,
}: {
  value: unknown;
  maxStringLength: number;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (value === null || value === undefined) {
    return <span className="jt-null">null</span>;
  }
  if (typeof value === "string") {
    const truncated = !expanded && value.length > maxStringLength;
    const shown = truncated ? value.slice(0, maxStringLength) + "…" : value;
    return (
      <span
        className={`jt-string ${value.length > maxStringLength ? "cursor-pointer" : ""}`}
        title={
          value.length > maxStringLength
            ? expanded
              ? t("settings.collapseValue")
              : t("settings.expandValue")
            : undefined
        }
        onClick={() => value.length > maxStringLength && setExpanded(!expanded)}
      >
        {JSON.stringify(shown)}
      </span>
    );
  }
  if (typeof value === "number") return <span className="jt-number">{String(value)}</span>;
  if (typeof value === "boolean") return <span className="jt-boolean">{String(value)}</span>;
  return <span className="jt-string">{JSON.stringify(value)}</span>;
}
