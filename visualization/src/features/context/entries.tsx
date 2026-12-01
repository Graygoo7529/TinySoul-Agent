/**
 * Context drawer navigation entries.
 *
 * The drawer is the shared Inspector: opening Context opens the User Session
 * Context (`会话语境`, live while running or the latest completed turn's final
 * snapshot when idle) alongside Loaded Home and Loaded Memory. Selecting a
 * segment, expanding a live disclosure node, or opening an owner resource each
 * push one level onto the Inspector stack.
 */

import type { ResourceLocator, SegmentView } from "../../api/v2/types";
import { useInspectorStore } from "../../store/inspectorStore";
import { ContextInspectPanel } from "./ContextInspectPanel";
import { ContextInspectorPanel } from "./ContextInspectorPanel";
import { OwnerResourcePanel } from "./OwnerResourcePanel";
import { SegmentPanel, type SegmentContext } from "./SegmentPanel";
import { segmentPresentation } from "./model/segmentPresentation";
import { LocalizedText, message, useI18n } from "../../i18n";

const SESSION_CONTEXT_DRAWER_KEY = "context:session";

/** Localized segment name for the drawer header (re-renders on locale change). */
function SegmentTitle({ segment }: { segment: SegmentView }) {
  const { locale } = useI18n();
  return <>{segmentPresentation(segment, locale).label}</>;
}

/** Entry into the Session Context drawer (`会话语境`). */
export function openContextDrawer(epoch: number): void {
  useInspectorStore.getState().open({
    key: SESSION_CONTEXT_DRAWER_KEY,
    title: <LocalizedText value={message("context.sessionTitle")} />,
    subtitle: <LocalizedText value={message("context.sessionSubtitle")} />,
    render: () => <ContextInspectorPanel epoch={epoch} />,
  });
}

/** Toggle the Session Context drawer from TopBar or `ContextUsageRing`. */
export function toggleContextDrawer(epoch: number): void {
  const entries = useInspectorStore.getState().entries;
  if (entries.length === 1 && entries[0]?.key === SESSION_CONTEXT_DRAWER_KEY) {
    useInspectorStore.getState().close();
    return;
  }
  openContextDrawer(epoch);
}

let detailCounter = 0;

/** Push one segment's installed body and shape-driven sections. */
export function pushSegment(
  epoch: number,
  turnId: string,
  segment: SegmentView,
  context: SegmentContext,
): void {
  detailCounter += 1;
  useInspectorStore.getState().push({
    key: `context:segment:${turnId}:${segment.id}:${detailCounter}`,
    title: <SegmentTitle segment={segment} />,
    subtitle: (
      <LocalizedText
        value={message("context.segmentSubtitle", {
          id: segment.id,
          slot: segment.slot,
          shape: segment.shape,
          owner: segment.owner,
        })}
      />
    ),
    render: () => (
      <SegmentPanel
        epoch={epoch}
        turnId={turnId}
        segment={segment}
        context={context}
      />
    ),
  });
}

/**
 * Push the live disclosure of one inspectable ref (trace/session roots and
 * their children), keeping the original ref and the Turn binding.
 */
export function pushContextInspect(
  epoch: number,
  turnId: string,
  ref: string,
  options: { title?: string; canQuery?: boolean; query?: string } = {},
): void {
  detailCounter += 1;
  useInspectorStore.getState().push({
    key: `context:inspect:${turnId}:${ref}:${options.query ?? ""}:${detailCounter}`,
    title: options.title ?? ref,
    subtitle: ref,
    copyText: ref,
    render: () => (
      <ContextInspectPanel
        epoch={epoch}
        turnId={turnId}
        targetRef={ref}
        canQuery={options.canQuery ?? false}
        initialQuery={options.query}
      />
    ),
  });
}

/**
 * Push the owner-side reading of a Home/Memory reference: the owner's current
 * content, annotated as such — not the snapshot installed in the segment.
 */
export function pushOwnerResource(
  epoch: number,
  reference: string,
  options: {
    turnId: string;
    day: string | null;
    resolved?: ResourceLocator;
  },
): void {
  detailCounter += 1;
  useInspectorStore.getState().push({
    key: `context:resource:${reference}:${detailCounter}`,
    title: reference,
    subtitle: <LocalizedText value={message("context.currentContent")} />,
    copyText: reference,
    render: () => (
      <OwnerResourcePanel
        epoch={epoch}
        reference={reference}
        turnId={options.turnId}
        day={options.day}
        resolved={options.resolved}
      />
    ),
  });
}
