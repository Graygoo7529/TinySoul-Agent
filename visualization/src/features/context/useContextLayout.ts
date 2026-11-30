/**
 * Fetch hook for the activated static Context layout
 * (`GET /v2/config/context?scenario=`). The layout belongs to the running
 * generation of the current connection, so results are cached per
 * (epoch, generation id, scenario); a reload or reconnect naturally refetches.
 * Errors are not cached.
 */

import { useEffect, useState } from "react";

import type { ConfigScenario, ContextLayout } from "../../api/v2/types";
import { selectGenerationId, useConnectionStore } from "../../store/connectionStore";
import { useConfigDraftStore } from "../settings/draft/store";

interface CacheEntry {
  layout: ContextLayout | null;
  error: string | null;
}

const cache = new Map<string, CacheEntry>();
const pending = new Map<string, Promise<CacheEntry>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Boundary check so unexpected/partial payloads fail as data errors, never crashes. */
export function decodeContextLayout(raw: unknown): ContextLayout | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.generation_id !== "string" || typeof raw.scenario !== "string") {
    return null;
  }
  if (!isRecord(raw.window) || !Array.isArray(raw.segments)) return null;
  if (
    typeof raw.window.reference_window_tokens !== "number" ||
    typeof raw.window.trigger_tokens !== "number" ||
    typeof raw.window.trigger_ratio !== "number" ||
    typeof raw.window.reserved_overhead_tokens !== "number"
  ) {
    return null;
  }
  return raw as unknown as ContextLayout;
}

export interface ContextLayoutState {
  layout: ContextLayout | null;
  loading: boolean;
  error: string | null;
}

/** Test helper: drop cached layouts and forget in-flight requests. */
export function resetContextLayoutCache(): void {
  cache.clear();
  pending.clear();
}

export function useContextLayout(scenario: ConfigScenario): ContextLayoutState {
  const epoch = useConnectionStore((s) => s.epoch);
  const clients = useConnectionStore((s) => s.clients);
  const activeGenerationId = useConfigDraftStore((s) => s.active?.generation_id ?? null);
  const statusGenerationId = useConnectionStore(selectGenerationId);
  const generationId = activeGenerationId ?? statusGenerationId;
  const key = `${epoch}:${generationId ?? "none"}:${scenario}`;
  const [state, setState] = useState<ContextLayoutState>(() => {
    const hit = cache.get(key);
    return hit !== undefined
      ? { layout: hit.layout, loading: false, error: hit.error }
      : { layout: null, loading: clients !== null, error: null };
  });

  useEffect(() => {
    const hit = cache.get(key);
    if (hit !== undefined) {
      setState({ layout: hit.layout, loading: false, error: hit.error });
      return;
    }
    if (clients === null) {
      setState({ layout: null, loading: false, error: null });
      return;
    }
    let cancelled = false;
    setState((current) => ({ layout: current.layout, loading: true, error: null }));
    let request = pending.get(key);
    if (request === undefined) {
      request = clients.config
        .context(scenario)
        .then((raw): CacheEntry => {
          const layout = decodeContextLayout(raw);
          return layout === null
            ? { layout: null, error: "Unrecognized context layout response" }
            : { layout, error: null };
        })
        .catch((cause: unknown): CacheEntry => ({
          layout: null,
          error: cause instanceof Error ? cause.message : String(cause),
        }));
      pending.set(key, request);
    }
    void request.then((entry) => {
      pending.delete(key);
      if (entry.error === null && useConnectionStore.getState().epoch === epoch) {
        cache.set(key, entry);
      }
      if (!cancelled) setState({ layout: entry.layout, loading: false, error: entry.error });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clients, epoch, key]);

  return state;
}
