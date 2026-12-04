import type { ReactNode } from "react";

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      {icon && (
        <div className="mb-1.5 flex h-11 w-11 items-center justify-center rounded-2xl border border-line/85 bg-bg-elev text-fg-muted shadow-2xs dark:bg-white/[0.03] [&_svg]:stroke-[1.55]">
          {icon}
        </div>
      )}
      <div className="text-sm font-medium text-fg-muted">{title}</div>
      {description && (
        <div className="max-w-sm text-xs leading-5 text-fg-faint">{description}</div>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}
