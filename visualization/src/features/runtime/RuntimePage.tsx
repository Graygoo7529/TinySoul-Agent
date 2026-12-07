/**
 * Runtime observation page (plan §14/P09): what the Agent is doing, waiting
 * for, and which background work and external capabilities exist. A compact
 * overview strip on top — readiness, the current Turn with its real wait
 * reason, the queue; long identities stay short — and five tabs below, each
 * reading its own detail only while open (switching tabs unmounts the
 * previous one, which stops its reads).
 */

import type { ReactElement } from "react";

import { useI18n } from "../../i18n";
import { StageBackdropFx } from "../../components/ui/StageBackdropFx";
import { Tabs } from "../../components/ui/Tabs";
import { useConnectionStore } from "../../store/connectionStore";
import { AcpTab } from "./tabs/acpTab";
import { EnvironmentTab } from "./tabs/environmentTab";
import { ExecutionTab } from "./tabs/executionTab";
import { JobsTab } from "./tabs/jobsTab";
import { McpTab } from "./tabs/mcpTab";
import { OverviewStrip, useActiveTurnSnapshot } from "./tabs/overview";
import { useRuntimeUi, type RuntimeTab } from "./store";

export function RuntimePage(): ReactElement {
  const { t } = useI18n();
  const epoch = useConnectionStore((s) => s.epoch);
  const tab = useRuntimeUi((s) => s.tab);
  const setTab = useRuntimeUi((s) => s.setTab);
  const read = useActiveTurnSnapshot(epoch);
  const tabItems: { value: RuntimeTab; label: string }[] = [
    { value: "execution", label: t("runtime.execution") },
    { value: "jobs", label: t("runtime.jobs") },
    { value: "acp", label: t("runtime.acp") },
    { value: "mcp", label: t("runtime.mcp") },
    { value: "environment", label: t("runtime.environment") },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <div className="chrome-header header-glint space-y-3 border-b border-line bg-bg-sidebar/90 px-5 pb-3 pt-4">
        <OverviewStrip read={read} />
        <Tabs items={tabItems} value={tab} onChange={setTab} />
      </div>
      <div className="studio-stage relative min-h-0 flex-1 overflow-hidden">
        <StageBackdropFx />
        <div className="relative z-[1] h-full overflow-y-auto">
          <div className="mx-auto max-w-5xl px-5 py-4">
            {tab === "execution" ? (
              <ExecutionTab epoch={epoch} read={read} />
            ) : tab === "jobs" ? (
              // Keyed by epoch: a reconnect rebinds the tab's turn cleanly.
              <JobsTab key={epoch} epoch={epoch} />
            ) : tab === "acp" ? (
              <AcpTab epoch={epoch} />
            ) : tab === "mcp" ? (
              <McpTab epoch={epoch} />
            ) : (
              <EnvironmentTab epoch={epoch} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
