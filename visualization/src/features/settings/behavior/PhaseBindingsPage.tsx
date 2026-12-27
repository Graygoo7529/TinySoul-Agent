import { useI18n } from "../../../i18n";
/**
 * Loop settings page (config-coverage §3.1/§3.4): which task chain the
 * framework Phase1/Phase2 tasks call, the Turn/Reflection cycle budgets, and
 * the unified application calendar timezone (`agent.timezone`).
 */

import { useEffect, useId, useState } from "react";
import { ArrowRight, Globe } from "lucide-react";

import { useConfigDraftStore } from "../draft/store";
import { projectCollection } from "../models/collectionDrafts";
import { useSettingsUiStore } from "../uiStore";
import { type DraftFieldApi } from "../editors/draftControls";
import { FieldSection, SettingsPageBody } from "../editors/draftCompositeControls";

const PHASE1_PATH = "loop.cycle.phase1_task_profile";
const PHASE2_PATH = "loop.cycle.phase2_task_profile";
const TIMEZONE_PATH = "agent.timezone";

const COMMON_IANA_TIMEZONES = [
  "UTC",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Asia/Hong_Kong",
  "Asia/Seoul",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "America/Los_Angeles",
  "America/Denver",
  "America/Chicago",
  "America/New_York",
  "Australia/Sydney",
] as const;

export function PhaseBindingsPage() {
  const { t } = useI18n();
  const hasTimezoneInCatalog = useConfigDraftStore(
    (s) => s.catalog?.fields.some((f) => f.path === TIMEZONE_PATH) ?? false,
  );

  return (
    <SettingsPageBody>
      <FieldSection
        title={t("settings.cyclePhases")}
        description={t("settings.theTaskChainsCalledByTheTwoModelTasks")}
        paths={[PHASE1_PATH, PHASE2_PATH]}
        overrides={{
          [PHASE1_PATH]: {
            render: (api) => <TaskChainRefControl api={api} />,
          },
          [PHASE2_PATH]: {
            render: (api) => <TaskChainRefControl api={api} />,
          },
        }}
      />
      <FieldSection
        title={t("settings.turnCycles")}
        description={t("settings.completeAgentCyclesAllowedInOneTurnOfEach")}
        paths={[
          "loop.user.max_cycles",
          "reflection.home.max_cycles",
          "reflection.memory.max_cycles",
        ]}
        overrides={{
          "loop.user.max_cycles": { min: 1, slider: { min: 1, max: 64 } },
          "reflection.home.max_cycles": { min: 1, slider: { min: 1, max: 64 } },
          "reflection.memory.max_cycles": { min: 1, slider: { min: 1, max: 64 } },
        }}
      />
      {hasTimezoneInCatalog && (
        <FieldSection
          title={t("settings.appCalendarTimezone")}
          description={t("settings.appCalendarTimezoneDesc")}
          paths={[TIMEZONE_PATH]}
          overrides={{
            [TIMEZONE_PATH]: {
              render: (api) => <TimezoneControl api={api} />,
            },
          }}
        />
      )}
    </SettingsPageBody>
  );
}

function detectBrowserTimezone(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === "string" && tz.trim() !== "" ? tz.trim() : null;
  } catch {
    return null;
  }
}

function TimezoneControl({ api }: { api: DraftFieldApi }) {
  const { t } = useI18n();
  const listId = useId();
  const display = typeof api.value === "string" ? api.value : "";
  const [text, setText] = useState(display);
  const deviceTz = detectBrowserTimezone();

  useEffect(() => {
    setText(display);
  }, [display]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed === display) return;
    if (trimmed === "") {
      api.clear();
      return;
    }
    api.set(trimmed);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input
        type="text"
        list={listId}
        aria-label={api.path}
        value={text}
        disabled={api.readOnly !== null}
        placeholder="Asia/Shanghai"
        onChange={(event) => setText(event.target.value)}
        onBlur={() => commit(text)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(text);
          if (event.key === "Escape") setText(display);
        }}
        className="h-8 w-52 rounded-md border border-line bg-bg px-2.5 font-mono text-[12.5px] text-fg outline-none transition-colors focus:border-accent disabled:opacity-50"
      />
      <datalist id={listId}>
        {COMMON_IANA_TIMEZONES.map((tz) => (
          <option key={tz} value={tz} />
        ))}
      </datalist>
      {deviceTz !== null && api.readOnly === null && (
        <button
          type="button"
          data-testid="fill-device-timezone-btn"
          disabled={display === deviceTz}
          onClick={() => {
            setText(deviceTz);
            api.set(deviceTz);
          }}
          title={deviceTz}
          className="inline-flex h-8 items-center gap-1 rounded-md border border-line bg-bg-elev px-2.5 text-[11.5px] font-medium text-fg-muted transition-colors hover:border-accent/45 hover:text-accent disabled:cursor-default disabled:opacity-45"
        >
          <Globe size={12} />
          <span>{t("settings.fillDeviceTimezone")}</span>
        </button>
      )}
    </div>
  );
}

function TaskChainRefControl({ api }: { api: DraftFieldApi }) {
  const { t } = useI18n();
  const state = useConfigDraftStore();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);
  const chains = projectCollection(state, "llm.tasks");
  const current = typeof api.value === "string" ? api.value : "";
  const known = current !== "" && chains.some((chain) => chain.id === current);

  return (
    <span className="flex items-center gap-1.5">
      <select
        aria-label={t("settings.consumerTaskChain", { consumer: api.path })}
        className="h-8 w-56 rounded-md border border-line bg-bg px-2 font-mono text-[12.5px] text-fg outline-none transition-colors focus:border-accent disabled:opacity-50"
        value={current}
        disabled={api.readOnly !== null}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "") {
            api.clear();
          } else {
            api.set(next);
          }
        }}
      >
        <option value="">{t("settings.phaseBindings.useDefault")}</option>
        {current !== "" && !known && (
          <option value={current}>
            {current}
            {t("settings.unknown")}
          </option>
        )}
        {chains.map((chain) => (
          <option key={chain.id} value={chain.id}>
            {chain.id}
            {chain.isNew ? t("settings.newDraftSuffix") : ""}
          </option>
        ))}
      </select>
      {known && (
        <button
          type="button"
          className="flex items-center gap-1 text-[12px] font-medium whitespace-nowrap text-accent hover:underline"
          onClick={() => navigateTo("llm-tasks", `llm.tasks.${current}`)}
        >
          {t("settings.openChain")}
          <ArrowRight size={12} />
        </button>
      )}
    </span>
  );
}
