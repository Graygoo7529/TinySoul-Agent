import { t, useI18n } from "../../i18n";
import { requestIdForTurn } from "../../store/turnStore";
/**
 * Context overview panels:
 * 1. `SessionContextOverviewPanel` — the primary view of the Session Context
 *    drawer (`GET /v2/context/session`), presenting either the live active User
 *    Turn context, the final snapshot of the latest completed User Turn, or a
 *    clean empty state before any turn has run.
 * 2. `ContextOverviewPanel` — explicit per-request overview (`GET /v2/requests/{id}/context`).
 *
 * Neither view routes to conversation history.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { AlertTriangle, Layers, Loader2, RotateCw } from "lucide-react";

import type { ContextOverview, SessionContextOverview } from "../../api/v2/types";
import { isContextUnavailable } from "../../api/v2/errors";
import { selectActiveTurnId, useConnectionStore } from "../../store/connectionStore";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import { openSettingsPath } from "../settings/uiStore";
import { useTurnActivity } from "./activity";
import { ContextWindowBreakdown } from "./ContextWindowBreakdown";
import { liveWindowModel, overviewWeightTotal } from "./model/windowModel";
import { scenarioLabel } from "./model/segmentPresentation";
import { pushSegment, openContextDrawer } from "./entries";
import {
  ClosedBanner,
  contextClients,
  errorMessage,
  RefreshNotice,
} from "./panelShared";
import { refreshSessionContext, useSessionContextSync } from "./sessionContextStore";

type AvailableSessionOverview = Extract<SessionContextOverview, { available: true }>;

export function SessionContextOverviewPanel({
  epoch,
}: {
  epoch: number;
}): ReactElement {
  useI18n();
  const storeState = useSessionContextSync(epoch, { autoRefreshOnInstall: false });
  const contextGen = useConnectionStore((s) => s.contextGeneration);
  const openedAtGenRef = useRef(contextGen);
  const [displayed, setDisplayed] = useState<AvailableSessionOverview | null>(() =>
    storeState.data?.available ? storeState.data : null,
  );
  const [displayedGen, setDisplayedGen] = useState<number>(storeState.fetchedContextGen);
  const [manualRefreshing, setManualRefreshing] = useState(false);

  // Adopt initial data (including any catch-up fetch up to the generation when
  // this drawer opened), turn switches, or active -> final completion automatically;
  // keep subsequent mid-turn active updates gated behind RefreshNotice so reading never jumps.
  useEffect(() => {
    const incoming = storeState.data;
    if (incoming === null) return;
    if (!incoming.available) {
      setDisplayed(null);
      setDisplayedGen(storeState.fetchedContextGen);
      return;
    }
    setDisplayed((current) => {
      if (
        current === null ||
        current.turn_id !== incoming.turn_id ||
        current.state !== "active" ||
        incoming.state === "final" ||
        storeState.fetchedContextGen <= openedAtGenRef.current
      ) {
        setDisplayedGen(storeState.fetchedContextGen);
        return incoming;
      }
      return current;
    });
  }, [storeState.data, storeState.fetchedContextGen]);

  const handleRefresh = useCallback(() => {
    setManualRefreshing(true);
    void refreshSessionContext(epoch, { force: true })
      .then((res) => {
        if (res?.available) {
          const nowGen = useConnectionStore.getState().contextGeneration;
          openedAtGenRef.current = nowGen;
          setDisplayed(res);
          setDisplayedGen(nowGen);
        }
      })
      .finally(() => setManualRefreshing(false));
  }, [epoch]);

  const activeStale =
    displayed !== null &&
    displayed.state === "active" &&
    contextGen > Math.max(displayedGen, openedAtGenRef.current);

  if (storeState.loading && storeState.data === null && displayed === null) {
    return (
      <div className="flex items-center gap-2 px-1 py-3 text-[12px] text-fg-faint">
        <Loader2 size={13} className="animate-spin-slow" />
        {t("context.loadingInstalled")}
      </div>
    );
  }

  if (storeState.error !== null && displayed === null && storeState.data === null) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
        <AlertTriangle size={12} className="shrink-0" />
        <span className="min-w-0 flex-1">{storeState.error}</span>
        <button
          type="button"
          onClick={handleRefresh}
          className="inline-flex shrink-0 items-center gap-1 font-medium hover:underline"
        >
          <RotateCw size={11} />
          {t("common.retry")}
        </button>
      </div>
    );
  }

  if (displayed === null) {
    return (
      <EmptyState
        icon={<Layers size={26} />}
        title={t("context.emptySessionTitle")}
        description={t("context.emptySessionDescription")}
      />
    );
  }

  const shortTurn = shortTurnBadge(displayed.turn_id);
  const isFinal = displayed.state === "final";

  return (
    <div className="space-y-3">
      {activeStale && (
        <RefreshNotice onRefresh={handleRefresh} refreshing={manualRefreshing} />
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 text-[11px] text-fg-faint">
        <div className="flex items-center gap-2">
          {isFinal ? (
            <Badge tone="gray">
              {t("context.stateFinal")}
              {shortTurn ? ` · ${shortTurn}` : ""}
            </Badge>
          ) : (
            <Badge tone="accent">
              <span className="animate-pulse-dot">●</span> {t("context.stateActive")}
              {shortTurn ? ` · ${shortTurn}` : ""}
            </Badge>
          )}
        </div>
        <span title={displayed.captured_at}>
          {t("context.captured")}{" "}
          <span className="font-mono tabular-nums">
            {formatCapturedAt(displayed.captured_at)}
          </span>
        </span>
      </div>
      <ContextWindowBreakdown
        model={liveWindowModel(displayed)}
        onSelectSegment={(row) => {
          if (row.segment === null) return;
          pushSegment(epoch, displayed.turn_id, row.segment, {
            source: "session",
            state: displayed.state,
            day: displayed.day ?? null,
            resolvedReferences: displayed.resolved_references,
            closed: isFinal,
            weightTotal: overviewWeightTotal(displayed),
          });
        }}
        onOpenConfigPath={(configPath) => {
          openSettingsPath(configPath);
        }}
      />
    </div>
  );
}

type OverviewState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "closed" }
  | { kind: "data"; overview: ContextOverview };

export function ContextOverviewPanel({
  epoch,
  turnId,
}: {
  epoch: number;
  turnId: string;
}): ReactElement {
  useI18n();
  const [state, setState] = useState<OverviewState>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const [fetchClosed, setFetchClosed] = useState(false);
  const { closed: turnClosed, stale, markFresh } = useTurnActivity(turnId);
  const closed = turnClosed || fetchClosed;
  const seqRef = useRef(0);

  const refresh = useCallback(() => {
    const seq = ++seqRef.current;
    const controller = new AbortController();
    setRefreshing(true);
    void (async () => {
      try {
        const overview = await contextClients(epoch).context.overview(
          requestIdForTurn(turnId),
          { signal: controller.signal },
        );
        if (seqRef.current !== seq) return;
        markFresh();
        setFetchClosed(false);
        setState({ kind: "data", overview });
      } catch (error) {
        if (seqRef.current !== seq || controller.signal.aborted) return;
        if (isContextUnavailable(error)) {
          setFetchClosed(true);
          setState((current) =>
            current.kind === "data" ? current : { kind: "closed" },
          );
        } else {
          setState((current) =>
            current.kind === "data"
              ? current
              : { kind: "error", message: errorMessage(error) },
          );
        }
      } finally {
        if (seqRef.current === seq) setRefreshing(false);
      }
    })();
  }, [epoch, turnId, markFresh]);

  useEffect(() => {
    refresh();
    return () => {
      seqRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch, turnId]);

  return (
    <div className="space-y-3">
      {closed && state.kind === "data" && (
        <ClosedBanner action={<ClosedAction epoch={epoch} />} />
      )}
      {!closed && stale && state.kind === "data" && (
        <RefreshNotice onRefresh={refresh} refreshing={refreshing} />
      )}
      {state.kind === "loading" && (
        <div className="flex items-center gap-2 px-1 py-3 text-[12px] text-fg-faint">
          <Loader2 size={13} className="animate-spin-slow" />
          {t("context.loadingInstalled")}
        </div>
      )}
      {state.kind === "error" && (
        <div className="flex items-center gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
          <AlertTriangle size={12} className="shrink-0" />
          <span className="min-w-0 flex-1">{state.message}</span>
          <button
            type="button"
            onClick={refresh}
            className="inline-flex shrink-0 items-center gap-1 font-medium hover:underline"
          >
            <RotateCw size={11} />
            {t("common.retry")}
          </button>
        </div>
      )}
      {state.kind === "closed" && (
        <EmptyState
          icon={<Layers size={26} />}
          title={t("context.turnSContextClosed")}
          description={t("context.emptySessionDescription")}
        />
      )}
      {state.kind === "data" && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] text-fg-faint">
            <span title={state.overview.captured_at}>
              {t("context.captured")}{" "}
              <span className="font-mono tabular-nums">
                {formatCapturedAt(state.overview.captured_at)}
              </span>
            </span>
            {state.overview.scenario !== undefined && state.overview.scenario !== "user" && (
              <Badge tone="purple">{scenarioLabel(state.overview.scenario)}</Badge>
            )}
          </div>
          <ContextWindowBreakdown
            model={liveWindowModel(state.overview)}
            onSelectSegment={(row) => {
              if (row.segment === null) return;
              pushSegment(epoch, state.overview.turn_id, row.segment, {
                source: "request",
                day: state.overview.day ?? null,
                resolvedReferences: state.overview.resolved_references,
                closed,
                weightTotal: overviewWeightTotal(state.overview),
              });
            }}
            onOpenConfigPath={(configPath) => {
              openSettingsPath(configPath);
            }}
          />
        </>
      )}
    </div>
  );
}

function shortTurnBadge(turnId: string): string | null {
  const slash = turnId.lastIndexOf("/");
  if (slash > 0 && slash < turnId.length - 1) {
    return `#${turnId.slice(slash + 1)}`;
  }
  return turnId ? turnId : null;
}

function formatCapturedAt(raw: string): string {
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  const date = new Date(parsed);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function ClosedAction({ epoch }: { epoch: number }): ReactElement | null {
  const { t } = useI18n();
  const activeTurnId = useConnectionStore(selectActiveTurnId);
  if (activeTurnId === null) return null;
  return (
    <button
      type="button"
      onClick={() => openContextDrawer(epoch)}
      className="shrink-0 font-medium hover:underline"
    >
      {t("context.openCurrent")}
    </button>
  );
}
