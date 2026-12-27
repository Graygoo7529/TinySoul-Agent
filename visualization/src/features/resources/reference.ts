/**
 * Resource reference classification (plan §21.2).
 *
 * A reference is routable only when it strictly matches one of the owner
 * protocols (workspace:/home:/memory:/session:/turn:trace…), is a web URL, or
 * is a relative reference (no protocol before the fragment) that an origin
 * owner can resolve. Arbitrary colon text ("note: important", "C:\\…") never
 * becomes a ref. The checks mirror the owner ref rules closely enough to
 * reject malformed text; the backend resolve (API-18) stays authoritative.
 */

import type { HomeView } from "../../api/v2/types";

/** Reading context a reference is interpreted against. */
export interface ResourceOrigin {
  /** Owner ref of the document being read; required by relative references. */
  ref?: string;
  /** Day the content belongs to (history/archive reads). */
  day?: string;
  /** Turn the content belongs to (trace/dynamic bindings). */
  turnId?: string;
  /** Home view for Home content (default effective). */
  homeView?: HomeView;
}

export type ReferenceKind =
  | "external"
  | "workspace"
  | "workspace-archive"
  | "home"
  | "memory"
  | "memory-dynamic"
  | "session"
  | "trace"
  | "relative"
  | "other";

export const DYNAMIC_MEMORY_REFERENCES = [
  "memory:current",
  "memory:latest",
  "memory:target",
] as const;

/** Split `reference` into its resource part and `#fragment` (null if none). */
export function splitFragment(reference: string): {
  resource: string;
  fragment: string | null;
} {
  const at = reference.indexOf("#");
  if (at < 0) return { resource: reference, fragment: null };
  return {
    resource: reference.slice(0, at),
    fragment: reference.slice(at + 1),
  };
}

function isWorkspacePath(path: string): boolean {
  if (path === "" || path.includes("\\") || path.startsWith("/")) return false;
  if (path.includes("\0")) return false;
  for (const part of path.split("/")) {
    if (part === "" || part === "." || part === ".." || part.includes(":")) {
      return false;
    }
  }
  return true;
}

const MEMORY_KINDS = ["daily", "entity", "concept", "fact", "note"] as const;

function isMemoryReference(resource: string): boolean {
  for (const kind of MEMORY_KINDS) {
    const prefix = `memory:${kind}/`;
    if (!resource.startsWith(prefix)) continue;
    const cite = resource.slice(prefix.length);
    // A cite is one name segment (optionally the physical *.md form); it never
    // contains whitespace or another colon.
    if (cite === "" || /[\s:/]/.test(cite)) return false;
    return true;
  }
  return false;
}

function isHomeReference(resource: string): boolean {
  const body = resource.slice("home:".length);
  if (/\s/.test(body)) return false;
  const [category, space, ...path] = body.split("/");
  if (!path.length || !isWorkspacePath(path.join("/"))) return false;
  if (category === "top" || category === "resource") return space === "agent" || space === "skills";
  return category === "mount" && ((space === "domain" && path.length === 1) || (space === "action" && path.length === 2));
}

const SESSION_DATELESS_REF = /^session:(map|topics|annotations|unclassified|history(?:\/\d+)?)$/;
const SESSION_HISTORY_DAY_REF = /^session:history\/(\d{4}-\d{2}-\d{2})(?:\/\d+)?$/;
const SESSION_ENTITY_DAY_REF = /^session:(?:turn|node|edge)\/(\d{4}-\d{2}-\d{2})\/[1-9]\d*$/;

function parseSessionReference(resource: string): { valid: boolean; embeddedDay: string | null } {
  if (SESSION_DATELESS_REF.test(resource)) {
    return { valid: true, embeddedDay: null };
  }
  const historyMatch = SESSION_HISTORY_DAY_REF.exec(resource);
  if (historyMatch !== null) {
    const day = historyMatch[1]!;
    return isCalendarDay(day)
      ? { valid: true, embeddedDay: day }
      : { valid: false, embeddedDay: null };
  }
  const entityMatch = SESSION_ENTITY_DAY_REF.exec(resource);
  if (entityMatch !== null) {
    const day = entityMatch[1]!;
    return isCalendarDay(day)
      ? { valid: true, embeddedDay: day }
      : { valid: false, embeddedDay: null };
  }
  return { valid: false, embeddedDay: null };
}

function isTraceReference(resource: string): boolean {
  return /^turn:trace\/\d{4}-\d{2}-\d{2}\/[1-9]\d*$/.test(resource);
}

function isCalendarDay(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return false;
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function isWorkspaceArchiveReference(
  resource: string,
  hasFragment: boolean,
): boolean {
  const address = resource.slice("workspace_archive:".length);
  const slash = address.indexOf("/");
  if (slash < 0) {
    return !hasFragment && isCalendarDay(address);
  }
  const day = address.slice(0, slash);
  const relative = address.slice(slash + 1);
  return isCalendarDay(day) && isWorkspacePath(relative);
}

/** Classify one reference string; root workspace identities forbid fragments. */
export function classifyReference(reference: string): ReferenceKind {
  const { resource, fragment } = splitFragment(reference);
  if (/^https?:\/\//i.test(resource)) return "external";
  if (resource.startsWith("workspace:")) {
    const relative = resource.slice("workspace:".length);
    if (relative === "") {
      return fragment === null ? "workspace" : "other";
    }
    return isWorkspacePath(relative) ? "workspace" : "other";
  }
  if (resource.startsWith("workspace_archive:")) {
    return isWorkspaceArchiveReference(resource, fragment !== null)
      ? "workspace-archive"
      : "other";
  }
  if (
    (DYNAMIC_MEMORY_REFERENCES as readonly string[]).includes(resource)
  ) {
    return "memory-dynamic";
  }
  if (resource.startsWith("memory:")) {
    return isMemoryReference(resource) ? "memory" : "other";
  }
  if (resource.startsWith("home:")) {
    return isHomeReference(resource) ? "home" : "other";
  }
  if (resource.startsWith("session:")) {
    return parseSessionReference(resource).valid ? "session" : "other";
  }
  if (resource.startsWith("turn:trace/")) {
    return isTraceReference(resource) ? "trace" : "other";
  }
  if (!resource.includes(":")) return "relative";
  return "other";
}

/** Extract the archived day from a valid `workspace_archive:` reference, or null. */
export function archiveWorkspaceDay(reference: string): string | null {
  if (classifyReference(reference) !== "workspace-archive") return null;
  const { resource } = splitFragment(reference);
  const address = resource.slice("workspace_archive:".length);
  const slash = address.indexOf("/");
  return slash < 0 ? address : address.slice(0, slash);
}

/** Extract the embedded calendar day from a dated `session:` reference, or null for dateless views. */
export function sessionEmbeddedDay(reference: string): string | null {
  const { resource } = splitFragment(reference);
  if (!resource.startsWith("session:")) return null;
  const parsed = parseSessionReference(resource);
  return parsed.valid ? parsed.embeddedDay : null;
}

/** `true` when the reference can become a ref control. */
export function isRoutableReference(reference: string): boolean {
  return classifyReference(reference) !== "other";
}

/** A `#L12` / `#L12-L15` line fragment; null for any other fragment text. */
export function parseLineFragment(
  fragment: string | null,
): { startLine: number; endLine: number } | null {
  if (fragment === null) return null;
  const match = /^L(\d+)(?:-L(\d+))?$/.exec(fragment);
  if (match === null) return null;
  const startLine = Number.parseInt(match[1]!, 10);
  const endLine = match[2] !== undefined ? Number.parseInt(match[2], 10) : startLine;
  if (!Number.isFinite(startLine) || startLine < 1) return null;
  return endLine >= startLine ? { startLine, endLine } : null;
}

/** The turn identity of a trace reference; null for non-trace references. */
export function traceTurnId(reference: string): string | null {
  const { resource } = splitFragment(reference);
  return isTraceReference(resource) ? resource.slice("turn:trace/".length) : null;
}
