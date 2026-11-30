import { t, useI18n } from "../../i18n";
import { requestIdForTurn } from "../../store/turnStore";
/**
 * Context overview: the first screen of the Context drawer (plan §8).
 *
 * Reads only GET /v2/requests/{id}/context and renders the unified token
 * window breakdown (`ContextWindowBreakdown`) grouped by slot
 * (Background/Trace/Working). A segment body is fetched only after the user
 * selects the segment.
 *
 * Refresh semantics (plan §3.5): a context install marks the overview stale
 * without touching what is on screen; an explicit refresh re-reads the
 * overview. When the bound turn ends, the last read stays visible as the
 * captured view, with a route into the day history.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { AlertTriangle, Layers, Loader2, RotateCw } from "lucide-react";

import type { ContextOverview } from "../../api/v2/types";
import { isContextUnavailable } from "../../api/v2/errors";
import { selectActiveTurnId, useConnectionStore } from "../../store/connectionStore";
import { Button } from "../../components/ui/Button";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import { openHistoryBrowser } from "../history/entries";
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
  // A 409 on refresh marks the context closed even before the next status
  // snapshot arrives.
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
          // A refresh against a closed context does not drop the last read.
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
    // The overview is read once when the drawer opens; later updates arrive
    // through the stale marker and the explicit refresh (plan §3.5).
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
          description={t("context.turnEndedContextReadBrowseDayHistory")}
          action={
            <Button variant="outline" onClick={() => openHistoryBrowser(epoch)}>
              {t("context.browseHistory")}
            </Button>
          }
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

function formatCapturedAt(raw: string): string {
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  const date = new Date(parsed);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** After the bound turn ends: jump to the now-active turn, or to history. */
function ClosedAction({ epoch }: { epoch: number }): ReactElement | null {
  const { t } = useI18n();
  const activeTurnId = useConnectionStore(selectActiveTurnId);
  if (activeTurnId !== null) {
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
  return (
    <button
      type="button"
      onClick={() => openHistoryBrowser(epoch)}
      className="shrink-0 font-medium hover:underline"
    >
      {t("context.browseHistory")}
    </button>
  );
}
