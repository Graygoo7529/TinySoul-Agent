import { useI18n } from "../../../i18n";
/**
 * Session settings (config-coverage §5.2): the Session Background segment
 * budget (`session.context.*`), daily session root and inspect bounds.
 */

import { FieldSection, SettingsPageBody } from "./draftCompositeControls";
import { ContextBudgetSection } from "./ContextBudgetSection";
import { SegmentBudgetControl } from "./SegmentBudgetControl";

export function SessionPage() {
  const { t } = useI18n();
  return (
    <SettingsPageBody>
      <ContextBudgetSection
        segmentId="session"
        title={t("settings.contextBudget.title", { segment: t("context.segmentName.session") })}
        description={t("settings.sessionContextBudgetDescription")}
      >
        <SegmentBudgetControl prefix="session.context" segmentId="session" />
      </ContextBudgetSection>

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
