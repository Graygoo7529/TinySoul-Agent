/**
 * WindowModel: one view model for both Context window views.
 *
 * - live:    an installed Overview of an active Turn — actual usage.
 * - planned: the activated scenario layout (`GET /v2/config/context`) with
 *            saved + draft values substituted through `budget.config` —
 *            a configured allocation estimate, never an occupancy.
 *
 * The planned arithmetic mirrors the segment budget rule of
 * docs/design/context.md once, here: the elastic pool is the trigger line
 * minus reserved overhead minus fixed baselines; pool weights normalize over
 * the scenario's installed `pool_share` segments; floors and caps bound each
 * share. Fixed segments are counted at their caps; exempt segments and Home's
 * protected baseline are only known at runtime and are left out (see notes).
 */

import { t, effectiveLocale, type Locale } from "../../../i18n";
import type {
  ConfigScenario,
  ContextLayout,
  ContextLayoutSegment,
  ContextOverview,
  JsonValue,
  SegmentBudgetConfig,
  SegmentBudgetMode,
  SegmentView,
} from "../../../api/v2/types";
import type { BadgeTone } from "../../../components/ui/Badge";
import { slotLabel } from "../segments";
import { segmentPresentation, type SegmentPresentation } from "./segmentPresentation";

export type WindowSource = "live" | "planned";

/** How a segment's quota is decided. */
export type AllocationKind = "pool" | "fixed" | "actual";

export interface SegmentRowModel {
  id: string;
  owner: string;
  slot: string;
  shape: string;
  presentation: SegmentPresentation;
  mode: SegmentBudgetMode;
  kind: AllocationKind;
  badge: { text: string; tone: BadgeTone };
  /** Settings jump target (`budget.config.mode ?? max_tokens`), or null. */
  anchor: string | null;
  /** live: installed tokens; planned: null. */
  tokens: number | null;
  /** live: tokens / used message tokens (0..1); planned: null. */
  share: number | null;
  /** live: resolved effective max; planned: cap or pool allocation estimate. */
  allocation: number | null;
  /** Reclaim target in tokens (allocation × target_ratio). */
  target: number | null;
  targetRatio: number | null;
  /** live: protected baseline when > 0 (shown as a meter prefix). */
  baseline: number | null;
  /** live: the value compared against the allocation (dynamic part when split). */
  meterValue: number | null;
  /** planned pool: share before floor/cap, and which bound decided it. */
  poolShare: number | null;
  bound: "floor" | "cap" | null;
  /** Pool weight normalized over the scenario's pool segments (0..1). */
  normalizedShare: number | null;
  /** planned: the activated layout's declared cap and weight (seed values). */
  declared: { max: number | null; poolShare: number | null } | null;
  /** planned fixed mode without a cap (the backend will reject it). */
  missingCap: boolean;
  /** Compaction summary reported by the owner ("" when none). */
  summary: string;
  empty: boolean;
  chars: number | null;
  imageBytes: number | null;
  /** The live segment, for drill-down; null in planned rows. */
  segment: SegmentView | null;
}

export interface SlotGroupModel {
  slot: string;
  label: string;
  rows: SegmentRowModel[];
  /** live: Σ tokens; planned: Σ known allocations. */
  total: number;
}

export type PlannedNote =
  | "estimate"
  | "overcommit"
  | "pendingApply"
  | "routingDrafted"
  | "missingCap";

export interface WindowModel {
  source: WindowSource;
  scenario: ConfigScenario | null;
  generationId: string;
  window: {
    reference: number;
    configLimit: number | null;
    modelLimit: number | null;
    trigger: number;
    triggerRatio: number;
    reserved: number;
    /** live only. */
    used: number | null;
    fixedBaseline: number | null;
    elasticPool: number | null;
  };
  groups: SlotGroupModel[];
  /** planned only. */
  pool: {
    estimate: number;
    fixedCaps: number;
    allocated: number;
    overcommit: number;
    unallocated: number;
  } | null;
  notes: PlannedNote[];
}

const SLOT_ORDER = ["background", "trace", "working"];

/** Settings jump anchor of a budget declaration. */
export function budgetAnchor(config: SegmentBudgetConfig | null | undefined): string | null {
  return config?.mode ?? config?.max_tokens ?? null;
}

function kindOf(mode: SegmentBudgetMode): AllocationKind {
  return mode === "pool_share" ? "pool" : mode === "fixed" ? "fixed" : "actual";
}

function badgeFor(
  mode: SegmentBudgetMode,
  normalizedShare: number | null,
  globalReclaim: boolean,
  locale: Locale,
): { text: string; tone: BadgeTone } {
  switch (mode) {
    case "pool_share":
      return {
        text: t("context.budgetPool", { percent: Math.round((normalizedShare ?? 0) * 100) }, locale),
        tone: "accent",
      };
    case "fixed":
      return {
        text: globalReclaim
          ? t("context.budgetFixed", undefined, locale)
          : t("context.budgetFixedExempt", undefined, locale),
        tone: "blue",
      };
    case "exempt_unbounded":
      return { text: t("context.budgetExempt", undefined, locale), tone: "gray" };
    default:
      return { text: mode, tone: "gray" };
  }
}

function groupRows(
  rows: SegmentRowModel[],
  total: (row: SegmentRowModel) => number,
  locale: Locale,
): SlotGroupModel[] {
  const bySlot = new Map<string, SegmentRowModel[]>();
  for (const row of rows) {
    const list = bySlot.get(row.slot) ?? [];
    list.push(row);
    bySlot.set(row.slot, list);
  }
  const slots = [
    ...SLOT_ORDER.filter((slot) => bySlot.has(slot)),
    ...[...bySlot.keys()].filter((slot) => !SLOT_ORDER.includes(slot)),
  ];
  return slots.map((slot) => {
    const list = bySlot.get(slot) ?? [];
    return {
      slot,
      label: slotLabel(slot, locale),
      rows: list,
      total: list.reduce((sum, row) => sum + total(row), 0),
    };
  });
}

// ---------------------------------------------------------------------------
// live
// ---------------------------------------------------------------------------

/** One live row; `used`/`weightTotal` are null when shown outside an overview. */
export function liveSegmentRow(
  segment: SegmentView,
  context: { used: number | null; weightTotal: number | null },
  locale: Locale = effectiveLocale(),
): SegmentRowModel {
  const budget = segment.budget;
  const baseline =
    segment.compaction.baseline_tokens !== null && segment.compaction.baseline_tokens > 0
      ? segment.compaction.baseline_tokens
      : null;
  const normalized =
    budget.pool_share !== null
      ? context.weightTotal !== null && context.weightTotal > 0
        ? budget.pool_share / context.weightTotal
        : budget.pool_share
      : null;
  return {
    id: segment.id,
    owner: segment.owner,
    slot: segment.slot,
    shape: segment.shape,
    presentation: segmentPresentation(segment, locale),
    mode: budget.mode,
    kind: kindOf(budget.mode),
    badge: badgeFor(budget.mode, normalized, budget.global_reclaim, locale),
    anchor: budgetAnchor(budget.config),
    tokens: segment.tokens,
    share:
      context.used !== null && context.used > 0 ? segment.tokens / context.used : null,
    allocation: budget.effective_max_tokens,
    target: budget.target_tokens,
    targetRatio: budget.target_ratio,
    baseline,
    meterValue:
      baseline !== null
        ? (segment.compaction.dynamic_tokens ?? segment.tokens)
        : segment.tokens,
    poolShare: null,
    bound: null,
    normalizedShare: budget.mode === "pool_share" ? normalized : null,
    declared: null,
    missingCap: false,
    summary: segment.compaction.summary,
    empty:
      segment.tokens === 0 &&
      segment.chars === 0 &&
      segment.root_refs.length === 0 &&
      segment.loaded_refs.length === 0,
    chars: segment.chars,
    imageBytes: segment.image_bytes,
    segment,
  };
}

export function overviewWeightTotal(overview: ContextOverview): number {
  return overview.segments.reduce(
    (sum, segment) =>
      segment.budget.mode === "pool_share" ? sum + (segment.budget.pool_share ?? 0) : sum,
    0,
  );
}

export function liveWindowModel(
  overview: ContextOverview,
  locale: Locale = effectiveLocale(),
): WindowModel {
  const used = overview.window.used_message_tokens;
  const weightTotal = overviewWeightTotal(overview);
  const rows = overview.segments.map((segment) =>
    liveSegmentRow(segment, { used, weightTotal }, locale),
  );
  return {
    source: "live",
    scenario: overview.scenario ?? null,
    generationId: overview.generation_id,
    window: {
      reference: overview.window.reference_window_tokens,
      configLimit: null,
      modelLimit: null,
      trigger: overview.window.trigger_tokens,
      triggerRatio: overview.window.trigger_ratio,
      reserved: overview.window.reserved_overhead_tokens,
      used,
      fixedBaseline: overview.window.fixed_baseline_tokens,
      elasticPool: overview.window.elastic_pool_tokens,
    },
    groups: groupRows(rows, (row) => row.tokens ?? 0, locale),
    pool: null,
    notes: [],
  };
}

// ---------------------------------------------------------------------------
// planned
// ---------------------------------------------------------------------------

/** Saved + draft value of one config path, as the planned model needs it. */
export type ConfigValue =
  | { kind: "value"; value: JsonValue }
  | { kind: "deleted" }
  | { kind: "absent" };

export type ConfigReader = (path: string) => ConfigValue;

/** Context-owned window fields the planned model substitutes. */
export const WINDOW_PATHS = {
  maxWindow: "context.max_window_tokens",
  reserved: "context.reserved_overhead_tokens",
  triggerRatio: "context.compression_trigger_ratio",
} as const;

export interface PlannedOptions {
  /** saved ≠ active: the estimate describes configuration not yet applied. */
  pendingApply?: boolean;
  /** Drafts touch task chains or models: the model window stays the active one. */
  routingDrafted?: boolean;
}

function readNumber(read: ConfigReader, path: string | undefined, fallback: number | null): number | null {
  if (path === undefined) return fallback;
  const value = read(path);
  if (value.kind === "value" && typeof value.value === "number" && Number.isFinite(value.value)) {
    return value.value;
  }
  return fallback;
}

function readOptionalCap(
  read: ConfigReader,
  path: string | undefined,
  deletable: boolean,
  fallback: number | null,
): number | null {
  if (path === undefined) return fallback;
  const value = read(path);
  if (deletable && value.kind === "deleted") return null;
  return readNumber(read, path, fallback);
}

function readMode(read: ConfigReader, path: string | undefined, fallback: SegmentBudgetMode): SegmentBudgetMode {
  if (path === undefined) return fallback;
  const value = read(path);
  return value.kind === "value" && (value.value === "fixed" || value.value === "pool_share")
    ? value.value
    : fallback;
}

interface PlannedSpec {
  segment: ContextLayoutSegment;
  mode: SegmentBudgetMode;
  max: number | null;
  share: number;
  min: number;
  ratio: number | null;
}

function plannedSpec(segment: ContextLayoutSegment, read: ConfigReader): PlannedSpec {
  const spec = segment.budget;
  const config = spec.config ?? {};
  const mode = readMode(read, config.mode, spec.mode);
  return {
    segment,
    mode,
    max: readOptionalCap(read, config.max_tokens, config.mode !== undefined, spec.max_tokens),
    share: readNumber(read, config.pool_share, spec.pool_share) ?? 0,
    min: readNumber(read, config.min_tokens, spec.min_tokens) ?? 0,
    ratio: mode === "exempt_unbounded" ? null : readNumber(read, config.target_ratio, spec.target_ratio),
  };
}

export function plannedWindowModel(
  layout: ContextLayout,
  read: ConfigReader,
  options: PlannedOptions = {},
  locale: Locale = effectiveLocale(),
): WindowModel {
  const win = layout.window;
  const capValue = read(WINDOW_PATHS.maxWindow);
  const configLimit =
    capValue.kind === "deleted"
      ? null
      : capValue.kind === "value" && typeof capValue.value === "number"
        ? capValue.value
        : win.config_limit_tokens;
  const limits = [configLimit, win.model_limit_tokens].filter(
    (value): value is number => value !== null && value > 0,
  );
  const reference = limits.length > 0 ? Math.min(...limits) : win.reference_window_tokens;
  const triggerRatio = readNumber(read, WINDOW_PATHS.triggerRatio, win.trigger_ratio) ?? win.trigger_ratio;
  const reserved = readNumber(read, WINDOW_PATHS.reserved, win.reserved_overhead_tokens) ?? 0;
  const trigger = Math.floor(reference * triggerRatio);

  const specs = layout.segments.map((segment) => plannedSpec(segment, read));
  const fixedCaps = specs.reduce(
    (sum, spec) => (spec.mode === "fixed" && spec.max !== null ? sum + spec.max : sum),
    0,
  );
  const pool = Math.max(0, trigger - reserved - fixedCaps);
  const weightTotal = specs.reduce(
    (sum, spec) => (spec.mode === "pool_share" ? sum + spec.share : sum),
    0,
  );

  let allocated = 0;
  let missingCap = false;
  const rows = specs.map((spec): SegmentRowModel => {
    const { segment } = spec;
    const kind = kindOf(spec.mode);
    let allocation: number | null = null;
    let poolShare: number | null = null;
    let bound: SegmentRowModel["bound"] = null;
    if (kind === "pool") {
      poolShare = weightTotal > 0 ? Math.floor((pool * spec.share) / weightTotal) : 0;
      allocation = Math.max(spec.min, poolShare);
      if (spec.min > poolShare) bound = "floor";
      if (spec.max !== null && spec.max < allocation) {
        allocation = spec.max;
        bound = "cap";
      }
      allocated += allocation;
    } else if (kind === "fixed") {
      allocation = spec.max;
      if (allocation === null) missingCap = true;
    }
    const normalizedShare =
      kind === "pool" && weightTotal > 0 ? spec.share / weightTotal : null;
    return {
      id: segment.id,
      owner: segment.owner,
      slot: segment.slot,
      shape: segment.shape,
      presentation: segmentPresentation(segment, locale),
      mode: spec.mode,
      kind,
      badge: badgeFor(
        spec.mode,
        normalizedShare,
        segment.budget.global_reclaim || kind === "pool",
        locale,
      ),
      anchor: budgetAnchor(segment.budget.config),
      tokens: null,
      share: null,
      allocation,
      target:
        allocation !== null && spec.ratio !== null ? Math.floor(allocation * spec.ratio) : null,
      targetRatio: spec.ratio,
      baseline: null,
      meterValue: null,
      poolShare,
      bound,
      normalizedShare,
      declared: { max: segment.budget.max_tokens, poolShare: segment.budget.pool_share },
      missingCap: kind === "fixed" && allocation === null,
      summary: "",
      empty: false,
      chars: null,
      imageBytes: null,
      segment: null,
    };
  });

  const overcommit = Math.max(0, allocated - pool);
  const notes: PlannedNote[] = ["estimate"];
  if (overcommit > 0) notes.push("overcommit");
  if (missingCap) notes.push("missingCap");
  if (options.pendingApply === true) notes.push("pendingApply");
  if (options.routingDrafted === true) notes.push("routingDrafted");

  return {
    source: "planned",
    scenario: layout.scenario,
    generationId: layout.generation_id,
    window: {
      reference,
      configLimit,
      modelLimit: win.model_limit_tokens,
      trigger,
      triggerRatio,
      reserved,
      used: null,
      fixedBaseline: null,
      elasticPool: null,
    },
    groups: groupRows(rows, (row) => row.allocation ?? 0, locale),
    pool: {
      estimate: pool,
      fixedCaps,
      allocated,
      overcommit,
      unallocated: Math.max(0, pool - allocated),
    },
    notes,
  };
}

/** All config paths a layout's planned model reads (window + budget maps). */
export function plannedConfigPaths(layout: ContextLayout): string[] {
  const paths = new Set<string>(Object.values(WINDOW_PATHS));
  for (const segment of layout.segments) {
    for (const path of Object.values(segment.budget.config ?? {})) {
      if (typeof path === "string") paths.add(path);
    }
  }
  return [...paths];
}

/** Every row of a model, in assembly order. */
export function modelRows(model: WindowModel): SegmentRowModel[] {
  return model.groups.flatMap((group) => group.rows);
}

// ---------------------------------------------------------------------------
// formatting
// ---------------------------------------------------------------------------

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

/** Format a 0..1 ratio (`0.334` → `"33.4%"`, tiny positive → `"<0.1%"`). */
export function formatRatio(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  const pct = ratio * 100;
  if (pct < 0.1) return "<0.1%";
  if (pct >= 10) return `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  return `${pct.toFixed(1)}%`;
}
