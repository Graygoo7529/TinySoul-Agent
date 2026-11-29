import { useI18n } from "../../../i18n";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowRight, RotateCw } from "lucide-react";
import type { ContextOverview } from "../../../api/v2/context";
import { Badge } from "../../../components/ui/Badge";
import { SectionCard } from "../../../components/ui/Card";
import { requestIdForTurn } from "../../../store/turnStore";
import { useConnectionStore } from "../../../store/connectionStore";
import { ContextWindowBreakdown } from "../../context/ContextWindowBreakdown";
import {
  ClosedBanner,
  contextClients,
  RefreshNotice,
} from "../../context/panelShared";
import { formatCompactTokens } from "../../context/segments";
import { useTurnActivity } from "../../context/activity";
import { useConfigDraftStore } from "../draft/store";
import { useSettingsUiStore, openSettingsPath } from "../uiStore";
import type { SettingsPageId } from "../pages";
import { atomDisplayValue, useDraftField } from "./draftControls";
import {
  AdvancedFields,
  FieldSection,
  SettingsField,
  SettingsPageBody,
} from "./draftCompositeControls";
import { SegmentBudgetControl } from "./SegmentBudgetControl";

const MEBIBYTE = 1024 * 1024;

/**
 * Context configuration: unified token window & compression watermarks,
 * TurnTrace segment budget & stack parameters, Working Plan budget, fixed
 * composition text, and a draft-reactive cross-owner budget blueprint.
 */
export function ContextPage() {
  const { t } = useI18n();
  const triggerApi = useDraftField("context.compression_trigger_ratio");
  const targetApi = useDraftField("context.compression_target_ratio");
  const triggerRatio =
    typeof triggerApi.value === "number" ? triggerApi.value : 0.8;
  const targetRatio =
    typeof targetApi.value === "number" ? targetApi.value : 0.5;
  const invalidRatios = targetRatio >= triggerRatio;

  return (
    <SettingsPageBody>
      <ContextUsageCard />
      <ConfiguredPoolBlueprint />

      <div className="context-rail grid grid-cols-3 overflow-hidden rounded-xl border border-line bg-bg-elev">
        {[
          ["Background", "Session · Home · Memory", "background"],
          ["Trace", t("settings.traceRail"), "trace"],
          ["Working", "Plan · Workspace · Jobs · ACP", "working"],
        ].map(([title, detail, slot], index) => (
          <div
            key={slot}
            className={`relative px-3.5 py-3 ${index > 0 ? "border-l border-line" : ""}`}
          >
            <div className="text-[11px] font-semibold tracking-wide text-accent uppercase">
              {title}
            </div>
            <div className="mt-1 text-[11px] leading-4 text-fg-muted">
              {detail}
            </div>
            {index < 2 && (
              <span className="absolute top-1/2 -right-1.5 z-10 h-3 w-3 -translate-y-1/2 rotate-45 border-t border-r border-line bg-bg-elev" />
            )}
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <FieldSection
          title={t("settings.contextGlobalWindow")}
          description={t(
            "settings.compressionStartsAboveTheTriggerRatioOfTheEffective",
          )}
          paths={[
            "context.max_window_tokens",
            "context.reserved_overhead_tokens",
            "context.compression_trigger_ratio",
            "context.compression_target_ratio",
            "context.max_image_bytes",
          ]}
          overrides={{
            "context.max_window_tokens": { min: 1 },
            "context.reserved_overhead_tokens": { min: 0 },
            "context.compression_trigger_ratio": {
              min: 0.01,
              max: 0.99,
              slider: { min: 0.01, max: 0.99, step: 0.01 },
            },
            "context.compression_target_ratio": {
              min: 0.01,
              max: 0.98,
              slider: { min: 0.01, max: 0.98, step: 0.01 },
            },
            "context.max_image_bytes": {
              min: 1,
              slider: { min: MEBIBYTE, max: 64 * MEBIBYTE, step: MEBIBYTE },
            },
          }}
        />
        {invalidRatios && (
          <div className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3.5 py-2 text-[12px] text-warning">
            <AlertTriangle size={14} className="shrink-0" />
            <span>
              {t("settings.contextRatioOrderWarning", {
                target: targetRatio,
                trigger: triggerRatio,
              })}
            </span>
          </div>
        )}
      </div>

      <SectionCard
        title={t("settings.trace")}
        description={t("settings.contextTraceBudgetDescription")}
      >
        <SegmentBudgetControl
          prefix="context.trace"
          defaultMaxTokens={49152}
          defaultPoolShare={0.6}
        />
        <AdvancedFields
          paths={[
            "context.trace.chunk_tokens",
            "context.trace_branch_factor",
            "context.trace_min_hot_entries",
            "context.max_trace_inspect_chars",
          ]}
        >
          <SettingsField
            path="context.trace.chunk_tokens"
            override={{
              min: 256,
              slider: { min: 512, max: 16384, step: 512 },
            }}
          />
          <SettingsField
            path="context.trace_branch_factor"
            override={{ min: 2, slider: { min: 2, max: 16 } }}
          />
          <SettingsField
            path="context.trace_min_hot_entries"
            override={{ min: 0, slider: { min: 0, max: 32 } }}
          />
          <SettingsField
            path="context.max_trace_inspect_chars"
            override={{
              min: 1024,
              slider: { min: 1024, max: 64 * 1024, step: 1024 },
            }}
          />
        </AdvancedFields>
      </SectionCard>

      <FieldSection
        title={t("settings.contextPlanBudget")}
        description={t("settings.contextPlanBudgetDescription")}
        paths={["context.plan_max_tokens", "context.plan_target_ratio"]}
        overrides={{
          "context.plan_max_tokens": { min: 1 },
          "context.plan_target_ratio": {
            min: 0.01,
            max: 1,
            slider: { min: 0.2, max: 1, step: 0.05 },
          },
        }}
      />

      <FieldSection
        title={t("settings.composition")}
        description={t("settings.optionalFixedSystemIdentityAndJournalTextUsedWhen")}
        paths={["context.system_text", "context.journal"]}
        forceAdvanced={["context.journal"]}
      />

      <RelatedContextLinks />
    </SettingsPageBody>
  );
}

/**
 * Draft-reactive blueprint of the configured reference window, normalized
 * elastic pool weights across `pool_share` segments, and cross-owner jump matrix.
 */
function ConfiguredPoolBlueprint() {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);
  const saved = useConfigDraftStore((s) => s.saved);
  const drafts = useConfigDraftStore((s) => s.drafts);

  const readField = (path: string) =>
    atomDisplayValue({ saved, drafts } as never, path);
  const num = (path: string, fallback: number): number => {
    const raw = readField(path);
    return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
  };
  const modeOf = (path: string): "pool_share" | "fixed" => {
    const raw = readField(path);
    return raw === "fixed" ? "fixed" : "pool_share";
  };

  const maxWindow = num("context.max_window_tokens", 131072);
  const reserved = num("context.reserved_overhead_tokens", 16384);
  const triggerRatio = num("context.compression_trigger_ratio", 0.8);
  const targetRatio = num("context.compression_target_ratio", 0.5);

  const traceMode = modeOf("context.trace.mode");
  const sessionMode = modeOf("session.context.mode");
  const homeMode = modeOf("home.context.mode");

  const traceShare = traceMode === "pool_share" ? num("context.trace.pool_share", 0.6) : 0;
  const sessionShare = sessionMode === "pool_share" ? num("session.context.pool_share", 0.25) : 0;
  const homeShare = homeMode === "pool_share" ? num("home.context.pool_share", 0.15) : 0;
  const totalShare = traceShare + sessionShare + homeShare;

  const poolEntries = [
    {
      id: "trace",
      label: "Trace",
      share: traceShare,
      color: "bg-accent",
      page: "context" as SettingsPageId,
      path: "context.trace.mode",
    },
    {
      id: "session",
      label: "Session",
      share: sessionShare,
      color: "bg-info",
      page: "session" as SettingsPageId,
      path: "session.context.mode",
    },
    {
      id: "home",
      label: "Home",
      share: homeShare,
      color: "bg-domain-home",
      page: "home" as SettingsPageId,
      path: "home.context.mode",
    },
  ].filter((entry) => entry.share > 0);

  const summarizeElastic = (
    mode: "pool_share" | "fixed",
    share: number,
    fixedFallback: number,
    maxPath: string,
  ): string => {
    if (mode === "fixed") {
      return t("settings.budgetSummary.fixed", {
        tokens: formatCompactTokens(num(maxPath, fixedFallback)),
      });
    }
    const pct = totalShare > 0 ? Math.round((share / totalShare) * 100) : 0;
    return t("settings.budgetSummary.poolShare", { percent: pct });
  };

  const homeRest = summarizeElastic(
    homeMode,
    homeShare,
    16384,
    "home.context.max_tokens",
  );
  const homeCatalog = formatCompactTokens(
    num("home.max_skill_catalog_tokens", 4096),
  );

  const matrixRows: Array<{
    key: string;
    title: string;
    dot: string;
    summary: string;
    page: SettingsPageId;
    path: string;
  }> = [
    {
      key: "session",
      title: t("settings.budgetOwner.session"),
      dot: "bg-info",
      summary: summarizeElastic(
        sessionMode,
        sessionShare,
        24576,
        "session.context.max_tokens",
      ),
      page: "session",
      path: "session.context.mode",
    },
    {
      key: "home",
      title: t("settings.budgetOwner.home"),
      dot: "bg-domain-home",
      summary: t("settings.budgetSummary.protectedPlus", {
        base: homeCatalog,
        rest: homeRest,
      }),
      page: "home",
      path: "home.context.mode",
    },
    {
      key: "trace",
      title: t("settings.budgetOwner.trace"),
      dot: "bg-accent",
      summary: summarizeElastic(
        traceMode,
        traceShare,
        49152,
        "context.trace.max_tokens",
      ),
      page: "context",
      path: "context.trace.mode",
    },
    {
      key: "plan",
      title: t("settings.budgetOwner.plan"),
      dot: "bg-success",
      summary: t("settings.budgetSummary.fixed", {
        tokens: formatCompactTokens(num("context.plan_max_tokens", 2048)),
      }),
      page: "context",
      path: "context.plan_max_tokens",
    },
    {
      key: "workspace",
      title: t("settings.budgetOwner.workspace"),
      dot: "bg-domain-workspace",
      summary: t("settings.budgetSummary.fixed", {
        tokens: formatCompactTokens(num("workspace.max_context_tokens", 3000)),
      }),
      page: "workspace",
      path: "workspace.max_context_tokens",
    },
    {
      key: "jobs",
      title: t("settings.budgetOwner.jobs"),
      dot: "bg-domain-execution",
      summary: t("settings.budgetSummary.fixed", {
        tokens: formatCompactTokens(num("jobs.max_context_tokens", 1536)),
      }),
      page: "execution",
      path: "jobs.max_context_tokens",
    },
    {
      key: "acp",
      title: t("settings.budgetOwner.acp"),
      dot: "bg-domain-maintenance",
      summary: t("settings.budgetSummary.fixed", {
        tokens: formatCompactTokens(
          num("capabilities.subagent.max_connections_tokens", 1024),
        ),
      }),
      page: "acp",
      path: "capabilities.subagent.max_connections_tokens",
    },
  ];

  return (
    <SectionCard
      title={t("settings.contextPoolBlueprint")}
      description={t("settings.contextPoolBlueprintDescription")}
    >
      <div className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-bg-sunken/60 px-3 py-2 font-mono text-[11.5px] tabular-nums">
          <span className="text-fg">
            {t("settings.contextWindow")}:{" "}
            <strong>{formatCompactTokens(maxWindow)}</strong>
          </span>
          <span className="text-fg-muted">
            {t("settings.compression")}: {Math.round(triggerRatio * 100)}% →{" "}
            {Math.round(targetRatio * 100)}%
          </span>
          <span className="text-fg-faint">
            {t("context.reservedShort", {
              tokens: formatCompactTokens(reserved),
            })}
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
            {t("settings.contextElasticPoolTitle")}
          </div>
          {poolEntries.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line px-3 py-2 text-[11.5px] text-fg-faint">
              {t("settings.contextElasticPoolAllFixed")}
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-bg-sunken ring-1 ring-inset ring-line/70">
                {poolEntries.map((entry) => {
                  const pct = (entry.share / totalShare) * 100;
                  return (
                    <div
                      key={entry.id}
                      style={{ width: `${pct}%` }}
                      className={`h-full border-r border-bg-elev/40 transition-[width] duration-300 ease-[var(--ease-calm)] last:border-r-0 ${entry.color}`}
                      title={`${entry.label}: ${Math.round(pct)}%`}
                    />
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-fg-muted">
                {poolEntries.map((entry) => {
                  const pct = Math.round((entry.share / totalShare) * 100);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => navigateTo(entry.page, entry.path)}
                      className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-fg"
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${entry.color}`}
                      />
                      <span className="font-medium">{entry.label}</span>
                      <span className="font-mono text-fg-faint tabular-nums">
                        {pct}%
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
            {t("settings.contextOwnerMatrixTitle")}
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {matrixRows.map((row) => (
              <button
                key={row.key}
                type="button"
                onClick={() => navigateTo(row.page, row.path)}
                className="group flex items-center justify-between gap-2 rounded-lg border border-line bg-bg-sunken/50 px-3 py-2 text-left transition-colors hover:border-line-strong hover:bg-hover/60"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${row.dot}`}
                  />
                  <span className="truncate text-[12px] font-medium text-fg">
                    {row.title}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <Badge tone="gray" className="font-mono tabular-nums">
                    {row.summary}
                  </Badge>
                  <ArrowRight
                    size={12}
                    className="text-fg-faint transition-transform group-hover:translate-x-0.5 group-hover:text-accent"
                  />
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </SectionCard>
  );
}

function RelatedContextLinks() {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((state) => state.navigateTo);
  const links: readonly [string, string, SettingsPageId][] = [
    ["Retrieval", t("settings.retrievalLimits"), "search-policies" as const],
    [
      t("settings.taskLimits"),
      t("settings.taskLimitsHint"),
      "llm-tasks" as const,
    ],
    [
      t("settings.modelWindows"),
      t("settings.modelWindowsHint"),
      "llm-models" as const,
    ],
  ];
  return (
    <SectionCard
      title={t("settings.relatedOwnerLimits")}
      description={t("settings.theseLimitsAffectContextInputsOrResultsButRemain")}
    >
      <div className="grid gap-1.5 sm:grid-cols-3">
        {links.map(([title, detail, page]) => (
          <button
            key={page}
            type="button"
            className="group rounded-md border border-line bg-bg-sunken px-3 py-2 text-left transition-colors hover:border-line-strong"
            onClick={() => navigateTo(page)}
          >
            <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-fg">
              <span>{title}</span>
              <span className="text-accent">→</span>
            </div>
            <div className="mt-0.5 text-[11px] leading-4 text-fg-muted">
              {detail}
            </div>
          </button>
        ))}
      </div>
    </SectionCard>
  );
}

function ContextUsageCard() {
  const { t } = useI18n();
  const clients = useConnectionStore((s) => s.clients);
  const epoch = useConnectionStore((s) => s.epoch);
  const liveTurnId = useConnectionStore(
    (s) => s.status?.runtime.active_turn_id ?? null,
  );
  const [boundTurnId, setBoundTurnId] = useState<string | null>(liveTurnId);
  const [overview, setOverview] = useState<ContextOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { closed, stale, markFresh } = useTurnActivity(
    boundTurnId ?? "__no_context_turn__",
  );

  useEffect(() => {
    if (liveTurnId === null || liveTurnId === boundTurnId) return;
    setBoundTurnId(liveTurnId);
    setOverview(null);
    setError(null);
  }, [boundTurnId, liveTurnId]);

  const refresh = useCallback(() => {
    if (clients === null || boundTurnId === null || closed) {
      return;
    }
    setLoading(true);
    void Promise.resolve()
      .then(() => requestIdForTurn(boundTurnId))
      .then((requestId) => contextClients(epoch).context.overview(requestId))
      .then((next) => {
        setOverview(next);
        setError(null);
        markFresh();
      })
      .catch((reason: unknown) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      )
      .finally(() => setLoading(false));
  }, [boundTurnId, clients, closed, epoch, markFresh]);

  useEffect(() => {
    if (boundTurnId !== null && liveTurnId === boundTurnId) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boundTurnId, epoch]);

  return (
    <div className="space-y-2">
      {overview !== null && closed && <ClosedBanner />}
      {overview !== null && !closed && stale && (
        <RefreshNotice onRefresh={refresh} refreshing={loading} />
      )}
      <SectionCard
        title={t("settings.currentContextUsage")}
        description={t("settings.readOnlyInstalledSegmentSizesFromTheBoundTurn")}
        actions={
          boundTurnId !== null && !closed ? (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-[11px] text-accent disabled:opacity-50"
              onClick={refresh}
              disabled={loading}
            >
              <RotateCw size={12} />
              {t("settings.refresh")}
            </button>
          ) : undefined
        }
      >
        {overview !== null ? (
          <ContextWindowBreakdown
            overview={overview}
            onOpenConfigPath={openSettingsPath}
          />
        ) : (
          <div className="text-[12px] text-fg-faint">
            {error ??
              (boundTurnId === null
                ? t("settings.noActiveTurnTheRailBelowShowsTheInstalled")
                : t("settings.readingTheActiveContext"))}
          </div>
        )}
      </SectionCard>
    </div>
  );
}
