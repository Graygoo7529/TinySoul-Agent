import { t, useI18n } from "../../i18n";
/**
 * Memory dual-zone sidebar (plan §12):
 *
 * - Row 1 (`h-10`): domain header + persistent search icon + Memory reflection icon.
 * - Top zone (`运行时 · 当日记录`): pinned `活动记忆 · Memory.md` card paired with its
 *   own compact calendar icon button (day binding applies strictly to `Memory.md`,
 *   never reinterpreting the persistent library below).
 * - Bottom zone (`记忆库 · 长期沉淀`): kind filter pills + typed persistent memory
 *   cards (`daily`, `entity`, `concept`, `fact`, `note`).
 */

import { useMemo, type ReactElement, type ReactNode } from "react";
import { Brain, MessagesSquare, RotateCcw, Search, Sparkles } from "lucide-react";

import type { DayEntry, PageEnvelope } from "../../api/v2/types";
import type { JsonValue } from "../../api/v2/json";
import { nextContinuation } from "../../api/v2/pagination";
import { Badge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { DayPickerPopoverButton } from "../../components/ui/DayPickerPopoverButton";
import { EmptyState } from "../../components/ui/EmptyState";
import { SkeletonRows } from "../../components/ui/Skeleton";
import { Tabs } from "../../components/ui/Tabs";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { usePagedSequence } from "../history/usePagedSequence";
import {
  decodeMemoryCatalogItem,
  memoryStatusMeta,
  type MemoryCatalogItem,
} from "./catalogModel";
import { memoryKindMeta } from "./kindMeta";
import { useMemoryPage } from "./store";

type KindFilter = "all" | "daily" | "entity" | "concept" | "fact" | "note";

function kindTabs(): { value: KindFilter; label: ReactNode }[] {
  return [
    { value: "all", label: t("settings.all") },
    ...(["daily", "entity", "concept", "fact", "note"] as const).map((kind) => {
      const meta = memoryKindMeta(kind);
      const Icon = meta.icon;
      return {
        value: kind,
        label: (
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <Icon size={11} className={`shrink-0 ${meta.iconClass}`} />
            {meta.label}
          </span>
        ),
      };
    }),
  ];
}

export function MemoryNav({
  epoch,
  days,
  currentActiveDay,
  searchOpen,
  onToggleSearch,
  onOrganize,
}: {
  epoch: number;
  days: DayEntry[] | null;
  currentActiveDay: string | null;
  searchOpen: boolean;
  onToggleSearch: () => void;
  onOrganize: () => void;
}): ReactElement {
  useI18n();
  const section = useMemoryPage((s) => s.section);
  const activeDay = useMemoryPage((s) => s.activeDay);
  const kind = useMemoryPage((s) => s.kind);
  const selectedLink = useMemoryPage((s) => s.ref);

  const inferredActiveDay =
    currentActiveDay ?? days?.find((entry) => entry.active)?.day ?? null;
  const isArchivedActiveRead =
    activeDay !== null && activeDay !== inferredActiveDay;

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

  const items = useMemo(
    () =>
      catalog.items
        .map(decodeMemoryCatalogItem)
        .filter((item): item is MemoryCatalogItem => item !== null),
    [catalog.items],
  );
  const unfiltered = kind === null;

  return (
    <aside className="chrome-sidebar flex h-full w-68 shrink-0 flex-col border-r border-line bg-bg-sidebar">
      {/* Row 1: 40px datum-aligned header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-line px-3">
        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px] font-semibold text-fg">
          <Brain size={14} className="shrink-0 text-domain-memory" />
          <span className="truncate">{t("shell.memory")}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <IconButton
            label={t("memory.search")}
            active={searchOpen}
            onClick={onToggleSearch}
          >
            <Search size={14} strokeWidth={1.65} />
          </IconButton>
          <button
            type="button"
            aria-label={t("memory.organize")}
            title={t("memory.organize")}
            onClick={onOrganize}
            className="aurora-sheath btn-aurora-action inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors focus-ring"
          >
            <Sparkles size={13} />
            <span className="sr-only">{t("memory.organize")}</span>
          </button>
        </div>
      </div>

      {/* Top Zone: Runtime Active Memory (`Memory.md`) + exclusive day icon */}
      <div className="shrink-0 border-b border-line/75 px-2.5 py-2">
        <div className="mb-1.5 flex items-center justify-between gap-1.5 px-1">
          <span className="truncate text-[10.5px] font-semibold tracking-wide text-fg-faint uppercase">
            {t("memory.runtimeSection")}
          </span>
          <DayPickerPopoverButton
            ariaLabel={t("memory.memoryDay")}
            days={days}
            selectedDay={activeDay}
            activeDay={inferredActiveDay}
            activeLabel={(day) => t("memory.activeDate", { day })}
            archivedLabel={(day) => t("memory.archivedDate", { day })}
            fallbackActiveLabel={t("history.activeDay")}
            archivedSuffix={t("memory.archived")}
            onChange={(next) => {
              useMemoryPage.getState().setActiveDay(next);
              useMemoryPage.getState().setSection("active");
            }}
          />
        </div>
        <button
          type="button"
          data-memory-active-card
          onClick={() => useMemoryPage.getState().setSection("active")}
          className={`relative flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors focus-ring ${
            section === "active"
              ? "aurora-sheath-calm bg-bg-elev font-medium text-fg dark:bg-white/[0.045]"
              : "border-line/70 bg-bg-elev/45 text-fg-muted hover:border-line-strong hover:bg-hover/65 hover:text-fg"
          }`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                isArchivedActiveRead ? "bg-warning" : "bg-domain-memory"
              }`}
            />
            <span className="truncate text-[12.5px]">{t("memory.active")}</span>
            <span className="font-mono text-[10.5px] text-fg-faint">
              Memory.md
            </span>
          </span>
          <span className="shrink-0 font-mono text-[10.5px] text-fg-faint">
            {activeDay ?? inferredActiveDay ?? ""}
          </span>
        </button>
      </div>

      {/* Bottom Zone: Persistent Long-Term Memory Library */}
      <div className="shrink-0 border-b border-line/65 px-2.5 pt-2 pb-2">
        <div className="mb-1.5 px-1 text-[10.5px] font-semibold tracking-wide text-fg-faint uppercase">
          {t("memory.librarySection")}
        </div>
        <Tabs<KindFilter>
          className="flex-wrap"
          items={kindTabs()}
          value={(kind ?? "all") as KindFilter}
          onChange={(value) => {
            useMemoryPage.getState().setKind(value === "all" ? null : value);
          }}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5">
        {catalog.loading ? (
          <div role="status">
            <span className="sr-only">{t("memory.loadingCatalog")}</span>
            <SkeletonRows />
          </div>
        ) : catalog.error !== null && items.length === 0 ? (
          <EmptyState
            title={t("common.directoryFailed")}
            description={String(catalog.error)}
            action={
              <Button variant="outline" size="sm" onClick={catalog.reload}>
                <RotateCcw size={13} />
                {t("common.retry")}
              </Button>
            }
          />
        ) : items.length === 0 ? (
          unfiltered ? (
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
          ) : (
            <EmptyState
              title={t("memory.matches")}
              description={t("memory.noFilterMatch")}
            />
          )
        ) : (
          <div className="space-y-0.5">
            {items.map((item) => {
              const meta = memoryKindMeta(item.kind);
              const status = memoryStatusMeta(item.status);
              const KindIcon = meta.icon;
              const selected = section === "persistent" && selectedLink === item.ref;
              return (
                <button
                  key={item.ref}
                  type="button"
                  onClick={() => useMemoryPage.getState().select(item.ref)}
                  title={item.ref}
                  className={`relative flex w-full items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-[12.5px] transition-colors ${
                    selected
                      ? "aurora-sheath-calm bg-bg-elev font-medium text-accent dark:bg-white/[0.04]"
                      : "border-transparent text-fg-muted hover:bg-hover"
                  }`}
                >
                  <KindIcon size={12} className={`shrink-0 ${meta.iconClass}`} />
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
                  <Badge tone={meta.tone}>
                    <KindIcon size={10} />
                    {meta.label}
                  </Badge>
                </button>
              );
            })}
            {catalog.next !== null && (
              <Button
                variant="outline"
                size="xs"
                className="w-full"
                loading={catalog.loadingMore}
                onClick={catalog.loadMore}
              >
                {t("common.showMore")}
              </Button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
