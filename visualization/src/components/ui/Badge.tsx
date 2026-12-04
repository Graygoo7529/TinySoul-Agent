import type { ReactNode } from "react";

export type BadgeTone =
  | "gray"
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
