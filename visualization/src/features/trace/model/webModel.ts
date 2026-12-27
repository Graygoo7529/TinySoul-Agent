import { t } from "../../../i18n";
import type { JsonObject } from "../../../api/v2/types";
import { asNumber, asObject, asString } from "./facts";

export interface WebSourceChunk {
  text: string;
  score: number | null;
}

export interface WebSourceResult {
  title: string | null;
  url: string | null;
  siteName: string | null;
  date: string | null;
  authority: string | null;
  snippet: string | null;
  chunks: WebSourceChunk[];
}

export interface WebSearchResult {
  kind: "search";
  mode: string | null;
  answer: string | null;
  sources: WebSourceResult[];
  resultCount: number | null;
}

export interface WebFetchResult {
  kind: "fetch";
  extractor: string | null;
  title: string | null;
  excerpt: string | null;
  contentChars: number | null;
}

export interface WebDiscoveredPage {
  title: string | null;
  url: string | null;
  state: string;
  failureReason: string | null;
}

export interface WebDiscoveryResult {
  kind: "discover";
  sourceTitle: string | null;
  sourceUrl: string | null;
  pageCount: number | null;
  visitedCount: number | null;
  failedCount: number | null;
  candidateCount: number | null;
  skippedCount: number | null;
  stopReason: string | null;
  pages: WebDiscoveredPage[];
}

export interface WebDownloadResult {
  kind: "download";
  targetRef: string | null;
  mediaType: string | null;
  width: number | null;
  height: number | null;
  size: number | null;
}

export type WebResult =
  | WebSearchResult
  | WebFetchResult
  | WebDiscoveryResult
  | WebDownloadResult;

export function webResult(actionId: string, payload: JsonObject): WebResult | null {
  if (actionId === "web.download") {
    return {
      kind: "download",
      targetRef: asString(payload.target_ref),
      mediaType: asString(payload.media_type),
      width: asNumber(payload.width),
      height: asNumber(payload.height),
      size: asNumber(payload.size),
    };
  }
  if (actionId === "web.search_by_kimi") {
    const rawSources = Array.isArray(payload.results) ? payload.results : [];
    return {
      kind: "search",
      mode: asString(payload.mode),
      answer: asString(payload.answer),
      resultCount: asNumber(payload.result_count),
      sources: rawSources.flatMap((entry) => {
        const source = asObject(entry);
        if (source === null) return [];
        const rawChunks = Array.isArray(source.chunks) ? source.chunks : [];
        const chunks: WebSourceChunk[] = rawChunks.flatMap((rawChunk) => {
          const chunk = asObject(rawChunk);
          const text = asString(chunk?.text);
          if (text === null || text.trim() === "") return [];
          return [{ text, score: asNumber(chunk?.score) }];
        });
        return [{
          title: asString(source.title),
          url: asString(source.url),
          siteName: asString(source.site_name),
          date: asString(source.date),
          authority: asString(source.authority),
          snippet: asString(source.snippet),
          chunks,
        }];
      }),
    };
  }
  if (
    actionId === "web.fetch_with_defuddle" ||
    actionId === "web.fetch_with_trafilatura" ||
    actionId === "web.fetch_with_kimi"
  ) {
    return {
      kind: "fetch",
      extractor: asString(payload.extractor),
      title: asString(payload.title),
      excerpt: asString(payload.excerpt),
      contentChars: asNumber(payload.content_chars),
    };
  }
  if (actionId !== "web.discover_pages") return null;
  const source = asObject(payload.source);
  const rawPages = Array.isArray(payload.pages) ? payload.pages : [];
  return {
    kind: "discover",
    sourceTitle: source !== null ? asString(source.title) : null,
    sourceUrl: source !== null ? asString(source.url) : null,
    pageCount: asNumber(payload.page_count),
    visitedCount: asNumber(payload.visited_count),
    failedCount: asNumber(payload.failed_count),
    candidateCount: asNumber(payload.candidate_count),
    skippedCount: asNumber(payload.skipped_count),
    stopReason: asString(payload.stop_reason),
    pages: rawPages.flatMap((entry) => {
      const page = asObject(entry);
      if (page === null) return [];
      const url = asString(page.url);
      return [{
        title:
          asString(page.title) ??
          asString(page.anchor_text) ??
          asString(page.ref_title) ??
          url,
        url,
        state: asString(page.state) ?? "candidate",
        failureReason: asString(page.failure_reason),
      }];
    }),
  };
}

export function webPageStateLabel(state: string): string {
  if (state === "visited") return t("trace.visited");
  if (state === "failed") return t("trace.failed");
  if (state === "candidate") return t("trace.candidate");
  return state;
}

export function webPageStateTone(state: string): "green" | "red" | "gray" {
  return state === "visited" ? "green" : state === "failed" ? "red" : "gray";
}
