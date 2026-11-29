import { AlertTriangle } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import type { ReactElement } from "react";
import { useI18n } from "../../../i18n";
import { FieldRow, useDraftField } from "./draftControls";
import { SettingsField } from "./draftCompositeControls";

export type SegmentBudgetPrefix =
  | "context.trace"
  | "session.context"
  | "home.context";

/**
 * Shared SegmentBudget editor (`SegmentBudgetConfig` in backend):
 * switches cleanly between `pool_share` (elastic pool weight + min/max bounds +
 * target ratio) and `fixed` (explicit max_tokens + target ratio).
 *
 * When switching into `fixed` mode on a project where `max_tokens` has no
 * saved override or was cleared in `pool_share` mode, `defaultMaxTokens` is
 * staged automatically so backend validation (`fixed` requires `max_tokens`)
 * stays satisfied.
 */
export function SegmentBudgetControl({
  prefix,
  defaultMaxTokens,
  defaultPoolShare,
}: {
  prefix: SegmentBudgetPrefix;
  defaultMaxTokens: number;
  defaultPoolShare: number;
}): ReactElement {
  const { t } = useI18n();
  const reducedMotion = useReducedMotion();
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
    if (
      next === "fixed" &&
      (typeof maxApi.value !== "number" || maxApi.value <= 0)
    ) {
      maxApi.set(defaultMaxTokens);
    }
    if (
      next === "pool_share" &&
      shareApi.value !== undefined &&
      (typeof shareApi.value !== "number" || shareApi.value <= 0)
    ) {
      shareApi.set(defaultPoolShare);
    }
  };

  const minTokens = typeof minApi.value === "number" ? minApi.value : null;
  const maxTokens = typeof maxApi.value === "number" ? maxApi.value : null;
  const minExceedsMax =
    mode === "pool_share" &&
    minTokens !== null &&
    maxTokens !== null &&
    minTokens > maxTokens;

  return (
    <div className="divide-y divide-line">
      <FieldRow path={`${prefix}.mode`} api={modeApi}>
        <div
          role="group"
          aria-label={`${prefix}.mode`}
          className="inline-flex rounded-lg border border-line bg-bg-sunken p-0.5"
        >
          {(["pool_share", "fixed"] as const).map((option) => {
            const active = mode === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                disabled={disabled}
                onClick={() => selectMode(option)}
                className={`relative rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? "text-accent"
                    : "text-fg-muted hover:text-fg"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId={reducedMotion ? undefined : `${prefix}-mode-pill`}
                    transition={{
                      type: "spring",
                      stiffness: 420,
                      damping: 32,
                    }}
                    className="absolute inset-0 rounded-md bg-bg-elev shadow-xs ring-1 ring-accent/35"
                  />
                )}
                <span className="relative z-10">
                  {t(`settings.segmentBudget.mode.${option}`)}
                </span>
              </button>
            );
          })}
        </div>
      </FieldRow>

      <div className="bg-bg-sunken/40 px-3 py-1.5 text-[11px] text-fg-muted">
        {mode === "pool_share"
          ? t("settings.segmentBudget.poolShareHint")
          : t("settings.segmentBudget.fixedHint")}
      </div>

      {mode === "pool_share" ? (
        <>
          <SettingsField
            path={`${prefix}.pool_share`}
            override={{
              min: 0.01,
              slider: { min: 0.05, max: 1, step: 0.05 },
            }}
          />
          <SettingsField
            path={`${prefix}.target_ratio`}
            override={{
              min: 0.01,
              max: 1,
              slider: { min: 0.2, max: 1, step: 0.05 },
            }}
          />
          <SettingsField path={`${prefix}.min_tokens`} override={{ min: 0 }} />
          <SettingsField path={`${prefix}.max_tokens`} override={{ min: 1 }} />
          {minExceedsMax && (
            <div className="flex items-center gap-2 bg-warning-soft px-3 py-2 text-[11.5px] text-warning">
              <AlertTriangle size={13} className="shrink-0" />
              <span>
                {t("settings.segmentBudget.minExceedsMax", {
                  min: minTokens.toLocaleString(),
                  max: maxTokens.toLocaleString(),
                })}
              </span>
            </div>
          )}
        </>
      ) : (
        <>
          <SettingsField path={`${prefix}.max_tokens`} override={{ min: 1 }} />
          <SettingsField
            path={`${prefix}.target_ratio`}
            override={{
              min: 0.01,
              max: 1,
              slider: { min: 0.2, max: 1, step: 0.05 },
            }}
          />
        </>
      )}
    </div>
  );
}
