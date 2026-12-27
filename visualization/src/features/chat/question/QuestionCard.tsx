/**
 * The question card (plan §6 + F4 multimodal reply attachments) — the
 * chat-flow owner of the shared QuestionForm.
 */

import { useEffect, useRef, useState, type ReactElement } from "react";
import type {
  Interaction,
  QuestionAnswer,
  TurnQuestion,
} from "../../../api/v2/types";
import { apiErrorCode, isAttachmentDayMismatch } from "../../../api/v2/errors";
import { message, type UiText } from "../../../i18n";
import { selectActiveDay, useConnectionStore } from "../../../store/connectionStore";
import {
  useTurnStore,
  type EchoAttachmentPreview,
} from "../../../store/turnStore";
import { randomId } from "../../../utils/randomId";
import {
  activeContextMaxImageBytes,
  activeMaxImageBytes,
  notifyAttachmentRejection,
  prepareDraftAttachments,
} from "../composer/attachmentPrep";
import {
  createSafeObjectUrl,
  isSupportedImageFile,
  MAX_COMPOSER_ATTACHMENTS,
  revokeSafeObjectUrl,
  type DraftImageAttachment,
} from "../composer/composerDraft";
import { replyToQuestion } from "../turnInteractions";
import {
  QuestionForm,
  type QuestionFormMode,
  type QuestionFormSurface,
} from "./QuestionForm";
import {
  questionContentFromInteraction,
  questionContentFromTurn,
  questionReplyView,
  questionReplyViewFromDraft,
  type QuestionContent,
  type QuestionDraft,
} from "./questionContent";

export function QuestionCard({
  epoch,
  turnId,
  item,
  live,
  reply,
  surface = "card",
  onSubmitted,
}: {
  epoch: number;
  turnId: string | null;
  item: Interaction | null;
  live: TurnQuestion | null;
  reply: Interaction | null;
  surface?: QuestionFormSurface;
  onSubmitted?: (draft: QuestionDraft) => void;
}) {
  const question: QuestionContent | null =
    live !== null
      ? questionContentFromTurn(live)
      : item !== null
        ? questionContentFromInteraction(item)
        : null;
  if (question === null) {
    if (item === null) return null;
    return (
      <div className="rounded-xl border border-line bg-bg-elev px-4 py-3 text-[13px]">
        {item.text ?? ""}
      </div>
    );
  }
  const answered = reply !== null || item?.answered === true;
  const mode: QuestionFormMode =
    live !== null && turnId !== null
      ? "active"
      : answered
        ? "readonly"
        : "expired";
  const questionId =
    item !== null && typeof item.question_id === "string"
      ? item.question_id
      : (live?.question_id ?? null);
  return (
    <StatefulQuestionCard
      epoch={epoch}
      turnId={turnId}
      questionId={questionId}
      question={question}
      mode={mode}
      reply={reply}
      surface={surface}
      onSubmitted={onSubmitted}
    />
  );
}

function StatefulQuestionCard({
  epoch,
  turnId,
  questionId,
  question,
  mode,
  reply,
  surface = "card",
  onSubmitted,
}: {
  epoch: number;
  turnId: string | null;
  questionId: string | null;
  question: QuestionContent;
  mode: QuestionFormMode;
  reply: Interaction | null;
  surface?: QuestionFormSurface;
  onSubmitted?: (draft: QuestionDraft) => void;
}): ReactElement | null {
  const turnDay = useTurnStore((s) => s.day);
  const activeDay = useConnectionStore(selectActiveDay);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<UiText | null>(null);
  const [submittedDraft, setSubmittedDraft] = useState<QuestionDraft | null>(
    null,
  );
  const [submittedPreviews, setSubmittedPreviews] = useState<
    EchoAttachmentPreview[] | undefined
  >(undefined);
  const [draftAttachments, setDraftAttachments] = useState<
    DraftImageAttachment[]
  >([]);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const draftAttachmentsRef = useRef<DraftImageAttachment[]>([]);
  draftAttachmentsRef.current = draftAttachments;
  const handedOffToEchoRef = useRef(false);

  useEffect(
    () => () => {
      if (handedOffToEchoRef.current) return;
      for (const att of draftAttachmentsRef.current) {
        if (att.kind === "local") revokeSafeObjectUrl(att.previewUrl);
      }
    },
    [],
  );

  const handleAddFiles = (files: readonly File[]) => {
    const maxBytes = activeMaxImageBytes();
    const maxBatchBytes = activeContextMaxImageBytes();
    setDraftAttachments((prev) => {
      const next = [...prev];
      let runningBytes = next.reduce((sum, entry) => sum + (entry.size ?? 0), 0);
      for (const file of files) {
        if (next.length >= MAX_COMPOSER_ATTACHMENTS) {
          notifyAttachmentRejection("limit", file, maxBytes);
          continue;
        }
        if (!isSupportedImageFile(file)) {
          notifyAttachmentRejection("type", file, maxBytes);
          continue;
        }
        if (file.size <= 0) {
          notifyAttachmentRejection("empty", file, maxBytes);
          continue;
        }
        if (file.size > maxBytes) {
          notifyAttachmentRejection("size", file, maxBytes);
          continue;
        }
        if (maxBatchBytes > 0 && runningBytes + file.size > maxBatchBytes) {
          notifyAttachmentRejection(
            "batch_size",
            file,
            maxBatchBytes,
            runningBytes + file.size,
          );
          continue;
        }
        next.push({
          id: randomId(),
          kind: "local",
          file,
          name: file.name || "image.png",
          size: file.size,
          mediaType: file.type || "image/png",
          previewUrl: createSafeObjectUrl(file),
        });
        runningBytes += file.size;
      }
      return next;
    });
  };

  const handleReorderAttachments = (fromIndex: number, toIndex: number) => {
    setDraftAttachments((prev) => {
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length
      ) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return prev;
      next.splice(toIndex, 0, moved);
      return next;
    });
  };

  const handleRemoveAttachment = (id: string) => {
    setDraftAttachments((prev) => {
      const hit = prev.find((item) => item.id === id);
      if (hit && hit.kind === "local") revokeSafeObjectUrl(hit.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  const onSubmit = async (draft: QuestionDraft) => {
    if (mode !== "active" || turnId === null || questionId === null) return;
    setSubmitting(true);
    setError(null);

    let attachmentTokens: string[] | undefined;
    let attachmentDay: string | undefined;
    let echoPreviews: EchoAttachmentPreview[] | undefined;

    if (draftAttachments.length > 0) {
      const prepared = await prepareDraftAttachments(epoch, draftAttachments, {
        onUpdateStaged: (id, staged) =>
          setDraftAttachments((prev) =>
            prev.map((item) =>
              item.id === id && item.kind === "local"
                ? { ...item, staged }
                : item,
            ),
          ),
      });
      if (!prepared.ok) {
        if (prepared.dayMismatch) {
          setDraftAttachments((prev) =>
            prev.map((item) =>
              item.kind === "local" ? { ...item, staged: undefined } : item,
            ),
          );
          setError(message("chat.attachment.dayMismatch"));
        } else if (!prepared.aborted) {
          setError(
            message("chat.attachment.uploadFailed", { detail: prepared.detail }),
          );
        }
        setSubmitting(false);
        return;
      }

      // Guard: if the question expired or settled while images were uploading,
      // abort cleanly and NEVER redirect into a normal user turn/append input.
      const latestSnap =
        (turnId !== useTurnStore.getState().turnId
          ? useTurnStore.getState().runtimeProjections[turnId]?.snapshot
          : useTurnStore.getState().snapshot) ?? null;
      const questionGone =
        modeRef.current !== "active" ||
        (latestSnap !== null &&
          (latestSnap.state !== "waiting" ||
            latestSnap.question?.question_id !== questionId));
      if (questionGone) {
        setError(message("chat.question.expired"));
        setSubmitting(false);
        return;
      }

      attachmentTokens = prepared.tokens;
      attachmentDay = prepared.attachmentDay;
      echoPreviews = prepared.previews;
    }

    const chosen =
      draft.kind === "choice"
        ? question.options.find((option) => option.id === draft.optionId)
        : undefined;
    const answer: QuestionAnswer =
      draft.kind === "choice" && draft.optionId !== undefined
        ? {
            kind: "choice",
            option_id: draft.optionId,
            ...(draft.comment ? { comment: draft.comment } : {}),
            ...(attachmentTokens ? { attachments: attachmentTokens } : {}),
          }
        : {
            kind: "text",
            text: draft.text ?? "",
            ...(attachmentTokens ? { attachments: attachmentTokens } : {}),
          };
    const displayText =
      chosen !== undefined
        ? draft.comment
          ? `${chosen.label}\n${draft.comment}`
          : chosen.label
        : (draft.text ?? "");

    try {
      await replyToQuestion(epoch, turnId, questionId, answer, displayText, {
        attachmentDay,
        echoAttachments: echoPreviews,
      });
      handedOffToEchoRef.current = true;
      setSubmittedPreviews(echoPreviews);
      setSubmittedDraft(draft);
      setSubmitting(false);
      onSubmitted?.(draft);
    } catch (failure) {
      if (isAttachmentDayMismatch(failure)) {
        setDraftAttachments((prev) =>
          prev.map((item) =>
            item.kind === "local" ? { ...item, staged: undefined } : item,
          ),
        );
        setError(message("chat.attachment.dayMismatch"));
        setSubmitting(false);
        return;
      }
      const code = apiErrorCode(failure);
      setError(
        code === "turn.command_rejected" || code === "turn.not_found"
          ? message("chat.question.expiredError", {
              detail:
                failure instanceof Error ? failure.message : String(failure),
            })
          : failure instanceof Error
            ? failure.message
            : String(failure),
      );
      setSubmitting(false);
    }
  };

  const effectiveMode: QuestionFormMode =
    submittedDraft !== null && mode === "active" ? "readonly" : mode;
  const effectiveReply =
    reply !== null
      ? questionReplyView(reply, turnDay ?? activeDay)
      : submittedDraft !== null
        ? questionReplyViewFromDraft(submittedDraft, submittedPreviews)
        : null;

  return (
    <QuestionForm
      question={question}
      mode={effectiveMode}
      surface={surface}
      reply={effectiveReply}
      submitting={submitting}
      error={error}
      groupName={questionId !== null ? `question-${questionId}` : undefined}
      attachments={draftAttachments}
      onAddFiles={handleAddFiles}
      onRemoveAttachment={handleRemoveAttachment}
      onReorderAttachments={handleReorderAttachments}
      onSubmit={(draft) => void onSubmit(draft)}
    />
  );
}
