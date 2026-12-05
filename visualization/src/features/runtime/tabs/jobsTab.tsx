import { t, useI18n, message, tStatus } from "../../../i18n";
import { requestIdForTurn } from "../../../store/turnStore";
/**
 * Jobs tab (plan §14 Jobs, API-14).
 *
 * The tab binds the Turn that is active when it opens and polls only that
 * Turn's job list — no page-wide refresh. Selecting a job reads its owner
 * detail and its output through a JobOutputReader: pages append by
 * continuation (a polling position, never an end marker), a running job's
 * empty page keeps the token for the next tick, and a terminal job still
 * gets its remaining output drained before polling stops. Stopping a job
 * waits for the formal snapshot the POST returns; it never cancels the Turn.
 * When the Turn is reclaimed the last read stays on screen — frozen, with
 * its real artifact links — instead of an operable fake history.
 */

import {
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { CircleStop, ExternalLink, ListTodo } from "lucide-react";

import type {
  JobDetail,
  JobSummary,
  JsonValue,
  ResourceLocator,
} from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { Collapsible } from "../../../components/ui/Collapsible";
import { CopyButton } from "../../../components/ui/CopyButton";
import { EmptyState } from "../../../components/ui/EmptyState";
import { JsonTree } from "../../../components/ui/JsonTree";
import { useAppStore } from "../../../store/appStore";
import {
  selectActiveDay,
  selectActiveTurnId,
  useConnectionStore,
} from "../../../store/connectionStore";
import { openReference } from "../../resources/router";
import { openTurnProcess } from "../../trace/entries";
import {
  errorMessage,
  isTerminalJobState,
  JOB_STATE_TONES,
  runtimeClients,
  shortId,
  shortTurnId,
} from "../model/runtimeModel";
import {
  channelTexts,
  INITIAL_JOB_OUTPUT,
  JobOutputReader,
  type JobOutputState,
} from "../model/jobOutput";
import { useRuntimeUi } from "../store";
import { LoadingRow, ReadError } from "./shared";

export function JobsTab({
  epoch,
  listIntervalMs = 2500,
  outputIntervalMs = 1500,
}: {
  epoch: number;
  listIntervalMs?: number;
  outputIntervalMs?: number;
}): ReactElement {
  useI18n();
  // The turn this tab binds: jobs belong to one Turn and are reclaimed with
  // it, so a reclaimed view stays frozen unless the user switches explicitly;
  // if opened while idle (turnId === null), it binds automatically once a
  // turn starts.
  const liveTurnId = useConnectionStore(selectActiveTurnId);
  const liveDay = useConnectionStore(selectActiveDay);
  const [bound, setBound] = useState(() => ({
    turnId: selectActiveTurnId(useConnectionStore.getState()),
    day: selectActiveDay(useConnectionStore.getState()),
  }));
  useEffect(() => {
    if (bound.turnId === null && liveTurnId !== null) {
      setBound({ turnId: liveTurnId, day: liveDay });
    }
  }, [bound.turnId, liveTurnId, liveDay]);

  const turnMoved = bound.turnId !== null && liveTurnId !== bound.turnId;
  const selectedJobId = useRuntimeUi((s) => s.selectedJobId);
  const selectJob = useRuntimeUi((s) => s.selectJob);

  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listReclaimed, setListReclaimed] = useState(false);
  const hadJobs = useRef(false);
  const reclaimed = turnMoved || listReclaimed;

  const switchToLiveTurn = () => {
    if (liveTurnId === null) return;
    hadJobs.current = false;
    setListReclaimed(false);
    setListError(null);
    setJobs(null);
    selectJob(null);
    setBound({ turnId: liveTurnId, day: liveDay });
  };

  // Clear the cross-jump selection when this binding unmounts — a stale job
  // id must not leak into the next turn's view.
  useEffect(() => () => selectJob(null), [selectJob]);

  useEffect(() => {
    if (bound.turnId === null || reclaimed) return;
    const turnId = bound.turnId;
    let stopped = false;
    let timer: number | null = null;
    const tick = async (): Promise<void> => {
      try {
        const list = await runtimeClients(epoch).jobs.list(requestIdForTurn(turnId));
        if (stopped) return;
        setListError(null);
        setJobs(list.jobs);
        if (list.jobs.length > 0) {
          hadJobs.current = true;
        } else if (hadJobs.current) {
          // The list went from jobs to none: the turn was reclaimed.
          setListReclaimed(true);
          return;
        }
        timer = window.setTimeout(() => void tick(), listIntervalMs);
      } catch (error) {
        if (stopped) return;
        setListError(errorMessage(error));
        timer = window.setTimeout(() => void tick(), listIntervalMs);
      }
    };
    void tick();
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [epoch, bound.turnId, reclaimed, listIntervalMs]);

  if (bound.turnId === null) {
    return (
      <EmptyState
        icon={<ListTodo size={26} />}
        title={t("runtime.activeTurn")}
        description={t("runtime.jobsBelongTurnStartedThemNoneRunning")}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-[12px] text-fg-faint">
        {t("runtime.jobsOf")}<span className="font-medium text-fg-muted" title={bound.turnId}>
          {shortTurnId(bound.turnId)}
        </span>
        <CopyButton text={() => bound.turnId ?? ""} label={t("runtime.copyTurnId")} />
      </div>
      {reclaimed && (
        <ReclaimedNotice
          epoch={epoch}
          turnId={bound.turnId}
          day={bound.day}
          onSwitchActiveTurn={
            liveTurnId !== null && liveTurnId !== bound.turnId
              ? switchToLiveTurn
              : undefined
          }
        />
      )}
      {listError !== null && !reclaimed && (
        <ReadError message={listError} />
      )}
      {jobs === null && !reclaimed ? (
        <LoadingRow text={t("runtime.readJobs")} />
      ) : jobs !== null && jobs.length === 0 && !reclaimed ? (
        <div className="rounded-lg border border-line bg-bg-elev px-4 py-3 text-[12px] text-fg-faint">
          {t("runtime.noJobs")}</div>
      ) : (
        jobs !== null && (
          <div className="space-y-1.5">
            {jobs.map((job) => (
              <JobRow
                key={job.job_id}
                job={job}
                selected={job.job_id === selectedJobId}
                inert={reclaimed}
                onSelect={() => selectJob(job.job_id)}
              />
            ))}
          </div>
        )
      )}
      {selectedJobId !== null && (
        <JobDetailView
          key={`${epoch}:${selectedJobId}`}
          epoch={epoch}
          turnId={bound.turnId}
          day={bound.day}
          jobId={selectedJobId}
          reclaimed={reclaimed}
          outputIntervalMs={outputIntervalMs}
        />
      )}
    </div>
  );
}

function JobRow({
  job,
  selected,
  inert,
  onSelect,
}: {
  job: JobSummary;
  selected: boolean;
  /** Reclaimed view: rows stay readable, only the actions freeze. */
  inert: boolean;
  onSelect: () => void;
}): ReactElement {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${
        selected
          ? "border-accent/50 bg-accent-soft"
          : "border-line bg-bg-elev hover:border-line-strong hover:bg-hover"
      }`}
    >
      <Badge tone={JOB_STATE_TONES[job.state] ?? "gray"}>{tStatus(job.state)}</Badge>
      <span className="shrink-0 text-[12px] text-fg-faint">{job.kind}</span>
      <span className="min-w-0 flex-1 truncate text-[13px]">
        {job.summary !== "" ? job.summary : job.job_id}
      </span>
      {job.pending_inputs.length > 0 && (
        <Badge tone="yellow">{t("runtime.pendingRequest")}</Badge>
      )}
      {!inert && <span className="sr-only">{t("runtime.select")}</span>}
    </button>
  );
}

/** The frozen banner of a reclaimed turn: artifacts and process stay. */
function ReclaimedNotice({
  epoch,
  turnId,
  day,
  onSwitchActiveTurn,
}: {
  epoch: number;
  turnId: string;
  day: string | null;
  onSwitchActiveTurn?: () => void;
}): ReactElement {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-bg-sunken px-3 py-2 text-[12px] text-fg-muted">
      <span className="min-w-0 flex-1">
        {t("runtime.finishedJobs")}</span>
      {onSwitchActiveTurn !== undefined && (
        <Button variant="primary" size="xs" onClick={onSwitchActiveTurn}>
          {t("runtime.switchActiveTurnJobs")}
        </Button>
      )}
      <Button
        variant="outline"
        size="xs"
        onClick={() => openTurnProcess(epoch, turnId, day)}
      >
        {t("runtime.turnProcess")}</Button>
    </div>
  );
}

function JobDetailView({
  epoch,
  turnId,
  day,
  jobId,
  reclaimed,
  outputIntervalMs,
}: {
  epoch: number;
  turnId: string;
  day: string | null;
  jobId: string;
  reclaimed: boolean;
  outputIntervalMs: number;
}): ReactElement {
  const { t } = useI18n();
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [output, setOutput] = useState<JobOutputState>({
    ...INITIAL_JOB_OUTPUT,
  });
  const [stopping, setStopping] = useState(false);
  const [nonce, setNonce] = useState(0);
  const readerRef = useRef<JobOutputReader | null>(null);
  if (readerRef.current === null) {
    const clients = runtimeClients(epoch);
    readerRef.current = new JobOutputReader(
      (continuation) =>
        clients.jobs.output(
          requestIdForTurn(turnId),
          jobId,
          continuation !== undefined ? { continuation } : {},
        ),
      setOutput,
    );
  }

  useEffect(() => {
    if (reclaimed) return; // frozen: keep the last read, stop reading
    const reader = readerRef.current;
    if (reader === null) return;
    const clients = runtimeClients(epoch);
    let stopped = false;
    let timer: number | null = null;
    const tick = async (): Promise<void> => {
      try {
        const current = await clients.jobs.get(requestIdForTurn(turnId), jobId);
        if (stopped) return;
        setDetail(current);
        setReadError(null);
        const outcome = await reader.poll(isTerminalJobState(current.state));
        if (stopped) return;
        if (outcome !== "stalled" && !reader.snapshot.exhausted) {
          timer = window.setTimeout(() => void tick(), outputIntervalMs);
        }
      } catch {
        // reader.poll stores its own bounded error before rethrowing; the
        // detail read has no fallback — either way one row reports it.
        if (!stopped) {
          setReadError(reader.snapshot.error ?? t("runtime.jobReadFailed"));
        }
      }
    };
    void tick();
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [epoch, turnId, jobId, reclaimed, nonce, outputIntervalMs]);

  const stopJob = async (): Promise<void> => {
    setStopping(true);
    try {
      // The POST answers with the formal snapshot — that is the new state.
      const updated = await runtimeClients(epoch).jobs.stop(requestIdForTurn(turnId), jobId);
      setDetail(updated);
    } catch (error) {
      useAppStore
        .getState()
        .pushToast("error", message("runtime.jobStopFailed", { detail: errorMessage(error) }));
    } finally {
      setStopping(false);
    }
  };

  const terminal = detail !== null && isTerminalJobState(detail.state);
  return (
    <div className="space-y-3 rounded-lg border border-line bg-bg-elev px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {detail !== null && (
          <Badge tone={JOB_STATE_TONES[detail.state] ?? "gray"}>
            {tStatus(detail.state)}
          </Badge>
        )}
        <span className="text-[12px] text-fg-faint" title={jobId}>
          {shortId(jobId)}
        </span>
        <CopyButton text={() => jobId} label={t("runtime.copyJob")} />
        <span className="flex-1" />
        {!reclaimed && detail !== null && !terminal && (
          <Button
            variant="danger"
            size="xs"
            loading={stopping}
            onClick={() => void stopJob()}
          >
            <CircleStop size={12} />
            {t("runtime.stopJob")}</Button>
        )}
      </div>
      {detail === null && readError === null && (
        <LoadingRow text={t("runtime.readJob")} />
      )}
      {readError !== null && (
        <ReadError message={readError} onRetry={() => setNonce((n) => n + 1)} />
      )}
      {detail !== null && (
        <JobDetailBody
          epoch={epoch}
          turnId={turnId}
          day={day}
          detail={detail}
        />
      )}
      <JobOutputView epoch={epoch} turnId={turnId} day={day} output={output} />
    </div>
  );
}

function JobDetailBody({
  epoch,
  turnId,
  day,
  detail,
}: {
  epoch: number;
  turnId: string;
  day: string | null;
  detail: JobDetail;
}): ReactElement {
  useI18n();
  return (
    <div className="space-y-2 text-[12px]">
      {detail.summary !== "" && (
        <div className="text-fg-muted">{detail.summary}</div>
      )}
      {detail.reason !== "" && (
        <div className="text-warning">{detail.reason}</div>
      )}
      {detail.pending_inputs.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-warning">
          <span className="min-w-0 flex-1">
            {t("runtime.answerInChat")}</span>
          <Button
            variant="outline"
            size="xs"
            onClick={() => useAppStore.getState().setActiveTab("chat")}
          >
            {t("runtime.openConversation")}</Button>
        </div>
      )}
      {detail.result_refs.length > 0 && (
        <div className="space-y-1">
          <div className="text-fg-faint">{t("runtime.artifacts")}</div>
          {detail.result_refs.map((link) => (
            <button
              key={link}
              type="button"
              onClick={() =>
                void openReference(epoch, link, {
                  turnId,
                  day: day ?? undefined,
                })
              }
              className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-accent hover:bg-hover"
            >
              <ExternalLink size={11} className="shrink-0" />
              <span className="min-w-0 truncate">{link}</span>
            </button>
          ))}
        </div>
      )}
      {detail.details !== null && detail.details !== undefined && (
        <Collapsible title={t("common.details")}>
          <JsonTree value={detail.details} defaultExpanded={false} />
        </Collapsible>
      )}
    </div>
  );
}

/** One job's captured output, per channel — plus the read position facts. */
function JobOutputView({
  epoch,
  turnId,
  day,
  output,
}: {
  epoch: number;
  turnId: string;
  day: string | null;
  output: JobOutputState;
}): ReactElement {
  useI18n();
  const channels = channelTexts(output.items);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[12px] text-fg-faint">
        {t("runtime.output")}{output.reading && (
          <span className="text-fg-faint">{t("runtime.reading")}</span>
        )}
      </div>
      {channels.length === 0 && !output.reading && (
        <div className="text-[12px] text-fg-faint">
          {output.exhausted
            ? t("runtime.jobNoOutput")
            : t("runtime.jobNoOutputYet")}
        </div>
      )}
      {channels.map(([channel, text]) => (
        <div key={channel} className="overflow-hidden rounded-lg border border-line">
          <div className="border-b border-line bg-bg-sunken px-2.5 py-1 text-[11px] font-medium text-fg-faint">
            {channel}
          </div>
          <pre className="max-h-72 overflow-auto bg-code-bg px-3 py-2 text-[12px] leading-5 whitespace-pre-wrap break-words">
            {text}
          </pre>
        </div>
      ))}
      {output.truncated && !output.stalled && (
        <div className="text-[11px] text-fg-faint">
          {t("runtime.moreOutput")}</div>
      )}
      {output.stalled && (
        <div className="space-y-1.5 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-warning">
          <p>
            {t("runtime.outputLimit")}</p>
          <LocatorLinks
            epoch={epoch}
            turnId={turnId}
            day={day}
            locators={output.locators}
          />
        </div>
      )}
    </div>
  );
}

/** A locator carries a link when it points at a real artifact. */
function locatorLink(value: ResourceLocator | JsonValue): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const link = (value as { ref?: unknown }).ref;
  return typeof link === "string" && link !== "" ? link : null;
}

function LocatorLinks({
  epoch,
  turnId,
  day,
  locators,
}: {
  epoch: number;
  turnId: string;
  day: string | null;
  locators: (ResourceLocator | JsonValue)[];
}): ReactElement {
  return (
    <div className="space-y-1">
      {locators.map((locator, index) => {
        const link = locatorLink(locator);
        if (link === null) {
          return <JsonTree key={index} value={locator} defaultExpanded={false} />;
        }
        return (
          <button
            key={link}
            type="button"
            onClick={() =>
              void openReference(epoch, link, {
                turnId,
                day: day ?? undefined,
              })
            }
            className="flex w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-accent hover:bg-hover"
          >
            <ExternalLink size={11} className="shrink-0" />
            <span className="min-w-0 truncate">{link}</span>
          </button>
        );
      })}
    </div>
  );
}
