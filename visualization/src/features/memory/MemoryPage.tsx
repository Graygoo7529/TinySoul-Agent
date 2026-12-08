import { t, useI18n } from "../../i18n";
/**
 * Memory page (plan §12/P08).
 *
 * Pure 2-column studio:
 * - Left sidebar (`MemoryNav`): `[近期记忆 | 记忆库]` 2-Tab switcher unified with
 *   Home, compact calendar / kind-filter / search icon controls, and the persistent
 *   bottom 3D Celestial Constellation Pod (`MemoryStarMap`).
 * - Right stage: reads the bound `Memory.md`, one persistent memory document, or
 *   expands the interactive full-stage 3D Memory Star-Map.
 */

import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Compass } from "lucide-react";

import type { JsonValue } from "../../api/v2/json";
import type { DayEntry, PageEnvelope, SearchPage } from "../../api/v2/types";
import type { SearchRequestBody } from "../../api/v2/clients";
import { nextContinuation } from "../../api/v2/pagination";
import { CollapsibleStudioSidebar } from "../../components/shell/CollapsibleStudioSidebar";
import { EmptyState } from "../../components/ui/EmptyState";
import { StageBackdropFx } from "../../components/ui/StageBackdropFx";
import { useAppStore } from "../../store/appStore";
import { selectActiveDay, useConnectionStore } from "../../store/connectionStore";
import { usePagedSequence } from "../history/usePagedSequence";
import { SearchPanel, type SearchScopeChoice } from "../resources/SearchPanel";
import { ReferencesPanel } from "../resources/ReferencesPanel";
import { ReflectionDialog } from "../resources/ReflectionDialog";
import { resolveReference, routeTarget } from "../resources/router";
import { useResourceTargets } from "../resources/targetsStore";
import {
  decodeMemoryCatalogItem,
  type MemoryCatalogItem,
} from "./catalogModel";
import {
  ACTIVE_MEMORY_NODE_ID,
  type ActiveMemoryGraphAnchor,
} from "./constellationModel";
import { useMemoryPage } from "./store";
import { MemoryNav } from "./MemoryNav";
import { ActiveMemoryView } from "./ActiveMemoryView";
import { MemoryDocumentView } from "./MemoryDocumentView";
import { MemoryStarMap } from "./MemoryStarMap";

const SEARCH_SCOPES: SearchScopeChoice[] = [
  { id: "all", get label() { return t("memory.scopeAll"); }, value: "all" },
  { id: "daily", get label() { return t("memory.scopeDaily"); }, value: "daily" },
  { id: "entity", get label() { return t("memory.scopeEntity"); }, value: "entity" },
  { id: "concept", get label() { return t("memory.scopeConcept"); }, value: "concept" },
  { id: "fact", get label() { return t("memory.scopeFact"); }, value: "fact" },
  { id: "note", get label() { return t("memory.scopeNote"); }, value: "note" },
];

export function MemoryPage(): ReactElement {
  useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const currentActiveDay = useConnectionStore(selectActiveDay);
  const section = useMemoryPage((s) => s.section);
  const stageMode = useMemoryPage((s) => s.stageMode);
  const activeDay = useMemoryPage((s) => s.activeDay);
  const activeDirectRefs = useMemoryPage((s) => s.activeDirectRefs);
  const kind = useMemoryPage((s) => s.kind);
  const ref = useMemoryPage((s) => s.ref);
  const fragment = useMemoryPage((s) => s.fragment);
  const currentMeta = useMemoryPage((s) => s.currentMeta);
  const currentDirectRefs = useMemoryPage((s) => s.currentDirectRefs);
  const rightPanel = useMemoryPage((s) => s.rightPanel);
  const [organizeOpen, setOrganizeOpen] = useState(false);
  const [days, setDays] = useState<DayEntry[] | null>(null);
  const [cachedFullItems, setCachedFullItems] = useState<MemoryCatalogItem[]>([]);

  // Consume the pending navigation target recorded by the ResourceRouter.
  const pendingTarget = useResourceTargets((s) => s.memory);
  useEffect(() => {
    if (pendingTarget === null) return;
    useMemoryPage.getState().openTarget(pendingTarget);
    useResourceTargets.getState().consumeMemory();
  }, [pendingTarget]);

  // Day directory for Recent Memories & CalendarPopover.
  useEffect(() => {
    const clients = useConnectionStore.getState().clients;
    if (clients === null) {
      setDays(null);
      return;
    }
    const controller = new AbortController();
    clients.session
      .days({ limit: 30 }, { signal: controller.signal })
      .then((page) => {
        if (!controller.signal.aborted) setDays(page.items);
      })
      .catch(() => {
        if (!controller.signal.aborted) setDays(null);
      });
    return () => controller.abort();
  }, [epoch]);

  useEffect(() => {
    setCachedFullItems([]);
  }, [epoch]);

  // Single catalog query sequence: unfiltered on mount (`kind === null`), and
  // re-queried server-side only when the user picks a specific `kind` filter.
  const catalog = usePagedSequence<JsonValue, PageEnvelope>(
    (token, signal) => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.memory.catalog(
        {
          kind: kind ?? undefined,
          continuation: token ?? undefined,
          limit: 100,
        },
        { signal },
      );
    },
    nextContinuation,
    [epoch, kind],
  );

  const decodedSliceItems = useMemo(
    () =>
      catalog.items
        .map(decodeMemoryCatalogItem)
        .filter((item): item is MemoryCatalogItem => item !== null),
    [catalog.items],
  );

  // Merge loaded items into the multi-kind graph cache so filtering the Library
  // tab by one kind never empties Recent Memories or the 3D Star-Map.
  useEffect(() => {
    if (catalog.loading) return;
    if (kind === null) {
      setCachedFullItems(decodedSliceItems);
      return;
    }
    if (decodedSliceItems.length > 0) {
      setCachedFullItems((prev) => {
        const byRef = new Map(prev.map((item) => [item.ref, item]));
        for (const item of decodedSliceItems) {
          byRef.set(item.ref, item);
        }
        return [...byRef.values()];
      });
    }
  }, [catalog.loading, kind, decodedSliceItems]);

  const graphCatalogItems =
    kind === null
      ? decodedSliceItems
      : cachedFullItems.length > 0
        ? cachedFullItems
        : decodedSliceItems;

  const inferredActiveDay =
    currentActiveDay ?? days?.find((entry) => entry.active)?.day ?? null;
  const boundActiveDay = activeDay ?? inferredActiveDay;
  const settledDailyForBoundDay = useMemo(() => {
    if (boundActiveDay === null) return null;
    const targetRef = `memory:daily/${boundActiveDay}`;
    return graphCatalogItems.some((item) => item.ref === targetRef)
      ? targetRef
      : null;
  }, [boundActiveDay, graphCatalogItems]);

  const activeMemoryAnchor = useMemo<ActiveMemoryGraphAnchor>(
    () => ({
      day: boundActiveDay,
      label:
        activeDay !== null && activeDay !== inferredActiveDay
          ? `Memory.md (${activeDay})`
          : "Memory.md",
      outgoingRefs: activeDirectRefs.map((item) => item.ref),
    }),
    [boundActiveDay, activeDay, inferredActiveDay, activeDirectRefs],
  );

  const runSearch = useCallback(
    (body: SearchRequestBody, signal: AbortSignal): Promise<SearchPage> => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.search.searchMemory(body, { signal });
    },
    [],
  );

  const openSearchRef = useCallback(
    async (targetRef: string): Promise<void> => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) return;
      const outcome = await resolveReference(clients, targetRef, {});
      if (outcome.status !== "resolved") {
        useAppStore
          .getState()
          .pushToast(
            outcome.status === "unbound" ? "info" : "error",
            outcome.detail,
          );
        return;
      }
      const target = outcome.value.target;
      if (target.kind === "memory") {
        useMemoryPage.getState().openTarget({
          ref: target.ref,
          day: target.day,
          fragment: target.fragment,
        });
        return;
      }
      routeTarget(epoch, target);
    },
    [epoch],
  );

  const documentAnchor =
    section === "persistent" && ref !== null
      ? { ref, label: currentMeta?.display ?? ref }
      : null;

  const starFocusId = section === "active" ? ACTIVE_MEMORY_NODE_ID : ref;

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-bg">
      <div className="flex min-h-0 flex-1">
        <CollapsibleStudioSidebar tab="memory">
          <MemoryNav
            days={days}
            currentActiveDay={currentActiveDay}
            graphCatalogItems={graphCatalogItems}
            libraryCatalog={{
              items: decodedSliceItems,
              loading: catalog.loading,
              loadingMore: catalog.loadingMore,
              error: catalog.error !== null ? String(catalog.error) : null,
              next: catalog.next,
              reload: catalog.reload,
              loadMore: catalog.loadMore,
            }}
            searchOpen={rightPanel === "search"}
            onToggleSearch={() =>
              useMemoryPage
                .getState()
                .setRightPanel(rightPanel === "search" ? "none" : "search")
            }
            onOrganize={() => setOrganizeOpen(true)}
          />
        </CollapsibleStudioSidebar>

        <div className="studio-stage relative min-w-0 flex-1 overflow-hidden">
          <StageBackdropFx />
          <div className="animate-studio-enter relative z-[1] h-full">
            {stageMode === "starmap" ? (
              <MemoryStarMap
                mode="stage"
                catalogItems={graphCatalogItems}
                activeMemory={activeMemoryAnchor}
                focusId={starFocusId}
                onExitStage={() =>
                  useMemoryPage.getState().setStageMode("document")
                }
                onSelectNode={(nodeId) => {
                  if (nodeId === ACTIVE_MEMORY_NODE_ID) {
                    useMemoryPage.getState().openActiveMemory(activeDay);
                  } else {
                    useMemoryPage.getState().select(nodeId);
                  }
                }}
              />
            ) : section === "active" ? (
              <ActiveMemoryView
                epoch={epoch}
                settledDailyRef={settledDailyForBoundDay}
              />
            ) : ref !== null ? (
              <MemoryDocumentView
                epoch={epoch}
                ref={ref}
                fragment={fragment}
                currentActiveDay={inferredActiveDay}
              />
            ) : (
              <div className="flex h-full items-center justify-center p-6">
                <EmptyState
                  icon={<Compass size={26} />}
                  title={t("memory.persistent")}
                  description={t("memory.libraryHint")}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {rightPanel === "search" && (
        <SearchPanel
          epoch={epoch}
          actionId="memory.search"
          identityKey="memory"
          title={t("memory.searchTitle")}
          placeholder={t("memory.searchPlaceholder")}
          scopes={SEARCH_SCOPES}
          run={runSearch}
          documentAnchor={documentAnchor}
          onOpenRef={(target) => void openSearchRef(target)}
          onClose={() => useMemoryPage.getState().setRightPanel("none")}
        />
      )}
      {rightPanel === "references" && section === "persistent" && ref !== null && (
        <ReferencesPanel
          actionId="memory.search"
          anchor={ref}
          anchorTitle={currentMeta?.display}
          directRefs={currentDirectRefs}
          run={runSearch}
          onOpenRef={(target) => void openSearchRef(target)}
          onClose={() => useMemoryPage.getState().setRightPanel("none")}
        />
      )}
      {organizeOpen && (
        <ReflectionDialog kind="memory" onClose={() => setOrganizeOpen(false)} />
      )}
    </div>
  );
}
