import type { Interaction, SessionTurnSummary, TurnResult } from "../../../api/v2/types";
import { t } from "../../../i18n";

export const MAX_OUTLINE_TURNS = 10;

export interface OutlineTurnItem {
  turnId: string;
  /** 1-based ordinal on the displayed day. */
  ordinal: number;
  /** Short badge such as `#1` or `#12`. */
  badge: string;
  status: string | null;
  isLive: boolean;
  hasPendingQuestion: boolean;
  promptExcerpt: string;
  answerExcerpt: string;
}

export interface BoundedOutlineWindow {
  start: number;
  end: number;
  hiddenAbove: number;
  hiddenBelow: number;
}

/**
 * Compute a bounded slice of at most `maxVisible` turns (default 10):
 * - When `locked` (pointer inside the rail), preserves `previousStart` clamped to `[0, total - maxVisible]`
 *   so ticks never jump under the cursor.
 * - Otherwise keeps `activeIndex` inside the window, defaulting to the latest `maxVisible` turns.
 */
export function computeBoundedOutlineWindow(
  total: number,
  activeIndex: number,
  previousStart: number,
  locked: boolean,
  maxVisible = MAX_OUTLINE_TURNS,
): BoundedOutlineWindow {
  if (total <= maxVisible) {
    return { start: 0, end: total, hiddenAbove: 0, hiddenBelow: 0 };
  }
  const maxStart = total - maxVisible;
  const clampedPrev = Math.max(0, Math.min(maxStart, previousStart));

  if (locked) {
    const end = clampedPrev + maxVisible;
    return {
      start: clampedPrev,
      end,
      hiddenAbove: clampedPrev,
      hiddenBelow: total - end,
    };
  }

  let start = maxStart;
  if (activeIndex >= 0) {
    if (activeIndex >= maxStart) {
      start = maxStart;
    } else if (activeIndex >= clampedPrev && activeIndex < clampedPrev + maxVisible) {
      start = clampedPrev;
    } else if (activeIndex < clampedPrev) {
      start = Math.max(0, activeIndex - 2);
    } else {
      start = Math.min(maxStart, activeIndex - maxVisible + 3);
    }
  }
  const end = start + maxVisible;
  return {
    start,
    end,
    hiddenAbove: start,
    hiddenBelow: total - end,
  };
}

/** Strip Markdown syntax into calm, readable single-paragraph preview text. */
export function stripMarkdownPreview(raw: string, maxChars = 220): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, (block) => {
      const inner = block.replace(/^```\w*\s*|\s*```$/g, "").trim();
      return inner ? ` ${inner.slice(0, 80)} ` : " ";
    })
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|>|-|\*|\+|\d+\.)\s+/gm, "")
    .replace(/[*~]{1,3}/g, "")
    .replace(/(^|\s)_{1,3}|_{1,3}(?=\s|$|[.,!?;:)])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trimEnd()}…`;
}

export function extractOutlineBadge(turnId: string, fallbackOrdinal: number): string {
  const slash = turnId.lastIndexOf("/");
  if (slash > 0 && slash < turnId.length - 1) {
    const suffix = turnId.slice(slash + 1);
    if (/^\d+$/.test(suffix)) return `#${suffix}`;
  }
  return `#${fallbackOrdinal}`;
}

export function buildOutlineTurnItem({
  turnId,
  ordinal,
  summary,
  items,
  fallbackInput,
  fallbackAttachmentCount = 0,
  status,
  result,
  isLive,
  hasPendingQuestion,
}: {
  turnId: string;
  ordinal: number;
  summary?: SessionTurnSummary;
  items: Interaction[];
  fallbackInput?: string;
  fallbackAttachmentCount?: number;
  status: string | null;
  result: TurnResult | null;
  isLive: boolean;
  hasPendingQuestion: boolean;
}): OutlineTurnItem {
  const firstInputEntry = items.find((entry) => entry.role === "user.input");
  const firstInput = firstInputEntry?.text;
  const imageCount =
    firstInputEntry?.attachments?.length ?? fallbackAttachmentCount;
  const outputs = items.filter((entry) => entry.role === "agent.output");
  const lastOutput = outputs[outputs.length - 1]?.text;
  const questions = items.filter((entry) => entry.role === "agent.question");
  const lastQuestion = questions[questions.length - 1]?.text;
  const failureMsg =
    result?.failure && typeof result.failure === "object" && "message" in result.failure
      ? String((result.failure as { message?: unknown }).message ?? "")
      : "";

  const promptRaw = firstInput ?? fallbackInput ?? summary?.initial_input_excerpt ?? "";
  const cleanedPrompt = stripMarkdownPreview(promptRaw, 160);
  const promptExcerpt =
    cleanedPrompt !== ""
      ? cleanedPrompt
      : imageCount > 0
        ? t("chat.outline.imageOnly", { count: imageCount })
        : "";
  const answerRaw =
    lastOutput ??
    (summary?.output_excerpt ? summary.output_excerpt : "") ??
    "";
  const effectiveAnswer = answerRaw || lastQuestion || failureMsg;

  return {
    turnId,
    ordinal,
    badge: extractOutlineBadge(turnId, ordinal),
    status,
    isLive,
    hasPendingQuestion,
    promptExcerpt,
    answerExcerpt: stripMarkdownPreview(effectiveAnswer, 220),
  };
}
