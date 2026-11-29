/**
 * Installed Context overview and segment body pages.
 * Schemas: context-overview.json, context-messages.json.
 * Examples: context-overview, context-messages, context-trace-page
 * (trace pages use the shared DisclosurePage envelope, page.json).
 */

import type { ContentFragment, ContinuationPage, ResourceLocator } from "./common";
import type { JsonValue } from "./json";

export interface BackgroundResource {
  ref: string;
  title: string;
  content: string;
  owner: string;
  source: "default" | "automatic" | "phase1";
  evictable: boolean;
}

export interface BackgroundPage extends ContinuationPage {
  turn_id: string;
  day: string;
  source: "installed" | "session";
  snapshot_available: boolean;
  items: BackgroundResource[];
  content_fragment?: ContentFragment | null;
}

export type SegmentBudgetMode =
  | "fixed"
  | "pool_share"
  | "exempt_unbounded"
  | (string & {});

/** ContextOverview.window (context-overview.json ContextWindowResponse). */
export interface ContextWindowOverview {
  reference_window_tokens: number;
  trigger_ratio: number;
  target_ratio: number;
  trigger_tokens: number;
  reserved_overhead_tokens: number;
  fixed_baseline_tokens: number;
  elastic_pool_tokens: number;
  used_message_tokens: number;
}

/** ContextOverview.segments[].budget (SegmentBudgetResponse). */
export interface SegmentBudgetView {
  mode: SegmentBudgetMode;
  effective_max_tokens: number | null;
  target_tokens: number | null;
  pool_share: number | null;
  target_ratio: number | null;
  global_reclaim: boolean;
  config_path: string | null;
}

/** ContextOverview.segments[].compaction (SegmentCompactionResponse). */
export interface SegmentCompactionView {
  compressed: boolean;
  summary: string;
  baseline_tokens: number | null;
  dynamic_tokens: number | null;
}

/** ContextOverview.segments[] (context-overview.json ContextSegmentResponse). */
export interface SegmentView {
  id: string;
  owner: string;
  slot: "background" | "trace" | "working" | (string & {});
  shape: "state" | "heap" | "stack" | "map" | (string & {});
  order: number;
  capabilities: string[];
  root_refs: string[];
  tokens: number;
  chars: number;
  image_bytes: number;
  available_refs: string[];
  loaded_refs: string[];
  protected_refs: string[];
  budget: SegmentBudgetView;
  compaction: SegmentCompactionView;
  [key: string]: unknown;
}

/** Schema: context-overview.json (GET /v2/requests/{request_id}/context). */
export interface ContextOverview {
  window: ContextWindowOverview;
  generation_id: string;
  captured_at: string;
  turn_id: string;
  measurement: "estimated_tokens" | (string & {});
  day?: string | null;
  segments: SegmentView[];
  resolved_references: Record<string, ResourceLocator>;
  [key: string]: unknown;
}

/** ContextMessagesPage.messages[] entry (context-messages example). */
export interface ContextMessage {
  message_index: number;
  message: JsonValue;
  [key: string]: unknown;
}

/**
 * Schema: context-messages.json (GET /v2/requests/{request_id}/context/segments/{id}).
 * The collection field is `messages`, not the resource-page `items`; the
 * continuation and content_fragment protocol is the same as page.json.
 */
export interface ContextMessagesPage extends ContinuationPage {
  turn_id: string;
  segment_id: string;
  messages: ContextMessage[];
  content_fragment?: ContentFragment | null;
  [key: string]: unknown;
}
