import { t, useI18n } from "../../i18n";
/**
 * Workspace path modal (new file, new folder, move / rename target).
 * Each modal is a thin form — the mutation itself lives in the page controller
 * and its result toast.
 */

import { useState, type ReactElement } from "react";

import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";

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
            {t("runtime.cancel")}
          </Button>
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
