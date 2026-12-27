/**
 * Web result views (search/fetch/discover).
 */

import { t, useI18n } from "../../../i18n";
import { ExternalLink, Image as ImageIcon } from "lucide-react";
import type { JsonObject } from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { selectActiveDay, useConnectionStore } from "../../../store/connectionStore";
import { formatSize } from "../../../utils/format";
import { useWorkspaceBlobUrl } from "../../resources/blobUrl";
import { asObject, asString, asStringArray } from "../model/facts";
import {
  type WebDiscoveryResult,
  type WebDownloadResult,
  type WebFetchResult,
  type WebSearchResult,
  webPageStateLabel,
  webPageStateTone,
  webResult,
} from "../model/webModel";
import { openExternal } from "../../resources/router";
import type { ResultViewProps, TraceNavigation } from "../model/registry";
import {
  ReferenceButton,
  Excerpt,
  LinksBlock,
  EmptyResult,
  GenericView,
} from "./resultShared";

// ---------------------------------------------------------------------------
// web
// ---------------------------------------------------------------------------

export function WebView({ action, result, params, nav }: ResultViewProps) {
  useI18n();
  if (result === null) return <EmptyResult />;
  const model = webResult(action, result);
  if (model === null) return <GenericView result={result} params={params} nav={nav} />;
  const warningCodes = asStringArray(result.warning_codes);
  return (
    <div className="space-y-2">
      {model.kind === "search" && <WebSearchDetails model={model} params={params} />}
      {model.kind === "fetch" && (
        <WebFetchDetails
          model={model}
          sourceUrl={params !== null ? asString(params.url) : null}
        />
      )}
      {model.kind === "discover" && <WebDiscoveryDetails model={model} />}
      {model.kind === "download" && (
        <WebDownloadDetails
          model={model}
          sourceUrl={params !== null ? asString(params.url) : null}
          nav={nav}
        />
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
      {result.untrusted_external_content === true && (
        <div className="text-[11px] text-fg-faint">
          {t("trace.externalContent")}</div>
      )}
      <LinksBlock payload={result} onOpen={nav.openReference} title={t("trace.producedResources")} />
      {result.truncated === true && asString(result.see_more_at) !== null && (
        <ReferenceButton
          reference={asString(result.see_more_at)!}
          label={t("trace.fullResultAt", { ref: asString(result.see_more_at) ?? "" })}
          onOpen={nav.openReference}
        />
      )}
    </div>
  );
}

const MAX_INLINE_CHUNKS = 3;

function WebSearchDetails({
  model,
  params,
}: {
  model: WebSearchResult;
  params: JsonObject | null;
}) {
  const { t } = useI18n();
  const effectiveMode = model.mode ?? (params !== null ? asString(params.mode) : null);
  const sites = params !== null ? asStringArray(params.sites) : [];
  const timeWindow = params !== null ? asObject(params.time_window) : null;
  const windowStart = timeWindow !== null ? asString(timeWindow.start) : null;
  const windowEnd = timeWindow !== null ? asString(timeWindow.end) : null;
  const timeRange =
    windowStart !== null || windowEnd !== null
      ? `${windowStart ?? "…"} ~ ${windowEnd ?? "…"}`
      : null;

  const resultCount =
    model.resultCount !== null && model.resultCount !== model.sources.length
      ? ` / ${model.resultCount}`
      : "";
  const hasAnswer = model.answer !== null && model.answer !== "";

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-fg-faint">
        {effectiveMode !== null && (
          <Badge tone={effectiveMode === "pro" ? "accent" : "gray"}>
            {effectiveMode.toUpperCase()}
          </Badge>
        )}
        <span>
          {t("trace.sourceCount", { count: `${model.sources.length}${resultCount}` })}
        </span>
        {timeRange !== null && <Badge tone="gray">{timeRange}</Badge>}
        {sites.map((site) => (
          <Badge key={site} tone="gray" className="font-mono">
            {site}
          </Badge>
        ))}
      </div>

      {hasAnswer && <Excerpt text={model.answer!} max={1200} />}

      {model.sources.length === 0 && !hasAnswer && (
        <div className="rounded-lg border border-dashed border-line px-3 py-2 text-[11.5px] text-fg-faint">
          {t("trace.webSearchEmpty")}
        </div>
      )}

      {model.sources.length > 0 && (
        <div className="space-y-1.5">
          {model.sources.slice(0, 12).map((source, index) => {
            const title = source.title ?? source.url;
            if (title === null) return null;
            const metaParts = [
              source.siteName,
              source.date,
              source.authority !== null
                ? t("trace.webAuthority", { level: source.authority })
                : null,
            ].filter((part): part is string => part !== null && part !== "");
            const visibleChunks = source.chunks.slice(0, MAX_INLINE_CHUNKS);
            const omittedChunks = source.chunks.length - visibleChunks.length;
            return (
              <div
                key={source.url ?? index}
                className="rounded-lg border border-line/60 bg-bg-elev px-2.5 py-2"
              >
                <ExternalTitleLink url={source.url} title={title} />
                {metaParts.length > 0 && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] text-fg-faint">
                    {metaParts.map((part, idx) => (
                      <span key={idx}>{part}</span>
                    ))}
                  </div>
                )}
                {source.snippet !== null && source.snippet !== "" && (
                  <div className="mt-1 line-clamp-2 text-[11px] leading-4.5 text-fg-muted">
                    {source.snippet}
                  </div>
                )}
                {visibleChunks.length > 0 && (
                  <div className="mt-1.5 space-y-1 border-l-2 border-accent/35 pl-2">
                    <div className="text-[10px] font-medium text-fg-faint">
                      {t("trace.webChunks")}
                    </div>
                    {visibleChunks.map((chunk, chunkIdx) => (
                      <div
                        key={chunkIdx}
                        className="rounded bg-bg-sunken/70 px-2 py-1 text-[11px] leading-4.5 text-fg-muted"
                      >
                        <div className="line-clamp-3 break-words">{chunk.text}</div>
                        {chunk.score !== null && (
                          <div className="mt-0.5 font-mono text-[9.5px] text-fg-faint tabular-nums">
                            {t("trace.score")} {chunk.score.toFixed(2)}
                          </div>
                        )}
                      </div>
                    ))}
                    {omittedChunks > 0 && (
                      <div className="text-[10px] text-fg-faint">
                        {t("trace.recollectionOmitted", { count: omittedChunks })}
                      </div>
                    )}
                  </div>
                )}
                {source.url !== null && (
                  <div
                    className="mt-1 truncate font-mono text-[10px] text-fg-faint"
                    title={source.url}
                  >
                    {source.url}
                  </div>
                )}
              </div>
            );
          })}
          {model.sources.length > 12 && (
            <div className="text-[11px] text-fg-faint">
              … {model.sources.length - 12} {t("trace.moreSources")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function WebFetchDetails({ model, sourceUrl }: { model: WebFetchResult; sourceUrl: string | null }) {
  useI18n();
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {model.extractor !== null && <Badge tone="teal">{model.extractor}</Badge>}
        {model.contentChars !== null && (
          <span className="text-[11px] text-fg-faint">
            {t("trace.body")}{model.contentChars.toLocaleString()} {t("home.chars")}</span>
        )}
      </div>
      {model.title !== null && model.title !== "" && (
        <div className="text-[13px] font-medium text-fg">{model.title}</div>
      )}
      {model.excerpt !== null && model.excerpt !== "" && (
        <Excerpt text={model.excerpt} />
      )}
      {sourceUrl !== null && (
        <button
          type="button"
          onClick={() => openExternal(sourceUrl)}
          className="flex max-w-full items-center gap-1 text-left text-[11px] text-accent hover:underline"
          title={sourceUrl}
        >
          <ExternalLink size={11} className="shrink-0" />
          <span className="truncate">{t("trace.originalPage")}</span>
        </button>
      )}
    </div>
  );
}

function WebDiscoveryDetails({ model }: { model: WebDiscoveryResult }) {
  const { t } = useI18n();
  const metrics = [
    model.pageCount !== null ? t("trace.pageCount", { count: model.pageCount }) : null,
    model.visitedCount !== null ? t("trace.visitedCount", { count: model.visitedCount }) : null,
    model.failedCount !== null && model.failedCount > 0 ? t("trace.failedCount", { count: model.failedCount }) : null,
    model.candidateCount !== null ? t("trace.candidateCount", { count: model.candidateCount }) : null,
    model.skippedCount !== null && model.skippedCount > 0 ? t("trace.skippedCount", { count: model.skippedCount }) : null,
    model.stopReason !== null ? t("trace.stopReason", { reason: model.stopReason }) : null,
  ].filter((value): value is string => value !== null);
  return (
    <div className="space-y-2">
      <div>
        {(model.sourceTitle !== null && model.sourceTitle !== "") || model.sourceUrl !== null ? (
          <>
            <div className="text-[13px] font-medium text-fg">
              {model.sourceTitle || model.sourceUrl}
            </div>
            {model.sourceUrl !== null && (
              <button
                type="button"
                onClick={() => openExternal(model.sourceUrl!)}
                className="mt-0.5 flex max-w-full items-center gap-1 text-left font-mono text-[11px] text-accent hover:underline"
                title={model.sourceUrl}
              >
                <ExternalLink size={11} className="shrink-0" />
                <span className="truncate">{model.sourceUrl}</span>
              </button>
            )}
          </>
        ) : null}
      </div>
      {metrics.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] text-fg-faint">
          {metrics.map((metric) => <span key={metric}>{metric}</span>)}
        </div>
      )}
      {model.pages.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-fg-faint">
            {t("trace.pageCount", { count: model.pages.length })}
          </div>
          {model.pages.slice(0, 24).map((page, index) => {
            if (page.title === null) return null;
            return (
              <div key={page.url ?? index} className="flex items-start gap-2 rounded-lg border border-line/60 bg-bg-elev px-2.5 py-1.5">
                <Badge tone={webPageStateTone(page.state)}>
                  {webPageStateLabel(page.state)}
                </Badge>
                <div className="min-w-0 flex-1">
                  <ExternalTitleLink url={page.url} title={page.title} />
                  {page.url !== null && (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-fg-faint" title={page.url}>
                      {page.url}
                    </div>
                  )}
                  {page.state === "failed" && page.failureReason !== null && (
                    <div className="mt-0.5 text-[11px] text-danger/80">
                      {page.failureReason}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {model.pages.length > 24 && (
            <div className="text-[11px] text-fg-faint">
              … {model.pages.length - 24} {t("trace.morePages")}</div>
          )}
        </div>
      )}
    </div>
  );
}

function WebDownloadDetails({
  model,
  sourceUrl,
  nav,
}: {
  model: WebDownloadResult;
  sourceUrl: string | null;
  nav: TraceNavigation;
}) {
  useI18n();
  const activeDay = useConnectionStore(selectActiveDay);
  const apiDay =
    nav.day !== null && activeDay !== null && nav.day === activeDay
      ? null
      : nav.day;
  const canPreview =
    model.targetRef !== null && model.targetRef.startsWith("workspace:");
  const blob = useWorkspaceBlobUrl(canPreview ? model.targetRef : null, apiDay);
  const dims =
    model.width !== null && model.height !== null
      ? `${model.width} × ${model.height}`
      : null;

  return (
    <div data-testid="web-download-details" className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <Badge tone="green">{t("trace.webDownloadedImage")}</Badge>
        {model.mediaType !== null && (
          <Badge tone="teal" className="font-mono">
            {model.mediaType}
          </Badge>
        )}
        {dims !== null && (
          <Badge tone="gray" className="font-mono tabular-nums">
            {dims}
          </Badge>
        )}
        {model.size !== null && (
          <span className="font-mono text-[11px] text-fg-faint tabular-nums">
            {formatSize(model.size)}
          </span>
        )}
      </div>

      {model.targetRef !== null && (
        <div>
          <ReferenceButton
            reference={model.targetRef}
            onOpen={nav.openReference}
          />
        </div>
      )}

      {blob.url !== null && (
        <div className="inline-block overflow-hidden rounded-lg border border-line bg-bg-sunken/70 p-1">
          <img
            src={blob.url}
            alt={model.targetRef ?? "Downloaded image"}
            className="max-h-36 max-w-[220px] rounded object-contain"
          />
        </div>
      )}
      {canPreview && blob.url === null && blob.error !== null && (
        <div className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-bg-sunken/70 px-2.5 py-1.5 text-[11px] text-fg-faint">
          <ImageIcon size={12.5} />
          <span>{blob.error}</span>
        </div>
      )}

      {sourceUrl !== null && (
        <button
          type="button"
          onClick={() => openExternal(sourceUrl)}
          className="flex max-w-full items-center gap-1 text-left text-[11px] text-accent hover:underline"
          title={sourceUrl}
        >
          <ExternalLink size={11} className="shrink-0" />
          <span className="truncate">{t("trace.originalPage")}</span>
        </button>
      )}
    </div>
  );
}

function ExternalTitleLink({ url, title }: { url: string | null; title: string }) {
  if (url === null) return <span className="text-[12px] text-fg-muted">{title}</span>;
  return (
    <button
      type="button"
      onClick={() => openExternal(url)}
      className="flex max-w-full items-center gap-1 text-left text-[12px] text-accent hover:underline"
      title={url}
    >
      <ExternalLink size={11} className="shrink-0" />
      <span className="truncate">{title}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------