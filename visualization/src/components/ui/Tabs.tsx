import type { ReactNode } from "react";

export interface TabItem<T extends string> {
  value: T;
  label: ReactNode;
  count?: number;
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  compact = false,
  className = "",
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (value: T) => void;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`inline-flex items-center gap-0.5 rounded-lg border border-line/70 bg-bg-sunken/80 p-0.5 ${className}`}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            onClick={() => onChange(item.value)}
            className={`relative inline-flex h-7 items-center whitespace-nowrap rounded-md border font-medium transition-colors ${
              compact
                ? "gap-1 px-2 text-[12px]"
                : "gap-1.5 px-2.5 text-[12.5px]"
            } ${
              active
                ? "aurora-sheath-calm bg-bg-elev text-accent dark:bg-white/[0.04]"
                : "border-transparent text-fg-muted hover:text-fg"
            }`}
          >
            {item.label}
            {item.count !== undefined && (
              <span
                className={`rounded-full px-1.5 py-px font-mono text-[10.5px] ${
                  active ? "bg-accent/10 text-accent" : "bg-hover text-fg-muted"
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
