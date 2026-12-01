import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { AlertTriangle, ChevronRight, Info, Layers, SlidersHorizontal, Sparkles } from "lucide-react";

import { useI18n } from "../../i18n";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import {
  formatCompactTokens,
  formatRatio,
  modelRows,
  type PlannedNote,
  type SegmentRowModel,
  type SlotGroupModel,
  type WindowModel,
} from "./model/windowModel";
import { formatBytes, segmentStatusLine } from "./segments";

/**
 * Context window breakdown (`reference/design/delta-context.png`), shared by
 * the Context drawer, the segment panel header and Settings → Context.
 *
 * It renders one `WindowModel` — live usage or a planned allocation — in one
 * visual language:
 * 1. A true-scale window bar: content on the left, hatched reserved overhead
 *    right after it, and the compaction trigger tick. Content plus reserved
 *    reaching the tick is what triggers compaction, in both views. Planned
 *    fixed caps are outlined (capacities), pool allocations are solid.
 * 2. Live only: a relative "used composition" strip (used = 100%, every
 *    non-empty segment at least 3px) so small segments stay readable without
 *    distorting the window bar.
 * 3. Slot-grouped rows: localized name + id, budget badge, a dual-watermark
 *    meter (fill = current, end = allocation, tick = reclaim target) and the
 *    share of used content. Settings jumps sit left of the drill-down chevron.
 */
export function ContextWindowBreakdown({
  model,
  stickyTelemetry = false,
  onSelectSegment,
  onOpenConfigPath,
}: {
  model: WindowModel;
  /** Keep the window telemetry header pinned while scrolling long segment/field lists. */
  stickyTelemetry?: boolean;
  /** Primary row action (e.g. push SegmentPanel in the Context drawer). */
  onSelectSegment?: (row: SegmentRowModel) => void;
  /** Jump to the owning Settings page for a row's `anchor`. */
  onOpenConfigPath?: (configPath: string) => void;
}): ReactElement {
  const { t } = useI18n();
  const [hoveredId, setSmoothHover] = useSmoothHoverId(65);
  const rows = modelRows(model);

  return (
    <div className="space-y-4">
      <WindowTelemetry
        model={model}
        sticky={stickyTelemetry}
        hoveredId={hoveredId}
        onHover={setSmoothHover}
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={<Layers size={26} />}
          title={t("context.segmentsInstalled")}
          description={t("context.turnInstalledAnyContextSegmentsYet")}
        />
      ) : (
        model.groups.map((group) => (
          <SlotGroup
            key={group.slot}
            group={group}
            model={model}
            hoveredId={hoveredId}
            onHover={setSmoothHover}
            onSelectSegment={onSelectSegment}
            onOpenConfigPath={onOpenConfigPath}
          />
        ))
      )}
      {model.notes.length > 0 && <PlannedNotes model={model} />}
    </div>
  );
}

/**
 * Immediate hover enter + brief leave grace so crossing 2px–6px gaps between
 * capsules, lanes, or rows glides smoothly without intermediate null flashes.
 */
function useSmoothHoverId(clearDelayMs: number): [string | null, (id: string | null) => void] {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
    };
  }, []);

  const setHover = useCallback(
    (next: string | null) => {
      if (clearTimerRef.current !== null) {
        clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
      if (next !== null) {
        setHoveredId(next);
        return;
      }
      clearTimerRef.current = setTimeout(() => {
        clearTimerRef.current = null;
        setHoveredId(null);
      }, clearDelayMs);
    },
    [clearDelayMs],
  );

  return [hoveredId, setHover];
}

// ---------------------------------------------------------------------------
// window telemetry
// ---------------------------------------------------------------------------

function WindowTelemetry({
  model,
  sticky,
  hoveredId,
  onHover,
}: {
  model: WindowModel;
  sticky: boolean;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
}): ReactElement {
  const { t } = useI18n();
  const win = model.window;
  const live = model.source === "live";
  const used = win.used ?? 0;
  const reference = Math.max(1, win.reference);
  const atTrigger = live && used + win.reserved >= win.trigger;
  const hoveredRow =
    hoveredId !== null ? (modelRows(model).find((row) => row.id === hoveredId) ?? null) : null;
  const lastHoveredRowRef = useRef<SegmentRowModel | null>(null);
  if (hoveredRow !== null) lastHoveredRowRef.current = hoveredRow;
  const displayHoveredRow = hoveredRow ?? lastHoveredRowRef.current;

  const card = (
    <div
      role="region"
      aria-label={t("context.windowHeading")}
      data-sticky={sticky || undefined}
      className={`ui-card relative rounded-xl border border-line p-4 shadow-card ${
        sticky ? "glass-elev" : "bg-bg-elev"
      }`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
          {live ? (
            <>
              <span className="font-mono text-[20px] leading-none font-semibold tracking-tight text-fg tabular-nums">
                {formatCompactTokens(used)}
              </span>
              <span className="font-mono text-[12.5px] text-fg-faint tabular-nums">
                / {formatCompactTokens(win.reference)}
              </span>
              <Badge tone={atTrigger ? "yellow" : "accent"} className="font-mono tabular-nums">
                {formatRatio(used / reference)}
              </Badge>
              <span
                className="text-[11px] text-fg-faint"
                title={`${used.toLocaleString()} / ${win.reference.toLocaleString()} tokens`}
              >
                {t("context.estimatedTokensHint")}
              </span>
            </>
          ) : (
            <>
              <span className="font-mono text-[20px] leading-none font-semibold tracking-tight text-fg tabular-nums">
                {formatCompactTokens(win.reference)}
              </span>
              <span className="text-[11.5px] text-fg-muted">{t("context.referenceWindow")}</span>
              <WindowSourceChip model={model} />
            </>
          )}
        </div>
        <div
          className={`font-mono text-[11.5px] font-medium tabular-nums ${
            atTrigger ? "text-warning" : "text-fg-muted"
          }`}
          title={`${win.trigger.toLocaleString()} tokens`}
        >
          {t("context.compactAt", {
            tokens: formatCompactTokens(win.trigger),
            percent: Math.round(win.triggerRatio * 100),
          })}
        </div>
      </div>

      <WindowBar model={model} hoveredId={hoveredId} onHover={onHover} />

      <div
        data-testid="context-telemetry-meta"
        className="relative mt-2.5 h-6 overflow-hidden font-mono text-[11px] tabular-nums"
      >
        <div
          aria-hidden={hoveredRow !== null || undefined}
          className={`absolute inset-0 flex items-center gap-x-2.5 overflow-hidden whitespace-nowrap text-fg-faint transition-opacity duration-150 ${
            hoveredRow !== null ? "pointer-events-none opacity-0" : "opacity-100"
          }`}
        >
          <span className="inline-flex shrink-0 items-center gap-1.5">
            <span className="ctx-reserved inline-block h-2 w-2 rounded-[2px] ring-1 ring-line-strong" />
            {t("context.reservedShort", { tokens: formatCompactTokens(win.reserved) })}
          </span>
          {live ? (
            <>
              <span aria-hidden className="shrink-0">·</span>
              <span className="shrink-0">
                {t("context.baselineShort", { tokens: formatCompactTokens(win.fixedBaseline ?? 0) })}
              </span>
              <span aria-hidden className="shrink-0">·</span>
              <span className="truncate text-fg-muted">
                {t("context.elasticPoolShort", { tokens: formatCompactTokens(win.elasticPool ?? 0) })}
              </span>
            </>
          ) : (
            model.pool !== null && (
              <>
                <span aria-hidden className="shrink-0">·</span>
                <span className="shrink-0">
                  {t("context.fixedCapsShort", { tokens: formatCompactTokens(model.pool.fixedCaps) })}
                </span>
                <span aria-hidden className="shrink-0">·</span>
                <span className="truncate text-fg-muted">
                  {t("context.poolEstimateShort", { tokens: formatCompactTokens(model.pool.estimate) })}
                </span>
                {model.pool.overcommit > 0 && (
                  <Badge tone="yellow" className="shrink-0 font-mono">
                    <AlertTriangle size={10} />
                    {t("context.overcommitShort", {
                      tokens: formatCompactTokens(model.pool.overcommit),
                    })}
                  </Badge>
                )}
              </>
            )
          )}
        </div>
        {displayHoveredRow !== null && (
          <HoverTelemetryChip
            row={displayHoveredRow}
            active={hoveredRow !== null}
            live={live}
            reference={reference}
          />
        )}
      </div>

      {live && used > 0 && (
        <div className="mt-3.5">
          <div className="mb-1.5 text-[10.5px] font-medium tracking-wide text-fg-faint uppercase">
            {t("context.usedComposition")}
          </div>
          <CompositionStrip model={model} hoveredId={hoveredId} onHover={onHover} />
        </div>
      )}
    </div>
  );
  if (!sticky) return card;
  return (
    <div className="sticky top-0 z-20 -mt-2 pt-2 before:pointer-events-none before:absolute before:-inset-x-1 before:top-0 before:h-3 before:bg-bg-elev">
      {card}
    </div>
  );
}

function HoverTelemetryChip({
  row,
  active,
  live,
  reference,
}: {
  row: SegmentRowModel;
  active: boolean;
  live: boolean;
  reference: number;
}): ReactElement {
  const { t } = useI18n();
  const tokens = live ? row.tokens : row.allocation;
  const shareText = live
    ? row.share !== null
      ? `${t("context.hoverUsedShare", { percent: formatRatio(row.share) })} · ${t(
          "context.hoverWindowShare",
          { percent: formatRatio((row.tokens ?? 0) / reference) },
        )}`
      : null
    : row.allocation !== null
      ? t("context.hoverWindowShare", { percent: formatRatio(row.allocation / reference) })
      : null;

  return (
    <div
      data-testid={active ? "context-hover-readout" : undefined}
      aria-hidden={!active || undefined}
      style={{ "--c": row.presentation.color } as CSSProperties}
      className={`absolute inset-0 flex items-center justify-between gap-2 rounded-md border border-line bg-bg-sunken/85 px-2 text-[11px] text-fg transition-opacity duration-150 ${
        active ? "opacity-100" : "pointer-events-none opacity-0"
      }`}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5">
        <span
          aria-hidden
          className={`h-2 w-2 shrink-0 rounded-full ${
            row.presentation.texture === "hatch" ? "ctx-lane-hatch" : "ctx-lane-solid"
          }`}
        />
        <span className="truncate font-sans font-medium">{row.presentation.label}</span>
      </span>
      <span className="shrink-0 whitespace-nowrap text-fg-muted">
        {tokens !== null ? `${tokens.toLocaleString()} tokens` : t("context.plan.actualShort")}
        {shareText !== null && <span className="text-fg-faint"> · {shareText}</span>}
      </span>
    </div>
  );
}

function WindowSourceChip({ model }: { model: WindowModel }): ReactElement | null {
  const { t } = useI18n();
  const { configLimit, modelLimit } = model.window;
  if (modelLimit !== null && configLimit !== null) {
    if (modelLimit < configLimit) {
      return (
        <Badge tone="yellow" className="font-mono">
          {t("context.windowLimitedByModel", { tokens: formatCompactTokens(configLimit) })}
        </Badge>
      );
    }
    if (configLimit < modelLimit) {
      return (
        <Badge className="font-mono">
          {t("context.windowLimitedByConfig", { tokens: formatCompactTokens(modelLimit) })}
        </Badge>
      );
    }
    return null;
  }
  if (modelLimit !== null) {
    return <Badge className="font-mono">{t("context.windowFromModel")}</Badge>;
  }
  return null;
}

/** Lane width in percent of the reference window. */
function pct(tokens: number, reference: number): number {
  return Math.max(0, (tokens / Math.max(1, reference)) * 100);
}

function laneStyle(row: SegmentRowModel, width: number): CSSProperties {
  return { width: `${width}%`, "--c": row.presentation.color } as CSSProperties;
}

function laneClass(row: SegmentRowModel, source: WindowModel["source"]): string {
  if (row.presentation.texture === "hatch") return "ctx-lane-hatch";
  if (source === "planned" && row.kind === "fixed") return "ctx-lane-outline";
  return "ctx-lane-solid";
}

function WindowBar({
  model,
  hoveredId,
  onHover,
}: {
  model: WindowModel;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
}): ReactElement {
  const { t } = useI18n();
  const reference = model.window.reference;
  const live = model.source === "live";
  const lanes = modelRows(model)
    .map((row) => ({ row, tokens: live ? (row.tokens ?? 0) : (row.allocation ?? 0) }))
    .filter((lane) => lane.tokens > 0);
  const content = lanes.reduce((sum, lane) => sum + lane.tokens, 0);
  const totalTokens = content + model.window.reserved;
  const barScale = Math.max(1, reference, totalTokens);
  const contentPct = Math.min(100, pct(content, barScale));
  const reservedPct = Math.min(100 - contentPct, pct(model.window.reserved, barScale));
  const triggerPct = Math.min(100, Math.max(0, model.window.triggerRatio * 100));
  const loadPct = pct(totalTokens, reference);
  const overflowPct = Math.max(0, Math.min(100, loadPct) - triggerPct);

  return (
    <div className="relative mt-3.5">
      <div className="ctx-track relative flex h-3 w-full overflow-hidden rounded-full">
        {lanes.map(({ row, tokens }) => {
          const active = hoveredId === row.id;
          const dimmed = hoveredId !== null && !active;
          return (
            <div
              key={row.id}
              onMouseEnter={() => onHover(row.id)}
              onMouseLeave={() => onHover(null)}
              style={laneStyle(row, Math.max(0.35, pct(tokens, barScale)))}
              title={`${row.presentation.label} · ${tokens.toLocaleString()} tokens (${formatRatio(tokens / Math.max(1, reference))})`}
              className={`ctx-lane h-full shrink-0 border-r border-bg-elev/50 last:border-r-0 ${laneClass(row, model.source)} ${
                dimmed ? "opacity-45" : active ? "ctx-lane-active" : ""
              }`}
            />
          );
        })}
        {reservedPct > 0 && (
          <div
            style={{ width: `${reservedPct}%` }}
            title={t("context.reservedShort", { tokens: model.window.reserved.toLocaleString() })}
            className="ctx-lane ctx-reserved h-full shrink-0 opacity-70"
          />
        )}
        {overflowPct > 0 && (
          <div
            aria-hidden
            style={{ left: `${triggerPct}%`, width: `${overflowPct}%` }}
            className="ctx-overflow pointer-events-none absolute inset-y-0 opacity-90"
          />
        )}
      </div>
      <div
        style={{ left: `${triggerPct}%` }}
        title={t("context.compactAt", {
          tokens: model.window.trigger.toLocaleString(),
          percent: Math.round(model.window.triggerRatio * 100),
        })}
        className="ctx-tick pointer-events-none absolute -top-1 -bottom-1 w-[2px] -translate-x-1/2 rounded-full"
      />
    </div>
  );
}

function CompositionStrip({
  model,
  hoveredId,
  onHover,
}: {
  model: WindowModel;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
}): ReactElement {
  const parts = modelRows(model).filter((row) => (row.tokens ?? 0) > 0);
  return (
    <div className="flex h-2 w-full gap-[2px]" data-testid="context-composition">
      {parts.map((row) => {
        const active = hoveredId === row.id;
        const dimmed = hoveredId !== null && !active;
        return (
          <div
            key={row.id}
            onMouseEnter={() => onHover(row.id)}
            onMouseLeave={() => onHover(null)}
            title={`${row.presentation.label} · ${formatRatio(row.share ?? 0)}`}
            style={
              {
                flexGrow: row.tokens ?? 0,
                flexBasis: 0,
                minWidth: 3,
                "--c": row.presentation.color,
              } as CSSProperties
            }
            className={`ctx-lane rounded-[3px] first:rounded-l-full last:rounded-r-full ${laneClass(row, "live")} ${
              dimmed ? "opacity-45" : active ? "ctx-lane-active" : ""
            }`}
          />
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// slot groups and rows
// ---------------------------------------------------------------------------

function SlotGroup({
  group,
  model,
  hoveredId,
  onHover,
  onSelectSegment,
  onOpenConfigPath,
}: {
  group: SlotGroupModel;
  model: WindowModel;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  onSelectSegment?: (row: SegmentRowModel) => void;
  onOpenConfigPath?: (configPath: string) => void;
}): ReactElement {
  const { t } = useI18n();
  const live = model.source === "live";
  const nonEmpty = group.rows.filter((row) => !row.empty);
  const visible = live ? nonEmpty : nonEmpty.filter((row) => row.kind !== "actual");
  const plannedActual = live ? [] : nonEmpty.filter((row) => row.kind === "actual");
  const empty = group.rows.filter((row) => row.empty);
  const used = model.window.used ?? 0;
  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
          {group.label}
        </h3>
        <span className="font-mono text-[11px] text-fg-faint tabular-nums">
          {live
            ? `${formatCompactTokens(group.total)} · ${formatRatio(used > 0 ? group.total / used : 0)}`
            : group.total > 0
              ? `≈ ${formatCompactTokens(group.total)}`
              : ""}
        </span>
      </div>
      {visible.length > 0 && (
        <div className="space-y-1.5">
          {visible.map((row) => (
            <SegmentRow
              key={row.id}
              row={row}
              model={model}
              highlighted={hoveredId === row.id}
              onHover={onHover}
              reserveConfigSlot={onOpenConfigPath !== undefined}
              onSelect={onSelectSegment !== undefined ? () => onSelectSegment(row) : undefined}
              onOpenConfig={
                onOpenConfigPath !== undefined && row.anchor !== null
                  ? () => onOpenConfigPath(row.anchor!)
                  : undefined
              }
            />
          ))}
        </div>
      )}
      {plannedActual.length > 0 && (
        <div
          data-testid={`planned-actual-${group.slot}`}
          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-dashed border-line bg-bg-sunken/35 px-3 py-1.5 text-[11px] text-fg-muted"
        >
          <span className="mr-0.5 text-[10.5px] font-medium text-fg-faint">
            {t("context.plan.actualShort")}
          </span>
          {plannedActual.map((row) => {
            const active = hoveredId === row.id;
            return (
              <span
                key={row.id}
                data-segment-id={row.id}
                onMouseEnter={() => onHover(row.id)}
                onMouseLeave={() => onHover(null)}
                title={`${row.presentation.label} (${row.id} · ${row.shape}) — ${t("context.plan.actual")}`}
                style={{ "--c": row.presentation.color } as CSSProperties}
                className={`inline-flex items-center gap-1.5 rounded-md border bg-bg-elev px-2 py-0.5 transition-colors ${
                  active ? "ctx-row-glow border-transparent text-fg" : "border-line text-fg-muted"
                }`}
              >
                <span
                  aria-hidden
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    row.presentation.texture === "hatch" ? "ctx-lane-hatch" : "ctx-lane-solid"
                  }`}
                />
                <span className="text-[11.5px] font-medium text-fg">{row.presentation.label}</span>
                <span className="font-mono text-[10px] text-fg-faint">{row.id}</span>
              </span>
            );
          })}
        </div>
      )}
      {empty.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-fg-faint">
          <span>{t("context.emptySegments")}</span>
          {empty.map((row) => (
            <button
              key={row.id}
              type="button"
              disabled={onSelectSegment === undefined}
              onClick={() => onSelectSegment?.(row)}
              className="rounded-md border border-dashed border-line px-1.5 py-px font-mono text-[10.5px] transition-colors enabled:hover:border-line-strong enabled:hover:text-fg-muted"
            >
              {row.presentation.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export function SegmentRow({
  row,
  model,
  highlighted,
  onHover,
  reserveConfigSlot = false,
  onSelect,
  onOpenConfig,
}: {
  row: SegmentRowModel;
  model: WindowModel;
  highlighted: boolean;
  onHover: (id: string | null) => void;
  reserveConfigSlot?: boolean;
  onSelect?: () => void;
  onOpenConfig?: () => void;
}): ReactElement {
  const { t } = useI18n();
  const numbers = rowNumbers(row, model, t);
  const titleGroup = (
    <span className="inline-flex min-w-0 items-baseline gap-1.5 truncate">
      <span className="truncate text-[12.5px] font-medium text-fg">{row.presentation.label}</span>
      <span className="shrink-0 font-mono text-[10.5px] text-fg-faint">
        {row.id} · {row.shape}
      </span>
    </span>
  );

  return (
    <div
      onMouseEnter={() => onHover(row.id)}
      onMouseLeave={() => onHover(null)}
      style={{ "--c": row.presentation.color } as CSSProperties}
      className={`group relative rounded-xl border bg-bg-elev transition-[border-color,box-shadow] duration-150 ${
        highlighted ? "ctx-row-glow border-transparent" : "border-line hover:border-line-strong"
      } ${onSelect !== undefined ? "hover:bg-hover/40" : ""}`}
      data-segment-id={row.id}
    >
      <div className="flex items-center gap-3 py-2 pr-2 pl-3">
        <span
          aria-hidden
          className={`h-8 w-[3px] shrink-0 rounded-full ${row.presentation.texture === "hatch" ? "ctx-lane-hatch" : "ctx-lane-solid"}`}
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
            {onSelect !== undefined ? (
              <button
                type="button"
                onClick={onSelect}
                className="min-w-0 truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:shadow-focus-glow"
              >
                {titleGroup}
              </button>
            ) : (
              titleGroup
            )}
            <Badge tone={row.badge.tone}>{row.badge.text}</Badge>
            {row.summary !== "" && (
              <Badge tone="teal" className="max-w-full truncate" title={row.summary}>
                <Sparkles size={10} className="shrink-0" />
                <span className="truncate">{row.summary}</span>
              </Badge>
            )}
          </span>
          <span className="mt-0.5 block truncate text-[11px] text-fg-faint">{detailLine(row, model, t)}</span>
        </span>

        <BudgetMeter row={row} live={model.source === "live"} />

        <span className="shrink-0 text-right font-mono whitespace-nowrap tabular-nums" title={numbers.title}>
          <span className={`inline-flex items-center justify-end gap-1.5 text-[12px] font-medium ${numbers.tone}`}>
            {numbers.baselineBadge !== null && (
              <span className="rounded bg-bg-sunken px-1.5 py-px font-sans text-[10.5px] font-normal text-fg-muted ring-1 ring-line ring-inset">
                {numbers.baselineBadge}
              </span>
            )}
            <span>{numbers.primary}</span>
          </span>
          <span className="block text-[10.5px] text-fg-faint">{numbers.secondary}</span>
        </span>

        {(reserveConfigSlot || onOpenConfig !== undefined || onSelect !== undefined) && (
          <span className="relative z-10 flex shrink-0 items-center">
            {onOpenConfig !== undefined ? (
              <button
                type="button"
                title={`${t("context.configureBudget")} (${row.anchor})`}
                aria-label={`${t("context.configureBudget")} · ${row.presentation.label}`}
                onClick={onOpenConfig}
                className="flex h-6 w-6 items-center justify-center rounded-md text-fg-faint opacity-60 transition-[opacity,color,background-color] group-hover:opacity-100 hover:bg-accent-soft hover:text-accent focus-visible:opacity-100"
              >
                <SlidersHorizontal size={12} />
              </button>
            ) : (
              reserveConfigSlot && <span aria-hidden className="inline-block h-6 w-6" />
            )}
            {onSelect !== undefined && (
              <ChevronRight
                aria-hidden
                size={14}
                className="ml-0.5 text-fg-faint transition-transform group-hover:translate-x-0.5 group-hover:text-fg-muted"
              />
            )}
          </span>
        )}
      </div>
    </div>
  );
}

type Translate = ReturnType<typeof useI18n>["t"];

function detailLine(row: SegmentRowModel, model: WindowModel, t: Translate): string {
  if (model.source === "live") {
    const parts: string[] = [];
    if (row.segment !== null) {
      const status = segmentStatusLine(row.segment);
      if (status !== null && !row.empty) parts.push(status);
    }
    if (row.baseline !== null) {
      parts.push(t("context.baselinePlus", { tokens: formatCompactTokens(row.baseline) }));
    }
    if (row.chars !== null) {
      parts.push(t("context.characterUsage", { count: row.chars.toLocaleString() }));
    }
    if (row.imageBytes !== null && row.imageBytes > 0) parts.push(formatBytes(row.imageBytes));
    return parts.join(" · ");
  }
  const ratio = row.targetRatio !== null ? Math.round(row.targetRatio * 100) : null;
  switch (row.kind) {
    case "pool":
      if (row.bound === "floor") {
        return t("context.plan.floor", { share: formatCompactTokens(row.poolShare ?? 0) });
      }
      if (row.bound === "cap") {
        return t("context.plan.cap", { share: formatCompactTokens(row.poolShare ?? 0) });
      }
      return ratio !== null ? t("context.plan.pool", { percent: ratio }) : "";
    case "fixed":
      if (row.missingCap) return t("context.plan.missingCap");
      return ratio !== null ? t("context.plan.fixed", { percent: ratio }) : "";
    default:
      return t("context.plan.actual");
  }
}

function rowNumbers(
  row: SegmentRowModel,
  model: WindowModel,
  t: Translate,
): { baselineBadge: string | null; primary: string; secondary: string; tone: string; title: string } {
  const reference = Math.max(1, model.window.reference);
  if (model.source === "live") {
    const tokens = row.tokens ?? 0;
    const value = row.meterValue ?? tokens;
    const nearCap = row.allocation !== null && row.allocation > 0 && value / row.allocation >= 0.85;
    return {
      baselineBadge:
        row.allocation !== null && row.baseline !== null
          ? t("context.baselineBadge", { tokens: formatCompactTokens(row.baseline) })
          : null,
      primary:
        row.allocation !== null
          ? `${formatCompactTokens(value)} / ${formatCompactTokens(row.allocation)}`
          : formatCompactTokens(tokens),
      secondary: row.share !== null ? formatRatio(row.share) : "",
      tone: nearCap ? "text-warning" : row.empty ? "text-fg-faint" : "text-fg",
      title: `${tokens.toLocaleString()} tokens · ${t("context.windowShareTitle", {
        percent: formatRatio(tokens / reference),
      })}`,
    };
  }
  if (row.allocation === null) {
    return {
      baselineBadge: null,
      primary: row.missingCap ? "—" : t("context.plan.actualShort"),
      secondary: "",
      tone: row.missingCap ? "text-warning" : "text-fg-faint",
      title: "",
    };
  }
  return {
    baselineBadge: null,
    primary: `${row.kind === "pool" ? "≈ " : ""}${formatCompactTokens(row.allocation)}`,
    secondary: formatRatio(row.allocation / reference),
    tone: row.bound === "floor" ? "text-warning" : "text-fg",
    title: `${row.allocation.toLocaleString()} tokens · ${t("context.windowShareTitle", {
      percent: formatRatio(row.allocation / reference),
    })}`,
  };
}

/** Dual-watermark meter: fill = current, end = allocation, tick = reclaim target. */
export function BudgetMeter({ row, live }: { row: SegmentRowModel; live: boolean }): ReactElement {
  const { t } = useI18n();
  if (row.allocation === null || row.allocation <= 0) {
    return <span aria-hidden className="hidden w-20 shrink-0 sm:block" />;
  }
  const baseline = live ? (row.baseline ?? 0) : 0;
  const scale = baseline + row.allocation;
  const value = live ? (row.meterValue ?? 0) : row.allocation;
  const over = live && value > row.allocation;
  const baselinePct = (baseline / scale) * 100;
  const fillPct = Math.min(100 - baselinePct, (Math.min(value, row.allocation) / scale) * 100);
  const targetPct = row.target !== null ? ((baseline + row.target) / scale) * 100 : null;
  return (
    <span
      className="relative hidden h-1.5 w-20 shrink-0 sm:block"
      title={t("context.meterTitle", {
        value: formatCompactTokens(value),
        max: formatCompactTokens(row.allocation),
        target: row.target !== null ? formatCompactTokens(row.target) : "—",
      })}
    >
      <span className="ctx-track absolute inset-0 flex overflow-hidden rounded-full">
        {baselinePct > 0 && (
          <span
            style={{ width: `${baselinePct}%` }}
            className="h-full shrink-0 border-r border-bg-elev bg-fg-faint/45"
          />
        )}
        <span
          style={{ width: `${fillPct}%` }}
          className={`ctx-lane h-full shrink-0 ${
            over ? "bg-warning" : live ? "ctx-lane-solid" : row.kind === "fixed" ? "ctx-lane-outline" : "ctx-lane-solid opacity-80"
          }`}
        />
      </span>
      {targetPct !== null && (
        <span
          aria-hidden
          style={{ left: `${targetPct}%` }}
          className="absolute -top-[3px] -bottom-[3px] w-px -translate-x-1/2 bg-fg/60"
        />
      )}
    </span>
  );
}

function PlannedNotes({ model }: { model: WindowModel }): ReactElement {
  const { t } = useI18n();
  const text = (note: PlannedNote): string => {
    switch (note) {
      case "estimate":
        return t("context.note.estimate");
      case "overcommit":
        return t("context.note.overcommit", {
          tokens: formatCompactTokens(model.pool?.overcommit ?? 0),
        });
      case "missingCap":
        return t("context.note.missingCap");
      case "pendingApply":
        return t("context.note.pendingApply");
      case "routingDrafted":
        return t("context.note.routingDrafted");
    }
  };
  return (
    <ul className="space-y-1 rounded-xl border border-dashed border-line px-3 py-2.5 text-[11.5px] leading-5 text-fg-muted">
      {model.notes.map((note) => {
        const warn = note === "overcommit" || note === "missingCap";
        return (
          <li key={note} className={`flex gap-2 ${warn ? "text-warning" : ""}`}>
            {warn ? (
              <AlertTriangle size={12} className="mt-1 shrink-0" />
            ) : (
              <Info size={12} className="mt-1 shrink-0 text-fg-faint" />
            )}
            <span>{text(note)}</span>
          </li>
        );
      })}
    </ul>
  );
}
