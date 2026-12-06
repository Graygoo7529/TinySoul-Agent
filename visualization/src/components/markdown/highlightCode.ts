import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import latex from "highlight.js/lib/languages/latex";
import markdown from "highlight.js/lib/languages/markdown";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("go", go);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("latex", latex);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("python", python);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  py: "python",
  python3: "python",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  h: "c",
  "c#": "csharp",
  cs: "csharp",
  rs: "rust",
  golang: "go",
  kt: "kotlin",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  ps1: "powershell",
  pwsh: "powershell",
  toml: "ini",
  conf: "ini",
  cfg: "ini",
  yml: "yaml",
  jsonc: "json",
  html: "xml",
  xhtml: "xml",
  svg: "xml",
  md: "markdown",
  patch: "diff",
  tex: "latex",
  tikz: "latex",
  math: "latex",
};

const PLAIN_LANGUAGES = new Set(["", "code", "text", "txt", "plain", "plaintext"]);

export function resolveHighlightLanguage(raw?: string): string | null {
  const key = (raw ?? "").trim().toLowerCase();
  if (PLAIN_LANGUAGES.has(key)) return null;
  const mapped = LANGUAGE_ALIASES[key] ?? key;
  return hljs.getLanguage(mapped) ? mapped : null;
}

/**
 * Synchronously highlights `source` into HTML spans when `language` matches a
 * registered grammar; returns `null` for plain or unknown fences so the caller
 * renders raw text without extra DOM nodes.
 */
export function highlightCodeToHtml(source: string, language?: string): string | null {
  const resolved = resolveHighlightLanguage(language);
  if (resolved === null || source === "") return null;
  try {
    return hljs.highlight(source, { language: resolved, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

const MEDIA_TYPE_LANGUAGES: Readonly<Record<string, string>> = {
  "application/json": "json",
  "application/ld+json": "json",
  "application/x-sh": "bash",
  "application/x-yaml": "yaml",
  "application/xml": "xml",
  "image/svg+xml": "xml",
  "text/css": "css",
  "text/html": "xml",
  "text/javascript": "javascript",
  "text/markdown": "markdown",
  "text/x-c": "c",
  "text/x-c++": "cpp",
  "text/x-csharp": "csharp",
  "text/x-diff": "diff",
  "text/x-go": "go",
  "text/x-java-source": "java",
  "text/x-kotlin": "kotlin",
  "text/x-python": "python",
  "text/x-rustsrc": "rust",
  "text/x-shellscript": "bash",
  "text/x-sql": "sql",
  "text/x-tex": "latex",
  "text/x-toml": "ini",
  "text/x-typescript": "typescript",
  "text/x-yaml": "yaml",
  "text/xml": "xml",
};

/** Resolve a registered highlight.js grammar from a file path, suffix, or MIME type. */
export function languageForFilename(
  pathOrSuffix: string,
  mediaType?: string,
): string | null {
  const name = (pathOrSuffix.split("/").pop() ?? pathOrSuffix).trim().toLowerCase();
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex >= 0 && dotIndex < name.length - 1) {
    const ext = name.slice(dotIndex + 1);
    const byExt = resolveHighlightLanguage(ext);
    if (byExt !== null) return byExt;
  } else if (name.startsWith(".") && name.length > 1) {
    const bySuffix = resolveHighlightLanguage(name.slice(1));
    if (bySuffix !== null) return bySuffix;
  }
  if (name === "dockerfile" || name.startsWith("dockerfile.")) return "bash";
  if (name === "makefile") return "bash";
  if (mediaType) {
    const cleanMedia = mediaType.split(";")[0]!.trim().toLowerCase();
    const mapped = MEDIA_TYPE_LANGUAGES[cleanMedia];
    if (mapped && hljs.getLanguage(mapped)) return mapped;
  }
  return null;
}

/**
 * Split highlighted HTML on `\n` while closing and reopening any active
 * `<span ...>` wrappers across line breaks so each returned line is valid,
 * self-contained HTML for line-numbered code views.
 */
export function splitHighlightedHtmlLines(html: string): string[] {
  const lines: string[] = [];
  const openSpans: string[] = [];
  let current = "";
  const tokenRe = /<span\b[^>]*>|<\/span>|\n/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(html)) !== null) {
    if (match.index > cursor) {
      current += html.slice(cursor, match.index);
    }
    const token = match[0];
    if (token === "\n") {
      if (openSpans.length > 0) {
        current += "</span>".repeat(openSpans.length);
      }
      lines.push(current);
      current = openSpans.join("");
    } else if (token === "</span>") {
      current += token;
      openSpans.pop();
    } else {
      current += token;
      openSpans.push(token);
    }
    cursor = match.index + token.length;
  }

  if (cursor < html.length) {
    current += html.slice(cursor);
  }
  if (openSpans.length > 0) {
    current += "</span>".repeat(openSpans.length);
  }
  lines.push(current);
  return lines;
}

/** Highlight `source` and return one balanced HTML string per source line. */
export function highlightLinesToHtml(
  source: string,
  language?: string | null,
): string[] | null {
  if (!language) return null;
  const html = highlightCodeToHtml(source, language);
  if (html === null) return null;
  return splitHighlightedHtmlLines(html);
}

export const SUPPORTED_CODE_LANGUAGES: readonly {
  value: string;
  label: string;
}[] = [
  { value: "", label: "Plain text" },
  { value: "python", label: "Python" },
  { value: "typescript", label: "TypeScript" },
  { value: "javascript", label: "JavaScript" },
  { value: "json", label: "JSON" },
  { value: "bash", label: "Bash / Shell" },
  { value: "powershell", label: "PowerShell" },
  { value: "rust", label: "Rust" },
  { value: "go", label: "Go" },
  { value: "cpp", label: "C / C++" },
  { value: "csharp", label: "C#" },
  { value: "java", label: "Java" },
  { value: "kotlin", label: "Kotlin" },
  { value: "sql", label: "SQL" },
  { value: "yaml", label: "YAML" },
  { value: "toml", label: "TOML / INI" },
  { value: "html", label: "HTML / XML" },
  { value: "css", label: "CSS" },
  { value: "markdown", label: "Markdown" },
  { value: "diff", label: "Diff" },
  { value: "latex", label: "LaTeX" },
  { value: "mermaid", label: "Mermaid" },
];
