import { useI18n } from "../../../i18n";
import { NetworkPolicyField } from "./NetworkPolicyEditor";
/**
 * Web & Resource Fetching settings (config-coverage §4.3/§4.4). The external
 * Web search/fetch providers are configured here; the internal Search
 * pipelines live under Behavior → Search Policies.
 */

import { FieldSection, SettingsPageBody } from "./draftCompositeControls";

export function WebPage() {
  const { t } = useI18n();
  return (
    <SettingsPageBody>
      <NetworkPolicyField path="capabilities.web.network" title={t("settings.webProxy")} />
      <NetworkPolicyField path="capabilities.web.kimi.network" title={t("settings.kimiProxy")} parentLabel={t("settings.webProxy")} />
      <div className="rounded-lg border border-line bg-bg-elev px-3.5 py-2.5 text-[12px] leading-5 text-fg-muted">{t("settings.thisPageConfiguresTheExternalWebSearchPageDiscovery")}{" "}
        <span className="font-medium text-fg">{t("settings.behaviorSearchPolicies")}</span>.
      </div>
      <FieldSection
        title={t("settings.kimiWebService")}
        description={t("settings.kimiWebServiceDescription")}
        paths={[
          "capabilities.web.kimi.base_url",
          "capabilities.web.kimi.api_key_env",
          "capabilities.web.kimi.timeout_seconds",
        ]}
        overrides={{
          "capabilities.web.kimi.timeout_seconds": { min: 1, max: 60 },
        }}
      />
      <FieldSection
        title={t("settings.kimiWebSearch")}
        description={t("settings.toolAssistedWebSearchThroughTheKimiProvider")}
        paths={[
          "capabilities.web.search_by_kimi.enabled",
          "capabilities.web.search_by_kimi.default_mode",
          "capabilities.web.search_by_kimi.default_limit",
          "capabilities.web.search_by_kimi.max_results",
          "capabilities.web.search_by_kimi.max_query_chars",
          "capabilities.web.search_by_kimi.max_result_chars",
          "capabilities.web.search_by_kimi.max_inline_chars",
        ]}
        overrides={{
          "capabilities.web.search_by_kimi.default_limit": { min: 1, max: 20 },
          "capabilities.web.search_by_kimi.max_results": { min: 1, max: 20 },
        }}
      />
      <FieldSection
        title={t("settings.pageDiscovery")}
        description={t("settings.boundedCrawlingThatDiscoversPagesFromSeedLinks")}
        paths={[
          "capabilities.web.discover_pages.enabled",
          "capabilities.web.discover_pages.max_visit_depth",
          "capabilities.web.discover_pages.max_pages",
          "capabilities.web.discover_pages.max_candidates",
          "capabilities.web.discover_pages.max_links_per_page",
          "capabilities.web.discover_pages.max_result_chars",
          "capabilities.web.discover_pages.max_inline_chars",
          "capabilities.web.discover_pages.max_concurrency",
          "capabilities.web.discover_pages.max_tasks_per_minute",
          "capabilities.web.discover_pages.max_request_retries",
          "capabilities.web.discover_pages.max_crawl_seconds",
          "capabilities.web.discover_pages.allow_query_links",
        ]}
        overrides={{
          "capabilities.web.discover_pages.max_visit_depth": { min: 1 },
          "capabilities.web.discover_pages.max_pages": { min: 1 },
          "capabilities.web.discover_pages.max_concurrency": { min: 1 },
          "capabilities.web.discover_pages.max_crawl_seconds": { min: 1 },
        }}
      />
      <FieldSection
        title={t("settings.fetchers")}
        description={t("settings.readableContentExtractionImplementations")}
        paths={[
          "capabilities.web.fetch_with_trafilatura.enabled",
          "capabilities.web.fetch_with_defuddle.enabled",
          "capabilities.web.fetch_with_kimi.enabled",
        ]}
      />
      <FieldSection
        title={t("settings.webImageDownload")}
        description={t("settings.webImageDownloadDesc")}
        paths={[
          "capabilities.web.download.enabled",
          "capabilities.web.download.max_bytes",
        ]}
        overrides={{
          "capabilities.web.download.max_bytes": { min: 1 },
        }}
      />
      <FieldSection
        title={t("settings.sharedWebLimits")}
        description={t("settings.downloadStorageAndRequestBehaviorSharedByTheWeb")}
        paths={[
          "capabilities.web.request_timeout_seconds",
          "capabilities.web.max_source_bytes",
          "capabilities.web.max_output_chars",
          "capabilities.web.max_excerpt_chars",
          "capabilities.web.max_redirects",
          "capabilities.web.user_agent",
        ]}
        overrides={{
          "capabilities.web.request_timeout_seconds": { min: 1 },
        }}
      />
      <FieldSection
        title={t("settings.resourceConversion")}
        description={t("settings.documentToMarkdownConversionMarkitdownPypdfAndItsBounds")}
        paths={[
          "capabilities.resource.render_pdf_pages",
          "capabilities.resource.convert_with_markitdown.enabled",
          "capabilities.resource.convert_with_markitdown.formats",
          "capabilities.resource.convert_with_markitdown.extract_images",
          "capabilities.resource.convert_with_markitdown.extract_attachments",
          "capabilities.resource.convert_with_pypdf.enabled",
          "capabilities.resource.convert_with_pypdf.extract_images",
          "capabilities.resource.convert_with_pypdf.extract_attachments",
          "capabilities.resource.max_source_bytes",
          "capabilities.resource.max_output_chars",
          "capabilities.resource.max_assets",
          "capabilities.resource.max_total_asset_bytes",
          "capabilities.resource.max_pdf_pages",
        ]}
        overrides={{
          "capabilities.resource.max_source_bytes": { min: 1 },
          "capabilities.resource.max_assets": { min: 1 },
          "capabilities.resource.max_pdf_pages": { min: 1 },
        }}
      />
    </SettingsPageBody>
  );
}
