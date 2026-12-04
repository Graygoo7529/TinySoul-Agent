/**
 * Session-organize, reflection-write and core-dialog result views.
 */

import { ArrowRight } from "lucide-react";
import { useI18n } from "../../../i18n";
import { Badge, StatusPill } from "../../../components/ui/Badge";
import { Collapsible } from "../../../components/ui/Collapsible";
import { asObject, asString, asStringArray } from "../model/facts";
import { DiffGlimpse } from "../../chat/live/ActivityGlimpse";
import { Markdown } from "../../../components/markdown/Markdown";
import type { ResultViewProps } from "../model/registry";
import {
  ReferenceButton,
  Excerpt,
  EmptyResult,
  GenericView,
} from "./resultShared";

// ---------------------------------------------------------------------------
// session organize / reflection writes / core dialog
// ---------------------------------------------------------------------------

export function SessionOrganizeView({ result, params, nav }: ResultViewProps) {
  const { t } = useI18n();
  if (result === null) return <EmptyResult />;
  const changed = asStringArray(result.changed_refs);
  const created = asObject(result.created_refs);

  const upsertNodes = Array.isArray(params?.upsert_nodes)
    ? params.upsert_nodes.map(asObject).filter((n) => n !== null)
    : [];
  const upsertEdges = Array.isArray(params?.upsert_edges)
    ? params.upsert_edges.map(asObject).filter((e) => e !== null)
    : [];
  const retractIds = params !== null ? asStringArray(params.retract_ids) : [];

  const resolveLocalRef = (idOrRef: string | null): string | null => {
    if (idOrRef === null) return null;
    if (created !== null && typeof created[idOrRef] === "string") {
      return created[idOrRef] as string;
    }
    return idOrRef;
  };

  // The call's own upserts/retractions carry the change; the result's
  // created/changed lists become card badges and render as separate lists
  // only when the call params are unavailable.
  const hasParamChanges =
    upsertNodes.length > 0 || upsertEdges.length > 0 || retractIds.length > 0;
  const changedSet = new Set(changed);
  const statusOf = (rawId: string | null, resolved: string | null) => {
    if (
      rawId !== null &&
      rawId.startsWith("local:") &&
      created !== null &&
      typeof created[rawId] === "string"
    ) {
      return <Badge tone="green" className="rounded-full px-2 text-[10.5px]">{t("trace.organizeCreated")}</Badge>;
    }
    if (resolved !== null && changedSet.has(resolved)) {
      return <Badge tone="yellow" className="rounded-full px-2 text-[10.5px]">{t("trace.organizeRevised")}</Badge>;
    }
    return null;
  };
  const refRow = (label: string, refs: string[]) =>
    refs.length > 0 && (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="shrink-0 text-[11px] text-fg-faint">{label}</span>
        {refs.map((ref) => (
          <ReferenceButton key={ref} reference={ref} onOpen={nav.openReference} />
        ))}
      </div>
    );

  const hasStructuredChanges =
    hasParamChanges ||
    changed.length > 0 ||
    (created !== null && Object.keys(created).length > 0);

  return (
    <div className="space-y-2.5">
      <div className="text-[11px] text-fg-faint">
        {t("trace.interpretationHint")}
      </div>

      {upsertNodes.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {t("trace.upsertedNodes")}
          </div>
          {upsertNodes.map((node, index) => {
            const rawId = asString(node.id) ?? asString(node.ref);
            const resolved = resolveLocalRef(rawId);
            const kind = asString(node.kind) ?? "node";
            const title = asString(node.title) ?? rawId ?? `#${index + 1}`;
            const body = asString(node.body);
            const turnRefs = asStringArray(node.turn_refs);
            const sourceRefs = asStringArray(node.source_refs);
            return (
              <div
                key={rawId ?? index}
                className="space-y-1.5 rounded-lg border border-line/70 bg-bg-elev px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={kind === "thread" ? "accent" : "blue"}>
                    {kind}
                  </Badge>
                  <span className="text-[12.5px] font-medium text-fg">
                    {title}
                  </span>
                  {statusOf(rawId, resolved)}
                  {resolved !== null && (
                    <span className="ml-auto">
                      <ReferenceButton
                        reference={resolved}
                        onOpen={nav.openReference}
                      />
                    </span>
                  )}
                </div>
                {body !== null && body.trim() !== "" && (
                  <Excerpt text={body} max={360} />
                )}
                {refRow(t("trace.organizeMemberTurns"), turnRefs)}
                {refRow(t("trace.organizeEvidence"), sourceRefs)}
              </div>
            );
          })}
        </div>
      )}

      {upsertEdges.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {t("trace.upsertedEdges")}
          </div>
          {upsertEdges.map((edge, index) => {
            const rawId = asString(edge.id) ?? asString(edge.ref);
            const resolved = resolveLocalRef(rawId);
            const source = resolveLocalRef(asString(edge.source));
            const target = resolveLocalRef(asString(edge.target));
            const relation = asString(edge.relation) ?? "related";
            const body = asString(edge.body);
            const sourceRefs = asStringArray(edge.source_refs);
            return (
              <div
                key={rawId ?? index}
                className="space-y-1 rounded-lg border border-line/70 bg-bg-elev px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                  {source !== null && (
                    <ReferenceButton
                      reference={source}
                      onOpen={nav.openReference}
                    />
                  )}
                  <ArrowRight size={11} className="shrink-0 text-fg-faint" />
                  <Badge tone="purple">{relation}</Badge>
                  <ArrowRight size={11} className="shrink-0 text-fg-faint" />
                  {target !== null && (
                    <ReferenceButton
                      reference={target}
                      onOpen={nav.openReference}
                    />
                  )}
                  {statusOf(rawId, resolved)}
                  {resolved !== null && (
                    <span className="ml-auto">
                      <ReferenceButton
                        reference={resolved}
                        onOpen={nav.openReference}
                      />
                    </span>
                  )}
                </div>
                {body !== null && body.trim() !== "" && (
                  <Excerpt text={body} max={240} />
                )}
                {refRow(t("trace.organizeEvidence"), sourceRefs)}
              </div>
            );
          })}
        </div>
      )}

      {retractIds.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {t("trace.retractedRefs")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {retractIds.map((ref) => (
              <ReferenceButton
                key={ref}
                reference={ref}
                onOpen={nav.openReference}
              />
            ))}
          </div>
        </div>
      )}

      {!hasParamChanges && created !== null && Object.keys(created).length > 0 && (
        <div className="space-y-0.5">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {t("trace.createdInterpretations")}
          </div>
          {Object.entries(created).map(([name, ref]) => (
            <div key={name} className="flex items-baseline gap-2">
              <span className="shrink-0 font-mono text-[11px] text-fg-faint">
                {name}
              </span>
              {typeof ref === "string" && (
                <ReferenceButton reference={ref} onOpen={nav.openReference} />
              )}
            </div>
          ))}
        </div>
      )}

      {!hasParamChanges && changed.length > 0 && (
        <div className="space-y-0.5">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {t("trace.changedRefs")}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {changed.map((ref) => (
              <ReferenceButton
                key={ref}
                reference={ref}
                onOpen={nav.openReference}
              />
            ))}
          </div>
        </div>
      )}

      {!hasStructuredChanges && (
        <GenericView result={result} params={null} nav={nav} />
      )}
    </div>
  );
}

/** Home review/diff and Memory persistent writes (Reflection scope). */
export function ReflectionWriteView({ action, result, params, nav }: ResultViewProps) {
  const { t } = useI18n();
  if (result === null) return <EmptyResult />;
  const items = Array.isArray(result.items) ? result.items : null;
  const link = asString(result.ref);
  const markdown = params !== null ? asString(params.markdown) : null;
  return (
    <div className="space-y-2">
      {link !== null && (
        <div className="flex items-baseline gap-2">
          <span className="shrink-0 text-[11px] text-fg-faint">{t("trace.committed")}</span>
          <ReferenceButton reference={link} onOpen={nav.openReference} />
          {result.written === true && <StatusPill variant="ready">{t("chat.written")}</StatusPill>}
        </div>
      )}
      {markdown !== null && markdown.trim() !== "" &&
        (action === "memory.write" || action === "memory.write_daily") && (
        <Collapsible title={t("trace.submittedContentChars", { count: markdown.length })} defaultOpen={markdown.length <= 1200}>
          <Markdown className="md-calm text-[12px]" origin={{ ref: "" }}>
            {markdown}
          </Markdown>
        </Collapsible>
      )}
      {items !== null && (
        <div className="space-y-1">
          {items.map((entry, index) => {
            const item = asObject(entry);
            if (item === null) return null;
            const itemLink = asString(item.ref);
            const decision = asString(item.decision);
            const reason = asString(item.reason);
            const kind = asString(item.kind);
            const before = asString(asObject(item.actual)?.text) ?? "";
            const after = asString(asObject(item.runtime)?.text) ?? "";
            const hasDiff = action === "home.diff" && before !== after;
            return (
              <div
                key={index}
                className="space-y-2 rounded-md border border-line/60 px-2.5 py-1.5"
              >
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1">
                    {itemLink !== null ? (
                      <ReferenceButton reference={itemLink} onOpen={nav.openReference} />
                    ) : (
                      <span className="text-[12px] text-fg-muted">{t("trace.item")}{index + 1}</span>
                    )}
                  </span>
                  {item.reviewed === true && <StatusPill variant="ready">{t("trace.reviewed")}</StatusPill>}
                  {item.reviewed === false && (
                    <StatusPill variant="inactive" title={reason ?? undefined}>
                      {t("trace.notReviewed")}{reason !== null ? `: ${reason}` : ""}
                    </StatusPill>
                  )}
                  {decision !== null && (
                    <Badge tone={decision === "accept" ? "green" : "yellow"}>
                      {decision}
                    </Badge>
                  )}
                  {kind !== null && <Badge tone="gray">{kind}</Badge>}
                </div>
                {hasDiff && <DiffGlimpse oldText={before} newText={after} />}
              </div>
            );
          })}
        </div>
      )}
      {link === null && items === null && (
        <GenericView result={result} params={null} nav={nav} />
      )}
    </div>
  );
}

/**
 * core.reason / core.answer / core.ask: the model-disclosed content and its
 * references. core.ask's interactive card lives in the conversation stream.
 */
export function CoreDialogView({ result, nav }: ResultViewProps) {
  const { t } = useI18n();
  if (result === null) return <EmptyResult />;
  const text = asString(result.text);
  const references = asStringArray(result.references);
  const options = Array.isArray(result.options) ? result.options : null;
  return (
    <div className="space-y-2">
      {options !== null && (
        <div className="text-[11px] text-fg-faint">
          {t("trace.questionHint")}</div>
      )}
      {text !== null && <Excerpt text={text} max={2000} />}
      {options !== null && (
        <div className="space-y-1">
          {options.map((entry, index) => {
            const option = asObject(entry);
            if (option === null) return null;
            return (
              <div
                key={index}
                className="rounded-md border border-line/60 px-2.5 py-1.5 text-[12px]"
              >
                <span className="font-medium">{asString(option.label) ?? "?"}</span>
                {asString(option.description) !== null && (
                  <span className="text-fg-faint"> — {asString(option.description)}</span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {references.length > 0 && (
        <div className="space-y-0.5">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
            {t("trace.references")}</div>
          {references.map((reference) => (
            <ReferenceButton
              key={reference}
              reference={reference}
              onOpen={nav.openReference}
            />
          ))}
        </div>
      )}
      {text === null && options === null && (
        <GenericView result={result} params={null} nav={nav} />
      )}
    </div>
  );
}
