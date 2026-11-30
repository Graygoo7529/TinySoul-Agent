import { useI18n } from "../../../i18n";
import { AlertTriangle, ArrowRight } from "lucide-react";
import { SectionCard } from "../../../components/ui/Card";
import { useSettingsUiStore } from "../uiStore";
import type { SettingsPageId } from "../pages";
import { useDraftField } from "./draftControls";
import {
  AdvancedFields,
  FieldSection,
  SettingsField,
  SettingsPageBody,
} from "./draftCompositeControls";
import { ContextBudgetSection } from "./ContextBudgetSection";
import { ContextWindowCard } from "./ContextWindowCard";
import { SegmentBudgetControl } from "./SegmentBudgetControl";

const MEBIBYTE = 1024 * 1024;

/**
 * Context configuration: the shared window view (live usage or the planned
 * allocation of an activated scenario) with the global window fields right
 * below it, the TurnTrace and Plan budgets this owner holds, fixed
 * composition text and links to related owner limits. Other segment budgets
 * stay on their owner pages; the window view's row jumps reach them.
 */
export function ContextPage() {
  const { t } = useI18n();
  return (
    <SettingsPageBody>
      <ContextWindowCard>
        <GlobalWindowFields />
      </ContextWindowCard>

      <ContextBudgetSection
        segmentId="trace"
        title={t("settings.contextBudget.title", { segment: t("context.segmentName.trace") })}
        description={t("settings.contextTraceBudgetDescription")}
      >
        <SegmentBudgetControl prefix="context.trace" segmentId="trace" />
        <AdvancedFields
          paths={[
            "context.trace.chunk_tokens",
            "context.trace_branch_factor",
            "context.trace_min_hot_entries",
            "context.max_trace_inspect_chars",
          ]}
        >
          <SettingsField
            path="context.trace.chunk_tokens"
            override={{ min: 256, slider: { min: 512, max: 16384, step: 512 } }}
          />
          <SettingsField
            path="context.trace_branch_factor"
            override={{ min: 2, slider: { min: 2, max: 16 } }}
          />
          <SettingsField
            path="context.trace_min_hot_entries"
            override={{ min: 0, slider: { min: 0, max: 32 } }}
          />
          <SettingsField
            path="context.max_trace_inspect_chars"
            override={{ min: 1024, slider: { min: 1024, max: 64 * 1024, step: 1024 } }}
          />
        </AdvancedFields>
      </ContextBudgetSection>

      <ContextBudgetSection
        segmentId="plan"
        title={t("settings.contextBudget.title", { segment: t("context.segmentName.plan") })}
        description={t("settings.contextPlanBudgetDescription")}
      >
        <SettingsField
          path="context.plan_max_tokens"
          override={{ label: t("settings.budgetField.fixed_max"), min: 1 }}
        />
        <SettingsField
          path="context.plan_target_ratio"
          override={{
            label: t("settings.budgetField.target_ratio"),
            min: 0.01,
            max: 1,
            slider: { min: 0.2, max: 1, step: 0.05 },
          }}
        />
      </ContextBudgetSection>

      <FieldSection
        title={t("settings.composition")}
        description={t("settings.optionalFixedSystemIdentityAndJournalTextUsedWhen")}
        paths={["context.system_text", "context.journal"]}
        forceAdvanced={["context.journal"]}
      />

      <RelatedContextLinks />
    </SettingsPageBody>
  );
}

/** Window size, reserve and compaction watermarks, edited beside the view. */
function GlobalWindowFields() {
  const { t } = useI18n();
  const triggerApi = useDraftField("context.compression_trigger_ratio");
  const targetApi = useDraftField("context.compression_target_ratio");
  const triggerRatio = typeof triggerApi.value === "number" ? triggerApi.value : null;
  const targetRatio = typeof targetApi.value === "number" ? targetApi.value : null;
  const invalidRatios =
    triggerRatio !== null && targetRatio !== null && targetRatio >= triggerRatio;
  return (
    <div>
      <div className="px-4 pt-3 pb-1">
        <div className="text-[12px] font-semibold text-fg">{t("settings.contextGlobalWindow")}</div>
        <div className="mt-0.5 text-[11.5px] text-fg-muted">
          {t("settings.compressionStartsAboveTheTriggerRatioOfTheEffective")}
        </div>
      </div>
      <div className="flex flex-col divide-y divide-line px-1 pb-1">
        <SettingsField path="context.max_window_tokens" override={{ min: 1 }} />
        <SettingsField path="context.reserved_overhead_tokens" override={{ min: 0 }} />
        <SettingsField
          path="context.compression_trigger_ratio"
          override={{ min: 0.01, max: 0.99, slider: { min: 0.01, max: 0.99, step: 0.01 } }}
        />
        <SettingsField
          path="context.compression_target_ratio"
          override={{ min: 0.01, max: 0.98, slider: { min: 0.01, max: 0.98, step: 0.01 } }}
        />
        <SettingsField
          path="context.max_image_bytes"
          override={{ min: 1, slider: { min: MEBIBYTE, max: 64 * MEBIBYTE, step: MEBIBYTE } }}
        />
      </div>
      {invalidRatios && (
        <div className="mx-4 mb-3 flex items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3.5 py-2 text-[12px] text-warning">
          <AlertTriangle size={14} className="shrink-0" />
          <span>
            {t("settings.contextRatioOrderWarning", { target: targetRatio, trigger: triggerRatio })}
          </span>
        </div>
      )}
    </div>
  );
}

function RelatedContextLinks() {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((state) => state.navigateTo);
  const links: readonly [string, string, SettingsPageId][] = [
    [t("settings.retrieval"), t("settings.retrievalLimits"), "search-policies"],
    [t("settings.taskLimits"), t("settings.taskLimitsHint"), "llm-tasks"],
    [t("settings.modelWindows"), t("settings.modelWindowsHint"), "llm-models"],
  ];
  return (
    <SectionCard
      title={t("settings.relatedOwnerLimits")}
      description={t("settings.theseLimitsAffectContextInputsOrResultsButRemain")}
    >
      <div className="grid gap-1.5 sm:grid-cols-3">
        {links.map(([title, detail, page]) => (
          <button
            key={page}
            type="button"
            className="group rounded-lg border border-line bg-bg-sunken px-3 py-2 text-left transition-colors hover:border-line-strong hover:bg-hover/50"
            onClick={() => navigateTo(page)}
          >
            <div className="flex items-center justify-between gap-2 text-[12px] font-medium text-fg">
              <span>{title}</span>
              <ArrowRight
                size={12}
                className="text-fg-faint transition-transform group-hover:translate-x-0.5 group-hover:text-accent"
              />
            </div>
            <div className="mt-0.5 text-[11px] leading-4 text-fg-muted">{detail}</div>
          </button>
        ))}
      </div>
    </SectionCard>
  );
}
