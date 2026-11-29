import { useI18n } from "../../../i18n";
/**
 * Home settings (config-coverage §5.3): actual Home and cross-day runtime
 * overlay roots, two-layer Context budget (`home.max_skill_catalog_tokens` +
 * `home.context.*`), read/write limits, search bounds, and embedding use.
 */

import { ArrowRight } from "lucide-react";
import { SectionCard } from "../../../components/ui/Card";
import { useSettingsUiStore } from "../uiStore";
import {
  EmbeddingUseControl,
  FieldSection,
  SettingsField,
  SettingsPageBody,
} from "./draftCompositeControls";
import { SegmentBudgetControl } from "./SegmentBudgetControl";

export function HomePage() {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);
  return (
    <SettingsPageBody>
      <div className="rounded-lg border border-line bg-bg-elev px-3.5 py-2.5 text-[12px] leading-5 text-fg-muted">
        {t("settings.homeHoldsTheIdentityRulesPreferencesAndGuidanceRegular")}
      </div>

      <SectionCard
        title={t("settings.homeContextBudget")}
        description={t("settings.homeContextBudgetDescription")}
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
        <div className="divide-y divide-line">
          <SettingsField
            path="home.max_skill_catalog_tokens"
            override={{
              min: 1,
              slider: { min: 512, max: 16384, step: 512 },
            }}
          />
          <SegmentBudgetControl
            prefix="home.context"
            defaultMaxTokens={16384}
            defaultPoolShare={0.15}
          />
        </div>
      </SectionCard>

      <FieldSection
        title={t("settings.locationLimits")}
        description={t("settings.theActualHomeRootAndTheCrossDayRuntime")}
        paths={[
          "home.root",
          "home.runtime_root",
          "home.max_read_chars",
          "home.max_write_chars",
        ]}
        overrides={{
          "home.max_read_chars": { min: 1 },
          "home.max_write_chars": { min: 1 },
        }}
      />
      <FieldSection
        title={t("settings.search")}
        description={t(
          "settings.discoveryBoundsAndTheLogicalEmbeddingUseSharedBy",
        )}
        paths={[
          "home.search.scan_limit",
          "home.search.max_resource_chars",
          "home.search.max_embedding_cache_chars",
          "home.search.embedding_use",
        ]}
        overrides={{
          "home.search.scan_limit": { min: 1 },
          "home.search.max_resource_chars": { min: 1 },
          "home.search.max_embedding_cache_chars": { min: 1 },
          "home.search.embedding_use": {
            render: (api) => <EmbeddingUseControl api={api} />,
          },
        }}
      />
    </SettingsPageBody>
  );
}
