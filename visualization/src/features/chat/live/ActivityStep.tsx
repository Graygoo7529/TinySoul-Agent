import { t, useI18n, resolveText, effectiveLocale, type UiText } from "../../../i18n";
/**
 * One semantic activity step — shared renderer behind the live status stack
 * in the chat view and the activity timeline in the trace view.
 *
 * Every kind renders its structured semantics instead of a bare text line:
 * reasoning and Phase1 intent expand inline; domain selections and mounted
 * skills render as separate chip rows, and action calls come as paired
 * entries — the plan entry shows the Phase2 call headline, the result
 * entry leads with the Phase3 outcome headline.
 */

import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Circle,
  CircleDashed,
  CircleStop,
  Loader2,
  XCircle,
} from "lucide-react";
import { motion } from "motion/react";
import type { ActivityStep as ActivityStepType } from "../presentation";
import { EASE_CALM } from "../../../utils/motion";
import { Markdown } from "../../../components/markdown/Markdown";
import { activityColors, activityIcons } from "../../../components/trace/activityMeta";
import { DomainChip, LinkChip } from "../../../components/trace/chips";
import { useTruncated } from "../../../hooks/useTruncated";
import { useHoldChatFollow } from "../useConversationScroll";
import { actionResultSummary, actionTarget, asObject } from "../../trace/model/facts";

export function ActivityStep({
  item,
  rail = false,
  glimpse,
  animate = false,
  onToggleGlimpse,
  glimpseExpanded = false,
}: {
  item: ActivityStepType;
  /** Render a colored timeline dot instead of the kind icon. */
  rail?: boolean;
  /** Inline action detail rendered below the body (live activity bar only). */
  glimpse?: ReactNode;
  /** Live status only: tween in-place status icon flips so the trail never hard-cuts. */
  animate?: boolean;
  /** When set, the row body becomes a toggle button for the glimpse. */
  onToggleGlimpse?: () => void;
  /** Drives the chevron direction for onToggleGlimpse rows. */
  glimpseExpanded?: boolean;
}) {
  const { t } = useI18n();
  const kind = item.content.type;
  const Icon = activityIcons[kind] ?? Circle;
  const color = activityColors[kind] ?? "text-fg-faint";

  const body = <StepBody item={item} />;

  return (
    <div className="flex min-w-0 items-start gap-2">
      {rail ? (
        <Icon size={12} className={`mt-[2px] shrink-0 ${color}`} />
      ) : item.content.type === "action_plan" ? (
        <ActionStepStatusIcon status={item.content.glimpse.executionState} animate={animate} />
      ) : animate ? (
        <motion.span
          key={kind}
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.2, ease: EASE_CALM }}
          className={`mt-[3px] inline-flex shrink-0 ${color}`}
        >
          <Icon size={12} />
        </motion.span>
      ) : (
        <Icon size={12} className={`mt-[3px] shrink-0 ${color}`} />
      )}
      {onToggleGlimpse ? (
        <div className="min-w-0 flex-1">
          <button
            onClick={onToggleGlimpse}
            title={glimpseExpanded ? t("chat.hideResult") : t("chat.showResult")}
            className="block w-full rounded-md text-left transition-colors hover:bg-hover"
          >
            {body}
          </button>
          {glimpse}
        </div>
      ) : (
        <div className="min-w-0 flex-1">
          {body}
          {glimpse}
        </div>
      )}
      {onToggleGlimpse && (
        <ChevronRight
          size={11}
          className={`mt-[3px] shrink-0 text-fg-faint transition-transform ${
            glimpseExpanded ? "rotate-90" : ""
          }`}
        />
      )}
    </div>
  );
}

/* ------------------------------ per kind ----------------------------- */

function StepBody({ item }: { item: ActivityStepType }) {
  useI18n();
  const content = item.content;
  switch (content.type) {
    case "thinking":
      return <ActivityText text={content.text} textClassName="thinking-md" />;
    case "domain_select":
      return <DomainSelectBody {...content} />;
    case "skill_mount":
      return <ResourceBody label={t("chat.taskGuidance")} refs={content.refs} />;
    case "background":
      return <ResourceBody label={content.operation === "load" ? t("chat.loaded") : t("chat.evicted")} refs={content.refs} />;
    case "control_failure":
      return <div className="text-[12px] text-warning"><span className="font-mono">{resolveText(content.operation, effectiveLocale())}</span>: {resolveText(content.feedback, effectiveLocale())}</div>;
    case "action_plan":
      return <ActionPlanBody actionId={content.glimpse.actionId} domain={content.glimpse.domain}
        target={actionTarget(asObject(content.glimpse.params))} params={asObject(content.glimpse.params)} />;
    case "action_result":
      return (
        <ActionResultBody
          actionId={content.glimpse.actionId}
          status={content.glimpse.result?.status}
          preview={content.glimpse.result?.preview ?? actionResultSummary(asObject(content.glimpse.payload))}
        />
      );
    case "provider_retry":
      return <ProviderRetryBody provider={content.provider} attempt={content.attempt} />;
    case "milestone":
      return <MilestoneBody text={content.text} removed={content.removed} />;
    case "todo":
      return <TodoBody text={content.text} status={content.status} />;
    default:
      return null;
  }
}

function ActivityText({ text, prefix, textClassName = "text-fg-muted" }: {
  text: string;
  prefix?: ReactNode;
  textClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const holdFollow = useHoldChatFollow();
  const { ref, truncated } = useTruncated<HTMLSpanElement>(text);
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  const preview = lines[0] ?? text;
  const hasMore = lines.length > 1 || truncated || open;

  return (
    <div>
      <button
        aria-expanded={hasMore ? open : undefined}
        disabled={!hasMore}
        onClick={() => { holdFollow(); setOpen(!open); }}
        className="flex w-full items-baseline gap-2 text-left disabled:cursor-default"
      >
        {prefix}
        <span ref={ref} className={`min-w-0 flex-1 truncate text-[12px] ${textClassName}`}>{preview}</span>
        {hasMore && (
          <ChevronRight
            size={11}
            className={`shrink-0 self-center text-fg-faint transition-transform ${open ? "rotate-90" : ""}`}
          />
        )}
      </button>
      {open && hasMore && (
        <div className="mt-1 rounded-lg bg-accent-soft/50 px-2.5 py-2">
          <Markdown className="thinking-md">{text}</Markdown>
        </div>
      )}
    </div>
  );
}

function DomainSelectBody({ domains, state }: { domains: string[]; state: "requested" | "accepted" | "rejected" }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-[12px] text-fg-muted">{state === "accepted" ? t("chat.selectedDomains") : state === "requested" ? t("chat.proposedDomains") : t("chat.domainsNotSelected")}</span>
      <span className="inline-flex shrink-0 items-center gap-1">
        {domains.map((d) => (
          <DomainChip key={d} domain={d} />
        ))}
      </span>
    </div>
  );
}

function ResourceBody({ label, refs }: { label: string; refs: string[] }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
    <span className="text-[12px] text-fg-muted">{label}</span>
    {refs.map((ref) => <LinkChip key={ref} resourceRef={ref} />)}
  </div>;
}

function ActionPlanBody({ actionId, domain, target, params }: { actionId: string; domain: string; target: string | null; params: Record<string, unknown> | null }) {
  const shortName = actionId.includes(".") ? actionId.split(".").slice(1).join(".") : actionId;
  const detail = actionPlanDetail(actionId, params);
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="truncate text-[12px] font-medium text-fg">{shortName}</span>
      <span className="shrink-0 font-mono text-[11px] text-fg-faint">{domain}</span>
      {target && <span className="min-w-0 truncate text-[11px] text-fg-muted" title={target}>{target}</span>}
      {detail && <span className="shrink-0 text-[11px] text-fg-faint">{detail}</span>}
    </div>
  );
}

function actionPlanDetail(actionId: string, params: Record<string, unknown> | null): string | null {
  if (!params) return null;
  if (actionId === "workspace.edit" && Array.isArray(params.edits)) return t("chat.editCount", { count: params.edits.length });
  if (actionId === "memory.memorize" && Array.isArray(params.operations)) return t("chat.operationCount", { count: params.operations.length });
  if (actionId.endsWith(".search") && typeof params.limit === "number") return t("chat.limitCount", { count: params.limit });
  if (typeof params.page_size === "number") return t("chat.pageSize", { count: params.page_size });
  return null;
}

function ActionResultBody({
  actionId,
  status,
  preview,
}: {
  actionId: string;
  status?: string;
  preview?: UiText;
}) {
  const failed = status === "failure" || status === "timeout" || status === "cancelled";
  const shortName = actionId.includes(".") ? actionId.split(".").slice(1).join(".") : actionId;
  const StatusIcon =
    status === "success"
      ? Check
      : status === "failure"
        ? XCircle
        : status === "timeout"
          ? AlertTriangle
          : status === "cancelled"
            ? CircleStop
            : status === "not_executed"
              ? CircleDashed
              : Circle;

  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <StatusIcon
        size={11.5}
        strokeWidth={1.8}
        className={`mt-[2px] shrink-0 ${
          status === "success"
            ? "text-success"
            : failed
              ? "text-danger"
              : "text-fg-faint"
        }`}
      />
      <span
        className={`truncate text-[12px] ${failed ? "text-danger" : "text-fg-muted"}`}
        title={preview === undefined ? undefined : resolveText(preview, effectiveLocale())}
      >
        {preview === undefined ? shortName : resolveText(preview, effectiveLocale())}
      </span>
      {preview && <span className="shrink-0 font-mono text-[11px] text-fg-faint">{shortName}</span>}
    </div>
  );
}

function ProviderRetryBody({ provider, attempt }: { provider: string; attempt: number }) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="truncate text-[12px] text-warning">{t("chat.retry")}{attempt}</span>
      <span className="truncate font-mono text-[11px] text-fg-faint">{provider}</span>
    </div>
  );
}

function MilestoneBody({ text, removed }: { text: string; removed: boolean }) {
  const { t } = useI18n();
  return <ActivityText text={text} textClassName="text-fg" prefix={
    <span className="shrink-0 text-[11px] font-semibold text-fg-muted">{removed ? t("chat.removedMilestone") : t("chat.milestone")}</span>
  } />;
}

function TodoBody({ text, status }: { text: string; status: Extract<ActivityStepType["content"], { type: "todo" }>["status"] }) {
  const { t } = useI18n();
  const label = { pending: t("chat.todoSet"), in_progress: t("chat.todoUpdated"), done: t("chat.todoCompleted"), cancelled: t("chat.todoCancelled"), removed: t("chat.todoRemoved") }[status];
  const state = { pending: t("chat.pending"), in_progress: t("chat.todoProgress"), done: t("chat.done"), cancelled: t("chat.cancelled"), removed: t("chat.removed") }[status];
  return <ActivityText text={text}
    textClassName={status === "done" || status === "cancelled" ? "line-through text-fg-faint" : "text-fg-muted"}
    prefix={
    <span title={state} className={`shrink-0 text-[11px] font-semibold ${status === "done" ? "text-success" : "text-fg-muted"}`}>{label}</span>
  } />;
}

/* ------------- status visuals for action plan entries ---------------- */

export function ActionStepStatusIcon({
  status,
  animate = false,
}: {
  status?: string;
  animate?: boolean;
}) {
  const config = actionStepStatusConfig(status);
  const badge =
    status === "succeeded" ? (
      <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-success/12 text-success dark:bg-success/16">
        <Check size={9.5} strokeWidth={2.3} />
      </span>
    ) : (
      <config.Icon
        size={12}
        strokeWidth={1.8}
        className={config.spin ? "animate-spin-slow" : ""}
      />
    );
  if (animate) {
    return (
      <motion.span
        key={status ?? "none"}
        initial={{ opacity: 0, scale: 0.6 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.2, ease: EASE_CALM }}
        className={`mt-[2.5px] inline-flex shrink-0 ${config.color}`}
      >
        {badge}
      </motion.span>
    );
  }
  return (
    <span className={`mt-[2.5px] inline-flex shrink-0 ${config.color}`}>
      {badge}
    </span>
  );
}

function actionStepStatusConfig(status?: string) {
  switch (status) {
    case "planned":
      return { Icon: CircleDashed, color: "text-fg-faint", spin: false };
    case "running":
      return { Icon: Loader2, color: "text-accent", spin: true };
    case "executed":
      return { Icon: Check, color: "text-fg-faint", spin: false };
    case "succeeded":
      return { Icon: Check, color: "text-success", spin: false };
    case "failed":
      return { Icon: XCircle, color: "text-danger", spin: false };
    case "timeout":
      return { Icon: AlertTriangle, color: "text-danger", spin: false };
    case "stopped":
    case "cancelled":
    case "not_executed":
      return { Icon: CircleStop, color: "text-fg-faint", spin: false };
    default:
      return { Icon: Circle, color: "text-fg-faint", spin: false };
  }
}
