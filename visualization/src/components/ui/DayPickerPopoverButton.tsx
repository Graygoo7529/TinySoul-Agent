import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, Check, CornerUpLeft } from "lucide-react";

import type { DayEntry } from "../../api/v2/session";
import { t } from "../../i18n";

export interface DayPickerPopoverButtonProps {
  ariaLabel: string;
  days: readonly DayEntry[] | null;
  /** Currently bound day; null means the active day. */
  selectedDay: string | null;
  /** Current active day string when known. */
  activeDay: string | null;
  activeLabel: (day: string) => string;
  archivedLabel: (day: string) => string;
  fallbackActiveLabel: string;
  archivedSuffix?: string;
  onChange: (day: string | null) => void;
}

export function DayPickerPopoverButton({
  ariaLabel,
  days,
  selectedDay,
  activeDay,
  activeLabel,
  archivedLabel,
  fallbackActiveLabel,
  archivedSuffix = "",
  onChange,
}: DayPickerPopoverButtonProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 84,
    left: 60,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const isActive = selectedDay === null || selectedDay === activeDay;

  const syncPosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const menuWidth = 224;
    const maxLeft = Math.max(8, window.innerWidth - menuWidth - 8);
    setCoords({
      top: Math.round(rect.bottom + 6),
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

  const currentTitle = isActive
    ? activeDay !== null
      ? activeLabel(activeDay)
      : fallbackActiveLabel
    : archivedLabel(selectedDay!);

  const shortArchivedDate =
    !isActive && selectedDay !== null
      ? selectedDay.length >= 10
        ? selectedDay.slice(5)
        : selectedDay
      : null;

  const options: { value: string | null; label: string; active: boolean }[] = [];
  if (days === null || days.length === 0) {
    options.push({
      value: null,
      label: activeDay !== null ? activeLabel(activeDay) : fallbackActiveLabel,
      active: true,
    });
  } else {
    for (const entry of days) {
      options.push({
        value: entry.active ? null : entry.day,
        label: entry.active ? activeLabel(entry.day) : archivedLabel(entry.day),
        active: entry.active,
      });
    }
  }
  if (
    selectedDay !== null &&
    !isActive &&
    !options.some((opt) => opt.value === selectedDay)
  ) {
    options.push({
      value: selectedDay,
      label: archivedSuffix
        ? `${selectedDay} ${archivedSuffix}`
        : archivedLabel(selectedDay),
      active: false,
    });
  }

  const portalRoot =
    typeof document !== "undefined"
      ? (document.getElementById("root") ?? document.body)
      : null;

  const popover = open ? (
    <div
      ref={menuRef}
      role="listbox"
      aria-label={ariaLabel}
      style={{ position: "fixed", top: coords.top, left: coords.left }}
      className="glass-elev shadow-pop animate-glass-in z-(--z-drawer) max-h-72 w-56 overflow-y-auto rounded-xl border border-line p-1.5"
    >
      <div className="px-2.5 pt-1 pb-1.5 text-[10.5px] font-medium text-fg-faint">
        {ariaLabel}
      </div>
      <div className="space-y-0.5">
        {options.map((opt) => {
          const selected = opt.active ? isActive : selectedDay === opt.value;
          return (
            <button
              key={opt.value ?? "__active__"}
              type="button"
              role="option"
              aria-selected={selected}
              data-day-option={opt.value ?? ""}
              onClick={() => {
                onChange(opt.value);
                setOpen(false);
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] transition-colors focus-ring ${
                selected
                  ? "aurora-sheath-calm relative bg-bg-elev font-medium text-fg dark:bg-white/[0.05]"
                  : "text-fg-muted hover:bg-hover hover:text-fg"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2 truncate">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    opt.active ? "bg-success" : "bg-fg-faint/60"
                  }`}
                />
                <span className="truncate font-mono text-[11.5px]">{opt.label}</span>
              </span>
              {selected && <Check size={12} className="shrink-0 text-accent" />}
            </button>
          );
        })}
      </div>
      {!isActive && (
        <div className="mt-1.5 border-t border-line/70 pt-1">
          <button
            type="button"
            onClick={() => {
              onChange(null);
              setOpen(false);
            }}
            className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[11.5px] font-medium text-accent transition-colors hover:bg-accent-soft/60 focus-ring"
          >
            <CornerUpLeft size={12} className="shrink-0" />
            <span>{t("workspace.switchToActiveDay")}</span>
          </button>
        </div>
      )}
    </div>
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={currentTitle}
        data-day-picker-trigger
        data-archived={isActive ? "false" : "true"}
        onClick={() => setOpen((prev) => !prev)}
        className={
          isActive
            ? `inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors focus-ring ${
                open
                  ? "border-accent/40 bg-accent-soft text-accent"
                  : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
              }`
            : "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-warning/35 bg-warning-soft/75 px-1.5 font-mono text-[11px] font-medium text-warning transition-colors hover:bg-warning-soft focus-ring"
        }
      >
        <CalendarDays size={isActive ? 14 : 12.5} strokeWidth={1.65} />
        {shortArchivedDate !== null && <span>{shortArchivedDate}</span>}
      </button>
      {popover !== null
        ? portalRoot !== null
          ? createPortal(popover, portalRoot)
          : popover
        : null}
    </>
  );
}
