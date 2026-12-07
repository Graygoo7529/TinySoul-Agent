import { t, useI18n, message, LocalizedText, type UiText } from "../../i18n";
/**
 * The shared "organize" (Reflection) dialog (plan §11/§12, API-04).
 *
 * One explicit grant per submit: Home asks for kind=home with instructions
 * only — no target-day control (that belongs to Memory); Memory requires an
 * explicit source day. The suggested days come from the owner availability
 * projection (missing daily first, then any day that may be organized again);
 * `next_before` pages further back instead of treating the first page as the
 * whole archive. A day without a daily is a clue, never an authorization, and
 * a day that already has a daily stays selectable.
 *
 * The Reflection shares the root queue: when other root work is active or
 * queued the dialog says so; acceptance opens the corresponding Chat card.
 */

import { useEffect, useMemo, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  BookMarked,
  CalendarClock,
  Check,
  House,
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
  const [kind, setKind] = useState<"home" | "memory">(lockedKind ?? defaultKind);
  const [availability, setAvailability] = useState<ReflectionAvailability | null>(
    null,
  );
  const [loadError, setLoadError] = useState<UiText | null>(null);
  const [earlierBusy, setEarlierBusy] = useState(false);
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

  const pendingSet = useMemo(
    () => new Set(availability?.missing_daily_days ?? []),
    [availability],
  );
  const settledSet = useMemo(() => {
    const set = new Set<string>();
    for (const d of availability?.memory_days ?? []) {
      if (!pendingSet.has(d)) set.add(d);
    }
    return set;
  }, [availability, pendingSet]);

  // The default suggestion lands once availability arrives; the user may
  // always override it — it is never forced to the current execution day.
  useEffect(() => {
    if (kind !== "memory" || availability === null) return;
    setTargetDay((current) => current ?? suggestedTargetDay(candidates));
  }, [kind, availability, candidates]);

  const loadEarlier = () => {
    const clients = useConnectionStore.getState().clients;
    const before = availability?.next_before ?? null;
    if (clients === null || before === null || earlierBusy) return;
    setEarlierBusy(true);
    clients.reflection
      .availability({ before })
      .then((response) => {
        setAvailability((current) =>
          current === null
            ? response.availability
            : {
                ...response.availability,
                memory_days: [
                  ...current.memory_days,
                  ...response.availability.memory_days.filter(
                    (day) => !current.memory_days.includes(day),
                  ),
                ],
                missing_daily_days: [
                  ...current.missing_daily_days,
                  ...response.availability.missing_daily_days.filter(
                    (day) => !current.missing_daily_days.includes(day),
                  ),
                ],
                scanned_days:
                  current.scanned_days + response.availability.scanned_days,
              },
        );
        setEarlierBusy(false);
      })
      .catch((error: unknown) => {
        setEarlierBusy(false);
        setLoadError(error instanceof Error ? error.message : String(error));
      });
  };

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
      <div className="space-y-4">
        {/* Dual-mode Luminous Segmented Cards */}
        {!lockedKind && (
          <div
            role="tablist"
            aria-label={t("shell.organize")}
            className="grid grid-cols-2 gap-2 rounded-xl border border-line bg-bg-sunken/75 p-1.5"
          >
            {(["home", "memory"] as const).map((value) => {
              const active = kind === value;
              const isHome = value === "home";
              return (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={busy}
                  onClick={() => {
                    setKind(value);
                    setSubmitError(null);
                  }}
                  className={`relative flex cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-50 focus-ring ${
                    active
                      ? "aurora-sheath-calm bg-bg-elev text-fg shadow-2xs dark:bg-white/[0.055]"
                      : "border-transparent text-fg-muted hover:bg-hover/70 hover:text-fg"
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-1.5">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold">
                      {isHome ? (
                        <House
                          size={13.5}
                          strokeWidth={1.7}
                          className={active ? "text-domain-home" : "text-fg-faint"}
                        />
                      ) : (
                        <BookMarked
                          size={13.5}
                          strokeWidth={1.7}
                          className={active ? "text-accent" : "text-fg-faint"}
                        />
                      )}
                      <span>
                        {isHome
                          ? t("resources.homeReflectionTitle")
                          : t("resources.memoryReflectionTitle")}
                      </span>
                    </span>
                    {availability !== null && (
                      <Badge
                        tone={
                          isHome
                            ? homePendingTotal > 0
                              ? "purple"
                              : "gray"
                            : memoryPendingCount > 0
                              ? "yellow"
                              : "gray"
                        }
                      >
                        {isHome
                          ? homePendingTotal > 0
                            ? t("resources.pendingChangesBadge", {
                                count: homePendingTotal,
                              })
                            : t("resources.homeUpToDateBadge")
                          : memoryPendingCount > 0
                            ? t("resources.pendingDaysBadge", {
                                count: memoryPendingCount,
                              })
                            : `${candidates.length}`}
                      </Badge>
                    )}
                  </div>
                  <span className="line-clamp-1 text-[11px] leading-4 text-fg-faint">
                    {isHome
                      ? t("resources.homeReflectionSubtitle")
                      : t("resources.memoryReflectionSubtitle")}
                  </span>
                </button>
              );
            })}
          </div>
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

        {availability === null && loadError === null && (
          <div className="flex items-center gap-2 rounded-xl border border-line/70 bg-bg-sunken/45 px-3.5 py-3 text-[12px] text-fg-faint">
            <Loader2 size={13.5} className="animate-spin-slow text-accent" />
            <span>{t("resources.loadingReflection")}</span>
          </div>
        )}

        {/* Home Reflection status summary card */}
        {kind === "home" && availability !== null && (
          <div className="rounded-xl border border-line bg-bg-sunken/50 px-3.5 py-2.5 text-[12.5px] leading-5 text-fg-muted dark:bg-white/[0.025]">
            {availability.home_change_count > 0 ||
            availability.home_skill_memory_count > 0 ? (
              <div className="space-y-1">
                <p>
                  {t("resources.pendingHomeReview", {
                    count: availability.home_change_count,
                  })}
                </p>
                {availability.home_skill_memory_count > 0 && (
                  <p className="text-[12px] text-fg-faint">
                    {t("resources.pendingSkills", {
                      count: availability.home_skill_memory_count,
                    })}
                  </p>
                )}
              </div>
            ) : (
              <p>{t("resources.noHomeChanges")}</p>
            )}
          </div>
        )}

        {/* Memory Reflection target-day capsules + Luminous CalendarPopover */}
        {kind === "memory" && availability !== null && (
          <section aria-label={t("resources.targetDay")} className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12px] font-semibold text-fg">
                {t("resources.targetDay")}
              </h3>
              <CalendarPopover
                variant="pill"
                ariaLabel={t("resources.customDay")}
                pillLabel={
                  customDay !== null
                    ? customDay
                    : t("resources.calendar.pickOtherDay")
                }
                selectedDay={effectiveTargetDay}
                activeDay={availability.checked_day || currentActiveDay}
                settledDailyDays={settledSet}
                pendingDailyDays={pendingSet}
                allowAnyPastDay
                nullForActive={false}
                onChange={(picked) => {
                  if (picked === null) return;
                  if (candidates.some((c) => c.day === picked)) {
                    setCustomDay(null);
                    setTargetDay(picked);
                  } else {
                    setCustomDay(picked);
                  }
                }}
              />
            </div>

            {candidates.length === 0 && customDay === null ? (
              <p className="rounded-xl border border-dashed border-line bg-bg-sunken/40 px-3 py-2.5 text-[12px] text-fg-faint">
                {t("resources.noSuggestedDay")}
              </p>
            ) : (
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-line bg-bg-sunken/55 p-1.5">
                {customDay !== null &&
                  !candidates.some((c) => c.day === customDay) && (
                    <label className="aurora-sheath-calm relative flex cursor-pointer items-center justify-between gap-2 rounded-lg border bg-bg-elev px-2.5 py-1.5 text-[12.5px] font-medium text-fg dark:bg-white/[0.05]">
                      <span className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="reflection-target-day"
                          className="sr-only"
                          checked
                          onChange={() => undefined}
                        />
                        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                        <span className="font-mono text-[11.5px]">
                          {customDay}
                        </span>
                      </span>
                      <Check size={12.5} className="shrink-0 text-accent" />
                    </label>
                  )}
                {candidates.map((candidate) => {
                  const selected =
                    customDay === null && targetDay === candidate.day;
                  return (
                    <label
                      key={candidate.day}
                      className={`relative flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[12.5px] transition-colors ${
                        selected
                          ? "aurora-sheath-calm bg-bg-elev font-medium text-fg dark:bg-white/[0.05]"
                          : "border-transparent text-fg-muted hover:bg-hover hover:text-fg"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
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
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            candidate.missingDaily
                              ? "bg-warning shadow-[0_0_5px_rgba(245,158,11,0.55)]"
                              : "bg-accent/80"
                          }`}
                        />
                        <span className="font-mono text-[11.5px]">
                          {candidate.day}
                        </span>
                        {candidate.missingDaily ? (
                          <Badge tone="yellow" title={t("resources.noDailyHint")}>
                            {t("resources.noDaily")}
                          </Badge>
                        ) : (
                          <span className="text-[11px] text-fg-faint">
                            {t("resources.settledDailyBadge")}
                          </span>
                        )}
                      </span>
                      {selected && (
                        <Check size={12.5} className="shrink-0 text-accent" />
                      )}
                    </label>
                  );
                })}
              </div>
            )}

            {availability.next_before !== null && (
              <Button
                variant="ghost"
                size="xs"
                loading={earlierBusy}
                onClick={loadEarlier}
              >
                {t("resources.findEarlier", { day: availability.next_before })}
              </Button>
            )}
          </section>
        )}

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

        <div className="flex items-center justify-end gap-2 pt-1">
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
