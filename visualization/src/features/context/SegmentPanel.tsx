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

import { useCallback, useState, type ReactElement } from "react";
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
import { openHistoryBrowser } from "../history/entries";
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
import {
  budgetModeLabel,
  canInspect,
  canQuery,
  classifyRef,
  formatCompactTokens,
  partitionHeapRefs,
  segmentColorClass,
  shapeLabel,
  slotLabel,
  usageLine,
} from "./segments";

export interface SegmentContext {
  /** The turn's day, for owner reads that need the binding. */
  day: string | null;
  /** Overview-resolved locators for dynamic refs (e.g. memory:current). */
  resolvedReferences: Record<string, ResourceLocator>;
  /** The turn was already known closed when the row was selected. */
  closed: boolean;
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
  const [fetchClosed, setFetchClosed] = useState(context.closed);
  const activity = useTurnActivity(turnId);
  const closed = activity.closed || fetchClosed;

  const fetchPage = useCallback(
    async (token: string | null, signal: AbortSignal) => {
      try {
        const page = await contextClients(epoch).context.segment(
          requestIdForTurn(turnId),
          segment.id,
          { continuation: token ?? undefined },
          { signal },
        );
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
    [epoch, turnId, segment.id],
  );

  const seq = usePagedSequence<
    ContextMessage,
    ContextMessagesPage & { items: ContextMessage[] }
  >(fetchPage, (page) => nextContinuation(page), [epoch, turnId, segment.id]);

  return (
    <div className="space-y-3">
      {closed ? (
        <ClosedBanner />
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

      <SegmentBudgetSummary segment={segment} />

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
          closed={closed}
          empty={
            closed ? (
              <EmptyState
                title={t("context.closedSegmentRead")}
                description={t("context.turnEndedBodyCapturedDayHistoryHolds")}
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
}: {
  segment: SegmentView;
}): ReactElement {
  const { t } = useI18n();
  const effectiveMax = segment.budget.effective_max_tokens;
  const hasBaselineSplit =
    segment.compaction.baseline_tokens !== null &&
    segment.compaction.baseline_tokens > 0;

  return (
    <div className="rounded-xl border border-line bg-bg-elev px-3 py-2.5 text-[12px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`h-5 w-[3px] shrink-0 rounded-full ${segmentColorClass(segment)}`}
          />
          <span className="font-mono text-[13px] font-semibold text-fg tabular-nums">
            {effectiveMax !== null && !hasBaselineSplit
              ? `${formatCompactTokens(segment.tokens)} / ${formatCompactTokens(effectiveMax)}`
              : formatCompactTokens(segment.tokens)}
          </span>
          <span className="text-[11px] text-fg-faint">tokens</span>
          <span className="font-mono text-[11px] text-fg-faint tabular-nums">
            · {t("context.characterUsage", { count: segment.chars.toLocaleString() })}
          </span>
          <Badge
            tone={
              segment.budget.mode === "pool_share"
                ? "accent"
                : segment.budget.mode === "fixed"
                  ? "blue"
                  : "gray"
            }
          >
            {budgetModeLabel(segment.budget)}
          </Badge>
          {segment.compaction.summary !== "" && (
            <Badge tone="teal">{segment.compaction.summary}</Badge>
          )}
        </div>

        {segment.budget.config_path !== null && (
          <button
            type="button"
            onClick={() => openSettingsPath(segment.budget.config_path!)}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] font-medium text-accent transition-colors hover:bg-accent-soft"
          >
            <SlidersHorizontal size={12} />
            {t("context.configureBudget")}
          </button>
        )}
      </div>

      {hasBaselineSplit && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-fg-faint font-mono tabular-nums">
          <span>
            {t("context.baselineShort", {
              tokens: formatCompactTokens(segment.compaction.baseline_tokens ?? 0),
            })}
          </span>
          <span>·</span>
          <span>
            {effectiveMax !== null
              ? `${formatCompactTokens(segment.compaction.dynamic_tokens ?? 0)} / ${formatCompactTokens(effectiveMax)}`
              : formatCompactTokens(segment.compaction.dynamic_tokens ?? 0)}
          </span>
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
    if (closed) return undefined;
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
        return canInspect(segment)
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
      {segment.shape === "map" && (
        <Button variant="outline" onClick={() => openHistoryBrowser(epoch)}>
          {t("context.browseDay")}</Button>
      )}
    </section>
  );
}

function SegmentDetails({ segment }: { segment: SegmentView }): ReactElement {
  useI18n();
  const effectiveMax = segment.budget.effective_max_tokens;
  return (
    <Collapsible title={t("common.details")} tone="sunken">
      <DetailGrid
        facts={[
          ["segment id", segment.id],
          ["owner", segment.owner],
          ["slot", slotLabel(segment.slot)],
          ["shape", shapeLabel(segment.shape)],
          ["order", String(segment.order)],
          ["usage", usageLine(segment)],
          ["budget mode", budgetModeLabel(segment.budget)],
          [
            "effective max",
            effectiveMax !== null
              ? `${effectiveMax.toLocaleString()} tokens`
              : t("context.unbounded"),
          ],
          [
            "compaction",
            segment.compaction.summary !== ""
              ? segment.compaction.summary
              : t("context.compactionNone"),
          ],
          [
            "capabilities",
            segment.capabilities.length > 0
              ? segment.capabilities.join(", ")
              : "read only",
          ],
          [
            "root refs",
            segment.root_refs.length > 0 ? segment.root_refs.join(", ") : t("common.none"),
          ],
          [
            "protected refs",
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
