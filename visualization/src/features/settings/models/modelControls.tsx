import { useI18n } from "../../../i18n";

/**
 * Shared form controls for the Models & Services and Behavior settings pages.
 * Every control is a thin local-state editor: changes commit into the shared
 * ConfigDraft (never directly to the backend), and ordered lists pair smooth
 * pointer-capture live drag reordering with explicit up/down buttons and
 * keyboard arrow controls for accessibility.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, GripVertical, Plus, X } from "lucide-react";

import type { JsonValue } from "../../../api/v2/types";
import { Badge } from "../../../components/ui/Badge";
import { Button, IconButton } from "../../../components/ui/Button";
import { isPlainRecord } from "../draft/model";
import { fieldRowPadding, inputChrome } from "../fieldChrome";

/** Models forms lay inputs out full-width; the visual chrome stays shared. */
export const inputClass = `${inputChrome} w-full`;

export const selectClass = inputClass;

// ---------------------------------------------------------------------------
// Field row & modern section card
// ---------------------------------------------------------------------------

/** One labeled setting row: title/description on the left, control right. */
export function FieldRow({
  title,
  description,
  dirty = false,
  fieldPath,
  actions,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  dirty?: boolean;
  fieldPath?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div data-field-path={fieldPath} className={`settings-field-row gap-2.5 ${fieldRowPadding}`}>
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-fg">
          {title}
          {dirty && <DraftBadge>{t("common.modified")}</DraftBadge>}
        </div>
        {description !== undefined && description !== "" && (
          <div className="mt-0.5 text-[11px] leading-4 text-fg-muted">
            {description}
          </div>
        )}
      </div>
      <div className="settings-field-control flex min-w-0 items-center gap-1.5">
        <div className="min-w-0 flex-1">{children}</div>
        {actions}
      </div>
    </div>
  );
}

/**
 * A titled group of field rows styled as a cohesive elevated SectionCard so
 * object-based settings pages share the same card language as standalone editors.
 */
export function FieldSection({
  title,
  description,
  meta,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="ui-card shadow-card overflow-hidden rounded-xl border border-line bg-bg-elev">
      <div className="flex items-center justify-between gap-3 border-b border-line/80 px-4 py-3">
        <div className="min-w-0">
          <div className="text-[13.5px] font-semibold text-fg">{title}</div>
          {description !== undefined && description !== "" && (
            <div className="mt-0.5 text-[11.5px] leading-4 text-fg-muted">
              {description}
            </div>
          )}
        </div>
        {meta !== undefined && (
          <div className="flex shrink-0 items-center gap-2">{meta}</div>
        )}
      </div>
      <div className="divide-y divide-line/70">{children}</div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Scalar controls
// ---------------------------------------------------------------------------

/**
 * Text input that commits on Enter/blur so intermediate keystrokes never land
 * in the draft; Escape restores the committed value.
 */
export function TextInput({
  value,
  onCommit,
  placeholder,
  disabled = false,
  mono = false,
  ariaLabel,
}: {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  mono?: boolean;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <input
      aria-label={ariaLabel}
      value={draft}
      disabled={disabled}
      placeholder={placeholder}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setDraft(value);
      }}
      className={`${inputClass} ${mono ? "font-mono" : ""}`}
    />
  );
}

/** Numeric input with exact entry; invalid text never reaches the draft. */
export function NumberInput({
  value,
  onCommit,
  integer = false,
  min,
  max,
  disabled = false,
  ariaLabel,
  suffix,
}: {
  value: number;
  onCommit: (value: number) => void;
  integer?: boolean;
  min?: number;
  max?: number;
  disabled?: boolean;
  ariaLabel?: string;
  suffix?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(String(value));
    setInvalid(false);
  }, [value]);
  const commit = () => {
    const parsed = integer ? parseInt(draft, 10) : Number(draft);
    const valid =
      draft.trim() !== "" &&
      Number.isFinite(parsed) &&
      (!integer || Number.isInteger(parsed)) &&
      (min === undefined || parsed >= min) &&
      (max === undefined || parsed <= max);
    if (!valid) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed !== value) onCommit(parsed);
  };
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <input
        aria-label={ariaLabel}
        inputMode="decimal"
        value={draft}
        disabled={disabled}
        aria-invalid={invalid}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") {
            setDraft(String(value));
            setInvalid(false);
          }
        }}
        className={`${inputClass} min-w-0 flex-1 font-mono ${invalid ? "border-danger" : ""}`}
      />
      {suffix && <span className="shrink-0 text-[10px] text-fg-faint">{suffix}</span>}
    </div>
  );
}

/** Optional numeric input: clearing the text or clicking clear commits `null`. */
export function OptionalNumberInput({
  value,
  onCommit,
  integer = false,
  min,
  max,
  placeholder,
  clearLabel,
  disabled = false,
  ariaLabel,
}: {
  value: number | null;
  onCommit: (value: number | null) => void;
  integer?: boolean;
  min?: number;
  max?: number;
  placeholder?: string;
  clearLabel: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const formatted = value === null ? "" : String(value);
  const [draft, setDraft] = useState(formatted);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(formatted);
    setInvalid(false);
  }, [formatted]);
  const commit = () => {
    const trimmed = draft.trim();
    if (trimmed === "") {
      setDraft("");
      setInvalid(false);
      if (value !== null) onCommit(null);
      return;
    }
    const parsed = Number(trimmed);
    const valid =
      Number.isFinite(parsed) &&
      (!integer || Number.isSafeInteger(parsed)) &&
      (min === undefined || parsed >= min) &&
      (max === undefined || parsed <= max);
    if (!valid) {
      setInvalid(true);
      return;
    }
    setDraft(String(parsed));
    setInvalid(false);
    if (parsed !== value) onCommit(parsed);
  };
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <input
        aria-label={ariaLabel}
        inputMode={integer ? "numeric" : "decimal"}
        value={draft}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={invalid}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
          if (event.key === "Escape") {
            setDraft(formatted);
            setInvalid(false);
          }
        }}
        className={`${inputClass} min-w-0 flex-1 font-mono ${invalid ? "border-danger" : ""}`}
      />
      {(value !== null || draft !== "") && !disabled && (
        <IconButton
          label={clearLabel}
          onClick={() => {
            setDraft("");
            setInvalid(false);
            if (value !== null) onCommit(null);
          }}
        >
          <X size={13} />
        </IconButton>
      )}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-5.5 w-10 shrink-0 rounded-full transition-colors focus-ring disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? "bg-accent" : "bg-line-strong"
      }`}
    >
      <span
        className={`absolute left-0 top-0.5 h-4.5 w-4.5 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export function SelectInput({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  emptyLabel,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  /** When set, an empty-value option is prepended. */
  emptyLabel?: string;
}) {
  return (
    <select
      aria-label={ariaLabel}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className={selectClass}
    >
      {emptyLabel !== undefined && <option value="">{emptyLabel}</option>}
      {[...new Set(options.map((option) => option.group ?? ""))].map((group) => {
        const rows = options
          .filter((option) => (option.group ?? "") === group)
          .map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ));
        return group ? (
          <optgroup key={group} label={group}>
            {rows}
          </optgroup>
        ) : (
          rows
        );
      })}
    </select>
  );
}

// ---------------------------------------------------------------------------
// Ordered list editor (pointer-capture live drag + keyboard/button move)
// ---------------------------------------------------------------------------

export interface OrderableRowProps {
  index: number;
  count: number;
  disabled: boolean;
  onMove: (target: number) => void;
  onRemove: (() => void) | null;
  children: ReactNode;
  notice?: ReactNode;
  ariaLabel: string;
}

/**
 * One row of an ordered list: pointer-capture drag handle (immune to HTML5 DnD
 * timing races and WebView2 native drop-target interception, with live sibling
 * displacement and Escape cancel) plus always-available up/down buttons and
 * keyboard arrow controls on the grip.
 */
export function OrderableRow({
  index,
  count,
  disabled,
  onMove,
  onRemove,
  children,
  notice,
  ariaLabel,
}: OrderableRowProps) {
  const { t } = useI18n();
  const slotRef = useRef<HTMLDivElement>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  const [dragging, setDragging] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const startDrag = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || (event.button !== 0 && event.button !== undefined)) return;
    const slotEl = slotRef.current;
    if (slotEl === null) return;

    event.preventDefault();
    cleanupRef.current?.();

    const gripEl = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      gripEl.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic events without an active hardware pointer can omit capture.
    }

    const parent = slotEl.parentElement;
    const slots = parent
      ? [...parent.querySelectorAll<HTMLElement>(":scope > [data-orderable-slot]")]
      : [slotEl];
    const sourceIdx = Math.max(0, slots.indexOf(slotEl));
    const rects = slots.map((el) => el.getBoundingClientRect());
    const hasGeometry = rects.some((rect) => rect.height > 0);
    const stride = hasGeometry
      ? sourceIdx + 1 < rects.length
        ? rects[sourceIdx + 1]!.top - rects[sourceIdx]!.top
        : sourceIdx > 0
          ? rects[sourceIdx]!.bottom - rects[sourceIdx - 1]!.bottom
          : rects[sourceIdx]!.height + 8
      : 42;
    const startY = event.clientY;
    const sourceCenter = hasGeometry
      ? rects[sourceIdx]!.top + rects[sourceIdx]!.height / 2
      : startY;
    const centers = hasGeometry
      ? rects.map((rect) => rect.top + rect.height / 2)
      : slots.map((_, itemIdx) => startY + (itemIdx - sourceIdx) * stride);

    let targetIdx = sourceIdx;
    let ended = false;

    slotEl.setAttribute("data-dragging", "true");
    slotEl.style.position = "relative";
    slotEl.style.zIndex = "20";
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    setDragging(true);
    setPreviewIndex(sourceIdx);

    const handleMove = (moveEvent: PointerEvent) => {
      if (
        ended ||
        (typeof moveEvent.pointerId === "number" &&
          typeof pointerId === "number" &&
          moveEvent.pointerId !== pointerId)
      ) {
        return;
      }
      const deltaY = moveEvent.clientY - startY;
      const currentCenter = sourceCenter + deltaY;
      let nextTarget = sourceIdx;
      if (deltaY > 0) {
        for (let i = sourceIdx + 1; i < centers.length; i += 1) {
          if (currentCenter > centers[i]!) nextTarget = i;
        }
      } else if (deltaY < 0) {
        for (let i = sourceIdx - 1; i >= 0; i -= 1) {
          if (currentCenter < centers[i]!) nextTarget = i;
        }
      }
      if (nextTarget !== targetIdx) {
        targetIdx = nextTarget;
        setPreviewIndex(nextTarget);
      }

      slotEl.style.transform = `translate3d(0, ${deltaY}px, 0) scale(1.01)`;
      for (let i = 0; i < slots.length; i += 1) {
        if (i === sourceIdx) continue;
        let shift = 0;
        if (sourceIdx < nextTarget && i > sourceIdx && i <= nextTarget) {
          shift = -stride;
        } else if (sourceIdx > nextTarget && i >= nextTarget && i < sourceIdx) {
          shift = stride;
        }
        const peer = slots[i]!;
        peer.style.transition = "transform 160ms cubic-bezier(0.22, 0.9, 0.3, 1)";
        peer.style.transform = shift !== 0 ? `translate3d(0, ${shift}px, 0)` : "";
      }
    };

    const finish = (cancelled: boolean) => {
      if (ended) return;
      ended = true;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
      window.removeEventListener("keydown", handleKeyDown, true);
      cleanupRef.current = null;
      try {
        gripEl.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore if capture was already released.
      }
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      slotEl.removeAttribute("data-dragging");
      for (const peer of slots) {
        peer.style.transition = "";
        peer.style.transform = "";
        peer.style.zIndex = "";
        peer.style.position = "";
      }
      setDragging(false);
      setPreviewIndex(null);
      if (!cancelled && targetIdx !== sourceIdx) {
        onMoveRef.current(targetIdx);
      }
    };

    const handleUp = (upEvent: PointerEvent) => {
      if (
        typeof upEvent.pointerId === "number" &&
        typeof pointerId === "number" &&
        upEvent.pointerId !== pointerId
      ) {
        return;
      }
      finish(false);
    };
    const handleCancel = (cancelEvent: PointerEvent) => {
      if (
        typeof cancelEvent.pointerId === "number" &&
        typeof pointerId === "number" &&
        cancelEvent.pointerId !== pointerId
      ) {
        return;
      }
      finish(true);
    };
    const handleKeyDown = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        finish(true);
      }
    };

    cleanupRef.current = () => finish(true);
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    window.addEventListener("keydown", handleKeyDown, true);
  };

  const displayedRank = (previewIndex ?? index) + 1;

  return (
    <div ref={slotRef} data-orderable-slot data-orderable-index={index}>
      <div
        className={`settings-orderable-row flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-[border-color,box-shadow,background-color] duration-150 ${
          dragging
            ? "aurora-sheath-calm shadow-pop border-accent/45 bg-bg-elev"
            : "border-line bg-bg/65 hover:border-line-strong/75 dark:bg-bg-sunken/50"
        }`}
        aria-label={ariaLabel}
      >
        <button
          type="button"
          aria-label={t("settings.dragToReorder")}
          title={t("settings.dragToReorder")}
          disabled={disabled || count < 2}
          onPointerDown={startDrag}
          onKeyDown={(event) => {
            if (disabled) return;
            if (event.key === "ArrowUp" && index > 0) {
              event.preventDefault();
              onMove(index - 1);
            } else if (event.key === "ArrowDown" && index < count - 1) {
              event.preventDefault();
              onMove(index + 1);
            }
          }}
          className={`focus-ring shrink-0 touch-none select-none rounded-md px-1 py-1.5 ${
            disabled || count < 2
              ? "cursor-default text-fg-faint/40"
              : dragging
                ? "cursor-grabbing bg-active text-accent"
                : "cursor-grab text-fg-faint transition-colors hover:bg-hover hover:text-fg active:cursor-grabbing"
          }`}
        >
          <GripVertical size={14} />
        </button>
        <span
          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10.5px] font-medium tabular-nums transition-colors ${
            dragging
              ? "bg-accent text-white"
              : "bg-bg-sunken text-fg-muted dark:bg-white/[0.05]"
          }`}
        >
          {displayedRank}
        </span>
        <div className="settings-orderable-fields flex min-w-0 flex-1 items-center gap-2">
          {children}
        </div>
        <div className="settings-orderable-actions flex shrink-0 items-center gap-0.5">
          <IconButton
            label={t("settings.moveUp")}
            disabled={disabled || index === 0}
            onClick={() => onMove(index - 1)}
          >
            <ArrowUp size={13} />
          </IconButton>
          <IconButton
            label={t("settings.moveDown")}
            disabled={disabled || index === count - 1}
            onClick={() => onMove(index + 1)}
          >
            <ArrowDown size={13} />
          </IconButton>
          {onRemove !== null && (
            <IconButton label={t("common.remove")} disabled={disabled} onClick={onRemove}>
              <X size={13} />
            </IconButton>
          )}
        </div>
      </div>
      {notice}
    </div>
  );
}

/** Footer row with an add control for ordered editors. */
export function OrderableListFooter({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 pt-1.5">{children}</div>;
}

// ---------------------------------------------------------------------------
// String list editor (e.g. api_key_envs, required_capabilities)
// ---------------------------------------------------------------------------

/** Editable ordered list of strings (add / edit inline / remove). */
export function StringListEditor({
  values,
  onCommit,
  disabled = false,
  placeholder,
  addLabel = "Add",
  mono = true,
  ariaLabel,
}: {
  values: string[];
  onCommit: (values: string[]) => void;
  disabled?: boolean;
  placeholder?: string;
  addLabel?: string;
  mono?: boolean;
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const [next, setNext] = useState("");
  const add = () => {
    const value = next.trim();
    if (value === "" || values.includes(value)) return;
    onCommit([...values, value]);
    setNext("");
  };
  return (
    <div className="space-y-1.5">
      {values.map((item, index) => (
        <div key={`${item}-${index}`} className="flex items-center gap-1.5">
          <TextInput
            ariaLabel={`${ariaLabel ?? "Value"} ${index + 1}`}
            value={item}
            disabled={disabled}
            mono={mono}
            onCommit={(value) => {
              const trimmed = value.trim();
              if (trimmed === "") {
                onCommit(values.filter((_, i) => i !== index));
                return;
              }
              onCommit(values.map((entry, i) => (i === index ? trimmed : entry)));
            }}
          />
          <IconButton
            label={t("common.remove")}
            disabled={disabled}
            onClick={() => onCommit(values.filter((_, i) => i !== index))}
          >
            <X size={13} />
          </IconButton>
        </div>
      ))}
      <div className="flex items-center gap-1.5">
        <input
          aria-label={addLabel}
          value={next}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(event) => setNext(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") add();
          }}
          className={`${inputClass} ${mono ? "font-mono" : ""}`}
        />
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || next.trim() === "" || values.includes(next.trim())}
          onClick={add}
        >
          <Plus size={13} /> {addLabel}
        </Button>
      </div>
    </div>
  );
}

/** Checkbox group for a fixed set of string choices (e.g. model capabilities). */
export function ChoiceToggles({
  options,
  values,
  onCommit,
  disabled = false,
}: {
  options: SelectOption[];
  values: string[];
  onCommit: (values: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const active = values.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            title={option.label}
            onClick={() =>
              onCommit(
                active
                  ? values.filter((item) => item !== option.value)
                  : [...values, option.value],
              )
            }
            className={`relative rounded-md border px-2 py-1 font-mono text-[11px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              active
                ? "aurora-sheath-calm bg-accent/[0.05] text-accent dark:bg-white/[0.04]"
                : "border-line bg-bg-elev text-fg-muted hover:bg-hover"
            }`}
          >
            {option.value}
          </button>
        );
      })}
    </div>
  );
}

/** Small status badge used by the pages for draft state markers. */
export function DraftBadge({
  children,
  tone = "accent",
}: {
  children: ReactNode;
  tone?: "accent" | "gray" | "green" | "yellow" | "red";
}) {
  return <Badge tone={tone}>{children}</Badge>;
}

/**
 * JSON object editor for structured option values (e.g. adapter `thinking`).
 * Commits the parsed object on blur / Ctrl+Enter; invalid JSON is flagged and
 * never staged.
 */
export function JsonObjectInput({
  value,
  onCommit,
  disabled = false,
  ariaLabel,
}: {
  value: Record<string, JsonValue>;
  onCommit: (value: Record<string, JsonValue>) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const serialized = useMemo(() => JSON.stringify(value, null, 2), [value]);
  const [draft, setDraft] = useState(serialized);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(serialized);
    setInvalid(false);
  }, [serialized]);
  const commit = () => {
    if (draft === serialized) return;
    try {
      const parsed: unknown = JSON.parse(draft);
      if (!isPlainRecord(parsed)) {
        setInvalid(true);
        return;
      }
      setInvalid(false);
      onCommit(parsed);
    } catch {
      setInvalid(true);
    }
  };
  return (
    <div className="w-full">
      <textarea
        aria-label={ariaLabel}
        aria-invalid={invalid}
        value={draft}
        disabled={disabled}
        rows={Math.min(6, Math.max(2, draft.split("\n").length))}
        spellCheck={false}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) commit();
          if (event.key === "Escape") {
            setDraft(serialized);
            setInvalid(false);
          }
        }}
        className={`${inputClass} min-h-16 w-full resize-y py-2 font-mono text-[12px] leading-5 ${invalid ? "border-danger" : ""}`}
      />
      {invalid && (
        <div className="mt-1 text-[11px] text-danger">{t("settings.invalidJson")}</div>
      )}
    </div>
  );
}
