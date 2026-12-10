import { t, tStatus, type MessageId } from "../../i18n";
/**
 * Session map / inspect DisclosurePage reading (plan §7, API-08).
 *
 * A Session DisclosurePage carries four item families in `items` (owner
 * order, see kernel DisclosurePage.render): owner content (annotations,
 * session turn headers, fact details), navigation hints
 * `{kind:"child", ref, title, clue}`, fact/interpretation relations
 * `{kind:"relation", source, target, relation, basis}` and evidence sources
 * `{kind:"source", ref}`. This module narrows the dynamic page items into the
 * view models the history panels render; unparseable items are dropped, never
 * guessed.
 *
 * Interpretations (thread/note nodes and relation edges, `basis:
 * "interpretation"`) and immutable facts stay visually distinct; retracted
 * annotations keep their owner status.
 */

import type { JsonObject, JsonValue } from "../../api/v2/json";
import { splitFragment } from "../resources/reference";

/**
 * Returns `coverage.start_line` when a disclosed pure-document item points to a
 * non-Markdown Workspace/Home resource file (e.g. `.py`, `.ts`, `.toml`, `.log`,
 * `.txt`) so drawers preserve line breaks and line numbers instead of rendering
 * source comments as Markdown headings.
 */
export function sourceDocumentStartLine(
  ref: string | null | undefined,
  coverage: JsonValue | undefined,
  hasNarrative: boolean,
): number | null {
  if (
    hasNarrative ||
    typeof ref !== "string" ||
    ref === "" ||
    coverage === undefined ||
    !isRecord(coverage) ||
    typeof coverage.start_line !== "number"
  ) {
    return null;
  }
  const { resource } = splitFragment(ref);
  if (
    !resource.startsWith("workspace:") &&
    !resource.startsWith("workspace_archive:") &&
    !resource.startsWith("home:resource/")
  ) {
    return null;
  }
  const tail = resource.slice(resource.indexOf(":") + 1).split("/").pop() ?? "";
  const dot = tail.lastIndexOf(".");
  if (dot <= 0 || dot === tail.length - 1) return null;
  const ext = tail.slice(dot + 1).toLowerCase();
  if (ext === "md" || ext === "markdown" || ext === "mdx") return null;
  return coverage.start_line;
}

export function coverageDescription(value: JsonValue | undefined): string | null {
  if (
    value === undefined ||
    !isRecord(value) ||
    typeof value.start !== "number" ||
    typeof value.end !== "number" ||
    typeof value.total !== "number"
  ) {
    return null;
  }
  const startLine = typeof value.start_line === "number" ? value.start_line : null;
  const endLine = typeof value.end_line === "number" ? value.end_line : null;
  const totalLines =
    typeof value.total_lines === "number" && value.total_lines > 0
      ? value.total_lines
      : null;
  const lines =
    startLine !== null && endLine !== null
      ? totalLines !== null
        ? t("history.lineCoverageTotal", {
            start: startLine,
            end: endLine,
            total: totalLines,
          })
        : t("history.lineCoverage", {
            start: startLine,
            end: endLine,
          })
      : "";
  return (
    lines +
    t("history.characterCoverage", {
      start: value.start,
      end: value.end,
      total: value.total,
      coverage: value.complete ? t("trace.coverageComplete") : t("trace.coveragePartial"),
    })
  );
}

/** A navigation hint (`{kind:"child"}`) — opens its ref's own page. */
export interface DisclosureChild {
  ref: string;
  title: string;
  clue: string;
}

/** A relation row (`{kind:"relation"}`); basis is "fact" or an annotation. */
export interface DisclosureRelation {
  source: string;
  target: string;
  relation: string;
  basis: string;
}

export interface ParsedDisclosureItems {
  /** Owner content items in page order (annotations, headers, facts). */
  content: JsonObject[];
  children: DisclosureChild[];
  relations: DisclosureRelation[];
  /** Evidence refs the page declares (`{kind:"source"}`). */
  sources: string[];
}

export function parseDisclosureItems(items: JsonValue[]): ParsedDisclosureItems {
  const content: JsonObject[] = [];
  const children: DisclosureChild[] = [];
  const relations: DisclosureRelation[] = [];
  const sources: string[] = [];
  for (const item of items) {
    if (!isRecord(item)) continue;
    if (item.kind === "child" || item.source_kind === "child") {
      if (typeof item.ref === "string" && typeof item.title === "string") {
        children.push({
          ref: item.ref,
          title: item.title,
          clue: typeof item.clue === "string" ? item.clue : typeof item.text === "string" ? item.text : "",
        });
      }
      continue;
    }
    if (item.kind === "relation") {
      if (
        typeof item.source === "string" &&
        typeof item.target === "string" &&
        typeof item.relation === "string"
      ) {
        relations.push({
          source: item.source,
          target: item.target,
          relation: item.relation,
          basis: typeof item.basis === "string" ? item.basis : "fact",
        });
      }
      continue;
    }
    if (item.kind === "source") {
      if (typeof item.ref === "string") sources.push(item.ref);
      continue;
    }
    content.push(item);
  }
  return { content, children, relations, sources };
}

// ---------------------------------------------------------------------------
// Interpretations (semantic annotations)
// ---------------------------------------------------------------------------

/** A thread/note node (`basis:"interpretation"` with a title). */
export interface AnnotationNodeView {
  family: "node";
  ref: string;
  /** Owner kind: "thread" | "note". */
  kind: string;
  title: string;
  body: string;
  status: string;
  turnRefs: string[];
  sourceRefs: string[];
}

/** A relation edge between nodes/facts (`basis:"interpretation"`, no title). */
export interface AnnotationEdgeView {
  family: "edge";
  ref: string;
  source: string;
  target: string;
  relation: string;
  body: string;
  status: string;
  sourceRefs: string[];
}

export type AnnotationView = AnnotationNodeView | AnnotationEdgeView;

/**
 * Narrow one content item to an annotation view. Nodes carry
 * `kind: thread|note` and a title; edges carry source/target/relation and no
 * `kind` field (SemanticEdge.to_json). Anything else returns null.
 */
export function parseAnnotation(item: JsonObject): AnnotationView | null {
  if (item.basis !== "interpretation" || typeof item.ref !== "string") {
    return null;
  }
  const body = typeof item.body === "string" ? item.body : "";
  const status = typeof item.status === "string" ? item.status : "active";
  const sourceRefs = Array.isArray(item.source_refs)
    ? item.source_refs.filter((ref): ref is string => typeof ref === "string")
    : [];
  if (
    typeof item.source === "string" &&
    typeof item.target === "string" &&
    typeof item.relation === "string"
  ) {
    return {
      family: "edge",
      ref: item.ref,
      source: item.source,
      target: item.target,
      relation: item.relation,
      body,
      status,
      sourceRefs,
    };
  }
  if (typeof item.title === "string") {
    const turnRefs = Array.isArray(item.turn_refs)
      ? item.turn_refs.filter((ref): ref is string => typeof ref === "string")
      : [];
    return {
      family: "node",
      ref: item.ref,
      kind: typeof item.kind === "string" ? item.kind : "note",
      title: item.title,
      body,
      status,
      turnRefs,
      sourceRefs,
    };
  }
  return null;
}

/**
 * Annotation list hints carry `"{status}: {body excerpt}"` as their clue.
 * Split the known status prefix for display; the authoritative status lives
 * on the annotation's own page.
 */
export function splitAnnotationClue(clue: string): {
  status: string | null;
  text: string;
} {
  const match = /^(active|retracted):\s*([\s\S]*)$/.exec(clue);
  if (match === null) return { status: null, text: clue };
  return { status: match[1] ?? null, text: match[2] ?? "" };
}

/**
 * A turn hint's clue joins the first inputs with " / ", and a question-reply
 * input itself carries newlines (picked option, description, comment). Flatten
 * both separators to the app's middot so the summary never reads as one
 * run-on sentence.
 */
export function flattenClue(clue: string): string {
  return clue
    .split(/\n| \/ /)
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" · ");
}

// ---------------------------------------------------------------------------
// Ref identities
// ---------------------------------------------------------------------------

/** `session:turn/<id>` → `<id>`; null for any other ref. */
export function sessionTurnId(ref: string): string | null {
  const match = /^session:turn\/(\d{4}-\d{2}-\d{2}\/[1-9]\d*)$/.exec(ref);
  return match?.[1] ?? null;
}

/** True for interpretation refs (semantic nodes/edges). */
export function isAnnotationRef(ref: string): boolean {
  return ref.startsWith("session:node/") || ref.startsWith("session:edge/");
}

/** Compact display form of a Session ref; the full ref stays in tooltips. */
export function shortRef(ref: string): string {
  const node = /^session:(node|edge)\/(\d{4}-\d{2}-\d{2}\/[1-9]\d*)(?:#.*)?$/.exec(ref);
  if (node !== null) return `${node[1]} ${node[2]}`;
  if (ref.startsWith("session:turn/")) return ref.slice("session:turn/".length);
  return ref;
}

/**
 * Pill form of a dated Session ref inside one day's view: the day is already
 * shown, so only the per-day sequence remains (`#3`, `node #2`, `edge #5`).
 * Other refs fall back to {@link shortRef}.
 */
export function daySequenceRef(ref: string): string {
  const match = /^session:(turn|node|edge)\/\d{4}-\d{2}-\d{2}\/([1-9]\d*)(?:#.*)?$/.exec(ref);
  if (match === null) return shortRef(ref);
  return match[1] === "turn" ? `#${match[2]}` : `${match[1]} #${match[2]}`;
}

/**
 * Compact display form of a Session ref relative to a panel's `day`: same-day
 * refs shorten to `#2`, `#1 · output`, `node #1`, `edge #3`; cross-day or
 * undated refs keep {@link shortRef}. Full `ref` stays in `title`.
 */
export function displaySessionRef(ref: string, day: string): string {
  const match = /^session:(turn|node|edge)\/(\d{4}-\d{2}-\d{2})\/([1-9]\d*)(#.*)?$/.exec(ref);
  if (match === null || match[2] !== day) return shortRef(ref);
  const suffix = match[4] !== undefined && match[4] !== "" ? ` · ${match[4].slice(1)}` : "";
  return match[1] === "turn" ? `#${match[3]}${suffix}` : `${match[1]} #${match[3]}${suffix}`;
}

/** Localized titles/clues of the owner's stable Session map group refs. */
const GROUP_HINTS: Record<string, { title: MessageId; clue?: MessageId }> = {
  "session:topics": { title: "history.groupTopics", clue: "history.groupTopicsClue" },
  "session:annotations": {
    title: "history.groupAnnotations",
    clue: "history.groupAnnotationsClue",
  },
  "session:unclassified": { title: "history.groupUnclassified" },
  "session:history": { title: "history.groupHistory" },
};

/**
 * Display form of a navigation hint. The Session owner titles its stable
 * group refs, annotation target hints and turn leaf hints in English; known
 * owner-emitted titles get their localized equivalent, while user/model-authored
 * topic titles and clues stay untouched.
 */
export function localizeHint(child: DisclosureChild): DisclosureChild {
  const group = GROUP_HINTS[child.ref];
  if (group !== undefined) {
    return {
      ...child,
      title: t(group.title),
      clue: group.clue !== undefined ? t(group.clue) : child.clue,
    };
  }
  if (/^session:history\/\d+$/.test(child.ref)) {
    const range = /^Turns (\d+)–(\d+)$/.exec(child.clue);
    return {
      ...child,
      title: t("history.turnGroup"),
      clue:
        range !== null
          ? t("history.turnRange", { start: range[1]!, end: range[2]! })
          : child.clue,
    };
  }
  if (child.ref.startsWith("session:node/") && child.title === "Related interpretation") {
    return { ...child, title: t("history.relatedInterpretation") };
  }
  if (child.ref.startsWith("session:turn/")) {
    if (child.title === "History fact") {
      return { ...child, title: t("history.historyFact") };
    }
    if (child.title === "Member Turn") {
      return { ...child, title: t("history.memberTurn") };
    }
    const turnHeader = /^(\d{4}-\d{2}-\d{2}) · ([a-z_]+)$/.exec(child.title);
    if (turnHeader !== null && sessionTurnId(child.ref) !== null) {
      return { ...child, title: `${turnHeader[1]} · ${tStatus(turnHeader[2]!)}` };
    }
    if (child.ref.endsWith("#actions") && child.title === "Actions") {
      return { ...child, title: t("history.actions") };
    }
    if (child.ref.endsWith("#timeline") && child.title === "Observed order") {
      return {
        ...child,
        title: t("history.observedOrder"),
        clue:
          child.clue === "Input visibility, actions and events"
            ? t("history.observedOrderClue")
            : child.clue,
      };
    }
    if (/#note\/\d+$/.test(child.ref) && child.title === "Event or decision") {
      return { ...child, title: t("history.eventOrDecision") };
    }
    if (child.ref.endsWith("#output") && child.title === "Answer") {
      return { ...child, title: t("history.answer") };
    }
    if (child.ref.endsWith("#working") && child.title === "Final working state") {
      return { ...child, title: t("history.finalWorkingState") };
    }
    if (/#input\/\d+$/.test(child.ref)) {
      if (child.title === "User input") return { ...child, title: t("history.userInput") };
      if (child.title === "User append") return { ...child, title: t("history.userAppend") };
      if (child.title.startsWith("User reply: ")) {
        return {
          ...child,
          title: t("history.userReplyPrefix", { rest: child.title.slice("User reply: ".length) }),
        };
      }
    }
  }
  return child;
}

function isRecord(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
