/**
 * Installed Context overview and segment body pages.
 * Schemas: context-overview.json, context-messages.json.
 * Examples: context-overview, context-messages, context-trace-page
 * (trace pages use the shared DisclosurePage envelope, page.json).
 */

import type { ContentFragment, ContinuationPage, ResourceLocator } from "./common";
import type { ConfigScenario } from "./config";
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

/**
 * Owner-declared map from budget attributes to editable catalog field paths
 * (`budget.config`). Only attributes the owner really exposes are present;
 * exempt segments carry `config: null`.
 */
export interface SegmentBudgetConfig {
  mode?: string;
  pool_share?: string;
  min_tokens?: string;
  max_tokens?: string;
  target_ratio?: string;
}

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

/** ContextOverview.segments[].budget: the budget resolved for this Turn. */
export interface SegmentBudgetView {
  mode: SegmentBudgetMode;
  effective_max_tokens: number | null;
  target_tokens: number | null;
  pool_share: number | null;
  target_ratio: number | null;
  global_reclaim: boolean;
  config: SegmentBudgetConfig | null;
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
  /** Profile of the Turn whose Context is open (pairs with the layout). */
  scenario: ConfigScenario;
  captured_at: string;
  turn_id: string;
  measurement: "estimated_tokens" | (string & {});
  day?: string | null;
  segments: SegmentView[];
  resolved_references: Record<string, ResourceLocator>;
  [key: string]: unknown;
}

export type SessionContextState = "active" | "final" | "empty";

/** Schema: session-context-overview.json (GET /v2/context/session). */
export type SessionContextOverview =
  | ({
      available: true;
      state: "active" | "final";
    } & ContextOverview)
  | {
      available: false;
      state: "empty";
      generation_id: string;
      scenario: ConfigScenario;
      day?: string | null;
    };

/** Schema: context-layout.json window — declared sources, no Turn usage. */
export interface ContextLayoutWindow {
  reference_window_tokens: number;
  /** Activated `context.max_window_tokens`; null when not declared. */
  config_limit_tokens: number | null;
  /** Smaller window of the Phase1/Phase2 preferred models; null when unknown. */
  model_limit_tokens: number | null;
  trigger_ratio: number;
  target_ratio: number;
  trigger_tokens: number;
  reserved_overhead_tokens: number;
}

/** Schema: context-layout.json segments[].budget — the declared spec. */
export interface SegmentBudgetSpecView {
  mode: SegmentBudgetMode;
  max_tokens: number | null;
  pool_share: number | null;
  min_tokens: number;
  target_ratio: number | null;
  global_reclaim: boolean;
  config: SegmentBudgetConfig | null;
}

export interface ContextLayoutSegment {
  id: string;
  owner: string;
  slot: SegmentView["slot"];
  shape: SegmentView["shape"];
  order: number;
  capabilities: string[];
  budget: SegmentBudgetSpecView;
}

/**
 * Schema: context-layout.json (GET /v2/config/context?scenario=). The static
 * layout of one activated scenario; readable without an active Turn.
 */
export interface ContextLayout {
  generation_id: string;
  scenario: ConfigScenario;
  window: ContextLayoutWindow;
  segments: ContextLayoutSegment[];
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
