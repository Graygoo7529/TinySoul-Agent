/**
 * Planned Context window for Settings: the activated scenario layout with the
 * saved baseline and local drafts substituted through each segment's
 * `budget.config` paths (see `features/context/model/windowModel.ts`).
 */

import { useMemo } from "react";

import type { ConfigScenario, Configuration } from "../../../api/v2/types";
import {
  modelRows,
  plannedConfigPaths,
  plannedWindowModel,
  type ConfigReader,
  type SegmentRowModel,
  type WindowModel,
} from "../../context/model/windowModel";
import { useContextLayout } from "../../context/useContextLayout";
import { useI18n } from "../../../i18n";
import { isFieldDraft, savedValue, type DraftEntry } from "../draft/model";
import { useConfigDraftStore } from "../draft/store";

/** Drafts on these prefixes may change the Phase1/Phase2 model window. */
const ROUTING_PREFIXES = ["llm.tasks", "llm.models", "loop.cycle.phase"];

/** Draft-aware reader: a set draft wins, a delete draft reads as deleted. */
export function draftConfigReader(
  saved: Configuration | null,
  drafts: Record<string, DraftEntry>,
): ConfigReader {
  const byPath = new Map<string, DraftEntry>();
  for (const entry of Object.values(drafts)) {
    if (isFieldDraft(entry)) byPath.set(entry.path, entry);
  }
  return (path) => {
    const entry = byPath.get(path);
    if (entry !== undefined && isFieldDraft(entry)) {
      return entry.op.op === "set" ? { kind: "value", value: entry.op.value } : { kind: "deleted" };
    }
    if (saved === null) return { kind: "absent" };
    const value = savedValue(saved, path);
    return value === undefined ? { kind: "absent" } : { kind: "value", value };
  };
}

export interface PlannedWindowState {
  model: WindowModel | null;
  loading: boolean;
  error: string | null;
  /** Local drafts touch a path this view reads. */
  drafted: boolean;
  /** Saved configuration differs from the running generation. */
  pendingApply: boolean;
}

export function usePlannedWindow(scenario: ConfigScenario): PlannedWindowState {
  const { locale } = useI18n();
  const layoutState = useContextLayout(scenario);
  const saved = useConfigDraftStore((s) => s.saved);
  const drafts = useConfigDraftStore((s) => s.drafts);

  return useMemo(() => {
    const pendingApply = saved?.pending_reload === true;
    const layout = layoutState.layout;
    if (layout === null) {
      return { model: null, loading: layoutState.loading, error: layoutState.error, drafted: false, pendingApply };
    }
    const fieldPaths = Object.values(drafts).flatMap((entry) =>
      isFieldDraft(entry) ? [entry.path] : [],
    );
    const read = new Set(plannedConfigPaths(layout));
    const drafted = fieldPaths.some((path) => read.has(path));
    const routingDrafted = fieldPaths.some((path) =>
      ROUTING_PREFIXES.some((prefix) => path.startsWith(prefix)),
    );
    return {
      model: plannedWindowModel(
        layout,
        draftConfigReader(saved, drafts),
        { pendingApply, routingDrafted },
        locale,
      ),
      loading: layoutState.loading,
      error: layoutState.error,
      drafted,
      pendingApply,
    };
  }, [layoutState, saved, drafts, locale]);
}

/** One segment's planned row in the User scenario (owner budget sections). */
export function useSegmentPlan(
  segmentId: string,
): { row: SegmentRowModel; model: WindowModel } | null {
  const { model } = usePlannedWindow("user");
  if (model === null) return null;
  const row = modelRows(model).find((item) => item.id === segmentId);
  return row === undefined ? null : { row, model };
}
