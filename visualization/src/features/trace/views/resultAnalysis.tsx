/**
 * Analysis result views (workspace.compose and workspace.convert_with_*).
 */

import { t, useI18n } from "../../../i18n";
import { Badge } from "../../../components/ui/Badge";
import { formatSize } from "../../../utils/format";
import { asNumber, asObject, asString, asStringArray } from "../model/facts";
import type { ResultViewProps } from "../model/registry";
import {
  ReferenceButton,
  FactRow,
  FactGrid,
  LinksBlock,
  EmptyResult,
} from "./resultShared";

export function AnalysisView({ result, params, nav }: ResultViewProps) {
  useI18n();
  if (result === null) return <EmptyResult />;

  const instruction =
    asString(result.instruction) ??
    (params !== null ? asString(params.instruction) : null);
  const targetRef = params !== null ? asString(params.target_ref) : null;
  const sourceRef =
    asString(result.source_ref) ??
    (params !== null ? asString(params.source_ref) : null);
  const requestedRefs = params !== null ? asStringArray(params.references) : [];

  const converter = asString(result.converter);
  const contentStatus = asString(result.content_status);
  const generatedResources = asNumber(result.generated_resource_count);
  const visualRefs = asStringArray(result.visual_refs);
  const warningCodes = asStringArray(result.warning_codes);

  const fragment = asString(result.fragment);
  const mode = asString(result.mode) ?? (params !== null ? asString(params.mode) : null);
  const range = asObject(result.written_range) ?? asObject(result.target_range);
  const startLine = range !== null ? asNumber(range.start_line) : null;
  const endLine = range !== null ? asNumber(range.end_line) : null;
  const generatedChars = asNumber(result.generated_chars);
  const byteSize = asNumber(result.size);
  const summary = asString(result.summary);

  const hasPlanZone =
    instruction !== null ||
    targetRef !== null ||
    sourceRef !== null ||
    requestedRefs.length > 0;

  const hasExecutionFacts =
    converter !== null ||
    contentStatus !== null ||
    generatedResources !== null ||
    fragment !== null ||
    mode !== null ||
    startLine !== null ||
    generatedChars !== null ||
    byteSize !== null ||
    summary !== null;

  return (
    <div className="space-y-2.5">
      {hasPlanZone && (
        <div>
          <div className="mb-1 text-[10px] font-semibold tracking-wide text-accent uppercase">
            {t("trace.planningInput")}
          </div>
          {instruction !== null && (
            <div className="mb-1.5 rounded-md border border-line/60 bg-bg-sunken/70 px-2.5 py-1.5 text-[12px] leading-5 text-fg-muted">
              {instruction}
            </div>
          )}
          {(sourceRef !== null || targetRef !== null) && (
            <FactGrid>
              {sourceRef !== null && (
                <FactRow
                  label={t("trace.source")}
                  value={<ReferenceButton reference={sourceRef} onOpen={nav.openReference} />}
                />
              )}
              {targetRef !== null && (
                <FactRow
                  label={t("trace.target")}
                  value={<ReferenceButton reference={targetRef} onOpen={nav.openReference} />}
                />
              )}
            </FactGrid>
          )}
          {requestedRefs.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {requestedRefs.map((link) => (
                <span
                  key={link}
                  className="max-w-full rounded-md border border-accent/20 bg-accent-soft/40 px-1.5 py-0.5"
                >
                  <ReferenceButton reference={link} onOpen={nav.openReference} />
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className={hasPlanZone ? "border-t border-line/60 pt-2" : ""}>
        <div className="mb-1.5 text-[10px] font-semibold tracking-wide text-success uppercase">
          {t("trace.executionResult")}
        </div>
        <div className="space-y-2">
          {hasExecutionFacts && (
            <FactGrid>
              {converter !== null && (
                <FactRow label={t("trace.converter")} value={<Badge tone="teal">{converter}</Badge>} />
              )}
              {contentStatus !== null && (
                <FactRow label={t("trace.content")} value={contentStatus} />
              )}
              {generatedResources !== null && (
                <FactRow
                  label={t("trace.generated")}
                  value={t("trace.resourceCount", { count: generatedResources })}
                />
              )}
              {fragment !== null && (
                <FactRow
                  label={t("trace.composeFragment")}
                  value={<span className="font-mono text-[11px]">#{fragment}</span>}
                />
              )}
              {mode !== null && (
                <FactRow label={t("trace.composeMode")} value={<Badge tone="accent">{mode}</Badge>} />
              )}
              {startLine !== null && endLine !== null && (
                <FactRow
                  label={t("trace.composeRange")}
                  value={
                    <span className="font-mono tabular-nums text-[11.5px]">
                      {t("trace.lineRange", { start: startLine, end: endLine })}
                    </span>
                  }
                />
              )}
              {generatedChars !== null && (
                <FactRow
                  label={t("trace.generatedChars")}
                  value={
                    <span className="font-mono tabular-nums">
                      {generatedChars.toLocaleString()} {t("home.chars")}
                    </span>
                  }
                />
              )}
              {byteSize !== null && (
                <FactRow
                  label={t("workspace.size")}
                  value={<span className="font-mono tabular-nums">{formatSize(byteSize)}</span>}
                />
              )}
              {summary !== null && summary !== "" && (
                <FactRow label={t("trace.summary")} value={summary} />
              )}
            </FactGrid>
          )}

          <LinksBlock
            payload={result}
            onOpen={nav.openReference}
            title={t("trace.outputResources")}
          />

          {visualRefs.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium tracking-wide text-fg-faint uppercase">
                {t("trace.visualReferences")}
              </div>
              {visualRefs.map((link) => (
                <ReferenceButton key={link} reference={link} onOpen={nav.openReference} />
              ))}
            </div>
          )}

          {warningCodes.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {warningCodes.map((code) => (
                <Badge key={code} tone="yellow">
                  {code}
                </Badge>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
