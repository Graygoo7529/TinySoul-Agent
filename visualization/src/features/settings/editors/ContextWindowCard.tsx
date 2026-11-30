import { useCallback, useEffect, useState, type ReactElement } from "react";
import { AlertTriangle, Loader2, RotateCw } from "lucide-react";

import { useI18n } from "../../../i18n";
import type { ConfigScenario, ContextOverview } from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { Card } from "../../../components/ui/Card";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { requestIdForTurn } from "../../../store/turnStore";
import { useConnectionStore } from "../../../store/connectionStore";
import { ContextWindowBreakdown } from "../../context/ContextWindowBreakdown";
import { liveWindowModel } from "../../context/model/windowModel";
import { scenarioLabel } from "../../context/model/segmentPresentation";
import { useTurnActivity } from "../../context/activity";
import { contextClients } from "../../context/panelShared";
import { openSettingsPath } from "../uiStore";
import { usePlannedWindow } from "./contextPlan";

type ViewSource = "live" | "planned";

const SCENARIOS: ConfigScenario[] = ["user", "home_reflection", "memory_reflection"];

/**
 * Settings → Context window card: the same `ContextWindowBreakdown` as the
 * drawer, fed either by the active Turn's Overview ("live") or by the
 * activated scenario layout with saved + draft values ("planned"). Live is
 * only offered while a Turn is active and follows that Turn's scenario; idle
 * defaults to planned/User. The global window fields sit directly below so
 * edits reflow the planned picture immediately.
 */
export function ContextWindowCard({ children }: { children?: ReactElement }): ReactElement {
  const { t } = useI18n();
  const live = useLiveOverview();
  const [source, setSource] = useState<ViewSource>(live.turnId !== null ? "live" : "planned");
  const [scenario, setScenario] = useState<ConfigScenario>("user");
  const planned = usePlannedWindow(scenario);

  // A Turn starting while the card is open makes live available but never
  // steals the current view; a Turn ending falls back to planned.
  useEffect(() => {
    if (live.turnId === null && source === "live") setSource("planned");
  }, [live.turnId, source]);

  const liveScenario = live.overview?.scenario ?? null;
  const showLive = source === "live" && live.turnId !== null;

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold">{t("context.windowHeading")}</div>
          <div className="mt-0.5 text-xs text-fg-muted">
            {showLive ? t("settings.contextWindowLiveHint") : t("settings.contextWindowPlannedHint")}
          </div>
        </div>
        <SegmentedControl
          ariaLabel={t("settings.contextWindowSource")}
          layoutId="context-window-source"
          value={showLive ? "live" : "planned"}
          onChange={setSource}
          items={[
            {
              value: "live",
              label: t("settings.contextWindowLive"),
              disabled: live.turnId === null,
              title: live.turnId === null ? t("settings.contextWindowLiveUnavailable") : undefined,
            },
            { value: "planned", label: t("settings.contextWindowPlanned") },
          ]}
        />
      </div>

      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-line/70 bg-bg-sunken/40 px-4 py-2">
        {showLive ? (
          <>
            {liveScenario !== null && <Badge tone="purple">{scenarioLabel(liveScenario)}</Badge>}
            {live.closed && <Badge tone="yellow">{t("context.ended")}</Badge>}
            {!live.closed && live.stale && <Badge>{t("context.changed")}</Badge>}
            <span className="flex-1" />
            {!live.closed && (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-accent transition-colors hover:bg-accent-soft disabled:opacity-50"
                onClick={live.refresh}
                disabled={live.loading}
              >
                {live.loading ? <Loader2 size={12} className="animate-spin-slow" /> : <RotateCw size={12} />}
                {t("settings.refresh")}
              </button>
            )}
          </>
        ) : (
          <>
            <SegmentedControl
              ariaLabel={t("settings.contextScenario")}
              layoutId="context-window-scenario"
              value={scenario}
              onChange={setScenario}
              items={SCENARIOS.map((value) => ({ value, label: scenarioLabel(value) }))}
            />
            <span className="flex-1" />
            {planned.drafted && <Badge tone="accent">{t("settings.contextDraftPreview")}</Badge>}
            {planned.pendingApply && <Badge tone="yellow">{t("settings.contextPendingApply")}</Badge>}
          </>
        )}
      </div>

      <div className="p-4">
        {showLive ? (
          live.overview !== null ? (
            <ContextWindowBreakdown
              model={liveWindowModel(live.overview)}
              stickyTelemetry
              onOpenConfigPath={openSettingsPath}
            />
          ) : (
            <CardStatus loading={live.loading} error={live.error} />
          )
        ) : planned.model !== null ? (
          <ContextWindowBreakdown
            model={planned.model}
            stickyTelemetry
            onOpenConfigPath={openSettingsPath}
          />
        ) : (
          <CardStatus
            loading={planned.loading}
            error={planned.error !== null ? t("settings.contextLayoutUnavailable", { error: planned.error }) : null}
          />
        )}
      </div>

      {children !== undefined && <div className="border-t border-line">{children}</div>}
    </Card>
  );
}

function CardStatus({ loading, error }: { loading: boolean; error: string | null }) {
  const { t } = useI18n();
  if (error !== null) {
    return (
      <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-warning">
        <AlertTriangle size={13} className="mt-0.5 shrink-0" />
        <span>{error}</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 py-6 text-[12px] text-fg-faint">
      {loading && <Loader2 size={13} className="animate-spin-slow" />}
      {t("settings.readingTheActiveContext")}
    </div>
  );
}

/** The active Turn's Overview, bound to the Turn that was live when read. */
function useLiveOverview() {
  const epoch = useConnectionStore((s) => s.epoch);
  const clients = useConnectionStore((s) => s.clients);
  const liveTurnId = useConnectionStore((s) => s.status?.runtime.active_turn_id ?? null);
  const [boundTurnId, setBoundTurnId] = useState<string | null>(liveTurnId);
  const [overview, setOverview] = useState<ContextOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { closed, stale, markFresh } = useTurnActivity(boundTurnId ?? "__no_context_turn__");

  useEffect(() => {
    if (liveTurnId === null || liveTurnId === boundTurnId) return;
    setBoundTurnId(liveTurnId);
    setOverview(null);
    setError(null);
  }, [boundTurnId, liveTurnId]);

  const refresh = useCallback(() => {
    if (clients === null || boundTurnId === null || closed) return;
    setLoading(true);
    void Promise.resolve()
      .then(() => contextClients(epoch).context.overview(requestIdForTurn(boundTurnId)))
      .then((next) => {
        setOverview(next);
        setError(null);
        markFresh();
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  }, [boundTurnId, clients, closed, epoch, markFresh]);

  useEffect(() => {
    if (boundTurnId !== null && liveTurnId === boundTurnId) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundTurnId, epoch]);

  return {
    turnId: liveTurnId !== null ? boundTurnId : overview !== null ? boundTurnId : null,
    overview,
    loading,
    error,
    closed,
    stale,
    refresh,
  };
}
