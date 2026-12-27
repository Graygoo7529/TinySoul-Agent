/**
 * Search, inspect (DisclosurePage + compacted recollection) and write result views.
 */

import { t, useI18n } from "../../../i18n";
import type { JsonObject } from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { Collapsible } from "../../../components/ui/Collapsible";
import { selectActiveDay, useConnectionStore } from "../../../store/connectionStore";
import { formatSize } from "../../../utils/format";
import { useWorkspaceBlobUrl } from "../../resources/blobUrl";
import { refTypeIcon } from "../../resources/refTypeIcon";
import { isRoutableReference } from "../../resources/reference";
import { describeDerivedPinSources } from "../../workspace/ProjectLensCard";
import { asNumber, asObject, asString, asStringArray } from "../model/facts";
import { DiffGlimpse } from "../../chat/live/ActivityGlimpse";
import type { ResultViewProps } from "../model/registry";
import { isSearchPage, SearchResultView } from "./SearchResultView";
import {
  ReferenceButton,
  FactRow,
  FactGrid,
  Excerpt,
  EmptyResult,
  GenericView,
  referenceFields,
} from "./resultShared";

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------

export function isSearchRecollection(value: JsonObject | null): boolean {
  return (
    value !== null &&
    (value.searched === true ||
      (typeof value.source === "string" && Array.isArray(value.selected)))
  );
}

function formatSearchRecollectionScope(scopeValue: unknown): string | null {
  if (typeof scopeValue === "string") {
    const trimmed = scopeValue.trim();
    return trimmed !== "" && trimmed !== "all" && trimmed !== "workspace"
      ? trimmed
      : null;
  }
  const obj = asObject(scopeValue);
  if (obj === null) return null;
  const ref = asString(obj.ref);
  if (ref !== null && ref !== "") return ref;
  const kind = asString(obj.kind);
  return kind !== null && kind !== "" && kind !== "workspace" ? kind : null;
}

export function SearchRecollectionView({
  result,
  onOpenReference,
}: {
  result: JsonObject;
  onOpenReference?: (reference: string) => void;
}) {
  useI18n();
  const source = asString(result.source);
  const scopeLabel = formatSearchRecollectionScope(result.scope);
  const entries = Array.isArray(result.selected)
    ? result.selected.map(asObject).filter((entry): entry is JsonObject => entry !== null)
    : [];
  const shown = asNumber(result.shown) ?? entries.length;
  const hasMore = result.has_more === true;
  const incomplete = result.incomplete_source === true;
  const omittedCount = Math.max(0, shown - entries.length);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {source !== null && <Badge tone="gray">{source}</Badge>}
        {scopeLabel !== null && (
          <span className="rounded border border-line/70 bg-bg-sunken/70 px-1.5 py-px font-mono text-[10.5px] text-fg-muted">
            {scopeLabel}
          </span>
        )}
        <Badge tone="accent">{t("trace.searchShownCount", { count: shown })}</Badge>
        {entries.length > 0 && entries.length < shown && (
          <Badge tone="gray">{t("trace.searchRetainedCount", { count: entries.length })}</Badge>
        )}
        {incomplete && <Badge tone="yellow">{t("trace.sourceTruncated")}</Badge>}
        {hasMore && <Badge tone="yellow">{t("trace.recollectionHadMore")}</Badge>}
      </div>
      {entries.length > 0 && (
        <div className="space-y-1.5">
          {entries.map((entry, index) => {
            const entryRef = asString(entry.ref);
            const entryTitle = asString(entry.title);
            const excerpt = asString(entry.excerpt);
            const hasDistinctTitle =
              entryTitle !== null && entryTitle !== "" && entryTitle !== entryRef;
            const iconMeta = entryRef !== null ? refTypeIcon(entryRef) : null;
            const EntryIcon = iconMeta?.Icon;
            return (
              <div
                key={`${entryRef ?? index}:${index}`}
                className="flex items-start gap-2 rounded-md border border-line/65 bg-bg-sunken/55 px-2.5 py-1.5 text-[11.5px]"
              >
                {EntryIcon !== undefined && (
                  <EntryIcon size={13} className={`mt-0.5 shrink-0 ${iconMeta?.className ?? ""}`} />
                )}
                <div className="min-w-0 flex-1">
                  {hasDistinctTitle && (
                    <div className="truncate text-[12px] font-medium text-fg">
                      {entryTitle}
                    </div>
                  )}
                  {entryRef !== null && (
                    <ReferenceButton
                      reference={entryRef}
                      onOpen={onOpenReference}
                    />
                  )}
                  {excerpt !== null && excerpt !== "" && (
                    <div className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-[1.45] text-fg-faint">
                      {excerpt}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {omittedCount > 0 && (
        <div className="text-[11px] text-fg-faint">
          {t("trace.searchRecollectionOmitted", { count: omittedCount })}
        </div>
      )}
    </div>
  );
}

export function SearchFamilyView({ result, params, nav }: ResultViewProps) {
  if (result === null) {
    return <GenericView result={result} params={params} nav={nav} />;
  }
  if (isSearchPage(result)) {
    return (
      <SearchResultView
        result={result}
        params={params}
        onOpenReference={nav.openReference}
      />
    );
  }
  if (isSearchRecollection(result)) {
    return (
      <SearchRecollectionView
        result={result}
        onOpenReference={nav.openReference}
      />
    );
  }
  return <GenericView result={result} params={params} nav={nav} />;
}

// ---------------------------------------------------------------------------
// inspect (DisclosurePage & compacted canonical_payload recollection)
// ---------------------------------------------------------------------------

export function formatCoverageBadge(coverage: JsonObject | null): {
  label: string | null;
  partial: boolean;
} {
  if (coverage === null) return { label: null, partial: false };
  const startLine = asNumber(coverage.start_line);
  const endLine = asNumber(coverage.end_line);
  const totalLines = asNumber(coverage.total_lines);
  const start = asNumber(coverage.start);
  const end = asNumber(coverage.end);
  const total = asNumber(coverage.total);
  const partial = coverage.complete === false;

  if (startLine !== null && endLine !== null) {
    const span =
      startLine === endLine ? `L${startLine}` : `L${startLine}–L${endLine}`;
    const showTotal =
      totalLines !== null &&
      totalLines > 0 &&
      (partial || startLine > 1 || endLine < totalLines);
    return {
      label: showTotal ? `${span} / ${totalLines}` : span,
      partial,
    };
  }
  if (start !== null && end !== null && total !== null && total > 0) {
    return {
      label: partial
        ? `${start.toLocaleString()}–${end.toLocaleString()} / ${total.toLocaleString()}`
        : t("trace.charCount", { count: total.toLocaleString() }),
      partial,
    };
  }
  return { label: null, partial };
}

export function NumberedDisclosureText({
  text,
  startLine,
}: {
  text: string;
  startLine: number | null;
}) {
  if (startLine === null) return <Excerpt text={text} max={4000} />;
  const normalized = text.replace(/\r\n/g, "\n");
  const trimmed =
    normalized.endsWith("\n") && normalized.length > 1
      ? normalized.slice(0, -1)
      : normalized;
  const bounded = trimmed.length > 4000 ? `${trimmed.slice(0, 4000)}…` : trimmed;
  return (
    <div className="overflow-hidden rounded-md border border-line/70 bg-bg-sunken">
      {bounded.split("\n").map((line, index) => (
        <div key={index} className="grid grid-cols-[3rem_1fr]">
          <span
            data-line-number={startLine + index}
            className="select-none border-r border-line/60 px-1.5 py-0.5 text-right font-mono tabular-nums text-[10px] leading-5 text-fg-faint"
          >
            {startLine + index}
          </span>
          <span className="whitespace-pre-wrap break-words px-2.5 py-0.5 font-mono text-[12px] leading-5 text-fg-muted">
            {line === "" ? "\u00a0" : line}
          </span>
        </div>
      ))}
    </div>
  );
}

export function RecollectionView({
  result,
  onOpenReference,
}: {
  result: JsonObject;
  onOpenReference?: (reference: string) => void;
}) {
  useI18n();
  const link = asString(result.ref);
  const title = asString(result.title);
  const view = asString(result.view);
  const query = asString(result.query);
  const itemCount = asNumber(result.item_count);
  const partialCount = asNumber(result.partial_count) ?? 0;
  const hasMore = result.has_more === true;
  const recWidth = asNumber(result.width);
  const recHeight = asNumber(result.height);
  const recSize = asNumber(result.size);
  const recMediaType = asString(result.media_type);
  const entries = Array.isArray(result.coverage)
    ? result.coverage.map(asObject).filter((entry): entry is JsonObject => entry !== null)
    : [];
  // Same count as the backend recollection (item_count − listed coverage).
  const omittedCount = itemCount !== null ? itemCount - entries.length : 0;

  return (
    <div className="space-y-2">
      <div className="rounded-lg border border-line bg-bg-sunken/70 px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            {link !== null ? (
              <ReferenceButton
                reference={link}
                label={title && title !== link ? `${title} · ${link}` : undefined}
                onOpen={onOpenReference}
              />
            ) : (
              title && <div className="truncate text-[12px] font-medium text-fg">{title}</div>
            )}
          </div>
          {onOpenReference !== undefined && link !== null && isRoutableReference(link) && (
            <span className="shrink-0 text-[10.5px] text-fg-faint">
              {t("trace.currentContentHint")}
            </span>
          )}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
          <Badge tone="gray">{t("trace.inspectRecollection")}</Badge>
          {view !== null && view !== "content" && <Badge tone="blue">{view}</Badge>}
          {recMediaType !== null && (
            <Badge tone="teal" className="font-mono">
              {recMediaType}
            </Badge>
          )}
          {recWidth !== null && recHeight !== null && (
            <Badge tone="gray" className="font-mono tabular-nums">
              {recWidth} × {recHeight}
            </Badge>
          )}
          {recSize !== null && (
            <span className="font-mono text-[10.5px] text-fg-faint tabular-nums">
              {formatSize(recSize)}
            </span>
          )}
          {itemCount !== null && (
            <Badge tone="accent">{t("trace.itemCount", { count: itemCount })}</Badge>
          )}
          {partialCount > 0 && (
            <Badge tone="yellow">
              {t("trace.inspectPartialCount", { count: partialCount })}
            </Badge>
          )}
          {hasMore && <Badge tone="yellow">{t("trace.recollectionHadMore")}</Badge>}
          {query !== null && query !== "" && (
            <span className="rounded border border-line bg-bg-elev px-1.5 py-px font-mono text-[10.5px] text-fg-muted">
              ? {query}
            </span>
          )}
        </div>
      </div>

      {entries.length > 0 && (
        <div className="space-y-1.5">
          {entries.map((entry, index) => {
            const entryRef = asString(entry.ref);
            const entryTitle = asString(entry.title);
            const clue = asString(entry.clue);
            const span = formatCoverageBadge(asObject(entry.coverage));
            const hasDistinctTitle =
              entryTitle !== null && entryTitle !== "" && entryTitle !== entryRef;
            const iconMeta = entryRef !== null ? refTypeIcon(entryRef) : null;
            const EntryIcon = iconMeta?.Icon;
            return (
              <div
                key={`${entryRef ?? index}:${index}`}
                className="flex items-start gap-2 rounded-md border border-line/65 bg-bg-sunken/55 px-2.5 py-1.5 text-[11.5px]"
              >
                {EntryIcon !== undefined && (
                  <EntryIcon size={13} className={`mt-0.5 shrink-0 ${iconMeta?.className ?? ""}`} />
                )}
                <div className="min-w-0 flex-1">
                  {hasDistinctTitle && (
                    <div className="truncate text-[12px] font-medium text-fg">
                      {entryTitle}
                    </div>
                  )}
                  {entryRef !== null && (
                    <ReferenceButton
                      reference={entryRef}
                      onOpen={onOpenReference}
                    />
                  )}
                  {clue !== null && clue !== "" && (
                    <div className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-[1.45] text-fg-faint">
                      {clue}
                    </div>
                  )}
                </div>
                {span.label !== null && (
                  <Badge tone={span.partial ? "yellow" : "gray"} className="shrink-0 font-mono tabular-nums">
                    {span.label}
                  </Badge>
                )}
              </div>
            );
          })}
        </div>
      )}
      {omittedCount > 0 && (
        <div className="text-[11px] text-fg-faint">
          {t("trace.recollectionOmitted", { count: omittedCount })}
        </div>
      )}
    </div>
  );
}

function InspectMetadataBadges({ metadata }: { metadata: JsonObject | null }) {
  if (metadata === null) return null;
  const width = asNumber(metadata.width);
  const height = asNumber(metadata.height);
  const size = asNumber(metadata.size);
  const mediaType = asString(metadata.media_type);
  if (width === null && height === null && size === null && mediaType === null) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      {mediaType !== null && (
        <Badge tone="teal" className="font-mono">
          {mediaType}
        </Badge>
      )}
      {width !== null && height !== null && (
        <Badge tone="gray" className="font-mono tabular-nums">
          {width} × {height}
        </Badge>
      )}
      {size !== null && (
        <span className="font-mono text-[10.5px] text-fg-faint tabular-nums">
          {formatSize(size)}
        </span>
      )}
    </div>
  );
}

function resolveInspectImageTarget(
  link: string | null,
  fallbackDay: string | null,
): { workspaceRef: string; day: string | null } | null {
  if (link === null) return null;
  const base = link.split("#")[0] ?? link;
  if (base.startsWith("workspace:") && base !== "workspace:") {
    return { workspaceRef: base, day: fallbackDay };
  }
  const archiveMatch = /^workspace_archive:(\d{4}-\d{2}-\d{2})\/(.+)$/.exec(
    base,
  );
  if (archiveMatch?.[1] && archiveMatch[2]) {
    return {
      workspaceRef: `workspace:${archiveMatch[2]}`,
      day: archiveMatch[1],
    };
  }
  return null;
}

function InspectImagePreview({
  ref_,
  day,
  metadata,
}: {
  ref_: string;
  day: string | null;
  metadata: JsonObject | null;
}) {
  const activeDay = useConnectionStore(selectActiveDay);
  const target = resolveInspectImageTarget(ref_, day);
  const apiDay =
    target !== null &&
    target.day !== null &&
    activeDay !== null &&
    target.day === activeDay
      ? null
      : (target?.day ?? null);
  const blob = useWorkspaceBlobUrl(target?.workspaceRef ?? null, apiDay);

  return (
    <div
      data-testid="trace-inspect-image-preview"
      className="space-y-1.5 rounded-lg border border-line/70 bg-bg-sunken/55 p-2.5"
    >
      <InspectMetadataBadges metadata={metadata} />
      {blob.url !== null && (
        <img
          src={blob.url}
          alt={ref_}
          className="max-h-40 max-w-[240px] rounded object-contain"
        />
      )}
    </div>
  );
}

/**
 * Inspect: renders live/trace DisclosurePage payloads ({ref, view, items,
 * next_continuation}) and compacted session recollections ({inspected: true}).
 */
export function InspectView({ result, nav }: ResultViewProps) {
  const { t } = useI18n();
  if (result === null) return <EmptyResult />;

  if (result.inspected === true) {
    return <RecollectionView result={result} onOpenReference={nav.openReference} />;
  }

  const link = asString(result.ref);
  const view = asString(result.view);
  const query = asString(result.query);
  const text = asString(result.text);
  const metadata = asObject(result.metadata);
  const items = Array.isArray(result.items)
    ? result.items.map(asObject).filter((entry): entry is JsonObject => entry !== null)
    : null;
  const hasMore =
    typeof result.next_continuation === "string" &&
    result.next_continuation !== "";

  const contentUnits =
    items !== null
      ? items.filter((entry) => entry.kind !== "child" && entry.kind !== "source")
      : [];
  const childHints =
    items !== null ? items.filter((entry) => entry.kind === "child") : [];
  const sourceRefs =
    items !== null ? items.filter((entry) => entry.kind === "source") : [];

  return (
    <div className="space-y-2.5">
      {(link !== null || query !== null || hasMore) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {link !== null && (
              <ReferenceButton reference={link} onOpen={nav.openReference} />
            )}
            {view !== null && view !== "content" && (
              <Badge tone="gray">{view}</Badge>
            )}
            {query !== null && query !== "" && (
              <span className="rounded border border-line bg-bg-sunken px-1.5 py-px font-mono text-[10.5px] text-fg-muted">
                ? {query}
              </span>
            )}
            {hasMore && <Badge tone="yellow">{t("trace.inspectHasMore")}</Badge>}
          </div>
          {nav.openReference !== undefined && link !== null && (
            <span className="shrink-0 text-[11px] text-fg-faint">
              {t("trace.currentContentHint")}
            </span>
          )}
        </div>
      )}

      {view === "image" && resolveInspectImageTarget(link, nav.day) !== null && (
        <InspectImagePreview ref_={link!} day={nav.day} metadata={metadata} />
      )}
      {view === "metadata" && metadata !== null && (
        <InspectMetadataBadges metadata={metadata} />
      )}

      {contentUnits.map((unit, index) => {
        const unitRef = asString(unit.ref);
        const unitTitle = asString(unit.title);
        const body = asString(unit.text) ?? asString(unit.narrative) ?? "";
        const coverage = asObject(unit.coverage);
        const startLine = coverage !== null ? asNumber(coverage.start_line) : null;
        const badge = formatCoverageBadge(coverage);
        const headingParts = [
          unitTitle && unitTitle !== link ? unitTitle : null,
          badge.label,
          t("trace.charCount", { count: body.length.toLocaleString() }),
        ].filter((part): part is string => part !== null && part !== "");
        return (
          <Collapsible
            key={`${unitRef ?? "unit"}:${index}`}
            title={headingParts.join(" · ")}
            defaultOpen={body.length <= 2400 || index === 0}
          >
            <div className="space-y-1.5">
              {unitRef !== null && unitRef !== link && (
                <ReferenceButton reference={unitRef} onOpen={nav.openReference} />
              )}
              {badge.partial && (
                <div className="text-[11px] text-warning">{t("trace.partialRead")}</div>
              )}
              <NumberedDisclosureText text={body} startLine={startLine} />
            </div>
          </Collapsible>
        );
      })}

      {contentUnits.length === 0 && text !== null && (
        <Collapsible
          title={t("trace.readTextChars", { count: text.length })}
          defaultOpen={text.length <= 1200}
        >
          <Excerpt text={text} max={4000} />
        </Collapsible>
      )}

      {childHints.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {view === "children"
              ? `${t("trace.directory")} (${childHints.length})`
              : t("trace.pageItems", { count: childHints.length })}
          </div>
          <div className="divide-y divide-line/50 overflow-hidden rounded-lg border border-line/70 bg-bg-elev">
            {childHints.slice(0, 40).map((child, index) => {
              const childRef = asString(child.ref);
              const childTitle = asString(child.title);
              const clue = asString(child.clue) ?? asString(child.text);
              const iconMeta = childRef !== null ? refTypeIcon(childRef) : null;
              const ChildIcon = iconMeta?.Icon;
              return (
                <div
                  key={`${childRef ?? index}:${index}`}
                  className="flex items-center gap-2 px-2.5 py-1.5 text-[12px]"
                >
                  {ChildIcon !== undefined && (
                    <ChildIcon size={13} className={`shrink-0 ${iconMeta?.className ?? ""}`} />
                  )}
                  <div className="min-w-0 flex-1">
                    {childRef !== null ? (
                      <ReferenceButton
                        reference={childRef}
                        label={
                          childTitle && childTitle !== childRef
                            ? `${childTitle} (${childRef})`
                            : undefined
                        }
                        onOpen={nav.openReference}
                      />
                    ) : (
                      childTitle !== null && (
                        <span className="truncate text-fg-muted">{childTitle}</span>
                      )
                    )}
                  </div>
                  {clue !== null && clue !== "" && (
                    <span className="max-w-[45%] shrink-0 truncate font-mono text-[10.5px] text-fg-faint" title={clue}>
                      {clue}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {childHints.length > 40 && (
            <div className="text-[11px] text-fg-faint">
              {t("trace.notShownCount", { count: childHints.length - 40 })}
            </div>
          )}
        </div>
      )}

      {sourceRefs.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {t("trace.sourceCount", { count: sourceRefs.length })}
          </div>
          <div className="flex flex-wrap gap-1">
            {sourceRefs.map((source, index) => {
              const sourceRef = asString(source.ref);
              return sourceRef !== null ? (
                <span
                  key={`${sourceRef}:${index}`}
                  className="rounded-md border border-line bg-bg-sunken px-1.5 py-0.5"
                >
                  <ReferenceButton reference={sourceRef} onOpen={nav.openReference} />
                </span>
              ) : null;
            })}
          </div>
        </div>
      )}

      {hasMore && (
        <div className="text-[11px] text-fg-faint">{t("trace.boundedRead")}</div>
      )}

      {text === null && items === null && (
        <GenericView result={result} params={null} nav={nav} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// write
// ---------------------------------------------------------------------------

/**
 * Workspace/Home/Memory writes: the operation, its target and the settled
 * links. Without recorded before/after there is no diff — the view shows the
 * operation and locator only; opening shows the owner's current content.
 */
export function WriteView({ result, params, nav }: ResultViewProps) {
  useI18n();
  if (result === null) return <EmptyResult />;
  const operation = asString(result.operation) ?? asString(result.action);
  const links = referenceFields(result);
  // When the call carried before/after text, show the recorded diff — the
  // detail view is never weaker than the gist.
  const patches =
    params !== null && Array.isArray(params.edits)
      ? params.edits.map(asObject).filter((entry) => entry !== null)
      : params !== null && asString(params.old_text) !== null
        ? [params]
        : [];
  const instruction = params !== null ? asString(params.instruction) : null;
  // create/append carry full content rather than patches: show target + preview.
  const writeText = params !== null ? asString(params.text) : null;
  const targetRef =
    params !== null
      ? (asString(params.target_ref) ?? asString(params.ref))
      : null;
  const sourceRef = params !== null ? asString(params.source_ref) : null;
  const trashRef = params !== null ? asString(params.trash_ref) : null;
  const pinTargetRefs = params !== null ? asStringArray(params.refs) : [];
  const pinRecords = Array.isArray(result.records)
    ? result.records.map(asObject).filter((r): r is JsonObject => r !== null)
    : [];
  const pinApplied =
    typeof result.pin_applied === "boolean" ? result.pin_applied : null;
  const pinFeedback = asString(result.pin_feedback);
  const memorizeOps =
    params !== null && Array.isArray(params.operations)
      ? params.operations.map(asObject).filter((entry) => entry !== null)
      : [];
  const hasPlanZone =
    patches.length > 0 ||
    instruction !== null ||
    writeText !== null ||
    targetRef !== null ||
    sourceRef !== null ||
    trashRef !== null ||
    pinTargetRefs.length > 0 ||
    memorizeOps.length > 0;

  return (
    <div className="space-y-2">
      {hasPlanZone && (
        <div>
          <div className="mb-1 text-[10px] font-semibold tracking-wide text-accent uppercase">
            {t("trace.planningInput")}
          </div>
          {instruction !== null && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
              <dt className="text-fg-faint">{t("trace.instruction")}</dt>
              <dd className="min-w-0 break-words text-fg-muted">{instruction}</dd>
            </dl>
          )}
          {(targetRef !== null || sourceRef !== null || trashRef !== null) && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
              {sourceRef !== null && (
                <>
                  <dt className="text-fg-faint">{t("trace.source")}</dt>
                  <dd className="min-w-0 break-words font-mono text-[11px] text-fg-muted">
                    {isRoutableReference(sourceRef) ? (
                      <ReferenceButton
                        reference={sourceRef}
                        onOpen={nav.openReference}
                      />
                    ) : (
                      sourceRef
                    )}
                  </dd>
                </>
              )}
              {targetRef !== null && (
                <>
                  <dt className="text-fg-faint">{t("trace.target")}</dt>
                  <dd className="min-w-0 break-words font-mono text-[11px] text-fg-muted">
                    {targetRef}
                  </dd>
                </>
              )}
              {trashRef !== null && (
                <>
                  <dt className="text-fg-faint">{t("trace.trash")}</dt>
                  <dd className="min-w-0 break-words font-mono text-[11px] text-fg-muted">
                    {trashRef}
                  </dd>
                </>
              )}
            </dl>
          )}
          {patches.length > 0 && (
            <div className="mt-1.5 space-y-1.5">
              {patches.map((patch, index) => (
                <DiffGlimpse
                  key={index}
                  oldText={asString(patch.old_text) ?? ""}
                  newText={asString(patch.new_text) ?? ""}
                  position={asString(patch.position)}
                />
              ))}
            </div>
          )}
          {writeText !== null && (
            <div className="mt-1">
              <div className="mb-0.5 text-[10px] text-fg-faint">
                {t("trace.writtenCharacters", { count: writeText.length })}
              </div>
              <Excerpt text={writeText} max={600} />
            </div>
          )}
          {pinTargetRefs.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {pinTargetRefs.map((refItem) => (
                <ReferenceButton
                  key={refItem}
                  reference={refItem}
                  onOpen={nav.openReference}
                />
              ))}
            </div>
          )}
          {memorizeOps.length > 0 && (
            <div className="mt-1 space-y-1">
              {memorizeOps.map((op, index) => {
                const kind = asString(op.kind) ?? "?";
                const oldText = asString(op.old_text);
                const newText = asString(op.new_text) ?? asString(op.text);
                return (
                  <div key={index} className="flex items-start gap-2 text-[11.5px]">
                    <span className="mt-px rounded bg-hover px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                      {kind}
                    </span>
                    {oldText !== null && newText !== null ? (
                      <span className="min-w-0 flex-1">
                        <DiffGlimpse oldText={oldText} newText={newText} />
                      </span>
                    ) : (
                      <span className="min-w-0 flex-1 break-words text-fg-muted">
                        {newText ?? ""}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      <div className={hasPlanZone ? "border-t border-line/60 pt-2" : ""}>
        <div className="mb-1 text-[10px] font-semibold tracking-wide text-success uppercase">
          {t("trace.executionResult")}
        </div>
        <FactGrid>
          {operation !== null && (
            <FactRow label={t("trace.operation")} value={operation} />
          )}
          {result.written === true && (
            <FactRow label={t("chat.written")} value={t("common.yes")} />
          )}
          {asNumber(result.chars) !== null && (
            <FactRow label={t("trace.characters")} value={asNumber(result.chars)} />
          )}
          {result.changed === true && (
            <FactRow label={t("trace.changed")} value={t("common.yes")} />
          )}
          {result.cleared === true && (
            <FactRow label={t("trace.cleared")} value={t("common.yes")} />
          )}
          {pinApplied === true && (
            <FactRow label="PIN" value={t("trace.pinApplied")} />
          )}
          {pinApplied === false && (
            <FactRow
              label="PIN"
              value={
                pinFeedback !== null
                  ? `${t("trace.pinNotApplied")} (${pinFeedback})`
                  : t("trace.pinNotApplied")
              }
            />
          )}
        </FactGrid>
      </div>
      {pinRecords.length > 0 ? (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-fg-faint">
            {t("trace.pinRecords")}
          </div>
          {pinRecords.map((rec, idx) => {
            const recRef = asString(rec.ref);
            const sources = asStringArray(rec.pin_sources);
            const explicit = sources.includes("explicit");
            const pinned = rec.pinned === true;
            const derivedSummary = describeDerivedPinSources(sources);
            return (
              <div
                key={`${recRef ?? idx}:${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line/65 bg-bg-sunken/55 px-2.5 py-1.5 text-[11.5px]"
              >
                <div className="min-w-0">
                  {recRef !== null && (
                    <ReferenceButton
                      reference={recRef}
                      onOpen={nav.openReference}
                    />
                  )}
                  {derivedSummary !== null && (
                    <div className="mt-0.5 text-[10.5px] text-fg-faint">
                      {derivedSummary}
                    </div>
                  )}
                </div>
                <Badge tone={explicit ? "green" : pinned ? "accent" : "gray"}>
                  {explicit
                    ? t("trace.pinnedExplicit")
                    : pinned
                      ? t("trace.pinnedDerived")
                      : t("trace.unpinned")}
                </Badge>
              </div>
            );
          })}
        </div>
      ) : links.length > 0 ? (
        <div className="space-y-1">
          {links.map(({ key, value }) => (
            <div key={key} className="flex items-baseline gap-2">
              <span className="shrink-0 text-[11px] text-fg-faint">{key}</span>
              <ReferenceButton reference={value} onOpen={nav.openReference} />
            </div>
          ))}
          {patches.length === 0 && (
            <div className="text-[11px] text-fg-faint">{t("trace.noDiff")}</div>
          )}
        </div>
      ) : (
        <GenericView result={result} params={null} nav={nav} />
      )}
    </div>
  );
}
