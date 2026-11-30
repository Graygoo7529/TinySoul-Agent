import { useI18n } from "../../../i18n";
/**
 * Workspace settings (config-coverage §5.1): the daily workspace root,
 * adaptive context tree budget, inspect/write bounds, file watching, search,
 * and document compose bounds.
 */

import { FieldSection, SettingsPageBody } from "./draftCompositeControls";
import { ContextBudgetSection, FixedBudgetFields } from "./ContextBudgetSection";

export function WorkspacePage() {
  const { t } = useI18n();

  return (
    <SettingsPageBody>
      <ContextBudgetSection
        segmentId="workspace"
        title={t("settings.contextBudget.title", { segment: t("context.segmentName.workspace") })}
        description={t("settings.workspaceContextBudgetDescription")}
      >
        <FixedBudgetFields maxPath="workspace.max_context_tokens" minTokens={128} />
      </ContextBudgetSection>
      <FieldSection
        title={t("settings.locationCapacity")}
        description={t("settings.theDailyWorkspaceRootAndHowManyResourcesIt")}
        paths={[
          "workspace.root",
          "workspace.max_files",
          "workspace.default_expand_depth",
          "workspace.max_inspect_chars",
          "workspace.max_create_chars",
          "workspace.max_write_chars",
          "workspace.max_image_bytes",
          "workspace.ignore_dirs",
        ]}
        overrides={{
          "workspace.max_files": { min: 1 },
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
