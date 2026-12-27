import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  FolderKanban,
  Hash,
  Link2,
  Pencil,
} from "lucide-react";

import type {
  WorkspaceProjectMetadata,
  WorkspaceResourceRecord,
} from "../../api/v2/types";
import { Badge, StatusPill } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { t, useI18n } from "../../i18n";

/**
 * Human-readable tooltip / summary explaining derived `pin_sources` on a
 * Workspace resource (`"project"`, `"inherited"`, or `workspace:*.project.md`).
 */
export function describeDerivedPinSources(
  pinSources: readonly string[] | undefined,
  records?: readonly WorkspaceResourceRecord[],
): string | null {
  if (!pinSources || pinSources.length === 0) return null;
  const parts: string[] = [];
  if (pinSources.includes("project")) {
    parts.push(t("workspace.pinDerivedProjectSelf"));
  }
  const projectRefs = pinSources.filter((src) => src.startsWith("workspace:"));
  if (projectRefs.length > 0) {
    const names = projectRefs.map((ref) => {
      const hit = records?.find((r) => r.ref === ref);
      return hit?.project?.title ?? ref.replace(/^workspace:/, "");
    });
    parts.push(t("workspace.pinDerivedByProject", { sources: names.join(", ") }));
  }
  if (pinSources.includes("inherited")) {
    parts.push(t("workspace.pinDerivedInherited"));
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Micro-crystal Project Lens summary card rendered above `.project.md` body in
 * read mode (and inside `not_archived` historical record cards).
 *
 * Displays external host working roots (with `#root/<key>` calm aurora highlight
 * and 1-click host path / `#root/<key>` reference copy), linked pinned
 * Workspace resources (with `unresolved_refs` and `omitted_count` diagnostics),
 * and YAML frontmatter validation errors.
 */
export function ProjectLensCard({
  projectRef,
  project,
  isActive,
  highlightedRootKey = null,
  records = [],
  onSelectWorkspaceRef,
  onEditSource,
}: {
  projectRef: string;
  project: WorkspaceProjectMetadata;
  isActive: boolean;
  highlightedRootKey?: string | null;
  records?: readonly WorkspaceResourceRecord[];
  onSelectWorkspaceRef?: (targetRef: string) => void;
  onEditSource?: () => void;
}): ReactElement {
  useI18n();
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const copyValue = (token: string, value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => undefined);
    setCopiedToken(token);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setCopiedToken(null);
      timerRef.current = null;
    }, 1400);
  };

  const unresolvedSet = new Set(project.unresolved_refs ?? []);
  const recordByRef = new Map(records.map((r) => [r.ref, r]));
  const omittedCount = project.omitted_count ?? 0;

  return (
    <section
      data-testid="ws-project-lens-card"
      className="mb-5 rounded-xl border border-line-strong/75 bg-bg-elev/85 px-4 py-3.5 shadow-2xs dark:bg-white/[0.03]"
    >
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-domain-workspace/25 bg-domain-workspace/10 text-domain-workspace">
            <FolderKanban size={13.5} strokeWidth={1.75} />
          </span>
          <span className="truncate text-[13.5px] font-semibold text-fg">
            {project.title}
          </span>
        </div>
        <StatusPill variant="aurora">{t("workspace.projectBadge")}</StatusPill>
      </div>

      {/* Invalid YAML frontmatter diagnostic */}
      {project.status === "invalid_frontmatter" && (
        <div
          data-testid="ws-project-invalid-banner"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/35 bg-warning-soft px-3 py-2 text-[12px] text-warning"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle size={13.5} className="mt-0.5 shrink-0" />
            <div className="min-w-0 space-y-0.5">
              <div className="font-medium">
                {t("workspace.projectInvalidFrontmatter")}
              </div>
              {project.diagnostic && (
                <div className="break-words text-[11.5px] opacity-90">
                  {project.diagnostic}
                </div>
              )}
            </div>
          </div>
          {isActive && onEditSource && (
            <Button
              variant="outline"
              size="xs"
              onClick={onEditSource}
              className="shrink-0"
            >
              <Pencil size={11.5} />
              {t("workspace.projectEditSourceToFix")}
            </Button>
          )}
        </div>
      )}

      {/* External host working roots */}
      {project.roots.length > 0 && (
        <div className="mt-3 space-y-1.5">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint">
            {t("workspace.projectRootsHeading")}
          </div>
          <div className="space-y-1.5">
            {project.roots.map((root) => {
              const highlighted = highlightedRootKey === root.key;
              const rootRef = `${projectRef}#root/${root.key}`;
              const pathCopied = copiedToken === `path:${root.key}`;
              const refCopied = copiedToken === `ref:${root.key}`;
              return (
                <div
                  key={root.key}
                  id={`ws-project-root-${root.key}`}
                  data-testid={`ws-project-root-${root.key}`}
                  data-highlighted={highlighted ? "true" : undefined}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 transition-colors ${
                    highlighted
                      ? "aurora-sheath-calm bg-accent/[0.06] dark:bg-accent/[0.11]"
                      : "border-line/80 bg-bg-sunken/75 dark:bg-black/25"
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <span className="shrink-0 rounded border border-line-strong/75 bg-bg-elev px-1.5 py-0.5 font-mono text-[11px] font-semibold text-fg">
                      {root.key}
                    </span>
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg-muted"
                      title={root.path}
                    >
                      {root.path}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {isActive ? (
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] ${
                          root.exists ? "text-success" : "text-warning"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            root.exists
                              ? "bg-success ring-2 ring-success/20"
                              : "bg-warning ring-2 ring-warning/20"
                          }`}
                        />
                        <span>
                          {root.exists
                            ? t("workspace.projectRootReady")
                            : t("workspace.projectRootMissing")}
                        </span>
                      </span>
                    ) : (
                      <span className="text-[10.5px] text-fg-faint">
                        {t("workspace.projectRootHistorical")}
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() => copyValue(`path:${root.key}`, root.path)}
                      title={t("workspace.projectCopyHostPath")}
                      aria-label={t("workspace.projectCopyHostPath")}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-fg-faint transition-colors hover:bg-hover hover:text-fg"
                    >
                      {pathCopied ? (
                        <Check size={12} className="text-success" />
                      ) : (
                        <Copy size={11.5} />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => copyValue(`ref:${root.key}`, rootRef)}
                      title={t("workspace.projectCopyRootRef", { key: root.key })}
                      aria-label={t("workspace.projectCopyRootRef", {
                        key: root.key,
                      })}
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-fg-faint transition-colors hover:bg-hover hover:text-fg"
                    >
                      {refCopied ? (
                        <Check size={12} className="text-success" />
                      ) : (
                        <Hash size={11.5} />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Linked pinned Workspace resources */}
      {(project.linked_refs.length > 0 || omittedCount > 0) && (
        <div className="mt-3 space-y-1.5">
          <div className="text-[11px] font-medium tracking-wide text-fg-faint">
            {t("workspace.projectLinkedHeading")}
          </div>
          {project.linked_refs.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {project.linked_refs.map((linkedRef) => {
                const unresolved =
                  unresolvedSet.has(linkedRef) ||
                  (records.length > 0 && !recordByRef.has(linkedRef));
                const shortLabel = linkedRef.replace(/^workspace:/, "");
                return unresolved || !onSelectWorkspaceRef ? (
                  <span
                    key={linkedRef}
                    title={linkedRef}
                    className="inline-flex items-center gap-1.5 rounded-md border border-warning/30 bg-warning/[0.06] px-2 py-0.5 font-mono text-[11.5px] text-fg-muted"
                  >
                    <Link2 size={11} className="shrink-0 text-warning" />
                    <span className="max-w-[220px] truncate">{shortLabel}</span>
                    {unresolved && (
                      <Badge tone="yellow" className="px-1 py-0 text-[10px]">
                        {t("workspace.projectUnresolvedBadge")}
                      </Badge>
                    )}
                  </span>
                ) : (
                  <button
                    key={linkedRef}
                    type="button"
                    title={linkedRef}
                    onClick={() => onSelectWorkspaceRef(linkedRef)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-line bg-bg-sunken/70 px-2 py-0.5 font-mono text-[11.5px] text-fg-muted transition-colors hover:border-accent/45 hover:bg-hover hover:text-accent"
                  >
                    <Link2 size={11} className="shrink-0 text-accent/80" />
                    <span className="max-w-[240px] truncate">{shortLabel}</span>
                  </button>
                );
              })}
            </div>
          )}
          {omittedCount > 0 && (
            <div className="text-[11px] text-warning">
              {t("workspace.projectOmittedHint", { count: omittedCount })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
