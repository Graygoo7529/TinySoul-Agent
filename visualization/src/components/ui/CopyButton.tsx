import { useState } from "react";
import { Check, Copy } from "lucide-react";

import { useI18n } from "../../i18n";

export function CopyButton({
  text,
  label,
  className = "",
}: {
  text: () => string;
  label?: string;
  className?: string;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const resolvedLabel = label ?? t("common.copy");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text());
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable in some contexts; fail quietly.
    }
  };

  return (
    <button
      type="button"
      onClick={copy}
      title={resolvedLabel}
      className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] text-fg-faint transition-colors hover:bg-hover hover:text-fg ${className}`}
    >
      {copied ? <Check size={12} className="text-success" /> : <Copy size={12} />}
      {copied ? t("common.copied") : resolvedLabel}
    </button>
  );
}
