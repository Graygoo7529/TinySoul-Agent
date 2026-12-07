import { t, useI18n, message, LocalizedText, type UiText } from "../../i18n";
/**
 * The shared "organize" (Reflection) dialog (plan §11/§12, API-04).
 *
 * One explicit grant per submit: Home asks for kind=home with instructions
 * only — no target-day control (that belongs to Memory); Memory requires an
 * explicit source day. Suggested days come from the owner availability
 * projection (missing daily first, then recent days that may be organized
 * again), while `CalendarPopover` pages arbitrarily far back across months.
 *
 * Both modes share a unified three-tier geometry (spring-sliding mode switch,
 * equal-height scope bar, and optional instructions) so switching Home ↔ Memory
 * glides smoothly without layout jumps.
 */

import { useEffect, useMemo, useState, type ReactElement } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  AlertTriangle,
  BookMarked,
  CalendarClock,
  Check,
  House,
  Layers,
  Loader2,
  Sparkles,
} from "lucide-react";

import type {
  ReflectionAvailability,
  ReflectionRequestBody,
} from "../../api/v2/types";
import { apiErrorCode } from "../../api/v2/errors";
import { Modal } from "../../components/ui/Modal";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { CalendarPopover } from "../../components/ui/CalendarPopover";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { showRuntimeTurn } from "../chat/turnController";
import { selectActiveDay, useConnectionStore } from "../../store/connectionStore";
import { randomId } from "../../utils/randomId";

export interface ReflectionDialogProps {
  /** Locks the dialog to a single reflection kind (e.g. focused Home diff review). */
  kind?: "home" | "memory";
  /** Initial active tab when both Home and Memory modes remain switchable. */
  defaultKind?: "home" | "memory";
  /**
   * Optional prefill for the instructions textarea (e.g. a focused review
   * note from the diff view). It is only the initial value — the user can
   * edit or clear it, and the submit path is unchanged.
   */
  initialInstructions?: string;
  onClose: () => void;
}

export interface DayCandidate {
  day: string;
  /** True when the day has no persistent daily yet (a clue, not a grant). */
  missingDaily: boolean;
}

/** Merge availability pages into descending-unique candidates. */
export function mergeDayCandidates(
  memoryDays: string[],
  missingDailyDays: string[],
): DayCandidate[] {
  const missing = new Set(missingDailyDays);
  const all = new Set([...memoryDays, ...missingDailyDays]);
  return [...all].sort((a, b) => (a < b ? 1 : -1)).map((day) => ({
    day,
    missingDaily: missing.has(day),
  }));
}

/** The default suggestion: a day without a daily first, else the most recent. */
export function suggestedTargetDay(candidates: DayCandidate[]): string | null {
  return (
    candidates.find((candidate) => candidate.missingDaily)?.day ??
    candidates[0]?.day ??
    null
  );
}

export function ReflectionDialog({
  kind: lockedKind,
  defaultKind = "home",
  initialInstructions,
  onClose,
}: ReflectionDialogProps): ReactElement {
  useI18n();
  const reducedMotion = useReducedMotion();
  const [kind, setKind] = useState<"home" | "memory">(lockedKind ?? defaultKind);
  const [availability, setAvailability] = useState<ReflectionAvailability | null>(
    null,
  );
  const [loadError, setLoadError] = useState<UiText | null>(null);
  const [targetDay, setTargetDay] = useState<string | null>(null);
  const [customDay, setCustomDay] = useState<string | null>(null);
  const [instructions, setInstructions] = useState(initialInstructions ?? "");
  const [submitError, setSubmitError] = useState<UiText | null>(null);
  const [busy, setBusy] = useState(false);

  const currentActiveDay = useConnectionStore(selectActiveDay);
  const queueBusy = useConnectionStore(
    (s) =>
      (s.status?.runtime.active_turn_id ?? null) !== null ||
      (s.status?.runtime.queued_request_ids.length ?? 0) > 0,
  );

  useEffect(() => {
    const clients = useConnectionStore.getState().clients;
    if (clients === null) {
      setLoadError(message("connection.notConnected"));
      return;
    }
    const controller = new AbortController();
    clients.reflection
      .availability(undefined, { signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        setAvailability(response.availability);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => controller.abort();
  }, []);

  const candidates = useMemo<DayCandidate[]>(
    () =>
      availability === null
        ? []
        : mergeDayCandidates(
            availability.memory_days,
            availability.missing_daily_days,
          ),
    [availability],
  );

  const topCandidates = useMemo<DayCandidate[]>(() => {
    const missing = candidates.filter((c) => c.missingDaily);
    const settled = candidates.filter((c) => !c.missingDaily);
    return [...missing, ...settled].slice(0, 3);
  }, [candidates]);

  const recordedMemoryDays = useMemo(
    () => new Set(candidates.map((c) => c.day)),
    [candidates],
  );

  // The default suggestion lands once availability arrives; the user may
  // always override it — it is never forced to the current execution day.
  useEffect(() => {
    if (kind !== "memory" || availability === null) return;
    setTargetDay((current) => current ?? suggestedTargetDay(candidates));
  }, [kind, availability, candidates]);

  const effectiveTargetDay = customDay ?? targetDay;

  const submit = () => {
    const { clients, epoch } = useConnectionStore.getState();
    if (clients === null || busy) return;
    if (kind === "memory" && effectiveTargetDay === null) return;
    setBusy(true);
    setSubmitError(null);
    const body: ReflectionRequestBody =
      kind === "home"
        ? {
            kind: "home",
            instructions: instructions.trim() || undefined,
            command_id: `reflect-${randomId()}`,
          }
        : {
            kind: "memory",
            target_day: effectiveTargetDay!,
            instructions: instructions.trim() || undefined,
            command_id: `reflect-${randomId()}`,
          };
    clients.reflection
      .request(body)
      .then((result) => {
        setBusy(false);
        if (useConnectionStore.getState().epoch !== epoch) return;
        void showRuntimeTurn(epoch, result.request_id);
        onClose();
      })
      .catch((error: unknown) => {
        setBusy(false);
        const code = apiErrorCode(error);
        if (code === "agent.queue_full") {
          setSubmitError(message("resources.reflectionQueueFull"));
          return;
        }
        setSubmitError(
          error instanceof Error ? error.message : String(error),
        );
      });
  };

  const title =
    lockedKind === "home"
      ? t("home.organize")
      : lockedKind === "memory"
        ? t("memory.organize")
        : t("shell.organize");

  const homePendingTotal =
    availability === null
      ? 0
      : availability.home_change_count + availability.home_skill_memory_count;
  const memoryPendingCount = availability?.missing_daily_days.length ?? 0;
  const submitDisabled =
    availability === null ||
    busy ||
    (kind === "memory" && effectiveTargetDay === null);

  return (
    <Modal title={title} onClose={onClose} width="max-w-lg">
      <div className="space-y-3.5">
        {/* Tier 1: Compact spring-sliding dual-mode switcher */}
        {!lockedKind && (
          <SegmentedControl<"home" | "memory">
            fullWidth
            layoutId="reflection-dialog-mode-pill"
            ariaLabel={t("shell.organize")}
            disabled={busy}
            value={kind}
            onChange={(next) => {
              setKind(next);
              setSubmitError(null);
            }}
            className="p-1"
            items={[
              {
                value: "home",
                label: (
                  <span className="inline-flex items-center gap-1.5 py-0.5">
                    <House
                      size={13}
                      strokeWidth={1.7}
                      className={
                        kind === "home" ? "text-domain-home" : "text-fg-faint"
                      }
                    />
                    <span>{t("resources.homeReflectionTitle")}</span>
                    {availability !== null && homePendingTotal > 0 && (
                      <Badge tone="purple">
                        {t("resources.pendingChangesBadge", {
                          count: homePendingTotal,
                        })}
                      </Badge>
                    )}
                  </span>
                ),
              },
              {
                value: "memory",
                label: (
                  <span className="inline-flex items-center gap-1.5 py-0.5">
                    <BookMarked
                      size={13}
                      strokeWidth={1.7}
                      className={
                        kind === "memory" ? "text-accent" : "text-fg-faint"
                      }
                    />
                    <span>{t("resources.memoryReflectionTitle")}</span>
                    {availability !== null && memoryPendingCount > 0 && (
                      <Badge tone="yellow">
                        {t("resources.pendingDaysBadge", {
                          count: memoryPendingCount,
                        })}
                      </Badge>
                    )}
                  </span>
                ),
              },
            ]}
          />
        )}

        {queueBusy && (
          <div className="flex items-start gap-2 rounded-lg border border-line bg-bg-sunken/80 px-3 py-2 text-[12px] text-fg-muted">
            <CalendarClock size={13.5} className="mt-0.5 shrink-0 text-accent" />
            <span>{t("resources.reflectionQueued")}</span>
          </div>
        )}

        {loadError !== null && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
            <LocalizedText value={loadError} />
          </div>
        )}

        {/* Tier 2: Unified equal-height Scope Slot with smooth cross-dissolve */}
        {loadError === null && (
          <div className="flex min-h-[52px] items-center rounded-xl border border-line bg-bg-sunken/50 px-3 py-2 dark:bg-white/[0.025]">
            {availability === null ? (
              <div className="flex items-center gap-2 text-[12px] text-fg-faint">
                <Loader2 size={13.5} className="animate-spin-slow text-accent" />
                <span>{t("resources.loadingReflection")}</span>
              </div>
            ) : (
              <motion.div
                key={kind}
                initial={reducedMotion ? false : { opacity: 0, y: 2 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: reducedMotion ? 0 : 0.16, ease: "easeOut" }}
                className="w-full"
              >
                {kind === "home" ? (
                  <div className="flex items-center gap-2 text-[12.5px] leading-5 text-fg-muted">
                    <Layers
                      size={13.5}
                      strokeWidth={1.65}
                      className="shrink-0 text-domain-home/85"
                    />
                    <div className="min-w-0 flex-1">
                      {availability.home_change_count > 0 ? (
                        <span>
                          {t("resources.pendingHomeReview", {
                            count: availability.home_change_count,
                          })}
                          {availability.home_skill_memory_count > 0
                            ? ` ${t("resources.pendingSkills", {
                                count: availability.home_skill_memory_count,
                              })}`
                            : ""}
                        </span>
                      ) : availability.home_skill_memory_count > 0 ? (
                        <span>
                          {t("resources.pendingSkills", {
                            count: availability.home_skill_memory_count,
                          })}
                        </span>
                      ) : (
                        <span>{t("resources.noHomeChanges")}</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    aria-label={t("resources.targetDay")}
                    className="flex flex-wrap items-center justify-between gap-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {customDay !== null &&
                        !topCandidates.some((c) => c.day === customDay) && (
                          <label className="aurora-sheath-calm relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border bg-bg-elev px-2.5 text-[11.5px] font-medium text-fg dark:bg-white/[0.06]">
                            <input
                              type="radio"
                              name="reflection-target-day"
                              className="sr-only"
                              checked
                              onChange={() => undefined}
                            />
                            <span className="font-mono tabular-nums">
                              {customDay}
                            </span>
                            <Check size={11.5} className="shrink-0 text-accent" />
                          </label>
                        )}
                      {topCandidates.map((candidate) => {
                        const selected =
                          customDay === null && targetDay === candidate.day;
                        return (
                          <label
                            key={candidate.day}
                            title={
                              candidate.missingDaily
                                ? t("resources.noDailyHint")
                                : candidate.day
                            }
                            className={`relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] transition-colors ${
                              selected
                                ? "aurora-sheath-calm bg-bg-elev font-medium text-fg dark:bg-white/[0.06]"
                                : "border-line/75 bg-bg-elev/55 text-fg-muted hover:bg-hover hover:text-fg dark:bg-white/[0.02]"
                            }`}
                          >
                            <input
                              type="radio"
                              name="reflection-target-day"
                              className="sr-only"
                              checked={selected}
                              onChange={() => {
                                setCustomDay(null);
                                setTargetDay(candidate.day);
                              }}
                            />
                            <span className="font-mono tabular-nums">
                              {candidate.day}
                            </span>
                            {candidate.missingDaily && (
                              <span className="text-[10.5px] text-warning/90">
                                · {t("resources.noDaily")}
                              </span>
                            )}
                            {selected && (
                              <Check
                                size={11.5}
                                className="shrink-0 text-accent"
                              />
                            )}
                          </label>
                        );
                      })}
                      {topCandidates.length === 0 && customDay === null && (
                        <span className="text-[12px] text-fg-faint">
                          {t("resources.noSuggestedDay")}
                        </span>
                      )}
                    </div>

                    <CalendarPopover
                      variant="pill"
                      ariaLabel={t("resources.customDay")}
                      pillLabel={t("resources.calendar.pickOtherDay")}
                      selectedDay={effectiveTargetDay}
                      activeDay={availability.checked_day || currentActiveDay}
                      extraRecordedDays={recordedMemoryDays}
                      allowAnyPastDay
                      nullForActive={false}
                      onChange={(picked) => {
                        if (picked === null) return;
                        if (topCandidates.some((c) => c.day === picked)) {
                          setCustomDay(null);
                          setTargetDay(picked);
                        } else {
                          setCustomDay(picked);
                        }
                      }}
                    />
                  </div>
                )}
              </motion.div>
            )}
          </div>
        )}

        {/* Tier 3: Optional instructions */}
        <section
          aria-label={t("resources.instructions")}
          className="space-y-1.5"
        >
          <h3 className="text-[12px] font-semibold text-fg">
            {t("resources.instructions")}
          </h3>
          <textarea
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            rows={3}
            maxLength={16000}
            placeholder={
              kind === "home"
                ? t("resources.homeReflectionPlaceholder")
                : t("resources.memoryReflectionPlaceholder")
            }
            aria-label={t("resources.instructionInput")}
            className="w-full resize-y rounded-xl border border-line bg-bg-elev px-3 py-2 text-[13px] leading-5 outline-none transition-colors focus:border-accent focus-ring"
          />
        </section>

        {submitError !== null && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-[12px] text-danger">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
            <LocalizedText value={submitError} />
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-0.5">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t("runtime.cancel")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            loading={busy}
            disabled={submitDisabled}
            onClick={submit}
            className={
              submitDisabled
                ? ""
                : "aurora-sheath btn-aurora-action px-3.5 font-semibold"
            }
          >
            <Sparkles size={13} strokeWidth={1.75} />
            {kind === "home"
              ? t("resources.startHomeReflection")
              : t("resources.startMemoryReflection")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
