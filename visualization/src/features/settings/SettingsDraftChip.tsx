import { useI18n } from "../../i18n";
import { Settings } from "lucide-react";

import { selectDraftCount, useConfigDraftStore } from "./draft/store";

/**
 * Floating reminder shown outside the settings tab while unapplied config
 * drafts exist (P10: leaving settings keeps the in-memory draft and shows its
 * count). Clicking it returns to the settings overview.
 */
export function SettingsDraftChip({ onOpen }: { onOpen: () => void }) {
  const { t } = useI18n();
  const draftCount = useConfigDraftStore(selectDraftCount);
  if (draftCount === 0) return null;
  return (
    <button
      onClick={onOpen}
      className="aurora-sheath-calm absolute bottom-3 left-3 z-(--z-overlay) inline-flex items-center gap-1.5 rounded-full border bg-bg-elev px-3 py-1.5 text-[12px] font-medium text-accent shadow-pop transition-colors hover:text-accent-strong"
      title={t("settings.pendingHint")}
    >
      <Settings size={13} strokeWidth={1.7} />
      {draftCount} {t("settings.unsavedCountUnit")}</button>
  );
}
