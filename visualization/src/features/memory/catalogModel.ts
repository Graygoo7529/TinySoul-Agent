import { t } from "../../i18n";
/**
 * Memory catalog decoding (plan §12).
 *
 * The persistent-knowledge catalog is a flat paged list of
 * `{ref, kind, display, status, redirect_to, updated_on, outgoing_refs}`;
 * decoding never invents entries: an item whose shape is not a Memory catalog
 * entry is dropped.
 */

import type { JsonValue } from "../../api/v2/json";
import type { BadgeTone } from "../../components/ui/Badge";

export interface MemoryCatalogItem {
  ref: string;
  kind: string;
  display: string;
  status: string;
  /** Redirect target when the document was merged/renamed; null otherwise. */
  redirectTo: string | null;
  /** ISO date `YYYY-MM-DD` when projected by the catalog owner; null otherwise. */
  updatedOn: string | null;
  /** Validated outgoing persistent `memory:*` references projected from MemoryCatalogEntry. */
  outgoingRefs: string[];
}

/** Decode one catalog item; null when the shape is not a Memory entry. */
export function decodeMemoryCatalogItem(value: JsonValue): MemoryCatalogItem | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const ref = typeof record.ref === "string" ? record.ref : null;
  const kind = typeof record.kind === "string" ? record.kind : null;
  if (ref === null || kind === null) return null;
  const outgoingRefs = Array.isArray(record.outgoing_refs)
    ? record.outgoing_refs.filter(
        (target): target is string => typeof target === "string" && target !== "",
      )
    : [];
  return {
    ref,
    kind,
    display:
      typeof record.display === "string" && record.display !== ""
        ? record.display
        : ref,
    status: typeof record.status === "string" ? record.status : "",
    redirectTo: typeof record.redirect_to === "string" ? record.redirect_to : null,
    updatedOn:
      typeof record.updated_on === "string" && record.updated_on !== ""
        ? record.updated_on
        : null,
    outgoingRefs,
  };
}

export interface MemoryStatusMeta {
  label: string;
  tone: BadgeTone;
}

export function memoryStatusMeta(status: string): MemoryStatusMeta {
  switch (status) {
    case "merged":
      return { label: t("memory.status.merged"), tone: "gray" };
    case "superseded":
      return { label: t("memory.status.superseded"), tone: "gray" };
    case "retracted":
      return { label: t("memory.status.retracted"), tone: "orange" };
    default:
      return { label: status, tone: "gray" };
  }
}
