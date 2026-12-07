import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Clock,
  FileText,
  Library,
  ListFilter,
  MessagesSquare,
  RotateCcw,
  Search,
  Sparkles,
  X,
} from "lucide-react";

import type { DayEntry } from "../../api/v2/types";
import { Badge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { CalendarPopover } from "../../components/ui/CalendarPopover";
import { EmptyState } from "../../components/ui/EmptyState";
import { SkeletonRows } from "../../components/ui/Skeleton";
import { Tabs } from "../../components/ui/Tabs";
import { t, useI18n } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import {
  memoryStatusMeta,
  type MemoryCatalogItem,
} from "./catalogModel";
import {
  ACTIVE_MEMORY_NODE_ID,
  deriveRecentMemories,
  type ActiveMemoryGraphAnchor,
} from "./constellationModel";
import { memoryKindMeta, type MemoryKind } from "./kindMeta";
import { MemoryStarMap } from "./MemoryStarMap";
import { useMemoryPage, type MemoryNavTab } from "./store";

export interface CatalogViewSlice {
  items: MemoryCatalogItem[];
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  next: string | null;
  reload: () => void;
  loadMore: () => void;
}

const ALL_KINDS: readonly MemoryKind[] = [
  "daily",
  "entity",
  "concept",
  "fact",
  "note",
];

export function MemoryNav({
  days,
  currentActiveDay,
  graphCatalogItems,
  libraryCatalog,
  searchOpen,
  onToggleSearch,
  onOrganize,
}: {
  days: readonly DayEntry[] | null;
  currentActiveDay: string | null;
  /** Unfiltered catalog items powering Recent Memories & the 3D Star-Map. */
  graphCatalogItems: readonly MemoryCatalogItem[];
  /** Currently active catalog slice for the Library tab (filtered by `kind` when set). */
  libraryCatalog: CatalogViewSlice;
  searchOpen: boolean;
  onToggleSearch: () => void;
  onOrganize: () => void;
}): ReactElement {
  useI18n();
  const navTab = useMemoryPage((s) => s.navTab);
  const section = useMemoryPage((s) => s.section);
  const stageMode = useMemoryPage((s) => s.stageMode);
  const starPodCollapsed = useMemoryPage((s) => s.starPodCollapsed);
  const activeDay = useMemoryPage((s) => s.activeDay);
  const activeDirectRefs = useMemoryPage((s) => s.activeDirectRefs);
  const kind = useMemoryPage((s) => s.kind);
  const selectedLink = useMemoryPage((s) => s.ref);

  const recent = useMemo(
    () =>
      deriveRecentMemories({
        activeDay: currentActiveDay,
        days,
        catalogItems: graphCatalogItems,
        activeDirectRefs,
      }),
    [currentActiveDay, days, graphCatalogItems, activeDirectRefs],
  );

  const inferredActiveDay = recent.activeDay;
  const isArchivedActiveRead =
    activeDay !== null && activeDay !== inferredActiveDay;
  const isTodayActiveSelected =
    section === "active" && !isArchivedActiveRead;

  const activeMemoryAnchor = useMemo<ActiveMemoryGraphAnchor>(
    () => ({
      day: activeDay ?? inferredActiveDay,
      label: isArchivedActiveRead
        ? `Memory.md (${activeDay})`
        : "Memory.md",
      outgoingRefs: activeDirectRefs.map((item) => item.ref),
    }),
    [activeDay, inferredActiveDay, isArchivedActiveRead, activeDirectRefs],
  );

  const starFocusId =
    section === "active" ? ACTIVE_MEMORY_NODE_ID : selectedLink;

  const handleSelectStarNode = (nodeId: string) => {
    if (nodeId === ACTIVE_MEMORY_NODE_ID) {
      useMemoryPage.getState().openActiveMemory(activeDay);
      return;
    }
    useMemoryPage.getState().select(nodeId);
  };

  const renderCatalogRow = (
    item: MemoryCatalogItem,
    showKindBadge: boolean,
  ): ReactElement => {
    const meta = memoryKindMeta(item.kind);
    const status = memoryStatusMeta(item.status);
    const KindIcon = meta.icon;
    const selected = section === "persistent" && selectedLink === item.ref;
    return (
      <button
        key={item.ref}
        type="button"
        onClick={() => {
          useMemoryPage.getState().select(item.ref);
          if (stageMode === "starmap") {
            useMemoryPage.getState().setStageMode("document");
          }
        }}
        title={item.ref}
        className={`relative flex w-full cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-[12.5px] transition-colors focus-ring ${
          selected
            ? "aurora-sheath-calm bg-bg-elev font-medium text-fg dark:bg-white/[0.045]"
            : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
        }`}
      >
        <KindIcon
          size={12.5}
          strokeWidth={1.65}
          className={`shrink-0 ${meta.iconClass}`}
        />
        <span className="min-w-0 flex-1 truncate">{item.display}</span>
        {item.redirectTo !== null && (
          <Badge
            tone="orange"
            title={t("memory.redirectTo", { ref: item.redirectTo })}
          >
            {t("memory.redirect")}
          </Badge>
        )}
        {item.status !== "" && item.status !== "active" && (
          <Badge tone={status.tone}>{status.label}</Badge>
        )}
        {showKindBadge && (
          <Badge tone={meta.tone}>
            <KindIcon size={10} strokeWidth={1.7} />
            {meta.label}
          </Badge>
        )}
      </button>
    );
  };

  const renderEmptyOnboarding = (): ReactElement => (
    <div className="m-1.5 space-y-2.5 rounded-xl border border-dashed border-line bg-bg-elev/60 px-3 py-3.5 text-left">
      <div className="space-y-1">
        <div className="text-[12.5px] font-medium text-fg">
          {t("memory.persistentKnowledgeYet")}
        </div>
        <p className="text-[11.5px] leading-4.5 text-fg-muted">
          {t("memory.knowledgeSettlesMemoryReflectionOrganizesDayAlso")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <Button
          variant="outline"
          size="xs"
          className="aurora-sheath-calm relative text-accent"
          onClick={() => useAppStore.getState().setActiveTab("chat")}
        >
          <MessagesSquare size={12} strokeWidth={1.65} />
          {t("memory.startConversation")}
        </Button>
        <Button variant="outline" size="xs" onClick={onOrganize}>
          <Sparkles size={12} strokeWidth={1.65} />
          {t("memory.organize")}
        </Button>
      </div>
    </div>
  );

  return (
    <aside className="chrome-sidebar flex h-full w-68 shrink-0 flex-col border-r border-line bg-bg-sidebar">
      {/* Row 1: 40px datum-aligned 2-Tab header matching HomePage & Workspace */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-line px-2.5">
        <Tabs<MemoryNavTab>
          compact
          items={[
            {
              value: "recent",
              label: (
                <span className="inline-flex items-center gap-1">
                  <Clock size={11.5} strokeWidth={1.7} />
                  <span>{t("memory.recent")}</span>
                </span>
              ),
            },
            {
              value: "library",
              label: (
                <span className="inline-flex items-center gap-1">
                  <Library size={11.5} strokeWidth={1.7} />
                  <span>{t("memory.persistent")}</span>
                </span>
              ),
            },
          ]}
          value={navTab}
          onChange={(next) => useMemoryPage.getState().setNavTab(next)}
        />

        <div className="flex shrink-0 items-center gap-1">
          {navTab === "recent" ? (
            <CalendarPopover
              ariaLabel={t("memory.memoryDay")}
              days={days}
              selectedDay={activeDay}
              activeDay={inferredActiveDay}
              extraRecordedDays={recent.settledDailyDays}
              activeLabel={(day) => t("memory.activeDate", { day })}
              archivedLabel={(day) => t("memory.archivedDate", { day })}
              fallbackActiveLabel={t("history.activeDay")}
              onChange={(picked) => {
                useMemoryPage.getState().openActiveMemory(picked);
                useMemoryPage.getState().setStageMode("document");
              }}
            />
          ) : (
            <KindFilterPopoverButton
              selectedKind={kind}
              onSelectKind={(next) => useMemoryPage.getState().setKind(next)}
            />
          )}
          <IconButton
            label={t("memory.search")}
            active={searchOpen}
            onClick={onToggleSearch}
          >
            <Search size={14} strokeWidth={1.65} />
          </IconButton>
        </div>
      </div>

      {/* Scrollable Middle Navigation Body */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
        {navTab === "recent" ? (
          <div className="space-y-3">
            {/* Section 1: Recent Timeline (Today's Memory.md + Recent Daily Logs) */}
            <div className="space-y-0.5">
              <div className="px-2 pb-1 text-[10.5px] font-semibold tracking-wide text-fg-faint uppercase">
                {t("memory.recentTimelineSection")}
              </div>

              {/* Pinned Today's Active Memory.md — named directly as YYYY-MM-DD without green dot */}
              <button
                type="button"
                data-memory-active-card
                title={
                  inferredActiveDay
                    ? t("memory.activeDate", { day: inferredActiveDay })
                    : "Memory.md"
                }
                onClick={() => {
                  useMemoryPage.getState().openActiveMemory(null);
                  if (stageMode === "starmap") {
                    useMemoryPage.getState().setStageMode("document");
                  }
                }}
                className={`relative flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-md border px-2 py-1.5 text-left text-[12.5px] transition-colors focus-ring ${
                  isTodayActiveSelected
                    ? "aurora-sheath-calm bg-bg-elev font-medium text-fg dark:bg-white/[0.045]"
                    : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <FileText
                    size={12.5}
                    strokeWidth={1.65}
                    className={`shrink-0 ${
                      isTodayActiveSelected ? "text-accent" : "text-fg-faint"
                    }`}
                  />
                  <span className="truncate tabular-nums">
                    {inferredActiveDay ?? "Memory.md"}
                  </span>
                </span>
                {inferredActiveDay !== null && (
                  <span className="shrink-0 font-mono text-[10.5px] text-fg-faint">
                    Memory.md
                  </span>
                )}
              </button>

              {/* Explicit archived Memory.md selection indicator when opened via calendar */}
              {section === "active" &&
                isArchivedActiveRead &&
                !recent.recentDays.some(
                  (d) => d.day === activeDay && d.kind === "unorganized_active",
                ) && (
                  <button
                    type="button"
                    onClick={() => {
                      useMemoryPage.getState().openActiveMemory(activeDay);
                      if (stageMode === "starmap") {
                        useMemoryPage.getState().setStageMode("document");
                      }
                    }}
                    className="aurora-sheath-calm relative flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-md border bg-bg-elev px-2 py-1.5 text-left text-[12.5px] font-medium text-fg dark:bg-white/[0.045]"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <FileText
                        size={12.5}
                        strokeWidth={1.65}
                        className="shrink-0 text-warning"
                      />
                      <span className="truncate tabular-nums">
                        {activeDay}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-warning">
                      Memory.md
                    </span>
                  </button>
                )}

              {recent.todayDaily !== null &&
                renderCatalogRow(recent.todayDaily, true)}

              {recent.recentDays.map((entry) => {
                if (entry.kind === "daily" && entry.dailyItem !== null) {
                  return renderCatalogRow(entry.dailyItem, true);
                }
                const selected =
                  section === "active" && activeDay === entry.day;
                return (
                  <button
                    key={`raw-${entry.day}`}
                    type="button"
                    onClick={() => {
                      useMemoryPage.getState().openActiveMemory(entry.day);
                      if (stageMode === "starmap") {
                        useMemoryPage.getState().setStageMode("document");
                      }
                    }}
                    title={t("memory.archivedDate", { day: entry.day })}
                    className={`relative flex w-full cursor-pointer items-center justify-between gap-1.5 rounded-md border px-2 py-1.5 text-left text-[12.5px] transition-colors focus-ring ${
                      selected
                        ? "aurora-sheath-calm bg-bg-elev font-medium text-fg dark:bg-white/[0.045]"
                        : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <FileText
                        size={12.5}
                        strokeWidth={1.65}
                        className={`shrink-0 ${
                          selected ? "text-accent" : "text-fg-faint"
                        }`}
                      />
                      <span className="truncate tabular-nums">
                        {entry.day}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-fg-faint">
                      Memory.md
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Section 2: Recent Linked / Updated Structured Knowledge */}
            {recent.recentKnowledge.length > 0 ? (
              <div className="space-y-0.5 pt-1">
                <div className="px-2 pb-1 text-[10.5px] font-semibold tracking-wide text-fg-faint uppercase">
                  {t("memory.recentKnowledgeSection")}
                </div>
                {recent.recentKnowledge.map((item) =>
                  renderCatalogRow(item, true),
                )}
              </div>
            ) : (
              !libraryCatalog.loading &&
              graphCatalogItems.length === 0 &&
              renderEmptyOnboarding()
            )}
          </div>
        ) : /* Library Tab */ libraryCatalog.loading ? (
          <div role="status">
            <span className="sr-only">{t("memory.loadingCatalog")}</span>
            <SkeletonRows />
          </div>
        ) : libraryCatalog.error !== null &&
          libraryCatalog.items.length === 0 ? (
          <EmptyState
            title={t("common.directoryFailed")}
            description={libraryCatalog.error}
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={libraryCatalog.reload}
              >
                <RotateCcw size={13} />
                {t("common.retry")}
              </Button>
            }
          />
        ) : libraryCatalog.items.length === 0 ? (
          kind === null ? (
            renderEmptyOnboarding()
          ) : (
            <EmptyState
              title={t("memory.matches")}
              description={t("memory.noFilterMatch")}
              action={
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => useMemoryPage.getState().setKind(null)}
                >
                  {t("memory.clearKindFilter")}
                </Button>
              }
            />
          )
        ) : (
          <div className="space-y-0.5">
            {libraryCatalog.items.map((item) =>
              renderCatalogRow(item, kind === null),
            )}
            {libraryCatalog.next !== null && (
              <Button
                variant="outline"
                size="xs"
                className="mt-1 w-full"
                loading={libraryCatalog.loadingMore}
                onClick={libraryCatalog.loadMore}
              >
                {t("common.showMore")}
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Persistent Bottom 3D Celestial Constellation Pod */}
      <MemoryStarMap
        mode="pod"
        catalogItems={graphCatalogItems}
        activeMemory={activeMemoryAnchor}
        focusId={starFocusId}
        collapsed={starPodCollapsed}
        onToggleCollapse={() =>
          useMemoryPage.getState().setStarPodCollapsed(!starPodCollapsed)
        }
        onExpandStage={
          stageMode === "starmap"
            ? undefined
            : () => useMemoryPage.getState().setStageMode("starmap")
        }
        onExitStage={
          stageMode === "starmap"
            ? () => useMemoryPage.getState().setStageMode("document")
            : undefined
        }
        onSelectNode={handleSelectStarNode}
      />
    </aside>
  );
}

function KindFilterPopoverButton({
  selectedKind,
  onSelectKind,
}: {
  selectedKind: string | null;
  onSelectKind: (kind: string | null) => void;
}): ReactElement {
  useI18n();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 84,
    left: 160,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const el = triggerRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        const menuW = 176;
        const maxLeft = Math.max(8, window.innerWidth - menuW - 8);
        setCoords({
          top: Math.round(rect.bottom + 6),
          left: Math.min(maxLeft, Math.max(8, Math.round(rect.right - menuW))),
        });
      }
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeMeta =
    selectedKind !== null ? memoryKindMeta(selectedKind) : null;
  const ActiveIcon = activeMeta?.icon;

  const portalRoot =
    typeof document !== "undefined"
      ? (document.getElementById("root") ?? document.body)
      : null;

  const popover = open ? (
    <div
      ref={menuRef}
      role="listbox"
      aria-label={t("memory.filterKind")}
      data-kind-filter-popover
      style={{ position: "fixed", top: coords.top, left: coords.left }}
      className="glass-elev aurora-sheath-calm shadow-pop animate-glass-in z-(--z-subdrawer) w-44 rounded-xl border p-1.5"
    >
      <div className="px-2 pt-0.5 pb-1 text-[10.5px] font-medium text-fg-faint">
        {t("memory.filterKind")}
      </div>
      <div className="space-y-0.5">
        <button
          type="button"
          role="option"
          aria-selected={selectedKind === null}
          data-kind-option="all"
          onClick={() => {
            onSelectKind(null);
            setOpen(false);
          }}
          className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors focus-ring ${
            selectedKind === null
              ? "aurora-sheath-calm relative bg-bg-elev font-medium text-fg dark:bg-white/[0.05]"
              : "text-fg-muted hover:bg-hover hover:text-fg"
          }`}
        >
          <span>{t("settings.all")}</span>
          {selectedKind === null && (
            <Check size={12} className="shrink-0 text-accent" />
          )}
        </button>

        {ALL_KINDS.map((k) => {
          const meta = memoryKindMeta(k);
          const Icon = meta.icon;
          const selected = selectedKind === k;
          return (
            <button
              key={k}
              type="button"
              role="option"
              aria-selected={selected}
              data-kind-option={k}
              onClick={() => {
                onSelectKind(k);
                setOpen(false);
              }}
              className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors focus-ring ${
                selected
                  ? "aurora-sheath-calm relative bg-bg-elev font-medium text-fg dark:bg-white/[0.05]"
                  : "text-fg-muted hover:bg-hover hover:text-fg"
              }`}
            >
              <span className="inline-flex items-center gap-2">
                <Icon
                  size={12.5}
                  strokeWidth={1.65}
                  className={`shrink-0 ${meta.iconClass}`}
                />
                <span>{meta.label}</span>
              </span>
              {selected && (
                <Check size={12} className="shrink-0 text-accent" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <>
      {activeMeta !== null && ActiveIcon !== undefined ? (
        <div className="aurora-sheath-calm relative inline-flex h-7 items-center rounded-md border bg-bg-elev pr-0.5 pl-1.5 text-[11px] font-medium text-fg dark:bg-white/[0.05]">
          <button
            ref={triggerRef}
            type="button"
            aria-label={t("memory.filterKind")}
            title={`${t("memory.filterKind")} · ${activeMeta.label}`}
            aria-haspopup="listbox"
            aria-expanded={open}
            data-kind-filter-trigger
            onClick={() => setOpen((prev) => !prev)}
            className="inline-flex h-6 cursor-pointer items-center justify-center pr-0.5 focus-ring"
          >
            <ActiveIcon
              size={13}
              strokeWidth={1.7}
              className={activeMeta.iconClass}
            />
          </button>
          <button
            type="button"
            aria-label={t("memory.clearKindFilter")}
            title={t("memory.clearKindFilter")}
            onClick={() => onSelectKind(null)}
            className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-fg-faint transition-colors hover:bg-hover hover:text-fg focus-ring"
          >
            <X size={10.5} />
          </button>
        </div>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          aria-label={t("memory.filterKind")}
          title={t("memory.filterKind")}
          aria-haspopup="listbox"
          aria-expanded={open}
          data-kind-filter-trigger
          onClick={() => setOpen((prev) => !prev)}
          className={`inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors focus-ring ${
            open
              ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.05]"
              : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
          }`}
        >
          <ListFilter size={14} strokeWidth={1.65} />
        </button>
      )}
      {popover !== null
        ? portalRoot !== null
          ? createPortal(popover, portalRoot)
          : popover
        : null}
    </>
  );
}
