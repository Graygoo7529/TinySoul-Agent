import { t, useI18n } from "../../i18n";
import { requestIdForTurn } from "../../store/turnStore";
/**
 * One installed segment's detail (plan §8, API-09 segment body).
 *
 * The reading layout is driven by the segment `shape`; the requests offered
 * follow `capabilities` and the ref owner (never the segment name):
 *
 * - state  — fields/status text; declared refs listed per capability.
 * - heap   — installed vs available refs; opening one reads the owner's
 *            current content (annotated as such), never re-installs it.
 * - stack  — hot records/collapsed nodes: root refs open via context/inspect.
 * - map    — session roots open via context/inspect; the day history entry
 *            stays one click away.
 *
 * The body pages through `messages[{message_index,message}]` with the shared
 * continuation + canonical_json fragment protocol. A 409 context.unavailable
 * ends live reading — no retry — and what is on screen becomes the captured
 * view. UI reading never triggers the model-side inspect/load/evict.
 */

import { useCallback, useState, type CSSProperties, type ReactElement } from "react";
import { SlidersHorizontal } from "lucide-react";

import type {
  ContextMessage,
  ContextMessagesPage,
  ResourceLocator,
  SegmentView,
} from "../../api/v2/types";
import { isContextUnavailable } from "../../api/v2/errors";
import { nextContinuation } from "../../api/v2/pagination";
import type { AppTab } from "../../types/ui";
import { useAppStore } from "../../store/appStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Collapsible } from "../../components/ui/Collapsible";
import { EmptyState } from "../../components/ui/EmptyState";
import { usePagedSequence } from "../history/usePagedSequence";
import { openSettingsPath } from "../settings/uiStore";
import { useTurnActivity } from "./activity";
import { pushContextInspect, pushOwnerResource } from "./entries";
import { MessageList } from "./messages";
import {
  ClosedBanner,
  ContextSequenceStatus,
  contextClients,
  DetailGrid,
  RefRow,
  RefreshNotice,
} from "./panelShared";
import { BudgetMeter } from "./ContextWindowBreakdown";
import { formatCompactTokens, liveSegmentRow } from "./model/windowModel";
import {
  canInspect,
  canQuery,
  classifyRef,
  partitionHeapRefs,
  shapeLabel,
  slotLabel,
  usageLine,
} from "./segments";

export interface SegmentContext {
  /** Read from `/v2/context/session` or per-request `/v2/requests/{id}/context`. */
  source?: "session" | "request";
  /** Lifecycle of the session snapshot when `source === "session"`. */
  state?: "active" | "final";
  /** The turn's day, for owner reads that need the binding. */
  day: string | null;
  /** Overview-resolved locators for dynamic refs (e.g. memory:current). */
  resolvedReferences: Record<string, ResourceLocator>;
  /** The turn was already known closed when the row was selected. */
  closed: boolean;
  /** Pool weight denominator from the overview snapshot, so badge percentages match. */
  weightTotal?: number | null;
}

export function SegmentPanel({
  epoch,
  turnId,
  segment,
  context,
}: {
  epoch: number;
  turnId: string;
  segment: SegmentView;
  context: SegmentContext;
}): ReactElement {
  useI18n();
  const isSession = context.source === "session";
  const [fetchClosed, setFetchClosed] = useState(context.closed);
  const activity = useTurnActivity(turnId);
  const closed = activity.closed || fetchClosed;

  const fetchPage = useCallback(
    async (token: string | null, signal: AbortSignal) => {
      try {
        const page = isSession
          ? await contextClients(epoch).context.sessionSegment(
              segment.id,
              { continuation: token ?? undefined },
              { signal },
            )
          : await contextClients(epoch).context.segment(
              requestIdForTurn(turnId),
              segment.id,
              { continuation: token ?? undefined },
              { signal },
            );
        if (isSession && page.state === "final") {
          setFetchClosed(true);
        }
        return { ...page, items: page.messages };
      } catch (error) {
        if (isContextUnavailable(error)) {
          // Stop live continuation reads; keep what was already read.
          setFetchClosed(true);
          return {
            turn_id: turnId,
            segment_id: segment.id,
            messages: [],
            items: [] as ContextMessage[],
            next_continuation: null,
          };
        }
        throw error;
      }
    },
    [epoch, isSession, turnId, segment.id],
  );

  const seq = usePagedSequence<
    ContextMessage,
    ContextMessagesPage & { items: ContextMessage[] }
  >(fetchPage, (page) => nextContinuation(page), [epoch, isSession, turnId, segment.id]);

  return (
    <div className="space-y-3">
      {closed ? (
        isSession ? (
          <div className="rounded-lg border border-line bg-bg-sunken px-3 py-2 text-[12px] text-fg-muted">
            {t("context.finalReadOnlyHint")}
          </div>
        ) : (
          <ClosedBanner />
        )
      ) : (
        activity.stale && (
          <RefreshNotice
            onRefresh={() => {
              activity.markFresh();
              seq.reload();
            }}
            refreshing={seq.loading}
          />
        )
      )}

      <SegmentBudgetSummary segment={segment} weightTotal={context.weightTotal ?? null} />

      <ShapeSection
        epoch={epoch}
        turnId={turnId}
        segment={segment}
        context={context}
        closed={closed}
      />

      <section>
        <h3 className="px-1 pb-1.5 text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
          {t("context.installedBody")}</h3>
        {seq.items.length > 0 && <MessageList items={seq.items} />}
        <ContextSequenceStatus
          seq={seq}
          closed={closed && !isSession}
          empty={
            closed && !isSession ? (
              <EmptyState
                title={t("context.closedSegmentRead")}
                description={t("context.emptySegment")}
              />
            ) : (
              <EmptyState
                title={t("context.emptySegment")}
                description={t("context.segmentInstalledBodyContent")}
              />
            )
          }
        />
      </section>

      <SegmentDetails segment={segment} />

      <WorkingJump segment={segment} />
    </div>
  );
}

function SegmentBudgetSummary({
  segment,
  weightTotal,
}: {
  segment: SegmentView;
  weightTotal: number | null;
}): ReactElement {
  const { t } = useI18n();
  const row = liveSegmentRow(segment, { used: null, weightTotal });
  const value = row.meterValue ?? segment.tokens;
  const nearCap =
    row.allocation !== null && row.allocation > 0 && value / row.allocation >= 0.85;

  return (
    <div
      style={{ "--c": row.presentation.color } as CSSProperties}
      className="ui-card rounded-xl border border-line bg-bg-elev px-3.5 py-3 shadow-card"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className={`h-9 w-[3px] shrink-0 rounded-full ${
            row.presentation.texture === "hatch" ? "ctx-lane-hatch" : "ctx-lane-solid"
          }`}
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-semibold text-fg">{row.presentation.label}</span>
            <Badge tone={row.badge.tone}>{row.badge.text}</Badge>
            {row.summary !== "" && <Badge tone="teal">{row.summary}</Badge>}
          </span>
          <span className="mt-0.5 block truncate font-mono text-[11px] text-fg-faint tabular-nums">
            {usageLine(segment)}
            {row.baseline !== null &&
              ` · ${t("context.baselinePlus", { tokens: formatCompactTokens(row.baseline) })}`}
          </span>
        </span>
        <BudgetMeter row={row} live />
        <span className="shrink-0 text-right font-mono whitespace-nowrap tabular-nums">
          <span
            className={`inline-flex items-center justify-end gap-1.5 text-[13px] font-semibold ${
              nearCap ? "text-warning" : "text-fg"
            }`}
          >
            {row.allocation !== null && row.baseline !== null && (
              <span className="rounded bg-bg-sunken px-1.5 py-px font-sans text-[10.5px] font-normal text-fg-muted ring-1 ring-line ring-inset">
                {t("context.baselineBadge", { tokens: formatCompactTokens(row.baseline) })}
              </span>
            )}
            <span>
              {row.allocation !== null
                ? `${formatCompactTokens(value)} / ${formatCompactTokens(row.allocation)}`
                : formatCompactTokens(segment.tokens)}
            </span>
          </span>
          {row.target !== null && (
            <span className="block text-[10.5px] text-fg-faint">
              {t("context.reclaimTarget", { tokens: formatCompactTokens(row.target) })}
            </span>
          )}
        </span>
      </div>

      {row.anchor !== null && (
        <div className="mt-2 flex justify-end border-t border-line/60 pt-2">
          <button
            type="button"
            onClick={() => openSettingsPath(row.anchor!)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-accent transition-colors hover:bg-accent-soft"
          >
            <SlidersHorizontal size={12} />
            {t("context.configureBudget")}
          </button>
        </div>
      )}
    </div>
  );
}

/** Shape-driven section above the installed body. */
function ShapeSection({
  epoch,
  turnId,
  segment,
  context,
  closed,
}: {
  epoch: number;
  turnId: string;
  segment: SegmentView;
  context: SegmentContext;
  closed: boolean;
}): ReactElement | null {
  switch (segment.shape) {
    case "heap":
      return (
        <HeapRefs
          epoch={epoch}
          turnId={turnId}
          segment={segment}
          context={context}
          closed={closed}
        />
      );
    case "stack":
    case "map":
      return (
        <RootRefs
          epoch={epoch}
          turnId={turnId}
          segment={segment}
          closed={closed}
        />
      );
    default:
      if (segment.loaded_refs.length > 0 || segment.available_refs.length > 0) {
        return (
          <HeapRefs
            epoch={epoch}
            turnId={turnId}
            segment={segment}
            context={context}
            closed={closed}
          />
        );
      }
      return segment.root_refs.length > 0 ? (
        <RootRefs
          epoch={epoch}
          turnId={turnId}
          segment={segment}
          closed={closed}
        />
      ) : null;
  }
}

/**
 * Heap refs partitioned by installed state. Opening a home/memory ref reads
 * the owner's current content (a separate panel annotates that); session and
 * trace refs follow the inspect route when the segment declares it.
 */
function HeapRefs({
  epoch,
  turnId,
  segment,
  context,
  closed,
}: {
  epoch: number;
  turnId: string;
  segment: SegmentView;
  context: SegmentContext;
  closed: boolean;
}): ReactElement {
  useI18n();
  const partition = partitionHeapRefs(segment);
  const openRef = (ref: string): (() => void) | undefined => {
    switch (classifyRef(ref)) {
      case "home":
      case "memory":
        return () =>
          pushOwnerResource(epoch, ref, {
            turnId,
            day: context.day,
            resolved: context.resolvedReferences[ref],
          });
      case "session":
      case "trace":
        return !closed && canInspect(segment)
          ? () =>
              pushContextInspect(epoch, turnId, ref, {
                canQuery: canQuery(segment),
              })
          : undefined;
      default:
        return undefined;
    }
  };

  return (
    <section className="space-y-2">
      <h3 className="px-1 text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
        {t("context.declaredResources")}</h3>
      {partition.installed.length > 0 && (
        <div className="space-y-1.5">
          {partition.installed.map((ref) => (
            <RefRow
              key={ref}
              reference={ref}
              badges={<Badge tone="accent">{t("context.installed")}</Badge>}
              onOpen={openRef(ref)}
              hint={t("context.loadedResourceHint")}
            />
          ))}
        </div>
      )}
      {partition.available.length > 0 && (
        <div className="space-y-1.5">
          {partition.available.map((ref) => (
            <RefRow
              key={ref}
              reference={ref}
              badges={<Badge>{t("context.available")}</Badge>}
              onOpen={openRef(ref)}
              hint={t("context.availableResourceHint")}
            />
          ))}
        </div>
      )}
      {partition.installed.length === 0 && partition.available.length === 0 && (
        <div className="px-1 py-1 text-[12px] text-fg-faint">
          {t("context.noResources")}</div>
      )}
      <p className="px-1 text-[11px] leading-4 text-fg-faint">
        {t("context.resourceReadHint")}</p>
    </section>
  );
}

/** Root refs of stack/map (and declared refs of state) segments. */
function RootRefs({
  epoch,
  turnId,
  segment,
  closed,
}: {
  epoch: number;
  turnId: string;
  segment: SegmentView;
  closed: boolean;
}): ReactElement {
  const { t } = useI18n();
  const inspectable = canInspect(segment) && !closed;
  const queryable = canQuery(segment);
  return (
    <section className="space-y-2">
      <h3 className="px-1 text-[11px] font-semibold tracking-wide text-fg-faint uppercase">
        {t("context.entryPoints")}</h3>
      <div className="space-y-1.5">
        {segment.root_refs.map((ref) => (
          <RefRow
            key={ref}
            reference={ref}
            onOpen={
              inspectable
                ? () => pushContextInspect(epoch, turnId, ref, { canQuery: queryable })
                : undefined
            }
            hint={
              inspectable
                ? t("context.readReference")
                : t("context.noInspectRoute")
            }
          />
        ))}
      </div>
    </section>
  );
}

function SegmentDetails({ segment }: { segment: SegmentView }): ReactElement {
  const { t } = useI18n();
  return (
    <Collapsible title={t("common.details")} tone="sunken">
      <DetailGrid
        facts={[
          [t("context.detail.segmentId"), segment.id],
          [t("context.detail.owner"), segment.owner],
          [t("context.detail.slot"), slotLabel(segment.slot)],
          [t("context.detail.shape"), shapeLabel(segment.shape)],
          [t("context.detail.order"), String(segment.order)],
          [t("context.detail.usage"), usageLine(segment)],
          [
            t("context.detail.capabilities"),
            segment.capabilities.length > 0
              ? segment.capabilities.join(", ")
              : t("context.detail.readOnly"),
          ],
          [
            t("context.detail.rootRefs"),
            segment.root_refs.length > 0 ? segment.root_refs.join(", ") : t("common.none"),
          ],
          [
            t("context.detail.protectedRefs"),
            segment.protected_refs.length > 0
              ? segment.protected_refs.join(", ")
              : t("common.none"),
          ],
        ]}
      />
    </Collapsible>
  );
}

/** Working-slot segments ref out to their owner page (F5/F6 deepen these). */
function WorkingJump({ segment }: { segment: SegmentView }): ReactElement | null {
  const { t } = useI18n();
  if (segment.slot !== "working") return null;
  const target: { tab: AppTab; label: string } | null =
    segment.owner === "workspace"
      ? { tab: "workspace", label: t("context.openWorkspace") }
      : segment.owner === "jobs" || segment.owner === "subagent"
        ? { tab: "runtime", label: t("context.openRuntime") }
        : null;
  if (target === null) return null;
  return (
    <Button
      variant="outline"
      onClick={() => {
        useInspectorStore.getState().close();
        useAppStore.getState().setActiveTab(target.tab);
      }}
    >
      {target.label}
    </Button>
  );
}
