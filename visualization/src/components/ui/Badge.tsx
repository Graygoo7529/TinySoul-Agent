import type { ReactNode } from "react";

export type BadgeTone =
  | "gray"
  | "slate"
  | "green"
  | "red"
  | "yellow"
  | "blue"
  | "accent"
  | "purple"
  | "teal"
  | "orange"
  | "pink";

const toneClasses: Record<BadgeTone, string> = {
  gray: "bg-bg-sunken/80 text-fg-muted ring-1 ring-inset ring-line/90 dark:bg-white/[0.045] dark:ring-line-strong/75",
  slate:
    "bg-slate-500/[0.08] text-slate-600 ring-1 ring-inset ring-slate-500/22 dark:bg-slate-300/[0.08] dark:text-slate-300 dark:ring-slate-300/22",
  green:
    "bg-success/[0.07] text-success ring-1 ring-inset ring-success/25 dark:bg-success/[0.09] dark:ring-success/28",
  red: "bg-danger/[0.07] text-danger ring-1 ring-inset ring-danger/25 dark:bg-danger/[0.09] dark:ring-danger/28",
  yellow:
    "bg-warning/[0.08] text-warning ring-1 ring-inset ring-warning/26 dark:bg-warning/[0.09] dark:ring-warning/28",
  blue: "bg-info/[0.07] text-info ring-1 ring-inset ring-info/25 dark:bg-info/[0.09] dark:ring-info/28",
  accent:
    "bg-accent/[0.07] text-accent ring-1 ring-inset ring-accent/25 dark:bg-accent/[0.10] dark:ring-accent/30",
  purple:
    "bg-domain-home/[0.07] text-domain-home ring-1 ring-inset ring-domain-home/24 dark:bg-domain-home/[0.10] dark:ring-domain-home/28",
  teal: "bg-domain-web/[0.07] text-domain-web ring-1 ring-inset ring-domain-web/24 dark:bg-domain-web/[0.10] dark:ring-domain-web/28",
  orange:
    "bg-domain-execution/[0.07] text-domain-execution ring-1 ring-inset ring-domain-execution/24 dark:bg-domain-execution/[0.10] dark:ring-domain-execution/28",
  pink: "bg-domain-memory/[0.07] text-domain-memory ring-1 ring-inset ring-domain-memory/24 dark:bg-domain-memory/[0.10] dark:ring-domain-memory/28",
};

export function Badge({
  tone = "gray",
  children,
  className = "",
  title,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] leading-4 font-medium whitespace-nowrap ${toneClasses[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export type StatusPillVariant =
  | "ready"
  | "inactive"
  | "info"
  | "warning"
  | "danger"
  | "aurora";

const statusPillStyles: Record<
  StatusPillVariant,
  { frame: string; dot: string | null }
> = {
  ready: {
    frame:
      "border-line-strong/80 bg-bg-elev text-fg shadow-2xs dark:border-line-strong/80 dark:bg-white/[0.04]",
    dot: "h-1.5 w-1.5 rounded-full bg-success ring-2 ring-success/20",
  },
  inactive: {
    frame:
      "border-line bg-bg-sunken/60 text-fg-muted dark:bg-white/[0.025]",
    dot: "h-1.5 w-1.5 rounded-full border border-fg-faint/85",
  },
  info: {
    frame:
      "border-info/28 bg-info/[0.055] text-info dark:bg-info/[0.09]",
    dot: "h-1.5 w-1.5 rounded-full bg-info ring-2 ring-info/20",
  },
  warning: {
    frame:
      "border-warning/30 bg-warning/[0.065] text-warning dark:bg-warning/[0.09]",
    dot: "h-1.5 w-1.5 rounded-full bg-warning ring-2 ring-warning/20",
  },
  danger: {
    frame:
      "border-danger/30 bg-danger/[0.065] text-danger dark:bg-danger/[0.09]",
    dot: "h-1.5 w-1.5 rounded-full bg-danger ring-2 ring-danger/20",
  },
  aurora: {
    frame:
      "aurora-sheath-calm relative bg-accent/[0.06] text-accent dark:bg-accent/[0.11]",
    dot: null,
  },
};

/**
 * Crisp instrument-style status capsule (`rounded-full` hairline + 5px semantic
 * indicator dot or custom leading icon), avoiding heavy solid green blocks for
 * steady-state readiness, writability, or configuration presence.
 */
export function StatusPill({
  variant = "ready",
  icon,
  children,
  className = "",
  title,
}: {
  variant?: StatusPillVariant;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  const style = statusPillStyles[variant];
  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-medium whitespace-nowrap ${style.frame} ${className}`}
    >
      {icon !== undefined ? (
        icon
      ) : (
        style.dot !== null && <span aria-hidden="true" className={`shrink-0 ${style.dot}`} />
      )}
      {children}
    </span>
  );
}
