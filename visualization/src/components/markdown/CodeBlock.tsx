import { useMemo, type ReactElement } from "react";
import { t } from "../../i18n";
import { CopyButton } from "../ui/CopyButton";
import { useUiPrefs } from "../../store/uiPrefsStore";
import { highlightCodeToHtml } from "./highlightCode";
import type {
  CodeBlockFallbackProps,
  CodeBlockRegistration,
  MarkdownOrigin,
} from "./codeBlockRegistry";

/**
 * Unified fence presentation for ordinary, streaming, or parse-fallback code
 * blocks: calm smoked-obsidian / warm-paper glass slate, whisper language
 * header, muted syntax highlighting for common languages, and source copy.
 */
export function PlainCodeBlock({
  source,
  language,
}: CodeBlockFallbackProps): ReactElement {
  const normalizedLang = language?.trim() ?? "";
  const highlightedHtml = useMemo(
    () => highlightCodeToHtml(source, normalizedLang),
    [source, normalizedLang],
  );
  const codeClass = normalizedLang ? `language-${normalizedLang}` : undefined;

  return (
    <div className="md-code-wrap" data-code-lang={normalizedLang || undefined}>
      <div className="md-code-head">
        <span className="md-code-lang">{normalizedLang || "code"}</span>
        <CopyButton className="md-code-copy" label={t("common.copy")} text={() => source} />
      </div>
      <pre className="md-code-pre">
        {highlightedHtml !== null ? (
          <code
            className={codeClass}
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
        ) : (
          <code className={codeClass}>{source}</code>
        )}
      </pre>
    </div>
  );
}

/**
 * Dispatches one complete fence to its registration. A fence that is still
 * the open tail of a streaming document renders as plain source — no diagram
 * compile and no interactive card is started on partial input. A complete
 * fence whose `parse` fails renders the entry's fallback (default: plain
 * code); only a successfully parsed, complete fence mounts the rich
 * renderer (which itself waits for the viewport before heavy work).
 */
export function RegisteredCodeBlock({
  registration,
  language,
  source,
  streaming,
  origin,
}: {
  registration: CodeBlockRegistration;
  language: string;
  source: string;
  streaming: boolean;
  origin: MarkdownOrigin;
}): ReactElement {
  const { theme } = useUiPrefs();
  const parsed = useMemo(() => {
    if (registration.parse === undefined) return source;
    try {
      return registration.parse(source);
    } catch {
      return null;
    }
  }, [registration, source]);

  if (streaming) {
    return <PlainCodeBlock source={source} language={language} />;
  }
  if (parsed === null) {
    const Fallback = registration.fallback ?? PlainCodeBlock;
    return <Fallback source={source} language={language} />;
  }
  const Renderer = registration.render;
  return (
    <Renderer
      parsed={parsed}
      source={source}
      language={language}
      theme={theme}
      origin={origin}
    />
  );
}
