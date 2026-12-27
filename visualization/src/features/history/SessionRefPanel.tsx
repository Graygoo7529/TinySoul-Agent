import { t, useI18n, tStatus, type MessageId } from "../../i18n";
/**
 * One Session inspect page (plan §7, API-08 `/v2/session/inspect`): the
 * detail pushed for a topic, an interpretation edge, a turn or a single fact
 * ref. Owner content renders by kind — interpretation cards (thread/note
 * nodes and relation edges) stay visually distinct from immutable facts;
 * evidence refs, relations and navigation hints drill further into their own
 * pages. The scope query re-requests the same page with `query`, which only
 * locates within the scope — it never widens it.
 */

import {
  coverageDescription,
  sourceDocumentStartLine,
} from "./disclosure";
import { useMemo, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ChevronRight,
  X,
} from "lucide-react";

import type {
  DisclosurePage,
  InteractionAttachmentStatus,
  JsonObject,
  JsonValue,
  ResourceLocator,
} from "../../api/v2/types";
import { nextContinuation } from "../../api/v2/pagination";
import { Badge } from "../../components/ui/Badge";
import type { MarkdownOrigin } from "../../components/markdown/codeBlockRegistry";
import { Markdown } from "../../components/markdown/Markdown";
import { Button } from "../../components/ui/Button";
import { Collapsible } from "../../components/ui/Collapsible";
import { JsonTree } from "../../components/ui/JsonTree";
import { InteractionAttachmentGallery } from "../chat/trail/AttachmentGallery";
import { splitFragment } from "../resources/reference";
import { openReference } from "../resources/router";
import {
  isSearchRecollection,
  NumberedDisclosureText,
  RecollectionView,
  SearchRecollectionView,
} from "../trace/views/resultSearchInspect";
import {
  openHistoryConversation,
  pushSessionRef,
} from "./entries";
import {
  displaySessionRef,
  isAnnotationRef,
  parseAnnotation,
  parseDisclosureItems,
  sessionTurnId,
  type AnnotationEdgeView,
  type AnnotationView,
} from "./disclosure";
import { HintRow, historyClients, SequenceStatus } from "./panelShared";
import { usePagedSequence } from "./usePagedSequence";

export function SessionRefPanel({
  epoch,
  day,
  targetRef,
  initialQuery = null,
}: {
  epoch: number;
  day: string;
  targetRef: string;
  initialQuery?: string | null;
}) {
  useI18n();
  const [query, setQuery] = useState<string | null>(initialQuery);
  const [draft, setDraft] = useState("");
  const seq = usePagedSequence<JsonValue, DisclosurePage>(
    (token, signal) =>
      historyClients(epoch).session.inspect(
        {
          day,
          ref: targetRef,
          query: query ?? undefined,
          continuation: token ?? undefined,
        },
        { signal },
      ),
    (page) => nextContinuation(page),
    [day, targetRef, query],
  );
  const parsed = useMemo(() => parseDisclosureItems(seq.items), [seq.items]);
  const coveredSources = useMemo(() => new Set(parsed.sources), [parsed.sources]);
  const coveredChildRefs = useMemo(
    () => new Set(parsed.children.map((child) => child.ref)),
    [parsed.children],
  );
  const { primaryContent, adjacentEdges } = useMemo(() => {
    const primary: JsonObject[] = [];
    const edges: AnnotationEdgeView[] = [];
    for (const item of parsed.content) {
      const annotation = parseAnnotation(item);
      // DisclosurePage.render stamps `self.ref` onto `related` slices, so an
      // incident edge on a node page arrives with `ref === targetRef`. Treat
      // every edge on a non-edge page — or any edge touching `targetRef` — as
      // an adjacent relation row rather than a primary interpretation card.
      if (
        annotation !== null &&
        annotation.family === "edge" &&
        (!targetRef.startsWith("session:edge/") ||
          annotation.ref !== targetRef ||
          annotation.source === targetRef ||
          annotation.target === targetRef)
      ) {
        edges.push(annotation);
      } else {
        primary.push(item);
      }
    }
    return { primaryContent: primary, adjacentEdges: edges };
  }, [parsed.content, targetRef]);
  const turnId = sessionTurnId(targetRef);

  const exhausted =
    !seq.loading && seq.next === null && seq.error === null;
  const nothing =
    exhausted &&
    primaryContent.length === 0 &&
    adjacentEdges.length === 0 &&
    parsed.children.length === 0 &&
    parsed.relations.length === 0 &&
    parsed.sources.length === 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        {turnId !== null && (
          <Button
            variant="outline"
            size="xs"
            onClick={() => openHistoryConversation(epoch, turnId, day)}
          >
            <BookOpen size={12} />
            {t("history.openConversation")}</Button>
        )}
        <form
          className="flex min-w-0 flex-1 items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const value = draft.trim();
            if (value.length > 0) setQuery(value);
          }}
        >
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("history.locateScope")}
            className="h-7 min-w-0 flex-1 rounded-lg border border-line bg-bg-elev px-2.5 text-[12px] outline-none focus-ring focus:border-accent"
          />
        </form>
      </div>
      {query !== null && (
        <div className="flex items-center gap-1.5">
          <Badge tone="blue">{t("history.locateLabel")}{query}</Badge>
          <button
            type="button"
            onClick={() => setQuery(null)}
            className="inline-flex items-center gap-0.5 text-[11px] text-fg-faint hover:text-fg"
          >
            <X size={10} />
            {t("history.clear")}
          </button>
        </div>
      )}

      {primaryContent.map((item, index) => (
        <ContentCard
          key={contentKey(item, index)}
          epoch={epoch}
          day={day}
          item={item}
          coveredSources={coveredSources}
          coveredChildRefs={coveredChildRefs}
        />
      ))}

      {(adjacentEdges.length > 0 || parsed.relations.length > 0) && (
        <PanelSection title={t("history.relations")}>
          {adjacentEdges.map((edge, index) => (
            <AdjacentEdgeRow
              key={`${edge.ref}:${edge.source}:${edge.relation}:${edge.target}:${index}`}
              epoch={epoch}
              day={day}
              targetRef={targetRef}
              edge={edge}
            />
          ))}
          {parsed.relations.map((relation, index) => (
            <RelationRow
              key={`${relation.source}-${relation.relation}-${relation.target}-${index}`}
              epoch={epoch}
              day={day}
              relation={relation}
            />
          ))}
        </PanelSection>
      )}

      {parsed.children.length > 0 && (
        <PanelSection title={query !== null ? t("settings.overview.locate") : t("trace.content")}>
          {parsed.children.map((child) => (
            <HintRow
              key={child.ref}
              epoch={epoch}
              day={day}
              child={child}
              onOpenTurn={(id) => openHistoryConversation(epoch, id, day)}
            />
          ))}
        </PanelSection>
      )}

      {parsed.sources.length > 0 && (
        <PanelSection title={t("history.evidence")}>
          <div className="flex flex-wrap gap-1.5">
            {parsed.sources.map((ref) => (
              <RefChip key={ref} epoch={epoch} day={day} ref_={ref} />
            ))}
          </div>
        </PanelSection>
      )}

      {nothing && (
        <div className="px-1 py-2 text-[12px] text-fg-faint">
          {query !== null
            ? t("history.noLocateMatch")
            : t("history.noReferenceRecords")}
        </div>
      )}
      <SequenceStatus seq={seq} empty={null} />
    </div>
  );
}

function contentKey(item: JsonObject, index: number): string {
  return typeof item.ref === "string" ? `${item.ref}:${index}` : `content-${index}`;
}

function PanelSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
        {title}
      </div>
      {children}
    </div>
  );
}

/** A compact ref chip; opens the ref's own inspect page. */
function RefChip({
  epoch,
  day,
  ref_,
}: {
  epoch: number;
  day: string;
  ref_: string;
}) {
  return (
    <button
      type="button"
      title={ref_}
      onClick={() => pushSessionRef(epoch, day, ref_)}
      className="inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-bg-elev px-2 py-0.5 font-mono text-[11px] text-fg-muted transition-colors hover:border-line-strong hover:text-fg"
    >
      <span className="truncate">{displaySessionRef(ref_, day)}</span>
      <ChevronRight size={10} className="shrink-0 text-fg-faint" />
    </button>
  );
}

// ---------------------------------------------------------------------------
// Content cards
// ---------------------------------------------------------------------------

function ContentCard({
  epoch,
  day,
  item,
  coveredSources,
  coveredChildRefs,
}: {
  epoch: number;
  day: string;
  item: JsonObject;
  coveredSources: ReadonlySet<string>;
  coveredChildRefs: ReadonlySet<string>;
}): ReactElement {
  useI18n();
  const annotation = parseAnnotation(item);
  if (annotation !== null) {
    return (
      <AnnotationCard
        epoch={epoch}
        day={day}
        item={annotation}
        coveredSources={coveredSources}
        coveredChildRefs={coveredChildRefs}
      />
    );
  }
  if (item.source_state === "unavailable") {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-warning">
        <AlertTriangle size={12} className="shrink-0" />
        {typeof item.message === "string"
          ? item.message
          : t("history.sourceNoRecord")}
      </div>
    );
  }
  const itemOrigin: MarkdownOrigin = {
    ref: typeof item.ref === "string" && item.ref !== "" ? item.ref : undefined,
    day,
    turnId: extractActionTurnId(item) ?? undefined,
  };
  if (item.kind === "content_slice") {
    return (
      <DocumentDisclosureCard
        item={item}
        text={String(item.text ?? "")}
        origin={itemOrigin}
      />
    );
  }
  const isHistoricalAction =
    (item.kind === "interaction" && item.role === "agent.action") ||
    item.kind === "session_action";
  const actionResult =
    isHistoricalAction &&
    typeof item.result === "object" &&
    item.result !== null &&
    !Array.isArray(item.result)
      ? (item.result as JsonObject)
      : null;
  if (actionResult !== null) {
    const isSearchRec = isSearchRecollection(actionResult);
    const isInspectRec = actionResult.inspected === true;
    if (isSearchRec || isInspectRec) {
      return (
        <ActionRecollectionFactCard
          epoch={epoch}
          day={day}
          item={item}
          result={actionResult}
          mode={isSearchRec ? "search" : "inspect"}
        />
      );
    }
  }
  if (
    typeof item.narrative === "string" &&
    item.kind !== "session_turn" &&
    item.kind !== "session_input" &&
    item.kind !== "interaction"
  ) {
    const coverage = coverageDescription(item.coverage);
    return (
      <FactCard label={String(item.title ?? item.role ?? item.kind ?? "Content")}>
        <FactText text={item.narrative} origin={itemOrigin} />
        {coverage !== null && (
          <div className="mt-1.5 font-mono tabular-nums text-xs text-fg-muted">
            {coverage}
          </div>
        )}
        <Collapsible title={t("history.facts")} tone="sunken">
          <JsonTree value={item} defaultExpanded={false} />
        </Collapsible>
      </FactCard>
    );
  }
  switch (item.kind) {
    case "session_turn":
      return <TurnHeaderCard item={item} />;
    case "interaction":
      return <InteractionCard item={item} origin={itemOrigin} fallbackDay={day} />;
    case "session_input":
      return (
        <FactCard label={t("history.userInput")}>
          <FactText
            text={
              typeof item.narrative === "string"
                ? item.narrative
                : typeof item.text === "string"
                  ? item.text
                  : ""
            }
            origin={itemOrigin}
          />
          <SessionFactAttachments item={item} fallbackDay={day} />
        </FactCard>
      );
    case "session_output":
      return (
        <FactCard label={t("history.answer")}>
          <FactText
            text={
              typeof item.narrative === "string"
                ? item.narrative
                : typeof item.text === "string"
                  ? item.text
                  : ""
            }
            origin={itemOrigin}
          />
          <ReferenceList value={item.references} />
        </FactCard>
      );
    case "session_action":
      return <ActionFactCard item={item} />;
    case "session_working":
      return (
        <FactCard label={t("history.finalWorkingState")}>
          <JsonTree value={item.working ?? {}} defaultExpanded={false} />
        </FactCard>
      );
    case "resource":
      return <ResourceFactCard item={item} />;
    default: {
      if (typeof item.text === "string") {
        return (
          <DocumentDisclosureCard
            item={item}
            text={item.text}
            origin={itemOrigin}
          />
        );
      }
      return (
        <FactCard label={typeof item.kind === "string" ? item.kind : "detail"}>
          <JsonTree value={item} defaultExpanded={false} />
        </FactCard>
      );
    }
  }
}

/** Shared frame for disclosed pure documents and paged `content_slice` chunks. */
function DocumentDisclosureCard({
  item,
  text,
  origin,
}: {
  item: JsonObject;
  text: string;
  origin: MarkdownOrigin;
}): ReactElement {
  const itemRef =
    typeof item.ref === "string" && item.ref !== "" ? item.ref : null;
  const coverage = coverageDescription(item.coverage);
  const sourceStartLine = sourceDocumentStartLine(
    itemRef,
    item.coverage,
    typeof item.narrative === "string",
  );
  return (
    <div className="rounded-lg border border-line bg-bg-elev px-3 py-2.5">
      <div className="text-[12.5px] font-medium text-fg">
        {String(item.title ?? item.kind ?? "Content")}
      </div>
      {itemRef !== null && (
        <div className="mb-1.5 font-mono text-[11px] text-fg-faint">
          {itemRef}
        </div>
      )}
      {sourceStartLine !== null ? (
        <NumberedDisclosureText text={text} startLine={sourceStartLine} />
      ) : (
        <FactText text={text} origin={origin} />
      )}
      {coverage !== null && (
        <div className="mt-1.5 font-mono tabular-nums text-xs text-fg-muted">
          {coverage}
        </div>
      )}
    </div>
  );
}

/** The neutral fact card frame — the default for immutable Session facts. */
function FactCard({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-line bg-bg-elev px-3 py-2.5">
      <div className="mb-1 text-[10px] font-medium tracking-wide text-fg-faint uppercase">
        {label}
      </div>
      {children}
    </div>
  );
}

function FactText({
  text,
  origin,
}: {
  text: string;
  origin?: MarkdownOrigin;
}) {
  if (text === "") return null;
  return (
    <Markdown density="compact" origin={origin}>
      {text}
    </Markdown>
  );
}

function TurnHeaderCard({ item }: { item: JsonObject }) {
  useI18n();
  const failures = Array.isArray(item.failures) ? item.failures : [];
  return (
    <FactCard label={t("history.committedTurn")}>
      <div className="flex items-center gap-2 text-[12px]">
        <span className="text-fg-muted">
          {typeof item.day === "string" ? item.day : ""}
        </span>
        {typeof item.status === "string" && (
          <Badge tone={item.status === "answered" ? "green" : "gray"}>
            {tStatus(item.status)}
          </Badge>
        )}
      </div>
      {failures.map((failure, index) => (
        <div
          key={index}
          className="mt-1.5 flex items-start gap-1.5 text-[12px] text-warning"
        >
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0">
            {typeof (failure as JsonObject).message === "string"
              ? String((failure as JsonObject).message)
              : t("history.finishFailure")}
          </span>
        </div>
      ))}
    </FactCard>
  );
}

const INTERACTION_ROLE_MESSAGE: Record<string, MessageId> = {
  "user.input": "history.you",
  "user.append": "history.youAdded",
  "user.reply": "history.yourReply",
  "agent.question": "history.agentQuestion",
  "agent.reason": "history.agentReasoning",
  "agent.output": "history.agentAnswer",
};

function SessionFactAttachments({
  item,
  fallbackDay,
}: {
  item: JsonObject;
  fallbackDay: string;
}): ReactElement | null {
  const attachments = Array.isArray(item.attachments)
    ? item.attachments.filter((v): v is string => typeof v === "string")
    : undefined;
  const locators: ResourceLocator[] | undefined = Array.isArray(
    item.attachment_locators,
  )
    ? item.attachment_locators
        .filter(
          (v): v is JsonObject =>
            typeof v === "object" &&
            v !== null &&
            !Array.isArray(v) &&
            typeof (v as JsonObject).ref === "string",
        )
        .map((v) => ({
          ref: String(v.ref),
          ...(typeof v.day === "string" ? { day: v.day } : {}),
        }))
    : undefined;
  const rawStatus = item.attachment_status;
  const status: InteractionAttachmentStatus | undefined =
    rawStatus === "available" ||
    rawStatus === "expired" ||
    rawStatus === "unavailable"
      ? rawStatus
      : undefined;

  if (
    (!attachments || attachments.length === 0) &&
    (!locators || locators.length === 0)
  ) {
    return null;
  }

  return (
    <div className="mt-2">
      <InteractionAttachmentGallery
        attachments={attachments}
        locators={locators}
        status={status}
        fallbackDay={fallbackDay}
        align="left"
      />
    </div>
  );
}

function InteractionCard({
  item,
  origin,
  fallbackDay,
}: {
  item: JsonObject;
  origin?: MarkdownOrigin;
  fallbackDay: string;
}) {
  const { t } = useI18n();
  const role = typeof item.role === "string" ? item.role : "";
  const options = Array.isArray(item.options) ? item.options : [];
  const labelId = INTERACTION_ROLE_MESSAGE[role];
  return (
    <FactCard label={labelId !== undefined ? t(labelId) : role || t("history.interaction")}>
      <FactText
        text={
          typeof item.narrative === "string"
            ? item.narrative
            : typeof item.text === "string"
              ? item.text
              : ""
        }
        origin={origin}
      />
      <SessionFactAttachments item={item} fallbackDay={fallbackDay} />
      {typeof item.action === "string" && role === "agent.action" && (
        <div className="mt-0.5 text-[11px] text-fg-faint">
          {item.action}
          {typeof item.outcome === "string" && ` · ${item.outcome}`}
        </div>
      )}
      {options.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-[12px] text-fg-muted">
          {options.map((option, index) => {
            const label = (option as JsonObject).label;
            return (
              <li key={index} className="flex items-center gap-1.5">
                <span className="text-fg-faint">–</span>
                {typeof label === "string" ? label : "option"}
              </li>
            );
          })}
        </ul>
      )}
    </FactCard>
  );
}

const OUTCOME_TONE: Record<string, "green" | "red" | "gray"> = {
  success: "green",
  failed: "red",
  timeout: "red",
};

function extractActionTurnId(item: JsonObject): string | null {
  if (typeof item.turn_ref === "string" && item.turn_ref !== "") {
    const fromTurnRef = sessionTurnId(splitFragment(item.turn_ref).resource);
    if (fromTurnRef !== null) return fromTurnRef;
  }
  if (typeof item.ref === "string" && item.ref !== "") {
    return sessionTurnId(splitFragment(item.ref).resource);
  }
  return null;
}

function ActionRecollectionFactCard({
  epoch,
  day,
  item,
  result,
  mode,
}: {
  epoch: number;
  day: string;
  item: JsonObject;
  result: JsonObject;
  mode: "search" | "inspect";
}): ReactElement {
  useI18n();
  const outcome = typeof item.outcome === "string" ? item.outcome : "";
  const turnId = extractActionTurnId(item);
  const itemRef =
    typeof item.ref === "string" && item.ref !== "" ? item.ref : undefined;
  const inspectedTarget =
    mode === "inspect" && typeof result.ref === "string" ? result.ref : null;
  const originRef =
    inspectedTarget !== null &&
    /^(home|memory|workspace|workspace_archive):/.test(inspectedTarget)
      ? inspectedTarget
      : itemRef;
  const isPartialSlice =
    typeof item.coverage === "object" &&
    item.coverage !== null &&
    !Array.isArray(item.coverage) &&
    (item.coverage as JsonObject).complete === false;
  const sliceCoverage = isPartialSlice ? coverageDescription(item.coverage) : null;
  const handleOpenReference = (target: string) => {
    void openReference(epoch, target, {
      day,
      turnId: turnId ?? undefined,
      ref: originRef,
    });
  };

  return (
    <FactCard label={t("history.action")}>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="font-mono font-medium text-fg">
            {typeof item.action === "string" && item.action !== ""
              ? item.action
              : t("history.action")}
          </span>
          {outcome !== "" && (
            <Badge tone={OUTCOME_TONE[outcome] ?? "gray"}>
              {tStatus(outcome)}
            </Badge>
          )}
        </div>
        {mode === "search" ? (
          <SearchRecollectionView
            result={result}
            onOpenReference={handleOpenReference}
          />
        ) : (
          <RecollectionView
            result={result}
            onOpenReference={handleOpenReference}
          />
        )}
        {sliceCoverage !== null && (
          <div className="text-xs text-fg-muted">{sliceCoverage}</div>
        )}
        <Collapsible title={t("history.facts")} tone="sunken">
          <JsonTree value={item} defaultExpanded={false} />
        </Collapsible>
      </div>
    </FactCard>
  );
}

function ActionFactCard({ item }: { item: JsonObject }) {
  useI18n();
  const outcome = typeof item.outcome === "string" ? item.outcome : "";
  const failure =
    typeof item.failure === "object" && item.failure !== null
      ? (item.failure as JsonObject)
      : null;
  return (
    <FactCard label={t("history.action")}>
      <div className="flex items-center gap-2 text-[13px]">
        <span className="font-medium">
          {typeof item.action === "string" ? item.action : t("history.action")}
        </span>
        {outcome !== "" && (
          <Badge tone={OUTCOME_TONE[outcome] ?? "gray"}>{outcome}</Badge>
        )}
      </div>
      {failure !== null && (
        <div className="mt-1 text-[12px] text-danger">
          {typeof failure.reason === "string" ? failure.reason : t("common.failed")}
          {typeof failure.feedback === "string" && ` — ${failure.feedback}`}
        </div>
      )}
      {item.request !== undefined && (
        <div className="mt-2 space-y-1.5">
          <Collapsible title={t("history.request")} tone="sunken">
            <JsonTree value={item.request} defaultExpanded={false} />
          </Collapsible>
          {item.result !== undefined && (
            <Collapsible title={t("runtime.result")} tone="sunken">
              <JsonTree value={item.result} defaultExpanded={false} />
            </Collapsible>
          )}
        </div>
      )}
      <ReferenceList value={item.references} />
    </FactCard>
  );
}

function ResourceFactCard({ item }: { item: JsonObject }) {
  useI18n();
  return (
    <FactCard label={t("history.referencedResource")}>
      <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
        <code className="rounded bg-bg-sunken px-1.5 py-0.5 font-mono text-[11px] break-all">
          {typeof item.ref === "string" ? item.ref : t("history.unknownLink")}
        </code>
        {typeof item.source_day === "string" && (
          <Badge tone="gray">{t("common.day")}{item.source_day}</Badge>
        )}
      </div>
      {item.unresolved_origin === true && (
        <div className="mt-1 text-[11px] text-warning">
          {t("history.bindingUnknown")}</div>
      )}
    </FactCard>
  );
}

/** Raw reference link lists (answer/action references) — display-only chips. */
function ReferenceList({ value }: { value: unknown }) {
  if (!Array.isArray(value) || value.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {value.map((reference, index) =>
        typeof reference === "string" ? (
          <code
            key={index}
            className="rounded bg-bg-sunken px-1.5 py-0.5 font-mono text-[10px] break-all text-fg-faint"
          >
            {reference}
          </code>
        ) : null,
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Interpretations (annotations) — visually distinct from facts
// ---------------------------------------------------------------------------

function AnnotationCard({
  epoch,
  day,
  item,
  coveredSources,
  coveredChildRefs,
}: {
  epoch: number;
  day: string;
  item: AnnotationView;
  coveredSources: ReadonlySet<string>;
  coveredChildRefs: ReadonlySet<string>;
}) {
  const { t } = useI18n();
  const retracted = item.status === "retracted";
  const inlineSources = item.sourceRefs.filter((ref) => !coveredSources.has(ref));
  const inlineTurns =
    item.family === "node"
      ? item.turnRefs.filter((ref) => !coveredChildRefs.has(ref))
      : [];
  return (
    <div
      className={`rounded-lg border border-accent/30 border-l-2 border-l-accent bg-accent-soft/20 px-3 py-2.5 ${
        retracted ? "opacity-60" : ""
      }`}
    >
      {item.family === "node" ? (
        <>
          <div className="flex items-center gap-1.5">
            <Badge tone={item.kind === "thread" ? "accent" : "blue"}>
              {item.kind}
            </Badge>
            <span className="text-[10px] tracking-wide text-fg-faint uppercase">
              {t("history.interpretation")}</span>
            {retracted && <Badge tone="yellow">{t("history.retracted")}</Badge>}
          </div>
          <div
            className={`mt-1 text-[13px] font-medium break-words ${retracted ? "line-through" : ""}`}
          >
            {item.title}
          </div>
          {inlineTurns.length > 0 && (
            <div className="mt-2 space-y-1">
              <div className="text-[10px] font-medium tracking-wide text-fg-faint uppercase">
                {t("history.memberTurns")}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {inlineTurns.map((turnRef) => (
                  <RefChip key={turnRef} epoch={epoch} day={day} ref_={turnRef} />
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <Badge tone="purple">{item.relation}</Badge>
            <span className="text-[10px] tracking-wide text-fg-faint uppercase">
              {t("history.interpretation")}</span>
            {retracted && <Badge tone="yellow">{t("history.retracted")}</Badge>}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
            <EndpointChip epoch={epoch} day={day} ref_={item.source} />
            <ArrowRight size={11} className="shrink-0 text-fg-faint" />
            <EndpointChip epoch={epoch} day={day} ref_={item.target} />
          </div>
        </>
      )}
      {item.body !== "" && (
        <div className="mt-1.5 text-fg-muted">
          <Markdown density="compact">{item.body}</Markdown>
        </div>
      )}
      {inlineSources.length > 0 && (
        <div className="mt-2 space-y-1">
          <div className="text-[10px] font-medium tracking-wide text-fg-faint uppercase">
            {t("history.evidence")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {inlineSources.map((ref) => (
              <RefChip key={ref} epoch={epoch} day={day} ref_={ref} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Endpoint chip inside an edge card: full ref in the tooltip. */
function EndpointChip({
  epoch,
  day,
  ref_,
}: {
  epoch: number;
  day: string;
  ref_: string;
}) {
  return (
    <button
      type="button"
      title={ref_}
      onClick={() => pushSessionRef(epoch, day, ref_)}
      className={`inline-flex max-w-[45%] items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
        isAnnotationRef(ref_)
          ? "border-accent/40 text-accent hover:border-accent"
          : "border-line text-fg-muted hover:border-line-strong hover:text-fg"
      }`}
    >
      <span className="truncate">{displaySessionRef(ref_, day)}</span>
    </button>
  );
}

function AdjacentEdgeRow({
  epoch,
  day,
  targetRef,
  edge,
}: {
  epoch: number;
  day: string;
  targetRef: string;
  edge: AnnotationEdgeView;
}) {
  const { t } = useI18n();
  const retracted = edge.status === "retracted";
  const drillableEdge = edge.ref.startsWith("session:edge/") && edge.ref !== targetRef;
  return (
    <div
      className={`rounded-lg border border-line bg-bg-elev px-3 py-2 text-[12px] ${
        retracted ? "opacity-60" : ""
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <EndpointChip epoch={epoch} day={day} ref_={edge.source} />
        {drillableEdge ? (
          <button
            type="button"
            title={edge.ref}
            onClick={() => pushSessionRef(epoch, day, edge.ref)}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-hover"
          >
            <ArrowRight size={10} className="text-fg-faint" />
            <Badge tone="purple">{edge.relation}</Badge>
          </button>
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1 px-1 py-0.5">
            <ArrowRight size={10} className="text-fg-faint" />
            <Badge tone="purple">{edge.relation}</Badge>
          </span>
        )}
        <EndpointChip epoch={epoch} day={day} ref_={edge.target} />
        {retracted && <Badge tone="yellow">{t("history.retracted")}</Badge>}
        <Badge tone="accent" className="ml-auto">
          {t("history.interpretation")}
        </Badge>
      </div>
      {edge.body !== "" && (
        <div className="mt-1.5 text-fg-muted">
          <Markdown density="compact">{edge.body}</Markdown>
        </div>
      )}
      {edge.sourceRefs.length > 0 && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-medium tracking-wide text-fg-faint uppercase">
            {t("history.evidence")}
          </span>
          {edge.sourceRefs.map((ref) => (
            <RefChip key={ref} epoch={epoch} day={day} ref_={ref} />
          ))}
        </div>
      )}
    </div>
  );
}

function RelationRow({
  epoch,
  day,
  relation,
}: {
  epoch: number;
  day: string;
  relation: { source: string; target: string; relation: string; basis: string };
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-1.5 rounded-lg border border-line bg-bg-elev px-3 py-1.5 text-[12px]">
      <EndpointChip epoch={epoch} day={day} ref_={relation.source} />
      <span className="inline-flex shrink-0 items-center gap-1 text-fg-faint">
        <ArrowRight size={10} />
        {relation.relation}
      </span>
      <EndpointChip epoch={epoch} day={day} ref_={relation.target} />
      {relation.basis === "interpretation" && (
        <Badge tone="accent" className="ml-auto">
          {t("history.interpretation")}</Badge>
      )}
    </div>
  );
}
