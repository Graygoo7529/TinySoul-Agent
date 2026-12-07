import { t, useI18n } from "../../i18n";
/**
 * Memory page navigation (left panel, plan §12).
 *
 * Active section: the day selector binds the active Memory.md read to one
 * day (the current active day or an archive day) — it never reinterprets the
 * knowledge base. Knowledge section: kind tabs plus the server-side name
 * filter over the persistent catalog; a completely empty knowledge base
 * offers the honest next steps (talk to the agent, or organize memory)
 * instead of a promotional blurb.
 */

import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from "react";
import { CalendarDays, MessagesSquare, RotateCcw, Sparkles } from "lucide-react";

import type { DayEntry } from "../../api/v2/types";
import type { JsonValue } from "../../api/v2/json";
import type { PageEnvelope } from "../../api/v2/types";
import { nextContinuation } from "../../api/v2/pagination";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { SkeletonRows } from "../../components/ui/Skeleton";
import { Tabs } from "../../components/ui/Tabs";
import { useAppStore } from "../../store/appStore";
import { useConnectionStore } from "../../store/connectionStore";
import { usePagedSequence } from "../history/usePagedSequence";
import { decodeMemoryCatalogItem, memoryStatusMeta, type MemoryCatalogItem } from "./catalogModel";
import { memoryKindMeta } from "./kindMeta";
import { useMemoryPage } from "./store";

type KindFilter = "all" | "daily" | "entity" | "concept" | "fact" | "note";

function kindTabs(): { value: KindFilter; label: ReactNode }[] { return [
  { value: "all", label: t("settings.all") },
  ...(["daily", "entity", "concept", "fact", "note"] as const).map((kind) => {
    const meta = memoryKindMeta(kind);
    const Icon = meta.icon;
    return {
      value: kind,
      label: <span className="inline-flex items-center gap-1 whitespace-nowrap"><Icon size={11} className={`shrink-0 ${meta.iconClass}`} />{meta.label}</span>,
    };
  }),
]; }

export function MemoryNav({
  epoch,
  days,
  onOrganize,
}: {
  epoch: number;
  days: DayEntry[] | null;
  onOrganize: () => void;
}): ReactElement {
  const section = useMemoryPage((s) => s.section);
  return (
    <aside className="chrome-sidebar flex h-full w-68 shrink-0 flex-col border-r border-line bg-bg-sidebar">
      {section === "active" ? (
        <ActiveNav days={days} />
      ) : (
        <KnowledgeNav epoch={epoch} onOrganize={onOrganize} />
      )}
    </aside>
  );
}

function ActiveNav({ days }: { days: DayEntry[] | null }): ReactElement {
  useI18n();
  const activeDay = useMemoryPage((s) => s.activeDay);
  return (
    <>
      <div className="border-b border-line px-3 py-2">
        <label className="flex items-center gap-2 text-[11px] text-fg-faint">
          <CalendarDays size={12} className="shrink-0" />
          <select
            value={activeDay ?? ""}
            onChange={(event) =>
              useMemoryPage
                .getState()
                .setActiveDay(event.target.value === "" ? null : event.target.value)
            }
            aria-label={t("memory.memoryDay")}
            className="h-7 w-full rounded-lg border border-line bg-bg px-2 text-[12px] outline-none focus:border-accent"
          >
            {days === null && <option value="">{t("history.activeDay")}</option>}
            {days?.map((entry) => (
              <option key={entry.day} value={entry.active ? "" : entry.day}>
                {entry.active ? t("memory.activeDate", { day: entry.day }) : t("memory.archivedDate", { day: entry.day })}
              </option>
            ))}
            {days !== null &&
              activeDay !== null &&
              !days.some((entry) => entry.day === activeDay) && (
                <option value={activeDay}>{activeDay} {t("memory.archived")}</option>
              )}
          </select>
        </label>
      </div>
      <div className="px-3 py-2 text-[11px] leading-4.5 text-fg-faint">
        {t("memory.dayScope")}</div>
    </>
  );
}

function KnowledgeNav({
  epoch,
  onOrganize,
}: {
  epoch: number;
  onOrganize: () => void;
}): ReactElement {
  useI18n();
  const kind = useMemoryPage((s) => s.kind);
  const query = useMemoryPage((s) => s.query);
  const selectedLink = useMemoryPage((s) => s.ref);
  const [filter, setFilter] = useState(query);

  // Debounce the filter into the server-side catalog query.
  useEffect(() => {
    const handle = window.setTimeout(() => {
      if (useMemoryPage.getState().query !== filter) {
        useMemoryPage.getState().setQuery(filter);
      }
    }, 250);
    return () => window.clearTimeout(handle);
  }, [filter]);

  const catalog = usePagedSequence<JsonValue, PageEnvelope>(
    (token, signal) => {
      const clients = useConnectionStore.getState().clients;
      if (clients === null) {
        return Promise.reject(new Error("Not connected to a backend."));
      }
      return clients.memory.catalog(
        {
          kind: kind ?? undefined,
          query: query.trim() === "" ? undefined : query.trim(),
          continuation: token ?? undefined,
          limit: 100,
        },
        { signal },
      );
    },
    nextContinuation,
    [epoch, kind, query],
  );

  const items = useMemo(
    () =>
      catalog.items
        .map(decodeMemoryCatalogItem)
        .filter((item): item is MemoryCatalogItem => item !== null),
    [catalog.items],
  );
  const unfiltered = kind === null && query.trim() === "";

  return (
    <>
      <div className="space-y-2 border-b border-line px-3 py-2">
        <Tabs<KindFilter>
          className="flex-wrap"
          items={kindTabs()}
          value={(kind ?? "all") as KindFilter}
          onChange={(value) =>
            useMemoryPage.getState().setKind(value === "all" ? null : value)
          }
        />
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t("memory.filterKnowledge")}
          aria-label={t("memory.filterKnowledge2")}
          className="h-7 w-full rounded-lg border border-line bg-bg px-2.5 text-[12px] outline-none focus:border-accent"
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
                {t("common.retry")}</Button>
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
              return <button
                key={item.ref}
                type="button"
                onClick={() => useMemoryPage.getState().select(item.ref)}
                title={item.ref}
                className={`relative flex w-full items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-[12.5px] transition-colors ${
                  selectedLink === item.ref
                    ? "aurora-sheath-calm bg-bg-elev font-medium text-accent dark:bg-white/[0.04]"
                    : "border-transparent text-fg-muted hover:bg-hover"
                }`}
              >
                <KindIcon size={12} className={`shrink-0 ${meta.iconClass}`} />
                <span className="min-w-0 flex-1 truncate">{item.display}</span>
                {item.redirectTo !== null && (
                  <Badge tone="orange" title={t("memory.redirectTo", { ref: item.redirectTo })}>
                    {t("memory.redirect")}</Badge>
                )}
                {item.status !== "" && item.status !== "active" && (
                  <Badge tone={status.tone}>{status.label}</Badge>
                )}
                <Badge tone={meta.tone}><KindIcon size={10} />{meta.label}</Badge>
              </button>;
            })}
            {catalog.next !== null && (
              <Button
                variant="outline"
                size="xs"
                className="w-full"
                loading={catalog.loadingMore}
                onClick={catalog.loadMore}
              >
                {t("common.showMore")}</Button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
