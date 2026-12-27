/**
 * Pure structural outline & editorial metrics extraction for Workspace resources.
 *
 * - Markdown (`text/markdown`, `.md`, `.markdown`): CommonMark ATX & Setext
 *   headings (skipping fenced code blocks and `$$` display math blocks) with
 *   Unicode heading slugs matching backend `tinysoul/kernel/retrieval/disclosure.py`
 *   1:1 (`#design-goals`, `#原则`, duplicate `-1` suffixes).
 * - Code & structured config files (`.py`, `.ts`/`.tsx`/`.js`/`.jsx`, `.rs`,
 *   `.go`, `.toml`, `.json`): lightweight zero-AST symbol outline mapped to
 *   1-based line numbers (`#L42`).
 * - Document telemetry: mixed CJK + Latin/numeric editorial word count and
 *   line count for the bottom-right Workspace companion dock.
 */

export type WorkspaceOutlineMode = "markdown" | "symbols" | "unsupported";

export interface WorkspaceOutlineItem {
  /** Stable unique key within the document. */
  id: string;
  /** Human-readable label stripped of raw Markdown formatting tokens. */
  title: string;
  /** Normalized visual indent tier (`0..3`). */
  depth: number;
  /** 1-based source line number. */
  line: number;
  /** Markdown heading level (`1..6`) when `kind === "heading"`. */
  level?: number;
  /** Backend-aligned heading slug (empty only when a heading has zero `\w` chars). */
  slug?: string;
  /** 0-based index among Markdown headings (for WYSIWYG TipTap DOM lookup). */
  headingIndex?: number;
  /** Short symbol kind badge for code/config files (`class`, `def`, `fn`, `section`, …). */
  badge?: string;
  /** Fragment portion (without `#`) used when copying `workspace:<path>#<fragment>`. */
  refFragment: string;
}

export interface WorkspaceOutlineResult {
  mode: WorkspaceOutlineMode;
  items: WorkspaceOutlineItem[];
}

export interface DocumentStats {
  /** Mixed CJK characters + non-CJK words. */
  words: number;
  /** 1-based line count (`0` when empty). */
  lines: number;
  /** Raw UTF-16 code unit count. */
  chars: number;
  /** True when the file is Markdown or plain prose rather than code/config. */
  isProse: boolean;
}

const CJK_CHAR_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const NON_CJK_WORD_RE = /[\p{L}\p{N}]+(?:[.'’-][\p{L}\p{N}]+)*/gu;

/** Compute the exact heading slug used by backend `disclosure.fragment_range`. */
export function computeMarkdownHeadingSlug(
  rawInlineTitle: string,
  occurrences: Map<string, number>,
): string {
  const slug = rawInlineTitle
    .replace(/[^\p{L}\p{N}_\s-]/gu, "")
    .trim()
    .toLowerCase()
    .replace(/ /g, "-");
  const repeat = occurrences.get(slug) ?? 0;
  occurrences.set(slug, repeat + 1);
  if (slug === "") return "";
  return repeat > 0 ? `${slug}-${repeat}` : slug;
}

/** Strip inline Markdown punctuation for clean sidebar display labels. */
export function cleanMarkdownHeadingTitle(raw: string): string {
  const cleaned = raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned !== "" ? cleaned : raw.trim();
}

function isNonParagraphSetextCandidate(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === "") return true;
  if (/^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|\$\$)/.test(line)) return true;
  if (/^ {0,3}(?:[-*+][ \t]|\d+[.)][ \t])/.test(line)) return true;
  if (/^ {0,3}(?:[-*_][ \t]*){3,}$/.test(line)) return true;
  if (/^ {0,3}\|/.test(line)) return true;
  return false;
}

export interface ParsedMarkdownHeading {
  line: number;
  level: number;
  rawTitle: string;
  title: string;
  slug: string;
  headingIndex: number;
}

export interface SplitFrontmatterResult {
  /** Raw leading YAML frontmatter block including closing `---` (and its trailing newline if present), or null. */
  frontmatter: string | null;
  /** Document body after the frontmatter block (or the full source when `frontmatter === null`). */
  body: string;
  /** 1-based line number in the original source where `body` begins (`1` when `frontmatter === null`). */
  bodyStartLine: number;
}

function isLikelyYamlFrontmatter(inner: string): boolean {
  const lines = inner.split(/\r?\n/);
  // Trim trailing empty line immediately before closing `---`.
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  if (lines.length === 0) return true; // Explicit empty `---\n---` frontmatter.
  let hasMappingKey = false;
  let seenStructure = false;
  for (const line of lines) {
    if (/^[ \t]*$/.test(line)) continue;
    // Markdown ATX headings (`# Title`, `## Subtitle`) inside `--- ... ---`
    // indicate a horizontal-rule section rather than YAML metadata; allow
    // indented `#` YAML comments or top-level `#` comments only once YAML
    // keys are present (or before the first key if not followed by prose).
    if (/^[ \t]*#/.test(line)) continue;
    if (/^[ \t]*(?:[A-Za-z0-9_.-]+|["'][^"']+["'])[ \t]*:(?:[ \t]|$)/.test(line)) {
      hasMappingKey = true;
      seenStructure = true;
      continue;
    }
    if (seenStructure && /^[ \t]*-(?:[ \t]|$)/.test(line)) {
      continue;
    }
    if (seenStructure && /^[ \t]{2,}\S/.test(line)) {
      continue;
    }
    return false;
  }
  return hasMappingKey;
}

/**
 * Isolate a leading YAML frontmatter block (`---\n...\n---`) without altering
 * line numbers in the remaining body. Prevents `key: value\n---` from being
 * misparsed as a CommonMark Setext `<h2>` and protects frontmatter during
 * WYSIWYG editing round-trips, without swallowing ordinary Markdown horizontal
 * rule (`---`) sections.
 */
export function splitFrontmatter(source: string): SplitFrontmatterResult {
  if (!/^---[ \t]*\r?\n/.test(source)) {
    return { frontmatter: null, body: source, bodyStartLine: 1 };
  }
  const openEnd = source.indexOf("\n") + 1;
  const rest = source.slice(openEnd);
  const closeMatch = /^---[ \t]*(?:\r?\n|$)/m.exec(rest);
  if (closeMatch === null) {
    return { frontmatter: null, body: source, bodyStartLine: 1 };
  }
  const inner = rest.slice(0, closeMatch.index);
  if (!isLikelyYamlFrontmatter(inner)) {
    return { frontmatter: null, body: source, bodyStartLine: 1 };
  }
  const cutOffset = openEnd + closeMatch.index + closeMatch[0].length;
  const frontmatter = source.slice(0, cutOffset);
  const body = source.slice(cutOffset);
  let newlines = 0;
  for (let i = 0; i < frontmatter.length; i += 1) {
    if (frontmatter.charCodeAt(i) === 10) newlines += 1;
  }
  return { frontmatter, body, bodyStartLine: newlines + 1 };
}

/** Recombine an untouched frontmatter block with an updated Markdown body. */
export function reattachFrontmatter(
  frontmatter: string | null,
  body: string,
): string {
  if (frontmatter === null) return body;
  if (frontmatter.endsWith("\n")) return `${frontmatter}${body}`;
  return body === "" ? frontmatter : `${frontmatter}\n${body}`;
}

/**
 * Parse CommonMark ATX and Setext headings while skipping leading YAML
 * frontmatter, fenced code blocks, and `$$` display math blocks. Shared by
 * `Markdown.tsx` and `WorkspaceOutlinePanel`.
 */
export function parseMarkdownHeadings(source: string): ParsedMarkdownHeading[] {
  if (source === "") return [];
  const { body, bodyStartLine } = splitFrontmatter(source);
  if (body === "") return [];
  const lines = body.split(/\r?\n/);
  const rawEntries: Array<{ line: number; level: number; rawTitle: string }> = [];
  const lineOffset = bodyStartLine - 1;

  let openFence: { char: string; length: number } | null = null;
  let inMathBlock = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;

    // Fenced code blocks (``` or ~~~)
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch !== null) {
      const fence = fenceMatch[1]!;
      const rest = fenceMatch[2]!;
      if (openFence === null && !inMathBlock) {
        if (!(fence[0] === "`" && rest.includes("`"))) {
          openFence = { char: fence[0]!, length: fence.length };
          continue;
        }
      } else if (
        openFence !== null &&
        fence[0] === openFence.char &&
        fence.length >= openFence.length &&
        rest.trim() === ""
      ) {
        openFence = null;
        continue;
      }
    }
    if (openFence !== null) continue;

    // Multi-line `$$` math blocks
    if (/^ {0,3}\$\$[ \t]*$/.test(line)) {
      inMathBlock = !inMathBlock;
      continue;
    }
    if (inMathBlock) continue;

    // ATX heading: `# Heading` .. `###### Heading`
    const atx = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$/.exec(line);
    if (atx !== null) {
      const hashes = atx[1]!;
      const afterHashes = line.slice(line.indexOf(hashes) + hashes.length);
      if (afterHashes === "" || /^[ \t]/.test(afterHashes)) {
        const rawTitle = (atx[2] ?? "").trim();
        if (rawTitle !== "") {
          rawEntries.push({
            line: lineOffset + i + 1,
            level: hashes.length,
            rawTitle,
          });
        }
        continue;
      }
    }

    // Setext heading: single paragraph line followed by `===` or `---`
    if (i + 1 < lines.length && !isNonParagraphSetextCandidate(line)) {
      const nextLine = lines[i + 1]!;
      const setext = /^ {0,3}(=+|-+)[ \t]*$/.exec(nextLine);
      if (setext !== null) {
        rawEntries.push({
          line: lineOffset + i + 1,
          level: setext[1]![0] === "=" ? 1 : 2,
          rawTitle: line.trim(),
        });
        i += 1;
      }
    }
  }

  const occurrences = new Map<string, number>();
  return rawEntries.map((entry, headingIndex) => ({
    line: entry.line,
    level: entry.level,
    rawTitle: entry.rawTitle,
    title: cleanMarkdownHeadingTitle(entry.rawTitle),
    slug: computeMarkdownHeadingSlug(entry.rawTitle, occurrences),
    headingIndex,
  }));
}

/** Fast lookup map `1-based startLine -> slug` for `Markdown.tsx` heading DOM attributes. */
export function headingSlugByLine(source: string): ReadonlyMap<number, string> {
  const headings = parseMarkdownHeadings(source);
  const map = new Map<number, string>();
  for (const heading of headings) {
    if (heading.slug !== "") {
      map.set(heading.line, heading.slug);
    }
  }
  return map;
}

/** True when a Workspace manifest record represents a Markdown document. */
export function isMarkdownResource(record: {
  kind: string;
  media_type: string;
  suffix: string;
}): boolean {
  if (record.kind === "directory") return false;
  const suffix = record.suffix.toLowerCase();
  return (
    record.media_type === "text/markdown" ||
    suffix === ".md" ||
    suffix === ".markdown"
  );
}

/**
 * Extract the cleaned title of the first level-1 (`#` or Setext `===`)
 * Markdown heading, skipping fenced code blocks and `$$` display math blocks.
 * Returns `null` when the document has no level-1 heading.
 */
export function extractFirstLevel1Heading(markdown: string): string | null {
  if (markdown === "") return null;
  const first = parseMarkdownHeadings(markdown).find((h) => h.level === 1);
  return first?.title ?? null;
}

type CodeFamily = "python" | "ts" | "rust" | "go" | "toml" | "json" | null;

function detectCodeFamily(suffix: string, mediaType: string): CodeFamily {
  const ext = suffix.toLowerCase();
  const media = mediaType.toLowerCase();
  if (ext === ".py" || ext === ".pyi" || media.includes("python")) return "python";
  if (
    ext === ".ts" ||
    ext === ".tsx" ||
    ext === ".js" ||
    ext === ".jsx" ||
    ext === ".mjs" ||
    ext === ".cjs" ||
    media.includes("javascript") ||
    media.includes("typescript")
  ) {
    return "ts";
  }
  if (ext === ".rs" || media.includes("rust")) return "rust";
  if (ext === ".go") return "go";
  if (ext === ".toml" || media.includes("toml")) return "toml";
  if (ext === ".json" || media === "application/json") return "json";
  return null;
}

function extractCodeSymbols(source: string, family: Exclude<CodeFamily, null>): WorkspaceOutlineItem[] {
  const lines = source.split(/\r?\n/);
  const items: WorkspaceOutlineItem[] = [];

  if (family === "python") {
    let tripleQuote: '"""' | "'''" | null = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (tripleQuote !== null) {
        if (line.includes(tripleQuote)) tripleQuote = null;
        continue;
      }
      const match = /^([ \t]*)(?:async[ \t]+)?(class|def)[ \t]+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (match !== null) {
        const indent = match[1]!.replace(/\t/g, "    ").length;
        if (indent <= 8) {
          const kind = match[2]!;
          const name = match[3]!;
          const lineNo = i + 1;
          items.push({
            id: `sym-${lineNo}`,
            title: name,
            depth: indent === 0 ? 0 : indent <= 4 ? 1 : 2,
            line: lineNo,
            badge: kind,
            refFragment: `L${lineNo}`,
          });
        }
      }
      for (const delim of ['"""', "'''"] as const) {
        const count = line.split(delim).length - 1;
        if (count % 2 === 1) {
          tripleQuote = delim;
          break;
        }
      }
    }
    return items;
  }

  if (family === "ts") {
    let inBlockComment = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (inBlockComment) {
        if (line.includes("*/")) inBlockComment = false;
        continue;
      }
      if (/^[ \t]*\/\*/.test(line) && !line.includes("*/")) {
        inBlockComment = true;
        continue;
      }
      if (/^[ \t]*\/\//.test(line)) continue;

      const decl =
        /^([ \t]{0,4})(?:export[ \t]+)?(?:default[ \t]+)?(?:abstract[ \t]+)?(?:declare[ \t]+)?(?:async[ \t]+)?(interface|type|enum|class|function)[ \t]+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(
          line,
        );
      if (decl !== null) {
        const indent = decl[1]!.replace(/\t/g, "  ").length;
        const kind = decl[2]!;
        const name = decl[3]!;
        const lineNo = i + 1;
        items.push({
          id: `sym-${lineNo}`,
          title: name,
          depth: indent > 0 ? 1 : 0,
          line: lineNo,
          badge: kind === "function" ? "fn" : kind,
          refFragment: `L${lineNo}`,
        });
        continue;
      }

      const exportedConst =
        /^export[ \t]+(?:const|let)[ \t]+([A-Za-z_$][A-Za-z0-9_$]*)[ \t]*[:=]/.exec(line);
      if (exportedConst !== null) {
        const lineNo = i + 1;
        items.push({
          id: `sym-${lineNo}`,
          title: exportedConst[1]!,
          depth: 0,
          line: lineNo,
          badge: "const",
          refFragment: `L${lineNo}`,
        });
      }
    }
    return items;
  }

  if (family === "rust") {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      if (/^[ \t]*\/\//.test(line)) continue;
      const match =
        /^([ \t]{0,4})(?:pub(?:\([^)]*\))?[ \t]+)?(?:async[ \t]+|unsafe[ \t]+|const[ \t]+)?(mod|struct|enum|trait|type|fn|impl)\b(?:[ \t]*<[^>]+>)?[ \t]+([A-Za-z_][A-Za-z0-9_:]*)/.exec(
          line,
        );
      if (match !== null) {
        const indent = match[1]!.replace(/\t/g, "    ").length;
        const lineNo = i + 1;
        items.push({
          id: `sym-${lineNo}`,
          title: match[3]!,
          depth: indent > 0 ? 1 : 0,
          line: lineNo,
          badge: match[2]!,
          refFragment: `L${lineNo}`,
        });
      }
    }
    return items;
  }

  if (family === "go") {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const match =
        /^(type|func)[ \t]+(?:\([^)]+\)[ \t]*)?([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (match !== null) {
        const lineNo = i + 1;
        items.push({
          id: `sym-${lineNo}`,
          title: match[2]!,
          depth: 0,
          line: lineNo,
          badge: match[1]!,
          refFragment: `L${lineNo}`,
        });
      }
    }
    return items;
  }

  if (family === "toml") {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const match = /^[ \t]*(\[\[?([^\]#]+)\]?\])[ \t]*(?:#.*)?$/.exec(line);
      if (match !== null) {
        const rawHeader = match[1]!;
        const inner = match[2]!.trim();
        const dots = inner.split(".").length - 1;
        const lineNo = i + 1;
        items.push({
          id: `sym-${lineNo}`,
          title: rawHeader,
          depth: Math.min(2, dots),
          line: lineNo,
          refFragment: `L${lineNo}`,
        });
      }
    }
    return items;
  }

  // JSON: top-level & second-level object keys with exact line numbers
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const match = /^([ \t]{1,4})"([^"\\]*(?:\\.[^"\\]*)*)"[ \t]*:/.exec(line);
    if (match !== null) {
      const indent = match[1]!.replace(/\t/g, "  ").length;
      if (indent <= 4) {
        const lineNo = i + 1;
        items.push({
          id: `sym-${lineNo}`,
          title: match[2]!,
          depth: indent <= 2 ? 0 : 1,
          line: lineNo,
          badge: "key",
          refFragment: `L${lineNo}`,
        });
      }
    }
  }
  return items;
}

/** Extract the structured outline of a text Workspace resource. */
export function extractWorkspaceOutline(params: {
  text: string;
  isMarkdown: boolean;
  suffix: string;
  mediaType: string;
}): WorkspaceOutlineResult {
  if (params.isMarkdown) {
    const headings = parseMarkdownHeadings(params.text);
    if (headings.length === 0) {
      return { mode: "markdown", items: [] };
    }
    const minLevel = headings.reduce(
      (min, h) => Math.min(min, h.level),
      headings[0]!.level,
    );
    const items: WorkspaceOutlineItem[] = headings.map((h) => ({
      id: `heading-${h.line}`,
      title: h.title,
      depth: Math.min(3, Math.max(0, h.level - minLevel)),
      line: h.line,
      level: h.level,
      slug: h.slug,
      headingIndex: h.headingIndex,
      refFragment: h.slug !== "" ? h.slug : `L${h.line}`,
    }));
    return { mode: "markdown", items };
  }

  const family = detectCodeFamily(params.suffix, params.mediaType);
  if (family === null) {
    return { mode: "unsupported", items: [] };
  }
  return {
    mode: "symbols",
    items: extractCodeSymbols(params.text, family),
  };
}

/**
 * Fast `O(N)` mixed CJK + Latin/numeric word count and line count for the
 * Workspace bottom-right companion dock.
 */
export function measureDocumentStats(params: {
  text: string;
  isMarkdown: boolean;
  suffix: string;
  mediaType: string;
}): DocumentStats {
  const { text, isMarkdown, suffix, mediaType } = params;
  const ext = suffix.toLowerCase();
  const isProse =
    isMarkdown ||
    ext === ".txt" ||
    ext === ".rst" ||
    ext === ".org" ||
    mediaType.toLowerCase() === "text/plain";

  if (text === "") {
    return { words: 0, lines: 0, chars: 0, isProse };
  }

  let newlines = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) newlines += 1;
  }
  const lines =
    text.charCodeAt(text.length - 1) === 10 ? Math.max(1, newlines) : newlines + 1;

  const cjkCount = text.match(CJK_CHAR_RE)?.length ?? 0;
  const nonCjkCount =
    text.replace(CJK_CHAR_RE, " ").match(NON_CJK_WORD_RE)?.length ?? 0;

  return {
    words: cjkCount + nonCjkCount,
    lines,
    chars: text.length,
    isProse,
  };
}
