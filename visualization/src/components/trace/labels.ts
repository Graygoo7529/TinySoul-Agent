/**
 * Text glosses shared by the chat view and the turn-trace drawer: phase,
 * cycle, context-segment, id, turn-status and action-call wording get one
 * consistent phrasing across the app. Pure text helpers, no markup.
 */

import { t, message, resolveText, effectiveLocale, type UiText } from "../../i18n";

/* ------------------------- phase & identity -------------------------- */

/**
 * Chinese gloss for a loop phase, for tooltips and group headers only — the
 * `phaseN` token itself stays untranslated wherever it appears.
 */
export function phaseHint(phase: string): string {
  switch (phase) {
    case "phase1":
      return t("trace.phase1Hint");
    case "phase2":
      return t("trace.phase2Hint");
    case "phase3":
      return t("trace.phase3Hint");
    default:
      return phase;
  }
}

/** Short phase name for headlines and group headers. */
export function phaseShort(phase: string): string {
  switch (phase) {
    case "phase1":
      return t("trace.phase1");
    case "phase2":
      return t("trace.phase2");
    case "phase3":
      return t("trace.phase3");
    default:
      return phase;
  }
}

/** `cycle_2` → "Cycle 2"; unknown formats pass through unchanged. */
export function cycleLabel(cycleId: string): string {
  const match = /^cycle_(\d+)$/.exec(cycleId);
  return match ? `Cycle ${match[1]}` : cycleId;
}

const SEGMENT_LABELS: Record<string, UiText> = {
  "agent/identity": message("context.segment.identity"),
  identity: message("context.segment.identity"),
  session: message("context.segment.session"),
  inputs: message("context.segment.inputs"),
  turn_trace: message("context.segment.trace"),
  home: "Home",
  memory: message("context.segment.memory"),
  plan: message("context.segment.plan"),
  workspace: message("context.segment.workspace"),
  task_prompt: message("context.segment.taskPrompt"),
};

/** Chinese gloss for a context segment id; raw value stays in the tooltip. */
export function segmentLabel(segmentId: string): string {
  return resolveText(SEGMENT_LABELS[segmentId] ?? segmentId, effectiveLocale());
}

/** Compact id rendering: long internal ids collapse to a 12-char prefix. */
export function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 12)}…` : id;
}

/** Localized human label for a Turn kind or runtime activity scenario. */
export function turnKindLabel(kind: string): string {
  switch (kind) {
    case "user":
    case "user_turn":
      return t("runtime.turnKindUser");
    case "home":
    case "home_reflection":
      return t("runtime.turnKindHomeReflection");
    case "memory":
    case "memory_reflection":
      return t("runtime.turnKindMemoryReflection");
    case "reflection":
    case "reflection_turn":
      return t("runtime.turnKindReflection");
    default:
      return `${kind} ${t("runtime.turn")}`;
  }
}

/* ------------------------------ status ------------------------------- */

/**
 * The single source of turn status wording (Chinese, terse). Used by the
 * settled LiveStatus headline and the conversation footer badge —
 * unknown values pass through unchanged.
 */
export function turnStatusText(status: string): string {
  switch (status) {
    case "answered":
    case "completed":
      return t("trace.completed");
    case "failed":
      return t("trace.failed");
    case "cancelled":
    case "stopped":
      return t("trace.stopped");
    case "waiting_question":
    case "waiting_budget":
    case "awaiting_user":
      return t("trace.waiting");
    case "exhausted":
      return t("trace.exhausted");
    case "partial":
      return t("trace.partial");
    case "skipped":
      return t("trace.skipped");
    case "finished":
      return t("trace.finished");
    default:
      return status;
  }
}

/* --------------------------- action summary -------------------------- */

function compactRefSummary(ref: string): string {
  if (
    ref.startsWith("workspace:") ||
    ref.startsWith("workspace_archive:")
  ) {
    const body = ref.slice(ref.indexOf(":") + 1);
    if (body === "") return ref;
    return body.split("/").pop() || body;
  }
  if (ref.includes("/")) {
    return ref.split("/").pop() || ref;
  }
  return ref;
}

function truncateSummary(value: string, limit = 40): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

/**
 * One-line human summary of an action call's params: the resource tail for
 * read/write/convert/compose actions, the command or script for execution,
 * the query/anchor for search, or URL/MCP target for external capabilities.
 * Returns null when nothing meaningful can be said.
 */
export function actionSummary(
  params: Record<string, unknown>,
): string | null {
  const targetRef =
    typeof params.target_ref === "string" ? params.target_ref
    : typeof params.target_link === "string" ? params.target_link
    : null;
  const sourceRef =
    typeof params.source_ref === "string" ? params.source_ref
    : typeof params.source_link === "string" ? params.source_link
    : null;
  if (
    sourceRef !== null &&
    sourceRef !== "" &&
    targetRef !== null &&
    targetRef !== ""
  ) {
    return `${compactRefSummary(sourceRef)} → ${compactRefSummary(targetRef)}`;
  }
  const ref =
    targetRef ??
    (typeof params.ref === "string" ? params.ref
    : typeof params.trash_ref === "string" ? params.trash_ref
    : typeof params.path === "string" ? params.path
    : null);
  if (ref !== null && ref !== "") return compactRefSummary(ref);

  if (Array.isArray(params.refs) && typeof params.refs[0] === "string" && params.refs[0] !== "") {
    const first = compactRefSummary(params.refs[0]);
    return params.refs.length > 1 ? `${first} +${params.refs.length - 1}` : first;
  }

  const command = typeof params.command === "string" ? params.command : null;
  if (command !== null && command !== "") return truncateSummary(command);
  if (sourceRef !== null && sourceRef !== "") return compactRefSummary(sourceRef);

  const sourceObj =
    typeof params.source === "object" &&
    params.source !== null &&
    !Array.isArray(params.source)
      ? (params.source as Record<string, unknown>)
      : null;
  const query =
    typeof params.query === "string" ? params.query
    : typeof sourceObj?.query === "string" ? sourceObj.query
    : typeof sourceObj?.anchor_ref === "string" ? sourceObj.anchor_ref
    : Array.isArray(sourceObj?.refs) && typeof sourceObj.refs[0] === "string"
      ? sourceObj.refs[0]
    : typeof params.url === "string" ? params.url
    : null;
  if (query !== null && query !== "") return truncateSummary(query);

  if (
    typeof params.server_id === "string" &&
    params.server_id !== "" &&
    typeof params.tool_name === "string" &&
    params.tool_name !== ""
  ) {
    return `${params.server_id}:${params.tool_name}`;
  }
  return null;
}
