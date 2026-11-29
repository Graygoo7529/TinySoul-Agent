import { t, useI18n } from "../../i18n";
/**
 * Workspace page modals (plan §10/P06): path entry (new file/folder, move),
 * tag replacement, append and find-and-replace. Each modal is a thin form —
 * the mutation itself lives in the page controller and its result toast.
 */

import { useState, type ReactElement } from "react";

import type { WorkspaceEditPosition } from "../../api/v2/types";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Tabs } from "../../components/ui/Tabs";

/** Single-path form (new file, new folder, move target). */
export function PathInputModal({
  title,
  label,
  initial = "",
  placeholder,
  submitLabel,
  busy,
  onSubmit,
  onClose,
}: {
  title: string;
  label: string;
  initial?: string;
  placeholder?: string;
  submitLabel: string;
  busy: boolean;
  onSubmit: (path: string) => void;
  onClose: () => void;
}): ReactElement {
  useI18n();
  const [value, setValue] = useState(initial);
  return (
    <Modal title={title} onClose={onClose} width="max-w-md">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim() !== "") onSubmit(value.trim());
        }}
      >
        <label className="block space-y-1">
          <span className="text-[12px] text-fg-muted">{label}</span>
          <input
            // eslint-disable-next-line jsx-a11y/no-autofocus -- modal form focus
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={placeholder}
            className="h-8 w-full rounded-lg border border-line bg-bg px-3 font-mono text-[12.5px] outline-none focus:border-accent"
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("runtime.cancel")}</Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={value.trim() === ""}
          >
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Append explicit text to a text resource. */
export function AppendModal({
  busy,
  onSubmit,
  onClose,
}: {
  busy: boolean;
  onSubmit: (text: string) => void;
  onClose: () => void;
}): ReactElement {
  useI18n();
  const [text, setText] = useState("");
  return (
    <Modal title={t("workspace.appendText")} onClose={onClose}>
      <div className="space-y-3">
        <textarea
          // eslint-disable-next-line jsx-a11y/no-autofocus -- modal form focus
          autoFocus
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={6}
          placeholder={t("workspace.textAppendedEndFile")}
          className="w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 font-mono text-[12.5px] leading-5 outline-none focus:border-accent"
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("runtime.cancel")}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={text === ""}
            onClick={() => onSubmit(text)}
          >
            {t("workspace.append")}</Button>
        </div>
      </div>
    </Modal>
  );
}

/** One anchor-aware edit (POST /edit; the backend verifies uniqueness). */
export function ReplaceModal({
  busy,
  onSubmit,
  onClose,
}: {
  busy: boolean;
  onSubmit: (
    oldText: string,
    newText: string,
    position: WorkspaceEditPosition,
  ) => void;
  onClose: () => void;
}): ReactElement {
  useI18n();
  const [position, setPosition] = useState<WorkspaceEditPosition>("replace");
  const [oldText, setOldText] = useState("");
  const [newText, setNewText] = useState("");
  const isInsert = position === "before" || position === "after";
  const canSubmit = oldText !== "" && (!isInsert || newText !== "");

  return (
    <Modal title={t("workspace.findReplace")} onClose={onClose}>
      <div className="space-y-3">
        <Tabs
          items={[
            { value: "replace", label: t("workspace.editModeReplace") },
            { value: "before", label: t("workspace.editModeBefore") },
            { value: "after", label: t("workspace.editModeAfter") },
          ]}
          value={position}
          onChange={setPosition}
        />
        <label className="block space-y-1">
          <span className="text-[12px] text-fg-muted">
            {isInsert
              ? t("workspace.anchorMustMatchOnce")
              : t("workspace.findMustMatchExactlyOnce")}
          </span>
          <textarea
            // eslint-disable-next-line jsx-a11y/no-autofocus -- modal form focus
            autoFocus
            value={oldText}
            onChange={(event) => setOldText(event.target.value)}
            rows={3}
            className="w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 font-mono text-[12.5px] leading-5 outline-none focus:border-accent"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-[12px] text-fg-muted">
            {isInsert ? t("workspace.insertText") : t("workspace.replace")}
          </span>
          <textarea
            value={newText}
            onChange={(event) => setNewText(event.target.value)}
            rows={3}
            className="w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 font-mono text-[12.5px] leading-5 outline-none focus:border-accent"
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("runtime.cancel")}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!canSubmit}
            onClick={() => onSubmit(oldText, newText, position)}
          >
            {isInsert ? t("workspace.insertAction") : t("workspace.replace2")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
