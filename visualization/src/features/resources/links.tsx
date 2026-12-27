import { apiErrorCode } from "../../api/v2/errors";
import { t, useI18n, message, LocalizedText, protocolText, type UiText } from "../../i18n";
/**
 * Markdown link and image renderers (plan §21.2).
 *
 * Every Markdown instance routes its links through the ResourceRouter with
 * the instance origin: resource protocols (workspace:/home:/memory:/
 * session:/turn:trace…) and relative references become router navigation,
 * http(s) opens externally, fragment-only hrefs stay in-page anchors, and
 * anything else keeps the default anchor.
 *
 * Images dispatch on the actual read capability: workspace images load
 * through the authenticated blob client, http(s) images load normally, and
 * Home/Memory references (no blob route) render as a reference hint instead
 * of a broken embed.
 */

import {
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";
import {
  ExternalLink,
  FileQuestion,
  ImageOff,
  Loader2,
} from "lucide-react";

import { useConnectionStore } from "../../store/connectionStore";
import { useMarkdownOrigin } from "../../components/markdown/origin";
import { IconButton } from "../../components/ui/Button";
import { useWorkspaceBlobUrl } from "./blobUrl";
import {
  classifyReference,
  splitFragment,
  type ResourceOrigin,
} from "./reference";
import { openExternal, openReference } from "./router";

// ---------------------------------------------------------------------------
// Anchor renderer
// ---------------------------------------------------------------------------

type AnchorProps = AnchorHTMLAttributes<HTMLAnchorElement>;

/**
 * The `a` renderer. The href has already passed the Markdown URL transform,
 * which keeps only routable references and default-safe URLs.
 */
export function MarkdownAnchor({ href, children, ...rest }: AnchorProps) {
  const origin = useMarkdownOrigin();
  const epoch = useConnectionStore((s) => s.epoch);

  if (href === undefined || href === "") {
    // The transform stripped an unsafe URL — show the text, never a dead link.
    return <span>{children}</span>;
  }
  if (href.startsWith("#")) {
    // In-page anchor (GFM footnotes); the router is not involved.
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  }
  const kind = classifyReference(href);
  if (kind === "external") {
    return (
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault();
          openExternal(href);
        }}
        title={href}
        {...rest}
      >
        {children}
        <ExternalLink size={10} className="ml-0.5 inline -translate-y-0.5" />
      </a>
    );
  }
  if (kind === "other") {
    // Unknown protocol (mailto:, …): the transform already vetted it.
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        void openReference(epoch, href, origin);
      }}
      title={href}
      {...rest}
    >
      {children}
    </a>
  );
}

// ---------------------------------------------------------------------------
// Inline code renderer
// ---------------------------------------------------------------------------

/**
 * Inline `code` (block code is handled by the `pre` renderer). A strict
 * protocol-bearing reference gets a link control; any other code text stays
 * plain — arbitrary colon text is never linkified.
 */
export function MarkdownInlineCode({
  children,
  className,
  insidePre,
}: {
  children?: ReactNode;
  /** The fence language class (block code); forwarded to the plain element. */
  className?: string;
  insidePre: boolean;
}) {
  useI18n();
  const origin = useMarkdownOrigin();
  const epoch = useConnectionStore((s) => s.epoch);
  const text = typeof children === "string" ? children : null;
  const reference = text !== null ? text.trim() : null;
  const refKind =
    !insidePre && reference !== null ? classifyReference(reference) : "other";
  const routable = refKind !== "other" && refKind !== "relative";
  if (!routable || reference === null) {
    return <code className={className}>{children}</code>;
  }
  return (
    <code
      role="link"
      tabIndex={0}
      data-ref-kind={refKind}
      title={t("resources.openReference", { ref: reference })}
      onClick={() => void openReference(epoch, reference, origin)}
      onKeyDown={(event) => {
        if (event.key === "Enter") void openReference(epoch, reference, origin);
      }}
      className={`ref-chip-link${className ? ` ${className}` : ""}`}
    >
      {children}
    </code>
  );
}

// ---------------------------------------------------------------------------
// Image renderer
// ---------------------------------------------------------------------------

interface ImgProps {
  src?: string;
  alt?: string;
}

type ImageResolution =
  | { kind: "external"; url: string }
  | { kind: "workspace"; ref: string; day: string | null }
  | { kind: "reference"; reference: string }
  | { kind: "invalid"; reason: UiText };

/** Decide how an image source can be read, resolving via API-18 if needed. */
async function resolveImageSource(
  src: string,
  origin: ResourceOrigin,
): Promise<ImageResolution> {
  const kind = classifyReference(src);
  if (kind === "external") return { kind: "external", url: src };
  if (kind === "workspace") {
    const { resource } = splitFragment(src);
    if (resource === "workspace:") {
      return { kind: "reference", reference: src };
    }
    if (origin.day !== undefined || origin.turnId === undefined) {
      return { kind: "workspace", ref: resource, day: origin.day ?? null };
    }
  }
  if (kind === "home" || kind === "memory" || kind === "memory-dynamic") {
    // Home/Memory expose no blob route; keep the reference visible.
    return { kind: "reference", reference: src };
  }
  if (kind === "relative" || kind === "workspace-archive" || kind === "workspace") {
    if (kind === "relative" && !origin.ref) {
      return {
        kind: "invalid",
        reason: message("resources.relativeImageOrigin"),
      };
    }
    const clients = useConnectionStore.getState().clients;
    if (clients === null) {
      return { kind: "invalid", reason: message("resources.notConnected") };
    }
    try {
      const resolved = await clients.resources.resolve({
        ref: src,
        origin_ref: kind === "relative" ? origin.ref : undefined,
        day: origin.day,
        turn_id: origin.turnId,
        view: origin.homeView,
      });
      const link =
        typeof resolved.locator.ref === "string" ? resolved.locator.ref : null;
      if (link !== null && link.startsWith("workspace:")) {
        const { resource } = splitFragment(link);
        if (resource === "workspace:") {
          return { kind: "reference", reference: src };
        }
        const day =
          typeof resolved.locator.day === "string" && resolved.locator.day !== ""
            ? resolved.locator.day
            : null;
        return { kind: "workspace", ref: resource, day };
      }
      return { kind: "reference", reference: link ?? src };
    } catch (error) {
      const code = apiErrorCode(error);
      const localized = code !== null ? protocolText(code) : undefined;
      return {
        kind: "invalid",
        reason:
          localized ?? (error instanceof Error ? error.message : String(error)),
      };
    }
  }
  return { kind: "invalid", reason: message("resources.imageUnreadable") };
}

/** The `img` renderer: media by capability, never a guessed URL. */
export function MarkdownImage({ src, alt }: ImgProps) {
  const { t } = useI18n();
  const origin = useMarkdownOrigin();
  const epoch = useConnectionStore((s) => s.epoch);
  const [resolution, setResolution] = useState<ImageResolution | null>(null);
  const [failed, setFailed] = useState<UiText | null>(null);

  useEffect(() => {
    setResolution(null);
    setFailed(null);
    if (src === undefined || src === "") {
      setFailed(message("resources.imageReferenceEmpty"));
      return;
    }
    let cancelled = false;
    void resolveImageSource(src, origin).then((value) => {
      if (!cancelled) setResolution(value);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch, src, origin.ref, origin.day, origin.turnId, origin.homeView]);

  if (failed !== null) {
    return <ImageHint alt={alt} detail={failed} />;
  }
  if (resolution === null) {
    return (
      <span className="my-2 inline-flex items-center gap-2 rounded-lg border border-line bg-bg-elev px-3 py-2 text-[12px] text-fg-faint">
        <Loader2 size={13} className="animate-spin-slow" />
        {t("resources.loadingImage")}</span>
    );
  }
  switch (resolution.kind) {
    case "external":
      return (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
        <img
          src={resolution.url}
          alt={alt ?? ""}
          onError={() => setFailed(message("resources.imageLoadFailed"))}
        />
      );
    case "workspace":
      return <WorkspaceImage resourceRef={resolution.ref} day={resolution.day} alt={alt} />;
    case "reference":
      return (
        <ReferenceImageHint epoch={epoch} reference={resolution.reference} alt={alt} origin={origin} />
      );
    case "invalid":
      return <ImageHint alt={alt} detail={resolution.reason} />;
  }
}

/** An embedded workspace image through the authenticated blob client. */
function WorkspaceImage({
  resourceRef,
  day,
  alt,
}: {
  resourceRef: string;
  day: string | null;
  alt?: string;
}) {
  const { t } = useI18n();
  const blob = useWorkspaceBlobUrl(resourceRef, day);
  if (blob.error !== null) {
    return <ImageHint alt={alt} detail={blob.error} reference={resourceRef} />;
  }
  if (blob.url === null) {
    return (
      <span className="my-2 inline-flex items-center gap-2 rounded-lg border border-line bg-bg-elev px-3 py-2 text-[12px] text-fg-faint">
        <Loader2 size={13} className="animate-spin-slow" />
        {t("resources.loadingImage")}</span>
    );
  }
  return <img src={blob.url} alt={alt ?? ""} />;
}

/**
 * A resource without a blob route (Home/Memory, or an unresolved owner):
 * shown as a reference with an open affordance, never a fake embed.
 */
function ReferenceImageHint({
  epoch,
  reference,
  alt,
  origin,
}: {
  epoch: number;
  reference: string;
  alt?: string;
  origin: ResourceOrigin;
}) {
  const { t } = useI18n();
  return (
    <span className="my-2 flex items-center gap-2 rounded-lg border border-line bg-bg-elev px-3 py-2 text-[12px] text-fg-muted">
      <ImageOff size={13} className="shrink-0 text-fg-faint" />
      <span className="min-w-0 flex-1 truncate" title={reference}>
        {alt || reference}
      </span>
      <span className="shrink-0 text-fg-faint">{t("resources.notEmbeddable")}</span>
      <IconButton
        label={t("resources.open")}
        className="h-6 w-6"
        onClick={() => void openReference(epoch, reference, origin)}
      >
        <ExternalLink size={12} />
      </IconButton>
    </span>
  );
}

/** A failed/unreadable image keeps alt text and reason visible. */
function ImageHint({
  alt,
  detail,
  reference,
}: {
  alt?: string;
  detail: UiText;
  reference?: string;
}) {
  return (
    <span className="my-2 flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-warning">
      <FileQuestion size={13} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate" title={reference ?? alt}>
        {alt || reference || "Image"}
      </span>
      <span className="min-w-0 break-words">
        <LocalizedText value={detail} />
      </span>
    </span>
  );
}
