import { useI18n } from "../../i18n";
/**
 * Luminous × Delta Context Window Breakdown (`reference/design/delta-context.png`).
 *
 * Shared between the Context Drawer (`OverviewPanel`) and `Settings -> ContextPage`.
 * Renders:
 * 1. Dual-anchor telemetry header (`used / window` + `Compact at X (80%)`)
 * 2. Multi-segment horizontal proportion bar with diagonal-hatched Reserved
 *    zone and crisp vertical compaction trigger tick
 * 3. Slot-grouped segment breakdown rows with 3px vertical color bars, budget
 *    mode pills, calm compaction summaries, expandable protected-baseline vs
 *    dynamic sub-rows (for `Home`), and optional owner settings jump buttons.
 *
 * Layout note: the top summary card uses `<div role="region">` while slot
 * groups use `<section>` with the segment row button first in DOM order so
 * inspector navigation and Playwright selectors target segments deterministically.
 */

import { useState, type ReactElement } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ChevronDown,
  ChevronRight,
  Layers,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";

import type { ContextOverview, SegmentView } from "../../api/v2/types";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import {
  budgetModeLabel,
  formatCompactTokens,
  formatWindowShare,
  groupBySlot,
  segmentColorClass,
  segmentStatusLine,
  shapeLabel,
} from "./segments";

export function ContextWindowBreakdown({
  overview,
  onSelectSegment,
  onOpenConfigPath,
}: {
  overview: ContextOverview;
  /** Primary row action (e.g. push SegmentPanel in the Context drawer). */
  onSelectSegment?: (segment: SegmentView) => void;
  /** Optional jump to the owning Settings page for `segment.budget.config_path`. */
  onOpenConfigPath?: (configPath: string) => void;
}): ReactElement {
  const { t } = useI18n();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
    () => new Set(["home"]),
  );

  const win = overview.window;
  const refTokens = Math.max(1, win.reference_window_tokens);
  const usedPct = Math.min(100, (win.used_message_tokens / refTokens) * 100);
  const triggerPct = Math.min(100, Math.max(0, win.trigger_ratio * 100));
  const reservedPct = Math.max(
    0,
    Math.min(100 - usedPct, (win.reserved_overhead_tokens / refTokens) * 100),
  );
  const nearTrigger =
    win.used_message_tokens + win.reserved_overhead_tokens >= win.trigger_tokens;

  const groups = groupBySlot(overview.segments);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-3.5">
      {/* Top Window Telemetry Card (div, never section, so slot sections stay first) */}
      <div
        role="region"
        aria-label={t("context.windowHeading")}
        className="rounded-xl border border-line bg-bg-elev p-3.5 shadow-xs"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-mono text-[18px] font-semibold tracking-tight text-fg tabular-nums">
              {formatCompactTokens(win.used_message_tokens)}
            </span>
            <span className="font-mono text-[12.5px] text-fg-faint tabular-nums">
              / {formatCompactTokens(win.reference_window_tokens)}
            </span>
            <Badge tone={nearTrigger ? "yellow" : "accent"} className="font-mono tabular-nums">
              {formatWindowShare(win.used_message_tokens, refTokens)}
            </Badge>
            <span
              className="text-[11px] text-fg-faint"
              title={`${win.used_message_tokens.toLocaleString()} / ${win.reference_window_tokens.toLocaleString()} (${overview.measurement})`}
            >
              {t("context.estimatedTokensHint")}
            </span>
          </div>

          <div
            className={`font-mono text-[11.5px] font-medium tabular-nums ${
              nearTrigger ? "text-warning" : "text-fg-muted"
            }`}
            title={`${win.trigger_tokens.toLocaleString()} tokens`}
          >
            {t("context.compactAt", {
              tokens: formatCompactTokens(win.trigger_tokens),
              percent: Math.round(win.trigger_ratio * 100),
            })}
          </div>
        </div>

        {/* Multi-segment Horizontal Window Bar + Hatched Reserved + Trigger Tick */}
        <div className="relative mt-2.5">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-bg-sunken ring-1 ring-inset ring-line/70">
            {overview.segments.map((segment) => {
              if (segment.tokens <= 0) return null;
              const widthPct = Math.max(0.4, (segment.tokens / refTokens) * 100);
              const active = hoveredId === segment.id;
              const dimmed = hoveredId !== null && !active;
              return (
                <div
                  key={segment.id}
                  onMouseEnter={() => setHoveredId(segment.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  style={{ width: `${widthPct}%` }}
                  title={`${segment.id}: ${segment.tokens.toLocaleString()} tokens (${formatWindowShare(segment.tokens, refTokens)})`}
                  className={`h-full shrink-0 border-r border-bg-elev/40 transition-[width,opacity,filter] duration-300 ease-[var(--ease-calm)] last:border-r-0 ${segmentColorClass(segment)} ${
                    dimmed
                      ? "opacity-35"
                      : active
                        ? "opacity-100 brightness-110"
                        : "opacity-90"
                  }`}
                />
              );
            })}
            {reservedPct > 0 && (
              <div
                style={{
                  width: `${reservedPct}%`,
                  backgroundImage:
                    "repeating-linear-gradient(135deg, var(--line-strong) 0px, var(--line-strong) 2px, transparent 2px, transparent 6px)",
                }}
                title={`${t("context.reservedShort", { tokens: win.reserved_overhead_tokens.toLocaleString() })}`}
                className="h-full shrink-0 opacity-65 transition-opacity duration-200"
              />
            )}
          </div>

          {/* Crisp vertical compaction threshold tick */}
          <div
            style={{ left: `${triggerPct}%` }}
            title={t("context.compactAt", {
              tokens: win.trigger_tokens.toLocaleString(),
              percent: Math.round(win.trigger_ratio * 100),
            })}
            className="pointer-events-none absolute -top-1 -bottom-1 w-[2px] -translate-x-1/2 rounded-full bg-fg/80 shadow-xs"
          />
        </div>

        {/* Window Ledger Subline */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[11px] text-fg-faint">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <span
                className="inline-block h-2 w-2 rounded-xs border border-line-strong"
                style={{
                  backgroundImage:
                    "repeating-linear-gradient(135deg, var(--line-strong) 0px, var(--line-strong) 1.5px, transparent 1.5px, transparent 4px)",
                }}
              />
              {t("context.reservedShort", {
                tokens: formatCompactTokens(win.reserved_overhead_tokens),
              })}
            </span>
            <span>·</span>
            <span>
              {t("context.baselineShort", {
                tokens: formatCompactTokens(win.fixed_baseline_tokens),
              })}
            </span>
            <span>·</span>
            <span className="text-fg-muted">
              {t("context.elasticPoolShort", {
                tokens: formatCompactTokens(win.elastic_pool_tokens),
              })}
            </span>
          </div>
          {overview.day && (
            <span className="font-mono text-[10.5px]">
              {overview.day}
            </span>
          )}
        </div>
      </div>

      {/* Slot-grouped Segment Breakdown */}
      {groups.length === 0 ? (
        <EmptyState
          icon={<Layers size={26} />}
          title={t("context.segmentsInstalled")}
          description={t("context.turnInstalledAnyContextSegmentsYet")}
        />
      ) : (
        groups.map((group) => (
          <section key={group.slot} className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <h3 className="text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
                {group.label}
              </h3>
              <span className="font-mono text-[11px] text-fg-faint tabular-nums">
                {formatCompactTokens(group.totalTokens)} ·{" "}
                {formatWindowShare(group.totalTokens, refTokens)}
              </span>
            </div>

            <div className="space-y-1.5">
              {group.segments.map((segment) => (
                <SegmentBreakdownRow
                  key={segment.id}
                  segment={segment}
                  windowTokens={refTokens}
                  highlighted={hoveredId === segment.id}
                  expanded={expandedIds.has(segment.id)}
                  onHover={(active) => setHoveredId(active ? segment.id : null)}
                  onToggleExpand={() => toggleExpand(segment.id)}
                  onSelect={
                    onSelectSegment !== undefined
                      ? () => onSelectSegment(segment)
                      : undefined
                  }
                  onOpenConfig={
                    onOpenConfigPath !== undefined &&
                    segment.budget.config_path !== null
                      ? () => onOpenConfigPath(segment.budget.config_path!)
                      : undefined
                  }
                />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function SegmentBreakdownRow({
  segment,
  windowTokens,
  highlighted,
  expanded,
  onHover,
  onToggleExpand,
  onSelect,
  onOpenConfig,
}: {
  segment: SegmentView;
  windowTokens: number;
  highlighted: boolean;
  expanded: boolean;
  onHover: (active: boolean) => void;
  onToggleExpand: () => void;
  onSelect?: () => void;
  onOpenConfig?: () => void;
}): ReactElement {
  const { t } = useI18n();
  const reducedMotion = useReducedMotion();
  const status = segmentStatusLine(segment);
  const empty =
    segment.tokens === 0 &&
    segment.chars === 0 &&
    segment.root_refs.length === 0 &&
    segment.loaded_refs.length === 0;

  const hasBaselineSplit =
    segment.compaction.baseline_tokens !== null &&
    segment.compaction.baseline_tokens > 0 &&
    segment.compaction.dynamic_tokens !== null;

  const effectiveMax = segment.budget.effective_max_tokens;
  const comparableTokens = hasBaselineSplit
    ? (segment.compaction.dynamic_tokens ?? segment.tokens)
    : segment.tokens;
  const nearCap =
    effectiveMax !== null &&
    effectiveMax > 0 &&
    comparableTokens / effectiveMax >= 0.85;

  const content = (
    <>
      <span
        className={`h-7 w-[3px] shrink-0 rounded-full ${segmentColorClass(segment)} ${
          empty ? "opacity-35" : "opacity-90"
        }`}
      />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-[12.5px] font-medium text-fg">
            {segment.id}
          </span>
          <Badge>{shapeLabel(segment.shape)}</Badge>
          <Badge
            tone={
              segment.budget.mode === "pool_share"
                ? "accent"
                : segment.budget.mode === "fixed"
                  ? "blue"
                  : "gray"
            }
          >
            {budgetModeLabel(segment.budget)}
          </Badge>
          {segment.compaction.summary !== "" && (
            <Badge tone="teal" className="max-w-full truncate">
              <Sparkles size={10} className="shrink-0" />
              <span className="truncate">{segment.compaction.summary}</span>
            </Badge>
          )}
          {empty && <Badge tone="gray">{t("common.empty")}</Badge>}
        </span>
        <span className="mt-0.5 block truncate text-[11px] text-fg-faint">
          {status !== null && !empty ? `${status} · ` : ""}
          {t("context.characterUsage", {
            count: segment.chars.toLocaleString(),
          })}
          {segment.image_bytes > 0
            ? ` · ${(segment.image_bytes / 1024).toFixed(1)} KB`
            : ""}
        </span>
      </span>
      <span className="shrink-0 text-right font-mono tabular-nums">
        <span
          className={`block text-[12px] font-medium ${
            nearCap ? "text-warning" : empty ? "text-fg-faint" : "text-fg"
          }`}
          title={
            effectiveMax !== null
              ? `${segment.tokens.toLocaleString()} / ${effectiveMax.toLocaleString()} tokens`
              : `${segment.tokens.toLocaleString()} tokens`
          }
        >
          {effectiveMax !== null && !hasBaselineSplit
            ? `${formatCompactTokens(segment.tokens)} / ${formatCompactTokens(effectiveMax)}`
            : formatCompactTokens(segment.tokens)}
        </span>
        <span className="block text-[10.5px] text-fg-faint">
          {formatWindowShare(segment.tokens, windowTokens)}
        </span>
      </span>
      {onSelect !== undefined && (
        <ChevronRight size={14} className="shrink-0 text-fg-faint" />
      )}
    </>
  );

  return (
    <div
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      className={`rounded-xl border bg-bg-elev transition-colors ${
        highlighted
          ? "border-accent/60 bg-hover/60"
          : "border-line hover:border-line-strong"
      }`}
    >
      <div className="flex items-center gap-1 pr-2">
        {onSelect !== undefined ? (
          <button
            type="button"
            onClick={onSelect}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl py-2 pl-2.5 pr-1 text-left transition-colors hover:bg-hover/60"
          >
            {content}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2.5 py-2 pl-2.5 pr-1">
            {content}
          </div>
        )}

        {hasBaselineSplit && (
          <button
            type="button"
            aria-label={segment.id}
            aria-expanded={expanded}
            onClick={onToggleExpand}
            className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md border border-line/70 bg-bg-sunken/70 px-1.5 font-mono text-[10.5px] text-fg-muted transition-colors hover:border-line-strong hover:bg-hover hover:text-fg"
          >
            <Layers size={10} className="text-domain-home" />
            <span>2</span>
            <ChevronDown
              size={11}
              className={`transition-transform duration-200 ${expanded ? "rotate-0" : "-rotate-90"}`}
            />
          </button>
        )}

        {onOpenConfig !== undefined && (
          <button
            type="button"
            title={`${t("context.configureBudget")} (${segment.budget.config_path})`}
            aria-label={`${t("context.configureBudget")} ${segment.id}`}
            onClick={onOpenConfig}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-faint transition-colors hover:bg-accent-soft hover:text-accent"
          >
            <SlidersHorizontal size={12} />
          </button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {hasBaselineSplit && expanded && (
          <motion.div
            initial={reducedMotion ? false : { height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={reducedMotion ? undefined : { height: 0, opacity: 0 }}
            transition={{
              duration: reducedMotion ? 0 : 0.22,
              ease: [0.22, 0.9, 0.3, 1],
            }}
            className="overflow-hidden"
          >
            <div className="space-y-1 border-t border-line/60 bg-bg-sunken/50 px-3 py-2 text-[11.5px]">
              <div className="flex items-center justify-between gap-2 pl-2">
                <span className="flex min-w-0 items-center gap-1.5 text-fg-muted">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-fg-faint" />
                  <span className="truncate">
                    {t("context.protectedBaselineSubrow")}
                  </span>
                  <Badge tone="gray">{t("context.protectedBadge")}</Badge>
                </span>
                <span className="shrink-0 font-mono text-[11px] text-fg-muted tabular-nums">
                  {formatCompactTokens(segment.compaction.baseline_tokens ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 pl-2">
                <span className="flex min-w-0 items-center gap-1.5 text-fg-muted">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-domain-home" />
                  <span className="truncate">
                    {t("context.dynamicTopsSubrow")}
                  </span>
                  {segment.budget.target_ratio !== null && (
                    <span className="shrink-0 text-[10.5px] text-fg-faint">
                      ({t("context.targetRatioHint", {
                        percent: Math.round(segment.budget.target_ratio * 100),
                      })})
                    </span>
                  )}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-fg-muted tabular-nums">
                  {effectiveMax !== null
                    ? `${formatCompactTokens(segment.compaction.dynamic_tokens ?? 0)} / ${formatCompactTokens(effectiveMax)}`
                    : formatCompactTokens(
                        segment.compaction.dynamic_tokens ?? 0,
                      )}
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
