/**
 * Bounded read-only preview of a Workspace Markdown file's first `# H1` heading.
 *
 * Resolution priority on file-row hover:
 * 1. Live unsaved editor draft in `useWorkspacePage.drafts` (`0ms`, never cached
 *    under `mtime_ns` while dirty).
 * 2. Mounted `useWorkspacePage.activeDocument` matching `ref` + `apiDay` (`0ms`,
 *    populates cache when clean).
 * 3. Bounded `mtime_ns`-versioned in-memory LRU cache (`0ms`, caches `null` too
 *    so files without an H1 never re-fetch until `mtime_ns` changes).
 * 4. Debounced (`85ms`) read-only `GET /v2/workspace/resource?max_chars=2048`
 *    aborted immediately when the pointer leaves the row.
 */

import { useEffect, useState } from "react";

import type { WorkspaceResourceRecord } from "../../api/v2/types";
import { useConnectionStore } from "../../store/connectionStore";
import {
  extractFirstLevel1Heading,
  isMarkdownResource,
} from "./outlineModel";
import { useWorkspacePage, workspaceDraftKey } from "./store";

const MAX_CACHE_ENTRIES = 256;
const HOVER_DEBOUNCE_MS = 85;
export const H1_PREVIEW_MAX_CHARS = 2048;

const headingCache = new Map<string, string | null>();

function makeCacheKey(
  epoch: number,
  apiDay: string | null,
  ref: string,
  mtimeNs: number,
): string {
  return `${epoch}|${apiDay ?? ""}|${ref}|${mtimeNs}`;
}

function readCache(key: string): { hit: true; value: string | null } | { hit: false } {
  if (!headingCache.has(key)) return { hit: false };
  const value = headingCache.get(key) ?? null;
  // Refresh LRU recency.
  headingCache.delete(key);
  headingCache.set(key, value);
  return { hit: true, value };
}

function writeCache(key: string, value: string | null): void {
  if (headingCache.has(key)) {
    headingCache.delete(key);
  } else if (headingCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = headingCache.keys().next().value;
    if (oldest !== undefined) headingCache.delete(oldest);
  }
  headingCache.set(key, value);
}

export function resetHeadingPreviewCacheForTests(): void {
  headingCache.clear();
}

export interface HoveredMarkdownTarget {
  ref: string;
  record: WorkspaceResourceRecord;
}

function resolveImmediateHeading(
  epoch: number,
  apiDay: string | null,
  target: HoveredMarkdownTarget | null,
  drafts: Record<string, string>,
): { resolved: true; title: string | null } | { resolved: false; cacheKey: string } {
  if (target === null || !isMarkdownResource(target.record)) {
    return { resolved: true, title: null };
  }

  // Historical v7 `not_archived` records carry no frozen body snapshot: never
  // issue a `/v2/workspace/resource` peek that would trigger `409 content_not_archived`.
  if (target.record.body_status === "not_archived") {
    return { resolved: true, title: target.record.project?.title ?? null };
  }

  const draft = drafts[workspaceDraftKey(apiDay, target.ref)];
  if (draft !== undefined) {
    return { resolved: true, title: extractFirstLevel1Heading(draft) };
  }

  const cacheKey = makeCacheKey(epoch, apiDay, target.ref, target.record.mtime_ns);
  const activeDoc = useWorkspacePage.getState().activeDocument;
  if (
    activeDoc !== null &&
    !activeDoc.loading &&
    activeDoc.ref === target.ref &&
    activeDoc.day === apiDay
  ) {
    const title = extractFirstLevel1Heading(activeDoc.text);
    if (
      activeDoc.complete ||
      activeDoc.text.length >= Math.min(target.record.size, H1_PREVIEW_MAX_CHARS)
    ) {
      writeCache(cacheKey, title);
      return { resolved: true, title };
    }
    if (title !== null) {
      return { resolved: true, title };
    }
  }

  if (target.record.size <= 0) {
    writeCache(cacheKey, null);
    return { resolved: true, title: null };
  }

  const cached = readCache(cacheKey);
  if (cached.hit) {
    return { resolved: true, title: cached.value };
  }

  return { resolved: false, cacheKey };
}

export function useMarkdownHeadingPreview(
  apiDay: string | null,
  target: HoveredMarkdownTarget | null,
): string | null {
  const epoch = useConnectionStore((s) => s.epoch);
  const drafts = useWorkspacePage((s) => s.drafts);
  const activeDocument = useWorkspacePage((s) => s.activeDocument);
  const [fetched, setFetched] = useState<{
    key: string;
    title: string | null;
  } | null>(null);

  const immediate = resolveImmediateHeading(epoch, apiDay, target, drafts);

  useEffect(() => {
    if (target === null || immediate.resolved) return;

    const { cacheKey } = immediate;
    const { ref } = target;
    let cancelled = false;
    let controller: AbortController | null = null;

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      const clients = useConnectionStore.getState().clients;
      if (clients === null) return;
      controller = new AbortController();
      void clients.workspace
        .resource(
          {
            ref,
            day: apiDay ?? undefined,
            max_chars: H1_PREVIEW_MAX_CHARS,
          },
          { signal: controller.signal },
        )
        .then((page) => {
          if (cancelled) return;
          const title = extractFirstLevel1Heading(page.text);
          writeCache(cacheKey, title);
          setFetched({ key: cacheKey, title });
        })
        .catch(() => {
          // Passive hover preview fails silently without poisoning the cache.
        });
    }, HOVER_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, [
    epoch,
    apiDay,
    target?.ref,
    target?.record.mtime_ns,
    target?.record.size,
    immediate.resolved,
    activeDocument,
  ]);

  if (immediate.resolved) {
    return immediate.title;
  }
  return fetched?.key === immediate.cacheKey ? fetched.title : null;
}
