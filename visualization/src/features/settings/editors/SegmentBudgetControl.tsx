import { AlertTriangle } from "lucide-react";
import type { ReactElement } from "react";
import { useI18n } from "../../../i18n";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { formatRatio } from "../../context/model/windowModel";
import { useSegmentPlan } from "./contextPlan";
import { FieldRow, useDraftField } from "./draftControls";
import { SettingsField } from "./draftCompositeControls";

export type SegmentBudgetPrefix =
  | "context.trace"
  | "session.context"
  | "home.context";

/**
 * Shared editor of an owner's `SegmentBudgetConfig` (`{prefix}.mode`,
 * `.pool_share`, `.min_tokens`, `.max_tokens`, `.target_ratio`): switches
 * between `pool_share` (weight + floor/cap + target ratio) and `fixed`
 * (explicit cap + target ratio).
 *
 * Switching into `fixed` without a cap seeds one from the activated layout
 * (the declared cap, else the planned allocation) so validation stays
 * satisfied; when neither is known the field stays empty with a hint and the
 * backend validation remains the authority. No owner default is duplicated.
 */
export function SegmentBudgetControl({
  prefix,
  segmentId,
}: {
  prefix: SegmentBudgetPrefix;
  segmentId: string;
}): ReactElement {
  const { t } = useI18n();
  const plan = useSegmentPlan(segmentId);
  const modeApi = useDraftField(`${prefix}.mode`);
  const shareApi = useDraftField(`${prefix}.pool_share`);
  const minApi = useDraftField(`${prefix}.min_tokens`);
  const maxApi = useDraftField(`${prefix}.max_tokens`);

  const mode: "pool_share" | "fixed" =
    modeApi.value === "fixed" ? "fixed" : "pool_share";
  const disabled = modeApi.readOnly !== null;

  const selectMode = (next: "pool_share" | "fixed") => {
    if (disabled) return;
    modeApi.set(next);
    if (next === "fixed" && (typeof maxApi.value !== "number" || maxApi.value <= 0)) {
      const seed = plan?.row.declared?.max ?? plan?.row.allocation ?? null;
      if (seed !== null && seed > 0) maxApi.set(seed);
    }
    if (next === "pool_share" && (typeof shareApi.value !== "number" || shareApi.value <= 0)) {
      const seed = plan?.row.declared?.poolShare ?? null;
      if (seed !== null && seed > 0) shareApi.set(seed);
    }
  };

  const minTokens = typeof minApi.value === "number" ? minApi.value : null;
  const maxTokens = typeof maxApi.value === "number" ? maxApi.value : null;
  const minExceedsMax =
    mode === "pool_share" && minTokens !== null && maxTokens !== null && minTokens > maxTokens;
  const fixedWithoutCap = mode === "fixed" && (maxTokens === null || maxTokens <= 0);
  const normalizedShare = plan?.row.normalizedShare ?? null;

  const ratioOverride = {
    label: t("settings.budgetField.target_ratio"),
    min: 0.01,
    max: 1,
    slider: { min: 0.2, max: 1, step: 0.05 },
  };

  return (
    <div className="flex flex-col divide-y divide-line">
      <FieldRow path={`${prefix}.mode`} api={modeApi} titleOverride={t("settings.budgetField.mode")}>
        <SegmentedControl
          ariaLabel={t("settings.budgetField.mode")}
          layoutId={`${prefix}-mode-pill`}
          value={mode}
          disabled={disabled}
          onChange={selectMode}
          items={[
            { value: "pool_share", label: t("settings.segmentBudget.mode.pool_share") },
            { value: "fixed", label: t("settings.segmentBudget.mode.fixed") },
          ]}
        />
      </FieldRow>

      <div className="flex items-center justify-between gap-3 bg-bg-sunken/40 px-3 py-1.5 text-[11px] text-fg-muted">
        <span>
          {mode === "pool_share"
            ? t("settings.segmentBudget.poolShareHint")
            : t("settings.segmentBudget.fixedHint")}
        </span>
        {mode === "pool_share" && normalizedShare !== null && (
          <span className="shrink-0 font-mono text-accent tabular-nums">
            {t("settings.segmentBudget.normalized", { share: formatRatio(normalizedShare) })}
          </span>
        )}
      </div>

      {mode === "pool_share" ? (
        <>
          <SettingsField
            path={`${prefix}.pool_share`}
            override={{
              label: t("settings.budgetField.pool_share"),
              min: 0.01,
              slider: { min: 0.05, max: 1, step: 0.05 },
            }}
          />
          <SettingsField path={`${prefix}.target_ratio`} override={ratioOverride} />
          <SettingsField
            path={`${prefix}.min_tokens`}
            override={{ label: t("settings.budgetField.min_tokens"), min: 0 }}
          />
          <SettingsField
            path={`${prefix}.max_tokens`}
            override={{ label: t("settings.budgetField.max_tokens"), min: 1 }}
          />
          {minExceedsMax && (
            <BudgetWarning
              text={t("settings.segmentBudget.minExceedsMax", {
                min: minTokens.toLocaleString(),
                max: maxTokens.toLocaleString(),
              })}
            />
          )}
        </>
      ) : (
        <>
          <SettingsField
            path={`${prefix}.max_tokens`}
            override={{ label: t("settings.budgetField.fixed_max"), min: 1 }}
          />
          {fixedWithoutCap && <BudgetWarning text={t("context.note.missingCap")} />}
          <SettingsField path={`${prefix}.target_ratio`} override={ratioOverride} />
        </>
      )}
    </div>
  );
}

function BudgetWarning({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2 bg-warning-soft px-3 py-2 text-[11.5px] text-warning">
      <AlertTriangle size={13} className="shrink-0" />
      <span>{text}</span>
    </div>
  );
}
