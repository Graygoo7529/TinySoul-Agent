import { useI18n } from "../../../i18n";
/**
 * Session settings (config-coverage §5.2): daily session root, inspect bounds,
 * and the Session Background segment budget (`session.context.*`).
 */

import { ArrowRight } from "lucide-react";
import { SectionCard } from "../../../components/ui/Card";
import { useSettingsUiStore } from "../uiStore";
import { FieldSection, SettingsPageBody } from "./draftCompositeControls";
import { SegmentBudgetControl } from "./SegmentBudgetControl";

export function SessionPage() {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);
  return (
    <SettingsPageBody>
      <SectionCard
        title={t("settings.sessionContextBudget")}
        description={t("settings.sessionContextBudgetDescription")}
        actions={
          <button
            type="button"
            onClick={() => navigateTo("context", "context.max_window_tokens")}
            className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
          >
            {t("settings.openContextWindow")}
            <ArrowRight size={12} />
          </button>
        }
      >
        <SegmentBudgetControl
          prefix="session.context"
          defaultMaxTokens={24576}
          defaultPoolShare={0.25}
        />
      </SectionCard>

      <FieldSection
        title={t("settings.page.session.title")}
        description={t("settings.dailySessionFactsAndTheSemanticMap")}
        paths={["session.root", "session.max_inspect_chars"]}
        overrides={{
          "session.max_inspect_chars": {
            min: 1024,
            slider: { min: 1024, max: 64 * 1024, step: 1024 },
          },
        }}
      />
    </SettingsPageBody>
  );
}
