/**
 * Pixel-accurate toggle switch shared across Settings (ACP/MCP object fields,
 * atomic ConfigDraft booleans, key/value tool maps, model toggles, and
 * interface preferences). Uses explicit pixel geometry (`40×22` track with an
 * `18×18` thumb anchored at `left: 2px; top: 2px`) so interface density
 * (`--spacing`) never distorts knob alignment.
 */
export function Switch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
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
      className={`relative inline-flex h-[22px] w-[40px] shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 focus-ring disabled:cursor-not-allowed disabled:opacity-45 ${
        checked
          ? "border-accent bg-accent"
          : "border-line-strong bg-bg-sunken dark:bg-white/[0.11]"
      }`}
    >
      <span
        aria-hidden
        className={`pointer-events-none absolute top-[1px] left-[1px] h-[18px] w-[18px] rounded-full bg-white shadow-xs transition-transform duration-150 ${
          checked ? "translate-x-[18px]" : "translate-x-0"
        }`}
      />
    </button>
  );
}
