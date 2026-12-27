import { t, useI18n, LocalizedText, type UiText } from "../../../i18n";
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { Check, HelpCircle, ImagePlus, MessageSquare } from "lucide-react";
import { Button } from "../../../components/ui/Button";
import { Markdown } from "../../../components/markdown/Markdown";
import { randomId } from "../../../utils/randomId";
import {
  activeMaxImageBytes,
  notifyAttachmentRejection,
} from "../composer/attachmentPrep";
import {
  createSafeObjectUrl,
  extractClipboardImages,
  isSupportedImageFile,
  MAX_COMPOSER_ATTACHMENTS,
  revokeSafeObjectUrl,
  type DraftImageAttachment,
} from "../composer/composerDraft";
import {
  DraftAttachmentTray,
  InteractionAttachmentGallery,
} from "../trail/AttachmentGallery";
import type {
  QuestionContent,
  QuestionDraft,
  QuestionReplyView,
} from "./questionContent";

/** Formal waiting, answered and expired questions share one form. */

export type QuestionFormMode = "active" | "readonly" | "expired";

export function QuestionForm({
  question,
  mode,
  reply = null,
  submitting = false,
  error = null,
  groupName,
  attachments: controlledAttachments,
  onAddFiles,
  onRemoveAttachment,
  onSubmit,
}: {
  question: QuestionContent;
  mode: QuestionFormMode;
  reply?: QuestionReplyView | null;
  submitting?: boolean;
  error?: UiText | null;
  /** Radio group name; defaults to a per-instance id. */
  groupName?: string;
  attachments?: readonly DraftImageAttachment[];
  onAddFiles?: (files: readonly File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  onSubmit?: (draft: QuestionDraft) => void;
}): ReactElement {
  useI18n();
  const autoName = useId();
  const name = groupName ?? `question-${autoName}`;
  const [selected, setSelected] = useState<string | null>(null);
  const [otherText, setOtherText] = useState("");
  const [comment, setComment] = useState("");
  const [internalAttachments, setInternalAttachments] = useState<
    DraftImageAttachment[]
  >([]);
  const internalRef = useRef<DraftImageAttachment[]>([]);
  internalRef.current = internalAttachments;
  const handedOffRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(
    () => () => {
      if (handedOffRef.current) return;
      for (const item of internalRef.current) {
        if (item.kind === "local") revokeSafeObjectUrl(item.previewUrl);
      }
    },
    [],
  );

  const attachments = controlledAttachments ?? internalAttachments;

  const handleFiles = (files: readonly File[]) => {
    if (files.length === 0 || mode !== "active") return;
    if (onAddFiles) {
      onAddFiles(files);
      return;
    }
    const maxBytes = activeMaxImageBytes();
    setInternalAttachments((prev) => {
      const next = [...prev];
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
        next.push({
          id: randomId(),
          kind: "local",
          file,
          name: file.name || "image.png",
          size: file.size,
          mediaType: file.type || "image/png",
          previewUrl: createSafeObjectUrl(file),
        });
      }
      return next;
    });
  };

  const handleRemove = (id: string) => {
    if (onRemoveAttachment) {
      onRemoveAttachment(id);
      return;
    }
    setInternalAttachments((prev) => {
      const hit = prev.find((item) => item.id === id);
      if (hit && hit.kind === "local") revokeSafeObjectUrl(hit.previewUrl);
      return prev.filter((item) => item.id !== id);
    });
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLElement>) => {
    if (mode !== "active") return;
    const images = extractClipboardImages(event.clipboardData);
    if (images.length > 0) {
      const plain = event.clipboardData?.getData("text/plain") ?? "";
      if (plain === "") event.preventDefault();
      handleFiles(images);
    }
  };

  const interactive = mode === "active";
  const canSubmit =
    mode === "active" &&
    !submitting &&
    (selected !== null ||
      (question.allowOther && otherText.trim().length > 0));

  const submit = () => {
    if (!canSubmit || onSubmit === undefined) return;
    handedOffRef.current = true;
    const chosen = question.options.find((option) => option.id === selected);
    const attached = attachments.length > 0 ? [...attachments] : undefined;
    if (chosen !== undefined) {
      onSubmit({
        kind: "choice",
        optionId: chosen.id,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        ...(attached ? { attachments: attached } : {}),
      });
    } else {
      onSubmit({
        kind: "text",
        text: otherText.trim(),
        ...(attached ? { attachments: attached } : {}),
      });
    }
  };

  const handleFormSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    submit();
  };

  const hasReadonlyImages =
    mode === "readonly" &&
    reply !== null &&
    ((reply.attachments?.length ?? 0) > 0 ||
      (reply.attachmentLocators?.length ?? 0) > 0 ||
      (reply.echoPreviews?.length ?? 0) > 0);

  return (
    <div
      className={`rounded-xl border px-4 py-3 ${
        mode === "active"
          ? "border-accent/40 bg-accent-soft/40"
          : "border-line bg-bg-elev opacity-90"
      }`}
      data-question-form={mode}
      onPaste={handlePaste}
    >
      {mode === "active" && (
        <input
          ref={fileInputRef}
          data-testid="question-image-input"
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          aria-hidden="true"
          className="hidden"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            handleFiles(files);
          }}
        />
      )}
      <form onSubmit={handleFormSubmit}>
        <div className="flex items-start gap-2">
          <HelpCircle
            size={15}
            className={`mt-0.5 shrink-0 ${mode === "active" ? "text-accent" : "text-fg-faint"}`}
          />
          <div className="min-w-0 flex-1">
            {question.details && (
              <Markdown origin={{ ref: "" }} className="mb-3">
                {question.details}
              </Markdown>
            )}
            <div className="text-[13px] font-medium">
              <Markdown className="md-inline-question" origin={{ ref: "" }}>
                {question.question}
              </Markdown>
            </div>
            {question.options.length > 0 && (
              <div
                className="mt-4 space-y-1.5"
                role={mode === "active" ? "radiogroup" : undefined}
              >
                {question.options.map((option, index) => (
                  <OptionRow
                    key={option.id}
                    name={name}
                    letter={String.fromCharCode(65 + index)}
                    option={option}
                    mode={mode}
                    selected={selected === option.id}
                    chosen={reply?.optionId === option.id}
                    onSelect={() => setSelected(option.id)}
                  />
                ))}
              </div>
            )}
            {interactive && question.allowOther && (
              <input
                value={otherText}
                onChange={(event) => {
                  setOtherText(event.target.value);
                  if (event.target.value.trim()) setSelected(null);
                }}
                placeholder={t("chat.question.otherAnswer")}
                className="mt-3 h-8 w-full rounded-lg border border-line bg-bg-elev px-3 text-[13px] outline-none focus-ring focus:border-accent"
              />
            )}
            {mode === "active" &&
              question.options.length > 0 &&
              !otherText.trim() && (
                <input
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  placeholder={t("chat.question.additionalThoughts")}
                  className="mt-3 h-8 w-full rounded-lg border border-line bg-bg-elev px-3 text-[13px] outline-none focus-ring focus:border-accent"
                />
              )}

            {mode === "active" && attachments.length > 0 && (
              <div className="mt-3">
                <DraftAttachmentTray
                  items={attachments}
                  uploading={submitting}
                  onRemove={handleRemove}
                />
              </div>
            )}

            {mode === "expired" && (otherText || comment) && (
              <div className="mt-2 space-y-1">
                {otherText && (
                  <DraftLine
                    label={t("chat.question.other")}
                    value={otherText}
                  />
                )}
                {comment && (
                  <DraftLine
                    label={t("chat.question.comment")}
                    value={comment}
                  />
                )}
              </div>
            )}
            {mode === "expired" && (
              <div className="mt-2 text-[12px] text-fg-faint">
                {t("chat.question.expired")}
              </div>
            )}
            {mode === "readonly" && reply?.text && (
              <div className="mt-4 flex items-start gap-2 rounded-lg border border-accent/50 bg-accent-soft/60 px-3 py-2.5 text-[13px]">
                <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-accent/60 bg-accent-soft font-mono text-[11px] text-accent">
                  {String.fromCharCode(65 + question.options.length)}
                </span>
                <span className="flex-1 font-medium break-words whitespace-pre-wrap">
                  {reply.text}
                </span>
                <Check size={13} className="mt-0.5 shrink-0 text-accent" />
              </div>
            )}
            {mode === "readonly" && reply?.comment && (
              <div className="question-comment">
                <MessageSquare
                  size={14}
                  className="shrink-0 text-accent/60"
                  style={{ marginTop: "2px" }}
                />
                <div className="question-comment-text">{reply.comment}</div>
              </div>
            )}
            {hasReadonlyImages && reply !== null && (
              <div className="mt-3">
                <InteractionAttachmentGallery
                  attachments={reply.attachments}
                  locators={reply.attachmentLocators}
                  status={reply.attachmentStatus}
                  fallbackDay={reply.fallbackDay}
                  echoPreviews={reply.echoPreviews}
                  align="left"
                />
              </div>
            )}
            {error !== null && (
              <div className="mt-2 rounded-lg bg-danger-soft px-3 py-1.5 text-[12px] text-danger">
                <LocalizedText value={error} />
              </div>
            )}
            {mode === "active" && (
              <div className="mt-3 flex items-center justify-between gap-2">
                <button
                  type="button"
                  data-testid="question-attach-btn"
                  disabled={
                    submitting ||
                    attachments.length >= MAX_COMPOSER_ATTACHMENTS
                  }
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={t("chat.composer.attachImage")}
                  title={t("chat.composer.attachImage")}
                  className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    attachments.length > 0
                      ? "border-accent/35 bg-accent/[0.08] text-accent hover:bg-accent/[0.14]"
                      : "border-line bg-bg-elev text-fg-muted hover:border-line-strong hover:text-fg"
                  }`}
                >
                  <ImagePlus size={13} strokeWidth={1.7} />
                  {attachments.length > 0 && (
                    <span className="font-mono text-[10.5px] tabular-nums">
                      {attachments.length}/{MAX_COMPOSER_ATTACHMENTS}
                    </span>
                  )}
                </button>
                <Button
                  variant="primary"
                  size="sm"
                  type="submit"
                  disabled={!canSubmit}
                  loading={submitting}
                >
                  {t("chat.question.reply")}
                </Button>
              </div>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

function OptionRow({
  name,
  letter,
  option,
  mode,
  selected,
  chosen,
  onSelect,
}: {
  name: string;
  letter: string;
  option: QuestionContent["options"][number];
  mode: QuestionFormMode;
  selected: boolean;
  chosen: boolean;
  onSelect: () => void;
}): ReactElement {
  useI18n();
  const chip = (
    <span
      className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border font-mono text-[11px] ${
        selected || chosen
          ? "border-accent/60 bg-accent-soft text-accent"
          : "border-line text-fg-faint"
      }`}
      aria-hidden="true"
    >
      {letter}
    </span>
  );
  const body = (
    <span className="min-w-0">
      <span className="font-medium">{option.label}</span>
      {option.description && (
        <span className="block text-[12px] text-fg-muted">
          {option.description}
        </span>
      )}
    </span>
  );

  if (mode === "active") {
    return (
      <label
        className={`question-option flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-[13px] transition-colors ${
          selected
            ? "question-option-selected border-accent bg-accent-soft"
            : "border-line bg-bg-elev hover:border-line-strong"
        }`}
      >
        <input
          type="radio"
          name={name}
          checked={selected}
          onChange={onSelect}
          className="sr-only"
        />
        {chip}
        {body}
      </label>
    );
  }

  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px] ${
        chosen
          ? "border-accent/50 bg-accent-soft/60"
          : selected
            ? "border-line-strong bg-bg-elev"
            : "border-line text-fg-muted"
      }`}
    >
      {chip}
      {body}
      {chosen && (
        <Check size={13} className="mt-0.5 ml-auto shrink-0 text-accent" />
      )}
    </div>
  );
}

function DraftLine({
  label,
  value,
}: {
  label: string;
  value: string;
}): ReactElement {
  useI18n();
  return (
    <div className="flex items-baseline gap-2 text-[12px] text-fg-muted">
      <span className="shrink-0 text-[10px] tracking-wide text-fg-faint uppercase">
        {label}
      </span>
      <span className="min-w-0 break-words whitespace-pre-wrap">{value}</span>
    </div>
  );
}
