import type { CSSProperties, ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { useI18n } from "../../../i18n";
import { Badge } from "../../../components/ui/Badge";
import { SectionCard } from "../../../components/ui/Card";
import { formatCompactTokens, formatRatio } from "../../context/model/windowModel";
import { useSettingsUiStore } from "../uiStore";
import { useSegmentPlan } from "./contextPlan";
import { SettingsField } from "./draftCompositeControls";

/**
 * One owner's Context budget block. Every owner page that holds a segment
 * budget (Trace/Plan on Context, Session, Home, Workspace, Jobs, ACP) uses
 * it, so the budget always reads the same way: a derived line computed from
 * the User-scenario planned window, the owner's own fields, and the way back
 * to the Context overview. The field list stays declared by the page.
 */
export function ContextBudgetSection({
  segmentId,
  title,
  description,
  children,
}: {
  segmentId: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);
  return (
    <SectionCard
      title={title}
      description={description}
      actions={
        <button
          type="button"
          onClick={() => navigateTo("context")}
          className="group inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-accent transition-colors hover:bg-accent-soft"
        >
          {t("settings.openContextWindow")}
          <ArrowRight size={12} className="transition-transform group-hover:translate-x-0.5" />
        </button>
      }
    >
      <DerivedBudgetLine segmentId={segmentId} />
      <div className="flex flex-col divide-y divide-line">{children}</div>
    </SectionCard>
  );
}

function DerivedBudgetLine({ segmentId }: { segmentId: string }) {
  const { t } = useI18n();
  const plan = useSegmentPlan(segmentId);
  if (plan === null) return null;
  const { row, model } = plan;
  const reference = Math.max(1, model.window.reference);
  const share = row.allocation !== null ? row.allocation / reference : 0;
  const summary =
    row.kind === "pool"
      ? row.bound === "floor"
        ? t("settings.derivedBudget.floor", {
            tokens: formatCompactTokens(row.allocation ?? 0),
            share: formatCompactTokens(row.poolShare ?? 0),
          })
        : t("settings.derivedBudget.pool", { tokens: formatCompactTokens(row.allocation ?? 0) })
      : row.kind === "fixed"
        ? row.missingCap
          ? t("context.plan.missingCap")
          : t("settings.derivedBudget.fixed", { tokens: formatCompactTokens(row.allocation ?? 0) })
        : t("context.plan.actual");
  return (
    <div
      style={{ "--c": row.presentation.color } as CSSProperties}
      className="mb-3 flex items-center gap-3 rounded-lg border border-line bg-bg-sunken/60 px-3 py-2"
    >
      <span aria-hidden className="ctx-lane-solid h-6 w-[3px] shrink-0 rounded-full" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-fg-muted">{t("settings.derivedBudget.lead")}</span>
          <span
            className={`font-mono font-medium tabular-nums ${
              row.bound === "floor" || row.missingCap ? "text-warning" : "text-fg"
            }`}
          >
            {summary}
          </span>
          <Badge tone={row.badge.tone}>{row.badge.text}</Badge>
        </span>
        <span className="mt-1 block font-mono text-[10.5px] text-fg-faint tabular-nums">
          {t("settings.derivedBudget.window", {
            share: formatRatio(share),
            window: formatCompactTokens(model.window.reference),
          })}
        </span>
      </span>
      <span className="ctx-track relative hidden h-1.5 w-28 shrink-0 overflow-hidden rounded-full sm:block">
        <span
          style={{ width: `${Math.min(100, share * 100)}%` }}
          className={`ctx-lane absolute inset-y-0 left-0 ${row.kind === "fixed" ? "ctx-lane-outline" : "ctx-lane-solid"}`}
        />
      </span>
    </div>
  );
}

/**
 * The two fields of a fixed-budget owner (Plan, Workspace, Jobs, ACP): the
 * cap and, when the owner exposes one, the reclaim target ratio.
 */
export function FixedBudgetFields({
  maxPath,
  ratioPath,
  minTokens = 1,
}: {
  maxPath: string;
  ratioPath?: string;
  minTokens?: number;
}) {
  const { t } = useI18n();
  return (
    <>
      <SettingsField
        path={maxPath}
        override={{ label: t("settings.budgetField.fixed_max"), min: minTokens }}
      />
      {ratioPath !== undefined && (
        <SettingsField
          path={ratioPath}
          override={{
            label: t("settings.budgetField.target_ratio"),
            min: 0.01,
            max: 1,
            slider: { min: 0.2, max: 1, step: 0.05 },
          }}
        />
      )}
    </>
  );
}
