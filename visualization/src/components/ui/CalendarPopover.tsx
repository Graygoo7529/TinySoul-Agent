import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
} from "lucide-react";

import type { DayEntry } from "../../api/v2/session";
import { t, useI18n } from "../../i18n";
import { useConnectionStore } from "../../store/connectionStore";

export interface CalendarPopoverProps {
  ariaLabel: string;
  /** Initial / parent-loaded `/v2/days` entries. */
  days?: readonly DayEntry[] | null;
  /** Currently bound day; `null` represents the current active day when `nullForActive` is true. */
  selectedDay: string | null;
  /** Current active day (`YYYY-MM-DD`) when known. */
  activeDay: string | null;
  /** Days known to already have a settled `memory:daily/YYYY-MM-DD` log. */
  settledDailyDays?: ReadonlySet<string>;
  /** Days known to have unorganized records awaiting a `daily` log. */
  pendingDailyDays?: ReadonlySet<string>;
  /**
   * When true (e.g. Reflection target_day custom picker), any calendar date up
   * to `activeDay` may be selected even if not listed in `days`.
   */
  allowAnyPastDay?: boolean;
  /**
   * When true (default, Workspace/Memory read binding), selecting `activeDay`
   * emits `null`. When false (Reflection `target_day`), always emits `"YYYY-MM-DD"`.
   */
  nullForActive?: boolean;
  /** Trigger presentation: compact `28px` icon/amber-badge in sidebars, or labeled pill in dialogs. */
  variant?: "icon" | "pill";
  pillLabel?: string;
  activeLabel?: (day: string) => string;
  archivedLabel?: (day: string) => string;
  fallbackActiveLabel?: string;
  onChange: (day: string | null) => void;
}

interface ParsedYearMonth {
  year: number;
  month: number; // 1..12
}

function parseIsoDay(iso: string | null | undefined): {
  year: number;
  month: number;
  day: number;
} | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

function formatIsoDay(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function shiftMonth(ym: ParsedYearMonth, delta: number): ParsedYearMonth {
  const zeroBased = ym.year * 12 + (ym.month - 1) + delta;
  const year = Math.floor(zeroBased / 12);
  const month = (zeroBased % 12) + 1;
  return { year, month };
}

function daysInMonthUtc(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Monday = 0 .. Sunday = 6 */
function firstWeekdayMondayFirst(year: number, month: number): number {
  const utcDay = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return (utcDay + 6) % 7;
}

function localTodayIso(): string {
  const now = new Date();
  return formatIsoDay(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

export function CalendarPopover({
  ariaLabel,
  days = null,
  selectedDay,
  activeDay,
  settledDailyDays,
  pendingDailyDays,
  allowAnyPastDay = false,
  nullForActive = true,
  variant = "icon",
  pillLabel,
  activeLabel,
  archivedLabel,
  fallbackActiveLabel = "",
  onChange,
}: CalendarPopoverProps): ReactElement {
  useI18n();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 84,
    left: 60,
  });
  const [pagedDays, setPagedDays] = useState<DayEntry[]>([]);
  const [exhaustedBefore, setExhaustedBefore] = useState(false);
  const [navigatedOlder, setNavigatedOlder] = useState(false);
  const loadingOlderRef = useRef(false);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const inferredActiveDay = useMemo(
    () =>
      activeDay ??
      days?.find((entry) => entry.active)?.day ??
      pagedDays.find((entry) => entry.active)?.day ??
      null,
    [activeDay, days, pagedDays],
  );

  const effectiveSelectedIso =
    selectedDay ?? (nullForActive ? inferredActiveDay : null);

  const isActiveSelection =
    nullForActive
      ? selectedDay === null || selectedDay === inferredActiveDay
      : selectedDay !== null && selectedDay === inferredActiveDay;

  const anchorIso =
    effectiveSelectedIso ??
    inferredActiveDay ??
    days?.[0]?.day ??
    localTodayIso();

  const [viewMonth, setViewMonth] = useState<ParsedYearMonth>(() => {
    const parsed = parseIsoDay(anchorIso) ?? parseIsoDay(localTodayIso())!;
    return { year: parsed.year, month: parsed.month };
  });

  // Sync the displayed month whenever the popover opens onto a specific day.
  useEffect(() => {
    if (!open) return;
    const target = parseIsoDay(
      effectiveSelectedIso ?? inferredActiveDay ?? days?.[0]?.day ?? localTodayIso(),
    );
    if (target !== null) {
      setViewMonth({ year: target.year, month: target.month });
    }
  }, [open, effectiveSelectedIso, inferredActiveDay, days]);

  const recordedSet = useMemo(() => {
    const set = new Set<string>();
    if (inferredActiveDay !== null) set.add(inferredActiveDay);
    for (const entry of days ?? []) set.add(entry.day);
    for (const entry of pagedDays) set.add(entry.day);
    if (settledDailyDays) {
      for (const d of settledDailyDays) set.add(d);
    }
    if (pendingDailyDays) {
      for (const d of pendingDailyDays) set.add(d);
    }
    return set;
  }, [inferredActiveDay, days, pagedDays, settledDailyDays, pendingDailyDays]);

  const earliestKnownIso = useMemo(() => {
    let earliest: string | null = null;
    for (const d of recordedSet) {
      if (earliest === null || d < earliest) earliest = d;
    }
    return earliest;
  }, [recordedSet]);

  // Lazily page earlier `/v2/days` when the user navigates to an older month.
  const viewedMonthStartIso = formatIsoDay(viewMonth.year, viewMonth.month, 1);
  const viewedMonthEndIso = formatIsoDay(
    viewMonth.year,
    viewMonth.month,
    daysInMonthUtc(viewMonth.year, viewMonth.month),
  );
  useEffect(() => {
    if (!open || exhaustedBefore || loadingOlderRef.current) return;
    if (earliestKnownIso === null) return;
    const needsOlderPage =
      viewedMonthEndIso <= earliestKnownIso ||
      (navigatedOlder && viewedMonthStartIso < earliestKnownIso);
    if (!needsOlderPage) return;
    const clients = useConnectionStore.getState().clients;
    if (clients === null) return;
    let cancelled = false;
    loadingOlderRef.current = true;
    clients.session
      .days({ before: earliestKnownIso, limit: 60 })
      .then((page) => {
        loadingOlderRef.current = false;
        if (cancelled) return;
        if (page.items.length > 0) {
          setPagedDays((prev) => {
            const seen = new Set(prev.map((item) => item.day));
            const additions = page.items.filter((item) => !seen.has(item.day));
            return additions.length > 0 ? [...prev, ...additions] : prev;
          });
        }
        if (page.next_before === null || page.items.length === 0) {
          setExhaustedBefore(true);
        }
      })
      .catch(() => {
        loadingOlderRef.current = false;
        if (!cancelled) {
          setExhaustedBefore(true);
        }
      });
    return () => {
      cancelled = true;
      loadingOlderRef.current = false;
    };
  }, [
    open,
    viewedMonthStartIso,
    viewedMonthEndIso,
    earliestKnownIso,
    exhaustedBefore,
    navigatedOlder,
  ]);

  const syncPosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const menuWidth = 272;
    const estimatedHeight = 312;
    const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
    const fitsBelow = rect.bottom + 6 + estimatedHeight <= window.innerHeight - 8;
    const top = fitsBelow
      ? Math.round(rect.bottom + 6)
      : Math.max(8, Math.round(rect.top - estimatedHeight - 6));
    setCoords({
      top,
      left: Math.min(maxLeft, Math.max(8, Math.round(rect.left))),
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    syncPosition();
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
    window.addEventListener("resize", syncPosition);
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("resize", syncPosition);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, syncPosition]);

  const maxAllowedIso = inferredActiveDay ?? localTodayIso();
  const maxParsed = parseIsoDay(maxAllowedIso);
  const atMaxMonth =
    maxParsed !== null &&
    (viewMonth.year > maxParsed.year ||
      (viewMonth.year === maxParsed.year && viewMonth.month >= maxParsed.month));

  const weekdays = t("resources.calendar.weekdays").split(",");
  const totalDays = daysInMonthUtc(viewMonth.year, viewMonth.month);
  const leadingBlanks = firstWeekdayMondayFirst(viewMonth.year, viewMonth.month);

  const currentTitle =
    nullForActive && isActiveSelection
      ? inferredActiveDay !== null && activeLabel
        ? activeLabel(inferredActiveDay)
        : fallbackActiveLabel || ariaLabel
      : effectiveSelectedIso !== null && archivedLabel
        ? archivedLabel(effectiveSelectedIso)
        : effectiveSelectedIso ?? ariaLabel;

  const shortArchivedDate =
    nullForActive && !isActiveSelection && selectedDay !== null
      ? selectedDay.length >= 10
        ? selectedDay.slice(5)
        : selectedDay
      : null;

  const hasDomainClues =
    (settledDailyDays !== undefined && settledDailyDays.size > 0) ||
    (pendingDailyDays !== undefined && pendingDailyDays.size > 0);

  const portalRoot =
    typeof document !== "undefined"
      ? (document.getElementById("root") ?? document.body)
      : null;

  const popover = open ? (
    <div
      ref={menuRef}
      role="dialog"
      aria-label={ariaLabel}
      data-calendar-popover
      style={{ position: "fixed", top: coords.top, left: coords.left }}
      className="glass-elev aurora-sheath-calm shadow-pop animate-glass-in z-(--z-subdrawer) w-68 rounded-xl border p-3 select-none"
    >
      {/* Header: Month navigation */}
      <div className="mb-2 flex items-center justify-between gap-1">
        <span className="px-1 text-[12.5px] font-semibold tracking-tight text-fg tabular-nums">
          {t("resources.calendar.monthLabel", {
            year: viewMonth.year,
            month: String(viewMonth.month).padStart(2, "0"),
          })}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            aria-label={t("resources.calendar.prevMonth")}
            title={t("resources.calendar.prevMonth")}
            onClick={() => {
              setNavigatedOlder(true);
              setViewMonth((prev) => shiftMonth(prev, -1));
            }}
            className="inline-flex h-6.5 w-6.5 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-ring"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            aria-label={t("resources.calendar.nextMonth")}
            title={t("resources.calendar.nextMonth")}
            disabled={atMaxMonth}
            onClick={() => setViewMonth((prev) => shiftMonth(prev, 1))}
            className="inline-flex h-6.5 w-6.5 cursor-pointer items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-30 focus-ring"
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      {/* Weekday row */}
      <div className="mb-1 grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-fg-muted/80">
        {weekdays.map((wd) => (
          <span key={wd} className="py-0.5">
            {wd}
          </span>
        ))}
      </div>

      {/* 7-column day grid */}
      <div className="grid grid-cols-7 gap-1" role="grid" aria-label={ariaLabel}>
        {Array.from({ length: leadingBlanks }).map((_, idx) => (
          <span key={`blank-${idx}`} aria-hidden="true" className="h-8" />
        ))}
        {Array.from({ length: totalDays }).map((_, index) => {
          const dayNum = index + 1;
          const iso = formatIsoDay(viewMonth.year, viewMonth.month, dayNum);
          const isTodayActive = iso === inferredActiveDay;
          const isRecorded = recordedSet.has(iso);
          const isPendingDaily = pendingDailyDays?.has(iso) ?? false;
          const isSettledDaily = settledDailyDays?.has(iso) ?? false;
          const isFuture = iso > maxAllowedIso;
          const selectable =
            !isFuture &&
            (isTodayActive ||
              isRecorded ||
              allowAnyPastDay ||
              iso === effectiveSelectedIso);
          const selected =
            isTodayActive && nullForActive
              ? isActiveSelection
              : effectiveSelectedIso === iso;

          const dotClass = isTodayActive
            ? "bg-success shadow-[0_0_5px_rgba(34,197,94,0.65)]"
            : isPendingDaily
              ? "bg-warning shadow-[0_0_5px_rgba(245,158,11,0.55)]"
              : isSettledDaily
                ? "bg-accent shadow-[0_0_5px_rgba(99,102,241,0.55)]"
                : isRecorded
                  ? "bg-info/75 dark:bg-slate-300/75"
                  : null;

          let cellClass =
            "relative flex h-8 w-full flex-col items-center justify-center rounded-lg border text-[11.5px] tabular-nums transition-colors focus-ring ";
          if (selected) {
            if (isTodayActive || !nullForActive) {
              cellClass +=
                "aurora-sheath bg-accent-soft/40 font-semibold text-fg dark:bg-white/[0.08]";
            } else {
              cellClass +=
                "border-warning/60 bg-warning-soft/55 font-semibold text-warning shadow-[0_0_12px_-3px_rgba(245,158,11,0.35)]";
            }
          } else if (isTodayActive) {
            cellClass +=
              "cursor-pointer border-accent/35 bg-accent-soft/15 font-medium text-fg hover:border-accent/55 hover:bg-accent-soft/25";
          } else if (isRecorded) {
            cellClass +=
              "aurora-sheath-hover cursor-pointer border-line/45 bg-bg-elev/60 font-medium text-fg hover:bg-hover dark:bg-white/[0.03]";
          } else if (selectable) {
            cellClass +=
              "cursor-pointer border-transparent text-fg-muted/85 hover:border-line hover:bg-hover hover:text-fg";
          } else {
            cellClass +=
              "cursor-default border-transparent text-fg-faint/55";
          }

          return (
            <button
              key={iso}
              type="button"
              disabled={!selectable}
              aria-selected={selected}
              data-day-option={iso}
              data-day-active={isTodayActive ? "true" : undefined}
              title={
                isTodayActive && activeLabel
                  ? activeLabel(iso)
                  : isRecorded && archivedLabel
                    ? archivedLabel(iso)
                    : iso
              }
              onClick={() => {
                if (!selectable) return;
                onChange(isTodayActive && nullForActive ? null : iso);
                setOpen(false);
              }}
              className={cellClass}
            >
              <span className="leading-none">{dayNum}</span>
              {dotClass !== null && (
                <span
                  aria-hidden="true"
                  className={`mt-0.5 h-1 w-1 rounded-full ${dotClass}`}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Footer: subtle optical legend + 1-click return to active day */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line/70 pt-2 text-[10.5px] text-fg-faint">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-success" />
            {t("resources.calendar.legendActive")}
          </span>
          {hasDomainClues ? (
            <>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                {t("resources.calendar.legendPendingDaily")}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                {t("resources.calendar.legendSettledDaily")}
              </span>
            </>
          ) : (
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-info/75 dark:bg-slate-300/75" />
              {t("resources.calendar.legendRecorded")}
            </span>
          )}
        </div>
        {nullForActive && !isActiveSelection && (
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-accent transition-colors hover:bg-accent-soft/60 focus-ring"
          >
            <CornerUpLeft size={11} className="shrink-0" />
            <span>{t("workspace.switchToActiveDay")}</span>
          </button>
        )}
      </div>
    </div>
  ) : null;

  return (
    <>
      {variant === "pill" ? (
        <button
          ref={triggerRef}
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-day-picker-trigger
          data-archived={isActiveSelection ? "false" : "true"}
          onClick={() => setOpen((prev) => !prev)}
          className={`aurora-sheath-hover relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors focus-ring ${
            open
              ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.06]"
              : "border-line bg-bg-elev/80 text-fg-muted hover:text-fg"
          }`}
        >
          <CalendarDays size={12.5} strokeWidth={1.65} className="shrink-0 text-accent" />
          <span className={effectiveSelectedIso ? "font-mono text-[11px]" : ""}>
            {pillLabel ?? effectiveSelectedIso ?? t("resources.calendar.pickOtherDay")}
          </span>
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={currentTitle}
          data-day-picker-trigger
          data-archived={isActiveSelection ? "false" : "true"}
          onClick={() => setOpen((prev) => !prev)}
          className={
            isActiveSelection
              ? `inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors focus-ring ${
                  open
                    ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.06]"
                    : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
                }`
              : "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-warning/35 bg-warning-soft/75 px-1.5 font-mono text-[11px] font-medium text-warning transition-colors hover:bg-warning-soft focus-ring"
          }
        >
          <CalendarDays size={isActiveSelection ? 14 : 12.5} strokeWidth={1.65} />
          {shortArchivedDate !== null && <span>{shortArchivedDate}</span>}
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
