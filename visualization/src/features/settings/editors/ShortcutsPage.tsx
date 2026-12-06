/**
 * Shared project keyboard shortcuts page (`快捷键`), backed by
 * `PresentationService` (`presentation/configs/shortcuts.toml`) without
 * triggering an Agent generation reload.
 */

import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AlertTriangle, RotateCcw, X } from "lucide-react";

import { useI18n, type MessageId } from "../../../i18n";
import { Button, IconButton } from "../../../components/ui/Button";
import { SectionCard } from "../../../components/ui/Card";
import { useConnectionStore } from "../../../store/connectionStore";
import {
  ALL_SHORTCUT_KEYS,
  SHORTCUT_GROUPS,
  findShortcutConflict,
  formatShortcutInline,
  formatShortcutTokens,
  recordShortcutFromEvent,
  useShortcuts,
  useShortcutsStore,
  type ShortcutActionId,
  type ShortcutsState,
} from "../../../store/shortcutsStore";
import {
  refreshShortcuts,
  resetAllShortcuts,
  resetShortcut,
  retryShortcutsSave,
  setShortcut,
} from "../presentationController";
import { SettingsPageBody } from "./draftCompositeControls";

function useShortcutsPageState() {
  const shortcuts = useShortcuts();
  const state = useShortcutsStore();
  const connected = useConnectionStore((s) => s.phase === "connected" && !s.unreachable);
  const epoch = useConnectionStore((s) => s.epoch);
  useEffect(() => {
    if (connected) void refreshShortcuts();
  }, [connected, epoch]);
  const disabled = !connected || state.phase !== "ready";
  return { shortcuts, state, connected, disabled };
}

function ShortcutsSyncBanner({
  connected,
  state,
  disabled,
}: {
  connected: boolean;
  state: ShortcutsState;
  disabled: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="rounded-lg border border-line bg-bg-elev px-3.5 py-2.5 text-[12px] leading-5 text-fg-muted">
      {t("settings.shortcuts.syncNote")}
      <div className="mt-2 flex flex-wrap items-center gap-3" aria-live="polite">
        <span>
          {!connected
            ? t("settings.connectToEditSharedInterfaceSettings")
            : state.phase === "loading"
              ? t("settings.loadingInterfaceSettings")
              : state.loadError
                ? t("settings.interfaceSettingsCouldNotBeLoaded")
                : state.saving
                  ? t("settings.savingInterfaceSettings")
                  : state.saveError
                    ? t("settings.interfaceSettingsCouldNotBeSaved")
                    : state.phase === "ready"
                      ? t("settings.savedToProject")
                      : t("settings.waitingForInterfaceSettings")}
        </span>
        <button
          type="button"
          className="text-accent disabled:opacity-40"
          disabled={!connected || state.saving || state.phase === "loading"}
          onClick={() => void refreshShortcuts(Object.keys(state.pending).length > 0)}
        >
          {Object.keys(state.pending).length > 0
            ? t("settings.discardChangesAndReload")
            : t("settings.refresh")}
        </button>
        {state.saveError && (
          <button
            type="button"
            className="text-accent disabled:opacity-40"
            disabled={disabled || state.saving}
            onClick={() => void retryShortcutsSave()}
          >
            {t("settings.retrySaving")}
          </button>
        )}
      </div>
      {(state.loadError || state.saveError) && (
        <p className="mt-1 text-danger" role="alert">
          {state.loadError ?? state.saveError}
        </p>
      )}
    </div>
  );
}

export function ShortcutsPage() {
  const { t } = useI18n();
  const { shortcuts, state, connected, disabled } = useShortcutsPageState();
  const [recordingKey, setRecordingKey] = useState<ShortcutActionId | null>(null);
  const [feedback, setFeedback] = useState<{
    action: ShortcutActionId;
    text: string;
  } | null>(null);

  const anyNonDefault = ALL_SHORTCUT_KEYS.some(
    (key) => shortcuts[key] !== state.defaults[key],
  );

  const handleRecordKeyDown = (
    action: ShortcutActionId,
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) => {
    if (recordingKey !== action) return;
    event.preventDefault();
    event.stopPropagation();

    const outcome = recordShortcutFromEvent(event);
    if (outcome.kind === "modifier-only") return;
    if (outcome.kind === "cancel") {
      setRecordingKey(null);
      setFeedback(null);
      return;
    }
    if (outcome.kind === "invalid") {
      setFeedback({
        action,
        text:
          outcome.reason === "modifier_required"
            ? t("settings.shortcuts.modifierRequired")
            : t("settings.shortcuts.unsupportedKey"),
      });
      return;
    }

    const conflict = findShortcutConflict(shortcuts, action, outcome.chord);
    if (conflict !== null) {
      const conflictLabel = t(
        `settings.shortcuts.action.${conflict}.label` as MessageId,
      );
      setFeedback({
        action,
        text: t("settings.shortcuts.conflict", { other: conflictLabel }),
      });
      return;
    }

    setFeedback(null);
    setRecordingKey(null);
    setShortcut(action, outcome.chord);
  };

  return (
    <SettingsPageBody>
      <ShortcutsSyncBanner connected={connected} state={state} disabled={disabled} />

      <fieldset
        disabled={disabled}
        className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0 disabled:opacity-50"
      >
        {SHORTCUT_GROUPS.map((group) => (
          <SectionCard
            key={group.id}
            title={t(`settings.shortcuts.group.${group.id}.title` as MessageId)}
            description={t(
              `settings.shortcuts.group.${group.id}.description` as MessageId,
            )}
          >
            <div className="divide-y divide-line/70">
              {group.actions.map((action) => {
                const value = shortcuts[action];
                const defaultValue = state.defaults[action];
                const isModified = value !== defaultValue;
                const isRecording = recordingKey === action;
                const tokens = formatShortcutTokens(value);
                const label = t(
                  `settings.shortcuts.action.${action}.label` as MessageId,
                );
                const desc = t(
                  `settings.shortcuts.action.${action}.desc` as MessageId,
                );
                const rowFeedback =
                  feedback?.action === action ? feedback.text : null;

                return (
                  <div
                    key={action}
                    data-shortcut-action={action}
                    className="py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium text-fg">{label}</div>
                        <div className="mt-0.5 text-[11px] text-fg-muted">{desc}</div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          data-shortcut-recorder={isRecording ? "true" : undefined}
                          aria-label={`${label}: ${value || t("settings.shortcuts.unbound")}`}
                          title={t("settings.shortcuts.clickToRecord")}
                          onClick={() => {
                            if (isRecording) {
                              setRecordingKey(null);
                              setFeedback(null);
                            } else {
                              setRecordingKey(action);
                              setFeedback(null);
                            }
                          }}
                          onBlur={() => {
                            if (recordingKey === action) {
                              setRecordingKey(null);
                              setFeedback(null);
                            }
                          }}
                          onKeyDown={(event) => handleRecordKeyDown(action, event)}
                          className={`focus-ring inline-flex min-h-8 min-w-[116px] cursor-pointer items-center justify-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] transition-all ${
                            isRecording
                              ? "aurora-sheath border-accent/60 bg-accent-soft/60 text-accent"
                              : value === ""
                                ? "border-dashed border-line bg-bg/60 text-fg-faint hover:border-line-strong hover:text-fg-muted"
                                : "border-line bg-bg/85 text-fg hover:border-line-strong hover:bg-hover"
                          }`}
                        >
                          {isRecording ? (
                            <span className="text-[11.5px] font-medium">
                              {t("settings.shortcuts.recordingHint")}
                            </span>
                          ) : tokens.length === 0 ? (
                            <span className="text-[11.5px]">
                              {t("settings.shortcuts.unbound")}
                            </span>
                          ) : (
                            tokens.map((token, idx) => (
                              <kbd
                                key={`${token}-${idx}`}
                                className="inline-flex min-w-[22px] items-center justify-center rounded border border-line-strong/80 bg-bg-elev px-1.5 py-0.5 font-mono text-[11px] font-medium text-fg shadow-[inset_0_-1px_0_rgba(0,0,0,0.18)]"
                              >
                                {token}
                              </kbd>
                            ))
                          )}
                        </button>

                        {value !== "" && (
                          <IconButton
                            label={t("settings.shortcuts.clear")}
                            onClick={() => {
                              setRecordingKey(null);
                              setFeedback(null);
                              setShortcut(action, "");
                            }}
                          >
                            <X size={13} />
                          </IconButton>
                        )}

                        {isModified && (
                          <IconButton
                            label={t("settings.shortcuts.resetOne", {
                              chord:
                                formatShortcutInline(defaultValue) ||
                                t("settings.shortcuts.unbound"),
                            })}
                            onClick={() => {
                              setRecordingKey(null);
                              const conflict = findShortcutConflict(
                                shortcuts,
                                action,
                                defaultValue,
                              );
                              if (conflict !== null) {
                                const conflictLabel = t(
                                  `settings.shortcuts.action.${conflict}.label` as MessageId,
                                );
                                setFeedback({
                                  action,
                                  text: t("settings.shortcuts.conflict", {
                                    other: conflictLabel,
                                  }),
                                });
                                return;
                              }
                              setFeedback(null);
                              resetShortcut(action);
                            }}
                          >
                            <RotateCcw size={13} />
                          </IconButton>
                        )}
                      </div>
                    </div>

                    {rowFeedback !== null && (
                      <div
                        role="alert"
                        className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-warning"
                      >
                        <AlertTriangle size={12} className="shrink-0" />
                        <span>{rowFeedback}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </SectionCard>
        ))}

        <div className="flex justify-end">
          <Button
            variant="ghost"
            size="sm"
            disabled={!anyNonDefault}
            onClick={() => {
              setRecordingKey(null);
              setFeedback(null);
              resetAllShortcuts();
            }}
          >
            <RotateCcw size={13} />
            {t("settings.shortcuts.resetAll")}
          </Button>
        </div>
      </fieldset>
    </SettingsPageBody>
  );
}
