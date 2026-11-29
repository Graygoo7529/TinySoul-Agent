import { t, effectiveLocale, type Locale } from "../../i18n";
/**
 * Pure view-model helpers of the Context drawer and window breakdown (plan §8/P04).
 *
 * Renderers are driven by the segment `shape`/`capabilities`/`budget`
 * descriptors — never guessed from the segment id or owner name. Ref routing
 * follows the ref owner prefix (`home:`/`memory:`/`session:`/`turn:`/`workspace:`/
 * `workspace_archive:`), matching the reading-route contract.
 */

import type { SegmentBudgetView, SegmentView } from "../../api/v2/types";

export type ContextSlot = "background" | "trace" | "working";

const SLOT_ORDER: ContextSlot[] = ["background", "trace", "working"];

export interface SlotGroup {
  slot: string;
  label: string;
  segments: SegmentView[];
  totalTokens: number;
}

/** Group segments into Background/Trace/Working buckets, preserving order. */
export function groupBySlot(
  segments: SegmentView[],
  locale: Locale = effectiveLocale(),
): SlotGroup[] {
  const groups = new Map<string, SegmentView[]>();
  for (const segment of segments) {
    const list = groups.get(segment.slot) ?? [];
    list.push(segment);
    groups.set(segment.slot, list);
  }
  const ordered: SlotGroup[] = [];
  for (const slot of SLOT_ORDER) {
    const list = groups.get(slot);
    if (list !== undefined) {
      ordered.push({
        slot,
        label: slotLabel(slot, locale),
        segments: list,
        totalTokens: list.reduce((sum, item) => sum + item.tokens, 0),
      });
      groups.delete(slot);
    }
  }
  for (const [slot, list] of groups) {
    ordered.push({
      slot,
      label: slotLabel(slot, locale),
      segments: list,
      totalTokens: list.reduce((sum, item) => sum + item.tokens, 0),
    });
  }
  return ordered;
}

export function slotLabel(slot: string, locale: Locale = effectiveLocale()): string {
  switch (slot) {
    case "background":
      return t("context.slot.background", undefined, locale);
    case "trace":
      return t("context.slot.trace", undefined, locale);
    case "working":
      return t("context.slot.working", undefined, locale);
    default:
      return slot;
  }
}

export function shapeLabel(shape: string): string {
  switch (shape) {
    case "state":
      return "State";
    case "heap":
      return "Heap";
    case "stack":
      return "Stack";
    case "map":
      return "Map";
    default:
      return shape;
  }
}

/** Compact human-readable token count (`140.2k`, `1M`, `699`). */
export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return Number.isInteger(millions) ? `${millions}M` : `${millions.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const thousands = tokens / 1_000;
    return thousands >= 100
      ? `${Math.round(thousands)}k`
      : `${thousands.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(Math.round(tokens));
}

/** Format a window ratio (`0.334` → `"33.4%"`, tiny positive → `"<0.1%"`). */
export function formatWindowShare(tokens: number, windowTokens: number): string {
  if (tokens <= 0 || windowTokens <= 0) return "0%";
  const pct = (tokens / windowTokens) * 100;
  if (pct < 0.1) return "<0.1%";
  if (pct >= 10) return `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  return `${pct.toFixed(1)}%`;
}

export function budgetModeLabel(
  budget: SegmentBudgetView,
  locale: Locale = effectiveLocale(),
): string {
  switch (budget.mode) {
    case "pool_share":
      return t(
        "context.budgetPool",
        { percent: Math.round((budget.pool_share ?? 0) * 100) },
        locale,
      );
    case "fixed":
      return budget.global_reclaim
        ? t("context.budgetFixed", undefined, locale)
        : t("context.budgetFixedExempt", undefined, locale);
    case "exempt_unbounded":
      return t("context.budgetExempt", undefined, locale);
    default:
      return budget.mode;
  }
}

/** Semantic Luminous color bar class for a segment slice and row pill. */
export function segmentColorClass(segment: SegmentView): string {
  if (segment.owner === "home") return "bg-domain-home";
  if (segment.owner === "memory") return "bg-domain-memory";
  if (segment.owner === "workspace") return "bg-domain-workspace";
  if (segment.owner === "session") return "bg-info";
  if (segment.slot === "trace") return "bg-accent";
  if (segment.owner === "jobs") return "bg-domain-execution";
  if (segment.owner === "subagent") return "bg-domain-maintenance";
  if (segment.slot === "working") return "bg-success";
  return "bg-fg-faint";
}

/** The segment declares the inspect read route (context/inspect). */
export function canInspect(segment: SegmentView): boolean {
  return segment.capabilities.includes("inspect");
}

/** The segment declares deterministic locate-in-scope queries. */
export function canQuery(segment: SegmentView): boolean {
  return segment.capabilities.includes("query");
}

export interface HeapRefPartition {
  /** Refs whose content is part of the installed segment body. */
  installed: string[];
  /** Declared but not loaded into the installed body. */
  available: string[];
  /** Model-side display-protected refs (details section only). */
  protectedRefs: string[];
}

/** Partition a segment's declared refs by installed/available state. */
export function partitionHeapRefs(segment: SegmentView): HeapRefPartition {
  const installed = segment.loaded_refs;
  const installedSet = new Set(installed);
  return {
    installed,
    available: segment.available_refs.filter((ref) => !installedSet.has(ref)),
    protectedRefs: segment.protected_refs,
  };
}

export type RefOwner =
  | "home"
  | "memory"
  | "session"
  | "trace"
  | "workspace"
  | "web"
  | "other";

/** Classify a ref by its owner prefix; decides the read route. */
export function classifyRef(ref: string): RefOwner {
  if (ref.startsWith("home:")) return "home";
  if (ref.startsWith("memory:")) return "memory";
  if (ref.startsWith("session:")) return "session";
  if (ref.startsWith("turn:")) return "trace";
  if (ref.startsWith("workspace:") || ref.startsWith("workspace_archive:")) {
    return "workspace";
  }
  if (ref.startsWith("http://") || ref.startsWith("https://")) return "web";
  return "other";
}

/** Token-first usage line with secondary character and inline image byte counts. */
export function usageLine(
  segment: SegmentView,
  locale: Locale = effectiveLocale(),
): string {
  const parts = [
    t("context.tokenUsage", { count: segment.tokens.toLocaleString(locale) }, locale),
    t("context.characterUsage", { count: segment.chars.toLocaleString(locale) }, locale),
  ];
  if (segment.image_bytes > 0) {
    parts.push(
      t("context.imageUsage", { size: formatBytes(segment.image_bytes) }, locale),
    );
  }
  return parts.join(" · ");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** One-line shape-aware status for the overview row. */
export function segmentStatusLine(
  segment: SegmentView,
  locale: Locale = effectiveLocale(),
): string | null {
  if (
    segment.tokens === 0 &&
    segment.chars === 0 &&
    segment.root_refs.length === 0 &&
    segment.loaded_refs.length === 0
  ) {
    return t("common.empty", undefined, locale);
  }
  switch (segment.shape) {
    case "heap": {
      const partition = partitionHeapRefs(segment);
      return t(
        "context.heapStatus",
        {
          installed: partition.installed.length,
          available: partition.available.length,
        },
        locale,
      );
    }
    case "stack":
    case "map":
      return segment.root_refs.length > 0
        ? t("context.rootRefs", { count: segment.root_refs.length }, locale)
        : null;
    default:
      return segment.loaded_refs.length > 0
        ? t("context.loadedCount", { count: segment.loaded_refs.length }, locale)
        : null;
  }
}
