import { useI18n } from "../../../i18n";
/**
 * Reflection Schedule & Archive Retention settings page (config-coverage §3.5):
 * the daily reflection switch, its local wall-clock time (evaluated in the
 * application timezone `agent.timezone`), the archive root, and independent
 * retention days for archived Workspaces and Trash.
 */

import { useEffect, useState } from "react";
import { ArrowRight, Globe } from "lucide-react";

import { Badge } from "../../../components/ui/Badge";
import { SectionCard } from "../../../components/ui/Card";
import { activeValue, savedValue } from "../draft/model";
import { useConfigDraftStore } from "../draft/store";
import { useSettingsUiStore } from "../uiStore";
import { type DraftFieldApi } from "../editors/draftControls";
import { FieldSection, SettingsPageBody } from "../editors/draftCompositeControls";

export function ReflectionPage() {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);
  const activeTimezone = useConfigDraftStore((s) => {
    const activeVal = activeValue(s.active, "agent.timezone");
    if (typeof activeVal === "string" && activeVal !== "") return activeVal;
    const savedVal = savedValue(s.saved, "agent.timezone");
    return typeof savedVal === "string" && savedVal !== "" ? savedVal : "UTC";
  });
  const hasRetentionFields = useConfigDraftStore(
    (s) =>
      s.catalog?.fields.some(
        (f) =>
          f.path === "reflection.archived_workspace_retention_days" ||
          f.path === "reflection.archived_trash_retention_days",
      ) ?? false,
  );

  return (
    <SettingsPageBody>
      <SectionCard
        title={t("settings.manualReflections")}
        description={t("settings.reviewingAndAcceptingHomeOrMemoryChangesOnDemand")}
      >
        <div className="px-4 py-3 text-[12px] leading-5 text-fg-muted">
          {t("settings.toStartOneReflectionRightAwayUseTheHome")}
        </div>
      </SectionCard>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-bg-elev px-3.5 py-2.5 text-[12px] text-fg-muted">
        <div className="flex items-center gap-2">
          <Globe size={13.5} className="shrink-0 text-accent" />
          <span>{t("settings.activeTimezoneSummary")}：</span>
          <Badge tone="accent" className="font-mono">
            {activeTimezone}
          </Badge>
        </div>
        <button
          type="button"
          onClick={() => navigateTo("phase-bindings", "agent.timezone")}
          className="inline-flex items-center gap-1 text-[12px] font-medium text-accent hover:underline"
        >
          <span>{t("settings.editAppTimezone")}</span>
          <ArrowRight size={12} />
        </button>
      </div>

      <FieldSection
        title={t("settings.dailySchedule")}
        description={t("settings.whenTheDailyHomeAndMemoryReflectionsRunIn")}
        paths={[
          "reflection.schedule.enabled",
          "reflection.schedule.daily_time",
          "reflection.archive_root",
        ]}
        overrides={{
          "reflection.schedule.daily_time": {
            render: (api) => <DailyTimeControl api={api} />,
          },
        }}
      />

      {hasRetentionFields && (
        <FieldSection
          title={t("settings.archiveRetentionTitle")}
          description={t("settings.archiveRetentionDesc")}
          paths={[
            "reflection.archived_workspace_retention_days",
            "reflection.archived_trash_retention_days",
          ]}
          overrides={{
            "reflection.archived_workspace_retention_days": { min: 0 },
            "reflection.archived_trash_retention_days": { min: 0 },
          }}
        />
      )}
    </SettingsPageBody>
  );
}

function DailyTimeControl({ api }: { api: DraftFieldApi }) {
  const { t } = useI18n();
  const display = typeof api.value === "string" ? api.value : "";
  const [text, setText] = useState(display);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setText(display);
    setInvalid(false);
  }, [display]);

  const commit = () => {
    if (text === display) return;
    if (text === "") {
      setInvalid(false);
      api.clear();
      return;
    }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    api.set(text);
  };

  return (
    <span className="flex items-center gap-1.5">
      <input
        type="time"
        aria-label={api.path}
        className={`h-8 rounded-md border bg-bg px-2 font-mono text-[12.5px] text-fg outline-none transition-colors focus:border-accent disabled:opacity-50 ${invalid ? "border-danger" : "border-line"}`}
        value={text}
        disabled={api.readOnly !== null}
        onChange={(event) => {
          setText(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") {
            setText(display);
            setInvalid(false);
          }
        }}
      />
      {invalid && (
        <span className="text-[11px] whitespace-nowrap text-danger">
          {t("settings.useHhMm24Hour")}
        </span>
      )}
    </span>
  );
}
