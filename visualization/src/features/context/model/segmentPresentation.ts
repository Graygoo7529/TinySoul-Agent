/**
 * Segment presentation table: the hue and localized name of each Context
 * segment. These are pure presentation facts owned by the frontend — the
 * backend layout and overview decide which segments exist, in what order and
 * with which budget; this table only decides how a segment looks.
 *
 * Unknown segments fall back to their owner's action-domain hue, then to the
 * slot hue, and show their raw id as name.
 */

import { t, type Locale, type MessageId } from "../../../i18n";
import { effectiveLocale } from "../../../i18n";

export interface SegmentPresentation {
  /** Localized display name (the raw id when the segment is unknown). */
  label: string;
  /** CSS color expression for bars, dots and meters. */
  color: string;
  /** Texture variant: archived views reuse the owner hue with a hatch. */
  texture: "solid" | "hatch";
  /** Whether the label came from the table (false: raw-id fallback). */
  known: boolean;
}

interface Entry {
  label: MessageId;
  color: string;
  texture?: "hatch";
}

const SEGMENTS: Record<string, Entry> = {
  identity: { label: "context.segmentName.identity", color: "var(--seg-neutral-1)" },
  inputs: { label: "context.segmentName.inputs", color: "var(--seg-neutral-2)" },
  journal: { label: "context.segmentName.journal", color: "var(--seg-neutral-3)" },
  session: { label: "context.segmentName.session", color: "var(--seg-session)" },
  home: { label: "context.segmentName.home", color: "var(--domain-home)" },
  memory: { label: "context.segmentName.memory", color: "var(--domain-memory)" },
  trace: { label: "context.segmentName.trace", color: "var(--accent)" },
  plan: { label: "context.segmentName.plan", color: "var(--seg-plan)" },
  workspace: { label: "context.segmentName.workspace", color: "var(--domain-workspace)" },
  workspace_archive: {
    label: "context.segmentName.workspace_archive",
    color: "var(--domain-workspace)",
    texture: "hatch",
  },
  jobs: { label: "context.segmentName.jobs", color: "var(--domain-execution)" },
  connections: { label: "context.segmentName.connections", color: "var(--seg-connections)" },
};

const OWNER_COLORS: Record<string, string> = {
  home: "var(--domain-home)",
  memory: "var(--domain-memory)",
  workspace: "var(--domain-workspace)",
  session: "var(--seg-session)",
  jobs: "var(--domain-execution)",
  subagent: "var(--seg-connections)",
};

const SLOT_COLORS: Record<string, string> = {
  background: "var(--seg-neutral-2)",
  trace: "var(--accent)",
  working: "var(--seg-plan)",
};

/** Localized name of a Turn scenario (profile kind). */
export function scenarioLabel(scenario: string, locale: Locale = effectiveLocale()): string {
  switch (scenario) {
    case "user":
      return t("context.scenario.user", undefined, locale);
    case "home_reflection":
      return t("context.scenario.home_reflection", undefined, locale);
    case "memory_reflection":
      return t("context.scenario.memory_reflection", undefined, locale);
    default:
      return scenario;
  }
}

export function segmentPresentation(
  segment: { id: string; owner: string; slot: string },
  locale: Locale = effectiveLocale(),
): SegmentPresentation {
  const entry = SEGMENTS[segment.id];
  if (entry !== undefined) {
    return {
      label: t(entry.label, undefined, locale),
      color: entry.color,
      texture: entry.texture ?? "solid",
      known: true,
    };
  }
  return {
    label: segment.id,
    color:
      OWNER_COLORS[segment.owner] ?? SLOT_COLORS[segment.slot] ?? "var(--fg-faint)",
    texture: "solid",
    known: false,
  };
}
