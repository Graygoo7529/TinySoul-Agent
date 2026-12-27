import type { UiText } from "../i18n/core";
/**
 * Conversation state for the v2 chat page (plan §3.5, §5.1, §7).
 *
 * The formal conversation comes from owner projections — the active turn's
 * InteractionPage (or its Session projection once the turn is finished) —
 * never from event replay. Events only invalidate: they trigger a refresh
 * through src/features/chat/turnController.ts.
 *
 * Local state is limited to outgoing echoes (sending/accepted/failed user
 * input awaiting its formal projection) and read bookkeeping. Echoes carry
 * the identity the request used (command_id / input_id / question_id) so the
 * formal items converge with them deterministically.
 */

import { create } from "zustand";
import { useConnectionStore } from "./connectionStore";

import type {
  Interaction,
  PendingItem,
  QueuedRequest,
  SessionTurnSummary,
  TurnResult,
  TurnSnapshot,
  TurnSummary,
} from "../api/v2/types";

/** Where the displayed interaction list came from. */
export type TurnProjectionSource = "live" | "session";

export type EchoKind = "new-turn" | "append" | "reply";

export type EchoState = "sending" | "accepted" | "failed";

export interface EchoAttachmentPreview {
  id: string;
  /** Formal token (`ticket` or `workspace:...`) sent in the Turn payload. */
  submissionToken: string;
  name: string;
  /** Local Object URL (`kind === "local"`), revoked only after echo convergence/dismissal. */
  localPreviewUrl: string | null;
  /** Workspace ref (`kind === "workspace"`) for authenticated blob preview. */
  workspaceRef: string | null;
  day: string | null;
}

export interface OutgoingEcho {
  /** The identity sent with the request (command_id or input_id). */
  echoId: string;
  kind: EchoKind;
  /** Root request accepting this input. */
  requestId: string | null;
  /** Set for replies: formal reply items converge through it. */
  questionId: string | null;
  /** The text as the user entered it (replies render their choice). */
  text: string;
  /** Ordered image previews carried alongside this outgoing message. */
  attachments?: EchoAttachmentPreview[];
  /** Common source day (`YYYY-MM-DD`) when `attachments` is non-empty. */
  attachmentDay?: string | null;
  state: EchoState;
  /** Short failure feedback for state="failed". */
  error: UiText | null;
  /**
   * state="failed" and the append target is a closed turn
   * (turn.command_rejected / turn.not_found): the card offers the explicit
   * "send as next turn" entry (plan §5.1).
   */
  turnClosed: boolean;
}

/** Read-only formal projection for one completed Turn in the active day. */
export interface SessionTurnProjection {
  turnId: string;
  day: string;
  items: Interaction[];
  result: TurnResult | null;
  loading: boolean;
  unavailable: boolean;
}

export interface RuntimeTurnProjection {
  snapshot: TurnSnapshot;
  items: Interaction[];
  pendingItems: PendingItem[];
  day: string | null;
}

/** Continuous read-only conversation stream for an archived day. */
export interface ArchivedDayStream {
  day: string;
  summaries: SessionTurnSummary[];
  projections: Record<string, SessionTurnProjection>;
  loading: boolean;
  hydratingPriority: boolean;
  error: string | null;
}

/** Smooth-scroll + highlight request targeting one mounted turn in ChatView. */
export interface ScrollAnchorRequest {
  turnId: string;
  nonce: number;
}

export interface TurnStoreState {
  requestId: string | null;
  openRequest: (requestId: string, day: string | null) => number;
  /** The turn the chat view renders; null when showing only the day list. */
  turnId: string | null;
  /** The owning day of the displayed turn. */
  day: string | null;
  source: TurnProjectionSource | null;
  /**
   * True when the user explicitly opened a committed (history) turn. A new
   * active user turn does not steal an explicit history view; an automatic
   * Session take-over of the finished live turn keeps this false so the next
   * turn still takes the view.
   */
  historyView: boolean;
  snapshot: TurnSnapshot | null;
  items: Interaction[];
  pendingItems: PendingItem[];
  queuedRequest: QueuedRequest | null;
  result: TurnResult | null;
  /** The owner could not serve the committed history for this turn. */
  historyUnavailable: boolean;
  loading: boolean;
  /** The last refresh failed; previously read content stays on screen. */
  readError: string | null;
  /** Bumped whenever a new read sequence starts; late responses drop out. */
  readEpoch: number;
  /** A finished turn is waiting for its Session projection to take over. */
  takeoverPending: boolean;

  /** Committed turn summaries of the active day (the "recent" list). */
  sessionTurns: SessionTurnSummary[] | null;
  sessionTurnsLoading: boolean;
  sessionProjections: Record<string, SessionTurnProjection>;
  runtimeTurns: TurnSummary[];
  runtimeReadError: string | null;
  runtimeProjections: Record<string, RuntimeTurnProjection>;
  focusTurnId: string | null;
  setRuntimeTurns: (turns: TurnSummary[]) => void;
  setRuntimeProjection: (projection: RuntimeTurnProjection) => void;
  focusTurn: (turnId: string | null) => void;

  archivedDay: ArchivedDayStream | null;
  scrollAnchor: ScrollAnchorRequest | null;
  requestScrollToTurn: (turnId: string) => void;
  clearScrollAnchor: () => void;
  openArchivedDayStream: (day: string, anchorTurnId?: string | null) => number;
  setArchivedDaySummaries: (readEpoch: number, summaries: SessionTurnSummary[]) => boolean;
  finishArchivedDayPriorityHydration: (
    readEpoch: number,
    anchorTurnId?: string | null,
  ) => boolean;
  mergeArchivedDayProjections: (
    readEpoch: number,
    projections: Record<string, SessionTurnProjection>,
  ) => boolean;
  failArchivedDayStream: (readEpoch: number, error: string) => boolean;

  outgoing: OutgoingEcho[];

  /** Start rendering another turn; returns the fresh read epoch. */
  openTurn: (
    turnId: string,
    day: string | null,
    source: TurnProjectionSource,
    options?: { history?: boolean },
  ) => number;
  clearTurn: () => void;
  applySnapshot: (snapshot: TurnSnapshot) => void;
  /** Replace the projection after a complete read sequence finished. */
  applyProjection: (
    epoch: number,
    projection: {
      source: TurnProjectionSource;
      day: string | null;
      items: Interaction[];
      pendingItems: PendingItem[];
      queuedRequest: QueuedRequest | null;
      result: TurnResult | null;
      historyUnavailable: boolean;
    },
  ) => boolean;
  /** A refresh failed; keep the current content and mark the error. */
  failProjection: (epoch: number, error: string) => boolean;
  setTakeoverPending: (pending: boolean) => void;
  setSessionTurns: (turns: SessionTurnSummary[] | null) => void;
  setSessionTurnsLoading: (loading: boolean) => void;
  setSessionProjections: (projections: Record<string, SessionTurnProjection>) => void;

  addEcho: (echo: OutgoingEcho) => void;
  updateEcho: (echoId: string, patch: Partial<OutgoingEcho>) => void;
  removeEcho: (echoId: string, options?: { preserveUrls?: boolean }) => void;
  removeEchoes: (echoIds: string[]) => void;

  /** Full reset on connection/generation change. */
  reset: () => void;
}

const initialTurnProjection: {
  requestId: string | null;
  turnId: string | null;
  day: string | null;
  source: TurnProjectionSource | null;
  historyView: boolean;
  snapshot: TurnSnapshot | null;
  items: Interaction[];
  pendingItems: PendingItem[];
  queuedRequest: QueuedRequest | null;
  result: TurnResult | null;
  historyUnavailable: boolean;
  loading: boolean;
  readError: string | null;
  takeoverPending: boolean;
} = {
  requestId: null,
  turnId: null,
  day: null,
  source: null,
  historyView: false,
  snapshot: null,
  items: [],
  pendingItems: [],
  queuedRequest: null,
  result: null,
  historyUnavailable: false,
  loading: false,
  readError: null,
  takeoverPending: false,
};

function releaseEchoUrls(echo: OutgoingEcho): void {
  if (!echo.attachments) return;
  for (const att of echo.attachments) {
    if (
      att.localPreviewUrl &&
      att.localPreviewUrl.startsWith("blob:") &&
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      try {
        URL.revokeObjectURL(att.localPreviewUrl);
      } catch {
        // Ignore already-revoked URLs.
      }
    }
  }
}

let scrollAnchorNonce = 0;

export const useTurnStore = create<TurnStoreState>()((set, get) => ({
  ...initialTurnProjection,
  readEpoch: 0,
  sessionTurns: null,
  sessionTurnsLoading: false,
  sessionProjections: {},
  runtimeTurns: [],
  runtimeReadError: null,
  runtimeProjections: {},
  focusTurnId: null,
  archivedDay: null,
  scrollAnchor: null,
  setRuntimeTurns: (runtimeTurns) => set((state) => ({
    runtimeTurns,
    runtimeProjections: Object.fromEntries(Object.entries(state.runtimeProjections).filter(([id]) => runtimeTurns.some((turn) => (turn.turn_id ?? turn.request_id) === id))),
  })),
  setRuntimeProjection: (projection) => set((state) => ({ runtimeProjections: {
    ...Object.fromEntries(Object.entries(state.runtimeProjections).filter(([, value]) => value.snapshot.request_id !== projection.snapshot.request_id)),
    [projection.snapshot.turn_id ?? projection.snapshot.request_id]: projection,
  } })),
  focusTurn: (focusTurnId) => set({ focusTurnId }),
  requestScrollToTurn: (turnId) => {
    scrollAnchorNonce += 1;
    set({ scrollAnchor: { turnId, nonce: scrollAnchorNonce } });
  },
  clearScrollAnchor: () => set({ scrollAnchor: null }),
  openArchivedDayStream: (day, anchorTurnId = null) => {
    const readEpoch = get().readEpoch + 1;
    set({
      ...initialTurnProjection,
      turnId: anchorTurnId ?? null,
      day,
      source: "session",
      historyView: true,
      loading: true,
      readEpoch,
      archivedDay: {
        day,
        summaries: [],
        projections: {},
        loading: true,
        hydratingPriority: Boolean(anchorTurnId),
        error: null,
      },
      scrollAnchor: null,
    });
    return readEpoch;
  },
  setArchivedDaySummaries: (readEpoch, summaries) => {
    if (readEpoch !== get().readEpoch) return false;
    set((state) => ({
      loading: false,
      archivedDay: state.archivedDay
        ? { ...state.archivedDay, summaries, loading: false, error: null }
        : null,
    }));
    return true;
  },
  finishArchivedDayPriorityHydration: (readEpoch, anchorTurnId = null) => {
    if (readEpoch !== get().readEpoch) return false;
    let scrollAnchor: ScrollAnchorRequest | null = null;
    if (anchorTurnId) {
      scrollAnchorNonce += 1;
      scrollAnchor = { turnId: anchorTurnId, nonce: scrollAnchorNonce };
    }
    set((state) => ({
      archivedDay: state.archivedDay
        ? { ...state.archivedDay, hydratingPriority: false }
        : null,
      ...(scrollAnchor !== null ? { scrollAnchor } : {}),
    }));
    return true;
  },
  mergeArchivedDayProjections: (readEpoch, projections) => {
    if (readEpoch !== get().readEpoch) return false;
    set((state) => ({
      archivedDay: state.archivedDay
        ? {
            ...state.archivedDay,
            projections: { ...state.archivedDay.projections, ...projections },
          }
        : null,
    }));
    return true;
  },
  failArchivedDayStream: (readEpoch, error) => {
    if (readEpoch !== get().readEpoch) return false;
    set((state) => ({
      loading: false,
      readError: error,
      archivedDay: state.archivedDay
        ? { ...state.archivedDay, loading: false, hydratingPriority: false, error }
        : null,
    }));
    return false;
  },
  outgoing: [],

  openRequest: (requestId, day) => {
    const state = get();
    const readEpoch = state.readEpoch + 1;
    const retained = state.outgoing.filter((echo) => {
      if (echo.state === "failed" && echo.requestId !== null && echo.requestId !== requestId) {
        releaseEchoUrls(echo);
        return false;
      }
      return true;
    });
    set({
      ...initialTurnProjection,
      outgoing: retained,
      requestId,
      day,
      source: "live",
      loading: true,
      readEpoch,
      archivedDay: null,
    });
    return readEpoch;
  },

  openTurn: (turnId, day, source, options) => {
    const state = get();
    const readEpoch = state.readEpoch + 1;
    const retained = state.outgoing.filter((echo) => {
      if (echo.state === "failed" && echo.requestId !== null) {
        releaseEchoUrls(echo);
        return false;
      }
      return true;
    });
    set({
      ...initialTurnProjection,
      outgoing: retained,
      turnId,
      day,
      source,
      historyView: options?.history === true,
      loading: true,
      readEpoch,
      archivedDay: null,
    });
    return readEpoch;
  },

  clearTurn: () =>
    set((state) => {
      const retained = state.outgoing.filter((echo) => {
        if (echo.state === "failed" && echo.requestId !== null) {
          releaseEchoUrls(echo);
          return false;
        }
        return true;
      });
      return {
        ...initialTurnProjection,
        outgoing: retained,
        readEpoch: state.readEpoch + 1,
        archivedDay: null,
        scrollAnchor: null,
      };
    }),

  applySnapshot: (snapshot) =>
    set((state) =>
      state.requestId === snapshot.request_id ? { snapshot, turnId: snapshot.turn_id } : state,
    ),

  applyProjection: (epoch, projection) => {
    if (epoch !== get().readEpoch) return false;
    set({
      source: projection.source,
      day: projection.day,
      items: projection.items,
      pendingItems: projection.pendingItems,
      queuedRequest: projection.queuedRequest,
      result: projection.result,
      historyUnavailable: projection.historyUnavailable,
      loading: false,
      readError: null,
      takeoverPending: false,
    });
    return true;
  },

  failProjection: (epoch, error) => {
    if (epoch !== get().readEpoch) return false;
    set({ loading: false, readError: error });
    return true;
  },

  setTakeoverPending: (takeoverPending) => set({ takeoverPending }),
  setSessionTurns: (sessionTurns) => set({ sessionTurns }),
  setSessionTurnsLoading: (sessionTurnsLoading) =>
    set({ sessionTurnsLoading }),
  setSessionProjections: (sessionProjections) => set({ sessionProjections }),

  addEcho: (echo) => set((state) => ({ outgoing: [...state.outgoing, echo] })),
  updateEcho: (echoId, patch) =>
    set((state) => ({
      outgoing: state.outgoing.map((echo) =>
        echo.echoId === echoId ? { ...echo, ...patch } : echo,
      ),
    })),
  removeEcho: (echoId, options) =>
    set((state) => {
      if (options?.preserveUrls !== true) {
        const target = state.outgoing.find((echo) => echo.echoId === echoId);
        if (target) releaseEchoUrls(target);
      }
      return {
        outgoing: state.outgoing.filter((echo) => echo.echoId !== echoId),
      };
    }),
  removeEchoes: (echoIds) => {
    const ids = new Set(echoIds);
    set((state) => {
      for (const echo of state.outgoing) {
        if (ids.has(echo.echoId)) releaseEchoUrls(echo);
      }
      return {
        outgoing: state.outgoing.filter((echo) => !ids.has(echo.echoId)),
      };
    });
  },

  reset: () =>
    set((state) => {
      for (const echo of state.outgoing) releaseEchoUrls(echo);
      return {
        ...initialTurnProjection,
        readEpoch: state.readEpoch + 1,
        sessionTurns: null,
        sessionTurnsLoading: false,
        sessionProjections: {},
        runtimeTurns: [],
        runtimeReadError: null,
        runtimeProjections: {},
        focusTurnId: null,
        archivedDay: null,
        scrollAnchor: null,
        outgoing: [],
      };
    }),
}));

/** The currently pending question of the displayed turn, if any. */
export function selectPendingQuestion(state: TurnStoreState) {
  const snapshot = state.snapshot;
  if (!snapshot || snapshot.state !== "waiting") return null;
  return snapshot.question;
}

/** The currently open budget request of the displayed turn, if any. */
export function selectBudgetRequest(state: TurnStoreState) {
  const snapshot = state.snapshot;
  if (!snapshot || snapshot.state !== "waiting") return null;
  return snapshot.budget_request;
}

/** Resolve a formal Turn identity to its retained request for live HTTP operations. */
export function findRequestIdForTurn(turnId: string): string | null {
  const state = useTurnStore.getState();
  if (state.snapshot?.turn_id === turnId) return state.snapshot.request_id;
  const retained = state.runtimeTurns.find((entry) => entry.turn_id === turnId);
  if (retained) return retained.request_id;
  const projection = state.runtimeProjections[turnId];
  if (projection) return projection.snapshot.request_id;
  const status = useConnectionStore.getState().status?.runtime;
  if (status?.active_turn_id === turnId && status.active_request_id) return status.active_request_id;
  return null;
}

export function requestIdForTurn(turnId: string): string {
  const requestId = findRequestIdForTurn(turnId);
  if (requestId === null) throw new Error("This Turn no longer has a retained request.");
  return requestId;
}
