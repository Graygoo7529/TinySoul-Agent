/**
 * Shared reactive projection of `/v2/context/session` (`scenario = "user"`).
 *
 * Consumed by both `ContextUsageRing` (in the Composer) and `ContextInspectorPanel`
 * (the Session Context drawer). Uses single-flight deduplication and reacts to
 * connection epoch, generation id, active day, active turn transitions, and
 * `context.installed` / `context.background.changed` signals without polling.
 */

import { useEffect } from "react";
import { create } from "zustand";

import type { SessionContextOverview } from "../../api/v2/types";
import {
  selectActiveDay,
  selectActiveTurnId,
  selectGenerationId,
  useConnectionStore,
} from "../../store/connectionStore";

interface SessionContextStoreState {
  epoch: number | null;
  generationId: string | null;
  day: string | null;
  data: SessionContextOverview | null;
  loading: boolean;
  error: string | null;
  fetchedContextGen: number;
}

const initialState: SessionContextStoreState = {
  epoch: null,
  generationId: null,
  day: null,
  data: null,
  loading: false,
  error: null,
  fetchedContextGen: 0,
};

export const useSessionContextStore = create<SessionContextStoreState>()(() => ({
  ...initialState,
}));

let inFlightKey: string | null = null;
let inFlightPromise: Promise<SessionContextOverview | null> | null = null;
let requestSerial = 0;

export function resetSessionContextStore(): void {
  inFlightKey = null;
  inFlightPromise = null;
  requestSerial += 1;
  useSessionContextStore.setState({ ...initialState });
}

export function refreshSessionContext(
  epoch: number,
  options: { force?: boolean } = {},
): Promise<SessionContextOverview | null> {
  const connection = useConnectionStore.getState();
  if (
    connection.epoch !== epoch ||
    connection.phase !== "connected" ||
    connection.clients === null ||
    connection.status?.ready === false
  ) {
    return Promise.resolve(null);
  }
  const generationId = selectGenerationId(connection);
  const day = selectActiveDay(connection);
  const activeTurnId = selectActiveTurnId(connection);
  const contextGen = connection.contextGeneration;
  const dedupeKey = `${epoch}:${generationId ?? ""}:${day ?? ""}:${activeTurnId ?? "idle"}:${contextGen}`;

  if (!options.force && inFlightKey === dedupeKey && inFlightPromise !== null) {
    return inFlightPromise;
  }

  const serial = ++requestSerial;
  const clients = connection.clients;
  useSessionContextStore.setState((current) => ({
    ...(current.epoch === epoch && current.generationId === generationId
      ? current
      : { ...initialState, epoch, generationId, day }),
    loading: true,
    error: null,
  }));

  const promise = clients.context
    .sessionOverview()
    .then((response) => {
      if (serial !== requestSerial || useConnectionStore.getState().epoch !== epoch) {
        return null;
      }
      const latestGen = useConnectionStore.getState().contextGeneration;
      useSessionContextStore.setState({
        epoch,
        generationId: response.generation_id,
        day: response.day ?? day,
        data: response,
        loading: false,
        error: null,
        fetchedContextGen: latestGen,
      });
      return response;
    })
    .catch((cause: unknown) => {
      if (serial !== requestSerial || useConnectionStore.getState().epoch !== epoch) {
        return null;
      }
      const msg = cause instanceof Error ? cause.message : String(cause);
      useSessionContextStore.setState((current) => ({
        ...current,
        epoch,
        generationId,
        day,
        loading: false,
        error: msg,
      }));
      return null;
    })
    .finally(() => {
      if (inFlightKey === dedupeKey) {
        inFlightKey = null;
        inFlightPromise = null;
      }
    });

  inFlightKey = dedupeKey;
  inFlightPromise = promise;
  return promise;
}

/**
 * Keep `useSessionContextStore` synchronized with the active connection,
 * User Turn lifecycle, day transitions, and context install signals.
 */
export function useSessionContextSync(
  epoch: number,
  options: { autoRefreshOnInstall?: boolean } = {},
): SessionContextStoreState {
  const { autoRefreshOnInstall = true } = options;
  const connected = useConnectionStore(
    (s) => s.epoch === epoch && s.phase === "connected" && s.clients !== null && s.status?.ready !== false,
  );
  const generationId = useConnectionStore(selectGenerationId);
  const activeDay = useConnectionStore(selectActiveDay);
  const activeTurnId = useConnectionStore(selectActiveTurnId);
  const contextGeneration = useConnectionStore((s) => s.contextGeneration);
  const state = useSessionContextStore();

  // Fetch immediately on mount or lifecycle transitions (connect, reload, day rollover, turn start/end).
  useEffect(() => {
    if (!connected) return;
    void refreshSessionContext(epoch);
  }, [connected, epoch, generationId, activeDay, activeTurnId]);

  // Debounce incremental `context.installed` updates while a turn is running.
  useEffect(() => {
    if (!connected || !autoRefreshOnInstall || contextGeneration === 0) return;
    const timer = setTimeout(() => {
      void refreshSessionContext(epoch);
    }, 120);
    return () => clearTimeout(timer);
  }, [connected, autoRefreshOnInstall, epoch, contextGeneration]);

  return state;
}
