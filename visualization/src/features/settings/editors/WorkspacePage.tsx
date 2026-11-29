import { useI18n } from "../../../i18n";
/**
 * Workspace settings (config-coverage §5.1): the daily workspace root,
 * adaptive context tree budget, inspect/write bounds, file watching, search,
 * and document compose bounds.
 */

import { ArrowUpRight } from "lucide-react";

import { useSettingsUiStore } from "../uiStore";
import { FieldSection, SettingsPageBody } from "./draftCompositeControls";

export function WorkspacePage() {
  const { t } = useI18n();
  const navigateTo = useSettingsUiStore((s) => s.navigateTo);

  return (
    <SettingsPageBody>
      <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-bg-elev px-4 py-2.5 text-[12px] text-fg-muted">
        <span>{t("settings.workspaceContextLinkHint")}</span>
        <button
          type="button"
          onClick={() => navigateTo("context", "context.max_window_tokens")}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium text-accent transition-colors hover:bg-accent-soft"
        >
          {t("settings.openContextWindow")}
          <ArrowUpRight size={13} />
        </button>
      </div>

      <FieldSection
        title={t("settings.locationCapacity")}
        description={t("settings.theDailyWorkspaceRootAndHowManyResourcesIt")}
        paths={[
          "workspace.root",
          "workspace.max_files",
          "workspace.max_context_tokens",
          "workspace.default_expand_depth",
          "workspace.max_inspect_chars",
          "workspace.max_create_chars",
          "workspace.max_write_chars",
          "workspace.max_image_bytes",
          "workspace.ignore_dirs",
        ]}
        overrides={{
          "workspace.max_files": { min: 1 },
          "workspace.max_context_tokens": { min: 128 },
          "workspace.default_expand_depth": { min: 1 },
          "workspace.max_inspect_chars": { min: 1024 },
          "workspace.max_create_chars": { min: 1 },
          "workspace.max_write_chars": { min: 1 },
          "workspace.max_image_bytes": { min: 1 },
        }}
      />
      <FieldSection
        title={t("settings.watchingSearch")}
        description={t("settings.externalChangeHintsAndLexicalSearchBoundsFormalWrites")}
        paths={[
          "workspace.watch.enabled",
          "workspace.watch.debounce_ms",
          "workspace.search.max_query_chars",
          "workspace.search.max_scan_chars",
        ]}
        overrides={{
          "workspace.watch.debounce_ms": { min: 1 },
          "workspace.search.max_query_chars": { min: 1 },
          "workspace.search.max_scan_chars": { min: 1 },
        }}
      />
      <FieldSection
        title={t("settings.workspaceCompose")}
        description={t("settings.workspaceComposeDescription")}
        paths={[
          "workspace.compose.max_instruction_chars",
          "workspace.compose.max_reference_refs",
          "workspace.compose.max_reference_chars",
        ]}
        overrides={{
          "workspace.compose.max_instruction_chars": { min: 1 },
          "workspace.compose.max_reference_refs": { min: 1 },
          "workspace.compose.max_reference_chars": { min: 1 },
        }}
      />
    </SettingsPageBody>
  );
}
