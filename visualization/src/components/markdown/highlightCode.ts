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
