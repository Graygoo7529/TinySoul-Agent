import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import ReactMarkdown, {
  defaultUrlTransform,
  type ExtraProps,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { resolveCodeBlock, type MarkdownOrigin } from "./codeBlockRegistry";
import { MarkdownRenderContext, type MarkdownRenderContextValue } from "./origin";
import { PlainCodeBlock, RegisteredCodeBlock } from "./CodeBlock";
import { markdownFromSelection } from "./selectionCopy";
import {
  MarkdownAnchor,
  MarkdownImage,
  MarkdownInlineCode,
} from "../../features/resources/links";
import { classifyReference } from "../../features/resources/reference";
import {
  headingSlugByLine,
  splitFrontmatter,
} from "../../features/workspace/outlineModel";
import "./blocks/builtinBlocks";

/**
 * Shared Markdown renderer.
 *
 * Used for final answers in the chat view, workspace document previews,
 * background content, and any model-produced prose. Styled by the `.md-body`
 * rules in the global stylesheet; GFM enabled (tables, task lists,
 * strikethrough, autolinks); math via remark-math + KaTeX (`$inline$`,
 * `$$display$$`, `\(...\)` / `\[...\]`).
 *
 * Fenced code blocks go through the CodeBlockRegistry (plan §21.1): a
 * registered language (mermaid/flowchart/tikz/json/math, …) mounts
 * its renderer with the fence source, the page theme and this instance's
 * origin; unregistered or unlabeled fences render through PlainCodeBlock
 * with a unified micro-crystal slate, language tag, and copy action. A fence
 * that is still the open tail of a streaming document renders as plain source
 * until it closes.
 *
 * Links and images go through the ResourceRouter (plan §21.2): the URL
 * transform keeps the resource protocols and relative references intact for
 * the renderers (everything else falls back to the default safe transform),
 * and the a/img renderers route clicks through the instance origin. Inline
 * code that strictly is a resource reference gets a resourceRef control; arbitrary
 * colon text never does.
 */

/** URL transform: resource protocols survive for the ResourceRouter. */
function markdownUrlTransform(url: string): string {
  return classifyReference(url) === "other" ? defaultUrlTransform(url) : url;
}

/** Set while rendering the default `pre` branch: inline-code stays plain. */
const InsidePreContext = createContext(false);

export function Markdown({
  children,
  className = "",
  origin,
  density = "normal",
  ref,
}: {
  children: string;
  className?: string;
  /** Reading context for interactive blocks and resourceRef routing. */
  origin?: MarkdownOrigin;
  /** "compact" tightens size/weight/rhythm as one set for live/trace/panels. */
  density?: "normal" | "compact";
  /** Forwarded to the .md-body root (e.g. truncation measurement). */
  ref?: Ref<HTMLDivElement>;
}) {
  // Normalize to the primitive fields so an inline `origin={{view}}` literal
  // at the call site does not churn the context identity on every render
  // (streaming answers re-render this component per typewriter tick).
  const view = origin?.view;
  const resourceRef = origin?.ref;
  const day = origin?.day;
  const turnId = origin?.turnId;
  const homeView = origin?.homeView;
  const { body, bodyStartLine } = useMemo(
    () => splitFrontmatter(children),
    [children],
  );
  const lineOffset = bodyStartLine - 1;
  const context = useMemo<MarkdownRenderContextValue>(
    () => ({
      origin: { view, ref: resourceRef, day, turnId, homeView },
      unclosedFenceLine: findUnclosedFenceLine(body),
    }),
    [view, resourceRef, day, turnId, homeView, body],
  );
  const slugByLine = useMemo(() => headingSlugByLine(children), [children]);
  const headingComponents = useMemo(
    () => ({
      h1: createMarkdownHeading("h1", slugByLine, lineOffset),
      h2: createMarkdownHeading("h2", slugByLine, lineOffset),
      h3: createMarkdownHeading("h3", slugByLine, lineOffset),
      h4: createMarkdownHeading("h4", slugByLine, lineOffset),
      h5: createMarkdownHeading("h5", slugByLine, lineOffset),
      h6: createMarkdownHeading("h6", slugByLine, lineOffset),
    }),
    [slugByLine, lineOffset],
  );
  return (
    <div
      ref={ref}
      className={`md-body ${density === "compact" ? "md-compact " : ""}${className}`}
      onCopy={(event) => {
        const markdown = markdownFromSelection(event.currentTarget);
        if (markdown === null) return;
        event.clipboardData.setData("text/plain", markdown);
        event.preventDefault();
      }}
    >
      <MarkdownRenderContext.Provider value={context}>
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkMath]}
          rehypePlugins={[rehypeKatex]}
          urlTransform={markdownUrlTransform}
          components={{
            ...headingComponents,
            pre: MarkdownPreBlock,
            a: MarkdownAnchor,
            img: MarkdownImgRenderer,
            code: MarkdownCodeRenderer,
          }}
        >
          {body}
        </ReactMarkdown>
      </MarkdownRenderContext.Provider>
    </div>
  );
}

type HeadingTag = "h1" | "h2" | "h3" | "h4" | "h5" | "h6";

function createMarkdownHeading(
  Tag: HeadingTag,
  slugByLine: ReadonlyMap<number, string>,
  lineOffset = 0,
) {
  return function MarkdownHeading({
    children,
    node,
  }: {
    children?: ReactNode;
    node?: ExtraProps["node"];
  }): ReactElement {
    const rawLine = node?.position?.start.line;
    const startLine = rawLine !== undefined ? rawLine + lineOffset : undefined;
    const slug = startLine !== undefined ? slugByLine.get(startLine) : undefined;
    return (
      <Tag
        data-heading-slug={slug}
        data-heading-line={startLine}
      >
        {children}
      </Tag>
    );
  };
}

/**
 * The trailing unclosed fence of a streaming document, if one exists. Only
 * the last block can be unclosed — an open fence consumes everything up to
 * the end of the document. Returns the 1-based line of its opening fence so
 * the block renderer can match it against the hast node position.
 */
export function findUnclosedFenceLine(source: string): number | null {
  const lines = source.split("\n");
  let open: { char: string; length: number; line: number } | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[index]!);
    if (match === null) continue;
    const fence = match[1]!;
    const rest = match[2]!;
    if (open === null) {
      // A backtick fence whose info string contains a backtick is not a fence.
      if (fence[0] === "`" && rest.includes("`")) continue;
      open = { char: fence[0]!, length: fence.length, line: index + 1 };
    } else if (
      fence[0] === open.char &&
      fence.length >= open.length &&
      rest.trim() === ""
    ) {
      open = null;
    }
  }
  return open === null ? null : open.line;
}

/**
 * The `pre` renderer: fenced code blocks arrive as <pre><code
 * className="language-…">source</code></pre>. Registered languages dispatch
 * to the registry; unregistered or unlabeled fences render via PlainCodeBlock.
 * Inline code never passes through here (it has no `pre` wrapper).
 */
function MarkdownPreBlock({
  children,
  node,
}: {
  children?: ReactNode;
  node?: ExtraProps["node"];
}): ReactElement {
  const context = useContext(MarkdownRenderContext);
  const code = extractCodeChild(children);
  if (code === null) return <DefaultPre>{children}</DefaultPre>;
  const language = /language-([^\s]+)/.exec(code.className ?? "")?.[1] ?? "";
  const registration = language !== "" ? resolveCodeBlock(language) : null;
  if (registration === null) {
    return <PlainCodeBlock source={code.source} language={language} />;
  }
  const streaming =
    context.unclosedFenceLine !== null &&
    node?.position?.start.line === context.unclosedFenceLine;
  return (
    <RegisteredCodeBlock
      registration={registration}
      language={language}
      source={code.source}
      streaming={streaming}
      origin={context.origin}
    />
  );
}

/** Default `pre` rendering; marks block code for the code renderer. */
function DefaultPre({ children }: { children?: ReactNode }): ReactElement {
  return (
    <InsidePreContext.Provider value={true}>
      <pre>{children}</pre>
    </InsidePreContext.Provider>
  );
}

/** The `code` renderer: block code stays plain; inline code may route. */
function MarkdownCodeRenderer({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}): ReactElement {
  const insidePre = useContext(InsidePreContext);
  return (
    <MarkdownInlineCode insidePre={insidePre} className={className}>
      {children}
    </MarkdownInlineCode>
  );
}

/** The `img` renderer (props narrowed by the ResourceRouter component). */
function MarkdownImgRenderer(props: {
  src?: string;
  alt?: string;
}): ReactElement {
  return <MarkdownImage src={props.src} alt={props.alt} />;
}

/** The code child of a `pre`, flattened to its plain source text. */
function extractCodeChild(
  children: ReactNode,
): { className?: string; source: string } | null {
  const array = Children.toArray(children);
  if (array.length !== 1) return null;
  const element = array[0];
  // The components map replaces the `code` tag with MarkdownCodeRenderer, so
  // the pre child arrives as that component element, not the "code" string.
  if (
    !isValidElement(element) ||
    (element.type !== "code" && element.type !== MarkdownCodeRenderer)
  ) {
    return null;
  }
  const props = element.props as { className?: string; children?: ReactNode };
  const source = flattenText(props.children);
  if (source === null) return null;
  return { className: props.className, source };
}

function flattenText(node: ReactNode): string | null {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) {
    let out = "";
    for (const child of node) {
      const text = flattenText(child);
      if (text === null) return null;
      out += text;
    }
    return out;
  }
  return null;
}
