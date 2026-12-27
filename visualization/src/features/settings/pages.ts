import { effectiveLocale, localizeCollection, localizeDocument, localizeField, t, type Locale } from "../../i18n";
/**
 * Settings page registry (implementation plan §15, P10): the six Agent
 * settings groups plus the interface entry, every page's ownership of config
 * path prefixes / catalog surfaces, and the search routing used by the left
 * navigation.
 *
 * Ownership rules that later workflows rely on:
 * - `pathPrefixes` name the config paths a page is primarily responsible for;
 *   the longest matching prefix wins, so each owner keeps its own budget keys
 *   (`session.context.*`, `home.context.*`, `workspace.max_context_tokens`,
 *   `jobs.max_context_tokens`, `capabilities.subagent.*`).
 * - `draftSources` and `draftSourcePrefixes` name whole sources whose drafts
 *   belong to a page. Dotenv fields route by exact source; model source drafts
 *   route by the model directory because source operations have no field path.
 * - `surfaces` route catalog field/document declarations (their paths are
 *   document-local, e.g. action catalog `visibility.default`).
 * - A page's "reset this page" scope defaults to drafts whose path starts
 *   with one of its prefixes; shared atoms additionally withdraw sub-entries
 *   via `resetEntriesWithin` (see draft/store.ts).
 */

import { isFieldDraft, type DraftEntry } from "./draft/model";
import type { SettingsCatalog } from "./draft/catalog";
import { DOTENV_SOURCE_ID } from "./draft/fields";

export type SettingsGroupId =
  | "overview"
  | "models"
  | "behavior"
  | "tools"
  | "data"
  | "system"
  | "interface";

export type SettingsPageId =
  | "overview"
  | "plans"
  | "llm-providers"
  | "llm-models"
  | "llm-tasks"
  | "dedicated-providers"
  | "dedicated-models"
  | "credentials"
  | "image-generation"
  | "phase-bindings"
  | "actions"
  | "search-policies"
  | "reflection"
  | "execution"
  | "web"
  | "acp"
  | "mcp"
  | "workspace"
  | "context"
  | "session"
  | "home"
  | "memory"
  | "system"
  | "network"
  | "interface"
  | "appearance"
  | "shortcuts";

export interface SettingsPageDef {
  id: SettingsPageId;
  group: SettingsGroupId;
  title: string;
  description: string;
  /** Catalog surfaces whose declarations route to this page. */
  surfaces?: string[];
  /** Config path prefixes this page primarily owns (longest match wins). */
  pathPrefixes?: string[];
  /** Source ids whose drafts this page owns (bare-name paths, e.g. dotenv). */
  draftSources?: string[];
  /** Source id prefixes owned by this page (used by source-only operations). */
  draftSourcePrefixes?: string[];
}

export interface SettingsGroupDef {
  id: SettingsGroupId;
  title: string;
  pages: SettingsPageId[];
}

export const SETTINGS_PAGES: Record<SettingsPageId, SettingsPageDef> = {
  overview: {
    id: "overview",
    group: "overview",
    title: "Configuration status",
    description: "Running values, pending activation, local changes.",
  },
  plans: {
    id: "plans",
    group: "overview",
    title: "Run plans",
    description: "Named presets captured from configuration.",
  },
  "llm-providers": {
    id: "llm-providers",
    group: "models",
    title: "LLM Providers",
    description: "Chat model endpoints, adapters and credential references.",
    surfaces: ["providers"],
    pathPrefixes: ["llm.providers"],
  },
  "llm-models": {
    id: "llm-models",
    group: "models",
    title: "LLM Models",
    description: "Model capabilities and ordered provider chains.",
    surfaces: ["models"],
    pathPrefixes: ["llm.models"],
    draftSourcePrefixes: ["project:configs/llm/models/"],
  },
  "llm-tasks": {
    id: "llm-tasks",
    group: "models",
    title: "LLM Task Chains",
    description: "Ordered model chains and task parameters.",
    surfaces: ["task_chains"],
    pathPrefixes: ["llm.tasks"],
  },
  "dedicated-providers": {
    id: "dedicated-providers",
    group: "models",
    title: "Dedicated Providers",
    description: "Embedding and decision model endpoints.",
    pathPrefixes: ["infra.model_services.providers"],
  },
  "dedicated-models": {
    id: "dedicated-models",
    group: "models",
    title: "Dedicated Models & Uses",
    description: "Embedding/decision models and the logical uses bound to them.",
    surfaces: ["model_services"],
    pathPrefixes: ["infra.model_services.models", "infra.model_services.uses"],
  },
  credentials: {
    id: "credentials",
    group: "models",
    title: "Credentials",
    description: "Project dotenv values referenced by configuration.",
    draftSources: [DOTENV_SOURCE_ID],
  },
  "image-generation": {
    id: "image-generation",
    group: "models",
    title: "Image Generation",
    description: "Reserved; the backend has no image configuration surface yet.",
  },
  "phase-bindings": {
    id: "phase-bindings",
    group: "behavior",
    title: "Phase Bindings",
    description: "The task chains Phase 1 and Phase 2 call.",
    surfaces: ["cycle_routing", "behavior"],
    pathPrefixes: [
      "agent.timezone",
      "loop.cycle",
      "loop.user",
      "reflection.home",
      "reflection.memory",
    ],
  },
  actions: {
    id: "actions",
    group: "behavior",
    title: "Actions & Model Uses",
    description: "Per-action visibility, runtime policy and model-use bindings.",
    surfaces: ["action_catalog", "action_routing"],
    pathPrefixes: ["action.models.bindings"],
  },
  "search-policies": {
    id: "search-policies",
    group: "behavior",
    title: "Search Policies",
    description: "Retrieval sources, operations, context and page budgets.",
    pathPrefixes: ["action.retrieval"],
  },
  reflection: {
    id: "reflection",
    group: "behavior",
    title: "Reflection Schedule",
    description: "Daily reflection timing and archive location.",
    surfaces: ["reflection"],
    pathPrefixes: [
      "reflection.archive_root",
      "reflection.archived_workspace_retention_days",
      "reflection.archived_trash_retention_days",
      "reflection.schedule",
    ],
  },
  execution: {
    id: "execution",
    group: "tools",
    title: "Execution & Jobs",
    description: "Shell/script interpreters, limits and job capacity.",
    surfaces: ["execution", "jobs"],
    pathPrefixes: ["execution", "jobs"],
  },
  web: {
    id: "web",
    group: "tools",
    title: "Web & Resource Fetching",
    description: "Web search/discovery/fetch providers and conversion limits.",
    surfaces: ["capabilities.web", "capabilities.resource"],
    pathPrefixes: ["capabilities.web", "capabilities.resource"],
  },
  acp: {
    id: "acp",
    group: "tools",
    title: "ACP Subagents",
    description: "Delegation targets, commands, environments and limits.",
    surfaces: ["capabilities.subagent"],
    pathPrefixes: ["capabilities.subagent"],
  },
  mcp: {
    id: "mcp",
    group: "tools",
    title: "MCP Servers",
    description: "External tool servers, transports, env/header references.",
    surfaces: ["capabilities.expand"],
    pathPrefixes: ["capabilities.expand"],
  },
  workspace: {
    id: "workspace",
    group: "data",
    title: "Workspace",
    description: "Daily workspace root, read/write limits and watching.",
    surfaces: ["workspace"],
    pathPrefixes: ["workspace"],
  },
  context: {
    id: "context",
    group: "data",
    title: "Context",
    description: "Background, Trace and Working composition and capacity.",
    surfaces: ["context_rules"],
    pathPrefixes: ["context"],
  },
  session: {
    id: "session",
    group: "data",
    title: "Session",
    description: "Session root, background budget and inspect limits.",
    surfaces: ["session"],
    pathPrefixes: ["session"],
  },
  home: {
    id: "home",
    group: "data",
    title: "Home",
    description: "Home roots, read/write limits and the embedding use.",
    surfaces: ["home"],
    pathPrefixes: ["home"],
  },
  memory: {
    id: "memory",
    group: "data",
    title: "Memory",
    description: "Active/persistent memory limits and the embedding use.",
    surfaces: ["memory"],
    pathPrefixes: ["memory"],
  },
  system: {
    id: "system",
    group: "system",
    title: "Endpoint & Sources",
    description: "Read-only process items, config sources and observation.",
    surfaces: ["infrastructure"],
    pathPrefixes: ["agent", "config"],
  },
  network: {
    id: "network",
    group: "system",
    title: "Network Proxy",
    description: "Root proxy policy and effective routes for network consumers.",
    surfaces: ["network"],
    pathPrefixes: ["infra.network"],
  },
  interface: {
    id: "interface",
    group: "interface",
    title: "Interface",
    description: "Shared project language, layout density, motion, local data and presentation assets.",
  },
  appearance: {
    id: "appearance",
    group: "interface",
    title: "Appearance & Style",
    description: "Shared project color theme, component surface style and reading typography.",
  },
  shortcuts: {
    id: "shortcuts",
    group: "interface",
    title: "Keyboard Shortcuts",
    description: "Shared project global, workspace and Markdown editor keyboard shortcuts.",
  },
};

export const SETTINGS_GROUPS: SettingsGroupDef[] = [
  { id: "overview", title: "Overview & Plans", pages: ["overview", "plans"] },
  {
    id: "models",
    title: "Models & Services",
    pages: [
      "llm-providers",
      "llm-models",
      "llm-tasks",
      "dedicated-providers",
      "dedicated-models",
      "credentials",
      "image-generation",
    ],
  },
  {
    id: "behavior",
    title: "Behavior & Invocation",
    pages: ["phase-bindings", "actions", "search-policies", "reflection"],
  },
  {
    id: "tools",
    title: "Tools & Connections",
    pages: ["execution", "web", "acp", "mcp"],
  },
  {
    id: "data",
    title: "Data & Knowledge",
    pages: ["workspace", "context", "session", "home", "memory"],
  },
  { id: "system", title: "System & Diagnostics", pages: ["system", "network"] },
  { id: "interface", title: "Interface & Appearance", pages: ["interface", "shortcuts", "appearance"] },
];

/** True for shared project presentation pages (`interface.toml`, `shortcuts.toml` + `presentation/assets/`). */
export function isPresentationPage(page: SettingsPageId): boolean {
  return page === "interface" || page === "appearance" || page === "shortcuts";
}

/** True when `path` is exactly `prefix` or lives under it. */
export function pathUnder(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}.`);
}

/** Route a config path to its primarily-responsible page (longest prefix wins). */
export function pageForPath(path: string): SettingsPageDef | null {
  let best: SettingsPageDef | null = null;
  let bestLength = -1;
  for (const page of Object.values(SETTINGS_PAGES)) {
    for (const prefix of page.pathPrefixes ?? []) {
      if (pathUnder(path, prefix) && prefix.length > bestLength) {
        best = page;
        bestLength = prefix.length;
      }
    }
  }
  return best;
}

/**
 * Route one draft entry to its owning page: whole-source ownership first
 * (dotenv drafts carry bare variable names), then the longest path prefix.
 */
export function pageForDraft(entry: DraftEntry): SettingsPageDef | null {
  for (const page of Object.values(SETTINGS_PAGES)) {
    if (page.draftSources?.includes(entry.sourceId)) return page;
  }
  if (!isFieldDraft(entry)) {
    return Object.values(SETTINGS_PAGES).find((page) =>
      page.draftSourcePrefixes?.some((prefix) => entry.sourceId.startsWith(prefix)),
    ) ?? null;
  }
  return pageForPath(entry.path);
}

/** Route a catalog surface to its page (for field/document declarations). */
export function pageForSurface(surface: string): SettingsPageDef | null {
  for (const page of Object.values(SETTINGS_PAGES)) {
    if (page.surfaces?.includes(surface)) return page;
  }
  return null;
}

/** The draft keys a page may withdraw with "reset this page". */
export function pageDraftKeys(
  page: SettingsPageId,
  drafts: Record<string, DraftEntry>,
): string[] {
  const def = SETTINGS_PAGES[page];
  const prefixes = def.pathPrefixes ?? [];
  const sources = def.draftSources ?? [];
  if (prefixes.length === 0 && sources.length === 0) return [];
  return Object.values(drafts)
    .filter(
      (entry) =>
        sources.includes(entry.sourceId) ||
        pageForDraft(entry)?.id === page,
    )
    .map((entry) => entry.key);
}

// ---------------------------------------------------------------------------
// Search over catalog declarations
// ---------------------------------------------------------------------------

export interface SettingsSearchHit {
  /** Stable hit identity (field path, collection id, or presentation key). */
  id: string;
  kind: "field" | "collection" | "document" | "presentation";
  title: string;
  /** The config path when known (used for focus + routing). */
  path: string | null;
  subtitle: string;
  page: SettingsPageId;
}

interface PresentationSearchEntry {
  key: string;
  page: "interface" | "appearance" | "shortcuts";
  titleKey:
    | "settings.language"
    | "settings.layoutMotion"
    | "settings.windowAndShell"
    | "settings.localData"
    | "settings.projectSharedAssets"
    | "settings.theme"
    | "settings.componentStyle"
    | "settings.stageBackdrop"
    | "settings.chromeStyle"
    | "settings.typography"
    | "settings.shortcuts.group.global.title"
    | "settings.shortcuts.group.workspace.title"
    | "settings.shortcuts.group.editor.title";
  keywords: readonly string[];
}

const PRESENTATION_SEARCH_ENTRIES: readonly PresentationSearchEntry[] = [
  {
    key: "presentation.locale",
    page: "interface",
    titleKey: "settings.language",
    keywords: ["locale", "language", "语言", "中文", "english"],
  },
  {
    key: "presentation.layout_motion",
    page: "interface",
    titleKey: "settings.layoutMotion",
    keywords: ["density", "reduced_motion", "motion", "密度", "减少动画", "紧凑", "宽松"],
  },
  {
    key: "presentation.local_data",
    page: "interface",
    titleKey: "settings.localData",
    keywords: ["local data", "storage", "本地数据", "数据目录"],
  },
  {
    key: "presentation.assets",
    page: "interface",
    titleKey: "settings.projectSharedAssets",
    keywords: ["presentation/assets", "shared assets", "共享资产", "展示资产"],
  },
  {
    key: "presentation.theme",
    page: "appearance",
    titleKey: "settings.theme",
    keywords: ["theme", "light", "dark", "主题", "浅色", "深色", "外观"],
  },
  {
    key: "presentation.component_style",
    page: "appearance",
    titleKey: "settings.componentStyle",
    keywords: [
      "component_style",
      "component style",
      "etched",
      "luminous",
      "minimal",
      "组件风格",
      "科技蚀刻",
      "温润光泽",
      "极简阅读",
    ],
  },
  {
    key: "presentation.backdrop",
    page: "appearance",
    titleKey: "settings.stageBackdrop",
    keywords: [
      "backdrop",
      "backdrop_motion",
      "stage backdrop",
      "canvas",
      "aurora",
      "starfield",
      "stars",
      "twinkle",
      "blueprint",
      "plain",
      "舞台画布",
      "全站画布",
      "背景画布",
      "对话画布",
      "画布动感",
      "闪烁",
      "深空星辰",
      "星辰",
      "星空",
      "极光微光",
      "蓝图网格",
      "纯净无纹",
    ],
  },
  {
    key: "presentation.chrome_style",
    page: "appearance",
    titleKey: "settings.chromeStyle",
    keywords: [
      "chrome_style",
      "chrome style",
      "sidebar",
      "header",
      "topbar",
      "bezel",
      "starfield",
      "aurora",
      "blueprint",
      "plain",
      "侧栏",
      "顶栏",
      "抬头",
      "外框",
      "侧栏与顶栏",
      "星雾磨砂",
      "极光琉璃",
      "精密蚀刻",
      "纯净暗曜",
    ],
  },
  {
    key: "presentation.typography",
    page: "appearance",
    titleKey: "settings.typography",
    keywords: [
      "font_sans",
      "font_prose",
      "font_mono",
      "font_size",
      "code_font_size",
      "code font size",
      "line_height",
      "paragraph_spacing",
      "noto_serif",
      "sonnet",
      "typography",
      "排版",
      "界面字体",
      "文档字体",
      "思源宋体",
      "代码字体",
      "字号",
      "代码字号",
      "代码块字号",
      "行高",
      "行距",
      "段落间距",
    ],
  },
  {
    key: "presentation.window",
    page: "interface",
    titleKey: "settings.windowAndShell",
    keywords: [
      "topbar",
      "tray",
      "window",
      "fullscreen",
      "顶栏",
      "隐藏顶栏",
      "系统托盘",
      "最小化",
      "窗口",
    ],
  },
  {
    key: "presentation.shortcuts.global",
    page: "shortcuts",
    titleKey: "settings.shortcuts.group.global.title",
    keywords: [
      "shortcut",
      "shortcuts",
      "hotkey",
      "keybinding",
      "toggle_fullscreen",
      "open_context",
      "open_history",
      "open_settings",
      "f11",
      "快捷键",
      "热键",
      "组合键",
      "切换全屏",
      "语境抽屉",
      "历史与语义图",
    ],
  },
  {
    key: "presentation.shortcuts.workspace",
    page: "shortcuts",
    titleKey: "settings.shortcuts.group.workspace.title",
    keywords: [
      "shortcut",
      "shortcuts",
      "hotkey",
      "workspace_save",
      "workspace_toggle_edit",
      "workspace_rename",
      "workspace_search",
      "f2",
      "快捷键",
      "保存",
      "编辑模式",
      "重命名",
      "移动",
      "工作区检索",
    ],
  },
  {
    key: "presentation.shortcuts.editor",
    page: "shortcuts",
    titleKey: "settings.shortcuts.group.editor.title",
    keywords: [
      "shortcut",
      "shortcuts",
      "hotkey",
      "markdown",
      "slash",
      "heading",
      "h1",
      "h2",
      "h3",
      "editor_heading_1",
      "editor_heading_2",
      "editor_heading_3",
      "editor_code_block",
      "editor_math_block",
      "editor_blockquote",
      "快捷键",
      "一级标题",
      "二级标题",
      "三级标题",
      "标题快捷键",
      "数学公式",
      "公式块",
      "代码块",
      "引用块",
      "斜杠",
    ],
  },
];

/** Search catalog fields, collections, document fields, and presentation preferences. */
export function searchConfig(
  catalog: SettingsCatalog | null,
  query: string,
  limit = 20,
  locale: Locale = effectiveLocale(),
): SettingsSearchHit[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [];
  const hits: SettingsSearchHit[] = [];
  const matches = (...parts: (string | null | undefined)[]) =>
    parts.some((part) => part?.toLowerCase().includes(needle));

  if (catalog !== null) {
    for (const field of catalog.fields) {
      const localized = localizeField(field, locale);
      if (!matches(field.path, field.title, field.description, localized.title, localized.description)) continue;
      const page = pageForPath(field.path) ?? pageForSurface(field.surface);
      if (page === null) continue;
      hits.push({
        id: `field:${field.path}`,
        kind: "field",
        title: localized.title,
        path: field.path,
        subtitle: field.path,
        page: page.id,
      });
    }
    for (const collection of catalog.collections) {
      const localized = localizeCollection(collection, locale);
      if (!matches(collection.id, collection.root, collection.title, collection.description, localized.title, localized.description)) {
        continue;
      }
      const page = pageForPath(collection.root) ?? pageForSurface(collection.surface);
      if (page === null) continue;
      hits.push({
        id: `collection:${collection.id}`,
        kind: "collection",
        title: localized.title,
        path: collection.root,
        subtitle: collection.root,
        page: page.id,
      });
    }
    for (const doc of catalog.documentFields) {
      const localized = localizeDocument(doc, locale);
      if (!matches(doc.path, doc.title, doc.description, localized.title, localized.description)) continue;
      const page = pageForSurface(doc.surface);
      if (page === null) continue;
      hits.push({
        id: `document:${doc.documentSet}:${doc.documentKind}:${doc.path}`,
        kind: "document",
        title: localized.title,
        path: null,
        subtitle: `${doc.documentKind} · ${doc.path}`,
        page: page.id,
      });
    }
  }

  for (const entry of PRESENTATION_SEARCH_ENTRIES) {
    const title = t(entry.titleKey, undefined, locale);
    const sourceTitle = t(entry.titleKey, undefined, "en-US");
    if (!matches(entry.key, title, sourceTitle, ...entry.keywords)) continue;
    hits.push({
      id: `presentation:${entry.key}`,
      kind: "presentation",
      title,
      path: null,
      subtitle:
        entry.page === "shortcuts"
          ? "presentation/configs/shortcuts.toml"
          : "presentation/configs/interface.toml",
      page: entry.page,
    });
  }

  return hits.slice(0, limit);
}
