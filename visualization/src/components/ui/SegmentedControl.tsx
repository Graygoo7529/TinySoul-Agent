import { motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

export interface SegmentedItem<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
}

/**
 * Compact segmented switch with a spring-animated selection pill. Used where a
 * choice reframes the same content (budget mode, live/planned view, scenario).
 * `layoutId` must be unique per instance on screen.
 */
export function SegmentedControl<T extends string>({
  items,
  value,
  onChange,
  layoutId,
  ariaLabel,
  disabled = false,
  fullWidth = false,
  className = "",
}: {
  items: SegmentedItem<T>[];
  value: T;
  onChange: (value: T) => void;
  layoutId: string;
  ariaLabel: string;
  disabled?: boolean;
  fullWidth?: boolean;
  className?: string;
}) {
  const reduced = useReducedMotion();
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`seg-track ${fullWidth ? "flex w-full" : "inline-flex"} rounded-lg border border-line bg-bg-sunken p-0.5 ${className}`}
    >
      {items.map((item) => {
        const active = item.value === value;
        const itemDisabled = disabled || item.disabled === true;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            disabled={itemDisabled}
            title={item.title}
            onClick={() => {
              if (!active) onChange(item.value);
            }}
            className={`relative ${fullWidth ? "min-w-0 flex-1 text-center" : ""} rounded-md px-2.5 py-1 text-[12px] font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed ${
              itemDisabled ? "opacity-45" : ""
            } ${active ? "text-accent" : "text-fg-muted enabled:hover:text-fg"}`}
          >
            {active && (
              <motion.span
                layoutId={reduced ? undefined : layoutId}
                transition={{ type: "spring", stiffness: 420, damping: 32 }}
                className="seg-pill aurora-sheath-calm absolute inset-0 rounded-md border bg-bg-elev shadow-xs"
              />
            )}
            <span className="relative z-10 inline-flex max-w-full items-center justify-center gap-1.5 truncate">
              {item.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
