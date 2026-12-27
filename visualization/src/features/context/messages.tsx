/**
 * Rendering of installed segment body messages (API-09
 * `messages[{message_index, message}]`).
 *
 * The `message` value keeps TinySoul's provider-neutral semantics
 * (`role`/`label`/`parts`); text parts render as Markdown, redacted `image` /
 * `image_url` parts render as micro-crystal payload chips, and other parts or
 * unknown shapes fall back to a collapsed JSON view — never dropped.
 */

import type { ReactElement } from "react";
import { Image as ImageIcon } from "lucide-react";

import type { ContextMessage, JsonObject, JsonValue } from "../../api/v2/types";
import { Badge } from "../../components/ui/Badge";
import { JsonTree } from "../../components/ui/JsonTree";
import { Markdown } from "../../components/markdown/Markdown";
import { formatRedactedImageSummary } from "../trace/panels/modelCallMessages";

function isRecord(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface MessageView {
  role: string | null;
  label: string | null;
  /** Text parts in declared order. */
  texts: string[];
  /** Redacted image payload descriptors (`type === "image" | "image_url"`). */
  images: JsonObject[];
  /** Other non-text parts, kept raw. */
  extras: JsonValue[];
}

/** Narrow the dynamic message value; null means "unknown shape". */
export function narrowMessage(message: JsonValue): MessageView | null {
  if (typeof message === "string") {
    return { role: null, label: null, texts: [message], images: [], extras: [] };
  }
  if (!isRecord(message)) return null;
  const role = typeof message.role === "string" ? message.role : null;
  const label = typeof message.label === "string" ? message.label : null;
  const texts: string[] = [];
  const images: JsonObject[] = [];
  const extras: JsonValue[] = [];
  if (Array.isArray(message.parts)) {
    for (const part of message.parts) {
      if (
        isRecord(part) &&
        part.type === "text" &&
        typeof part.text === "string"
      ) {
        texts.push(part.text);
      } else if (
        isRecord(part) &&
        (part.type === "image" || part.type === "image_url")
      ) {
        images.push(part);
      } else {
        extras.push(part);
      }
    }
  } else if (typeof message.text === "string") {
    texts.push(message.text);
  } else {
    return null;
  }
  return { role, label, texts, images, extras };
}

export function MessageList({ items }: { items: ContextMessage[] }): ReactElement {
  return (
    <div className="space-y-2">
      {items.map((item) => (
        <MessageCard key={item.message_index} item={item} />
      ))}
    </div>
  );
}

function MessageCard({ item }: { item: ContextMessage }): ReactElement {
  const view = narrowMessage(item.message);
  return (
    <div className="rounded-lg border border-line bg-bg-elev px-3 py-2.5">
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-[11px] font-medium text-fg-faint">
          #{item.message_index}
        </span>
        {view?.role && <Badge tone="blue">{view.role}</Badge>}
        {view?.label && <Badge>{view.label}</Badge>}
      </div>
      {view === null ? (
        <JsonTree value={item.message} defaultExpanded={false} />
      ) : (
        <div className="space-y-1.5">
          {view.texts.map((text, index) => (
            <Markdown key={`t-${index}`} density="compact">
              {text}
            </Markdown>
          ))}
          {view.images.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {view.images.map((img, index) => (
                <div
                  key={`img-${index}`}
                  data-testid="context-image-chip"
                  className="inline-flex items-center gap-1.5 rounded-md border border-line-strong/75 bg-bg-sunken/85 px-2 py-1 font-mono text-[11px] text-fg-muted"
                >
                  <ImageIcon size={12} className="shrink-0 text-accent/85" />
                  <span>{formatRedactedImageSummary(img)}</span>
                </div>
              ))}
            </div>
          )}
          {view.extras.map((part, index) => (
            <JsonTree key={`x-${index}`} value={part} defaultExpanded={false} />
          ))}
        </div>
      )}
    </div>
  );
}
