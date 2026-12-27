import { useState, type ReactElement } from "react";
import { FolderKanban, Plus, Trash2 } from "lucide-react";

import { Button, IconButton } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { t, useI18n } from "../../i18n";

const MAX_PROJECT_ROOTS = 16;
const ROOT_KEY_RE = /^[a-zA-Z0-9_-]{1,32}$/;

interface RootDraftRow {
  id: number;
  key: string;
  path: string;
}

function slugifyProjectTitle(title: string): string {
  const ascii = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return ascii || "project";
}

export function ensureProjectMarkdownPath(rawPath: string): string {
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  while (cleaned.startsWith("/")) cleaned = cleaned.slice(1);
  while (cleaned.endsWith("/")) cleaned = cleaned.slice(0, -1);
  if (cleaned === "") return "projects/project.project.md";
  if (cleaned.toLowerCase().endsWith(".project.md")) return cleaned;
  if (cleaned.toLowerCase().endsWith(".md")) {
    return `${cleaned.slice(0, -3)}.project.md`;
  }
  return `${cleaned}.project.md`;
}

function isLikelyAbsoluteHostPath(path: string): boolean {
  const trimmed = path.trim();
  return /^([a-zA-Z]:[\\/]|\/|\\\\[^\\/])/.test(trimmed);
}

export function buildProjectMarkdown(input: {
  title: string;
  roots: readonly { key: string; path: string }[];
}): string {
  const cleanTitle = input.title.trim() || "Project";
  const lines: string[] = ["---", `title: ${JSON.stringify(cleanTitle)}`];
  if (input.roots.length > 0) {
    lines.push("roots:");
    for (const root of input.roots) {
      const normalizedPath = root.path.trim().replace(/\\/g, "/");
      lines.push(`  ${root.key.trim()}: ${JSON.stringify(normalizedPath)}`);
    }
  } else {
    lines.push("roots: {}");
  }
  lines.push("pins: []", "---", "", `# ${cleanTitle}`, "");
  return lines.join("\n");
}

export function NewProjectDialog({
  initialDirPrefix = "",
  busy,
  onCreate,
  onClose,
}: {
  initialDirPrefix?: string;
  busy: boolean;
  onCreate: (path: string, markdown: string) => Promise<void> | void;
  onClose: () => void;
}): ReactElement {
  useI18n();
  const basePrefix = initialDirPrefix !== "" ? initialDirPrefix : "projects/";
  const [title, setTitle] = useState("");
  const [pathInput, setPathInput] = useState(`${basePrefix}project.project.md`);
  const [pathTouched, setPathTouched] = useState(false);
  const [roots, setRoots] = useState<RootDraftRow[]>([]);
  const [nextRowId, setNextRowId] = useState(1);

  const filledRoots = roots.filter(
    (row) => row.key.trim() !== "" || row.path.trim() !== "",
  );
  const seenKeys = new Set<string>();
  let rootsValid = true;
  for (const row of filledRoots) {
    const k = row.key.trim();
    const p = row.path.trim();
    if (
      !ROOT_KEY_RE.test(k) ||
      seenKeys.has(k) ||
      !isLikelyAbsoluteHostPath(p)
    ) {
      rootsValid = false;
      break;
    }
    seenKeys.add(k);
  }

  const canSubmit =
    title.trim() !== "" && pathInput.trim() !== "" && rootsValid && !busy;

  const handleTitleChange = (nextTitle: string) => {
    setTitle(nextTitle);
    if (!pathTouched) {
      setPathInput(`${basePrefix}${slugifyProjectTitle(nextTitle)}.project.md`);
    }
  };

  const addRootRow = () => {
    if (roots.length >= MAX_PROJECT_ROOTS) return;
    setRoots((prev) => [
      ...prev,
      { id: nextRowId, key: prev.length === 0 ? "repo" : "", path: "" },
    ]);
    setNextRowId((n) => n + 1);
  };

  return (
    <Modal
      title={t("workspace.newProjectTitle")}
      onClose={onClose}
      width="max-w-lg"
    >
      <form
        className="space-y-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSubmit) return;
          const targetPath = ensureProjectMarkdownPath(pathInput);
          const markdown = buildProjectMarkdown({
            title,
            roots: filledRoots.map((r) => ({
              key: r.key.trim(),
              path: r.path.trim(),
            })),
          });
          void onCreate(targetPath, markdown);
        }}
      >
        <label className="block space-y-1">
          <span className="text-[12px] font-medium text-fg-muted">
            {t("workspace.projectTitleLabel")}
          </span>
          <input
            // eslint-disable-next-line jsx-a11y/no-autofocus -- modal primary input
            autoFocus
            data-testid="ws-new-project-title"
            value={title}
            onChange={(event) => handleTitleChange(event.target.value)}
            placeholder={t("workspace.projectTitlePlaceholder")}
            className="h-8.5 w-full rounded-lg border border-line bg-bg px-3 text-[13px] text-fg outline-none focus:border-accent"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[12px] font-medium text-fg-muted">
            {t("workspace.projectPathLabel")}
          </span>
          <div className="relative flex items-center">
            <FolderKanban
              size={13.5}
              className="pointer-events-none absolute left-2.5 text-domain-workspace opacity-85"
            />
            <input
              data-testid="ws-new-project-path"
              value={pathInput}
              onChange={(event) => {
                setPathTouched(true);
                setPathInput(event.target.value);
              }}
              className="h-8.5 w-full rounded-lg border border-line bg-bg pr-3 pl-8 font-mono text-[12.5px] text-fg outline-none focus:border-accent"
            />
          </div>
        </label>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-fg-muted">
              {t("workspace.projectRootsLabel")}
            </span>
            {roots.length < MAX_PROJECT_ROOTS && (
              <button
                type="button"
                data-testid="ws-new-project-add-root"
                onClick={addRootRow}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-accent transition-colors hover:bg-active"
              >
                <Plus size={12} />
                <span>{t("workspace.projectAddRoot")}</span>
              </button>
            )}
          </div>
          <p className="text-[11px] leading-4.5 text-fg-faint">
            {t("workspace.projectRootsHint")}
          </p>

          {roots.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {roots.map((row) => {
                const keyTrimmed = row.key.trim();
                const pathTrimmed = row.path.trim();
                const rowTouched = keyTrimmed !== "" || pathTrimmed !== "";
                const keyInvalid = rowTouched && !ROOT_KEY_RE.test(keyTrimmed);
                const pathInvalid =
                  rowTouched && !isLikelyAbsoluteHostPath(pathTrimmed);
                return (
                  <div key={row.id} className="flex items-center gap-1.5">
                    <input
                      value={row.key}
                      onChange={(event) =>
                        setRoots((prev) =>
                          prev.map((item) =>
                            item.id === row.id
                              ? { ...item, key: event.target.value }
                              : item,
                          ),
                        )
                      }
                      placeholder={t("workspace.projectRootKeyPlaceholder")}
                      className={`h-8 w-28 shrink-0 rounded-lg border bg-bg px-2.5 font-mono text-[12px] outline-none ${
                        keyInvalid
                          ? "border-warning focus:border-warning"
                          : "border-line focus:border-accent"
                      }`}
                    />
                    <input
                      value={row.path}
                      onChange={(event) =>
                        setRoots((prev) =>
                          prev.map((item) =>
                            item.id === row.id
                              ? { ...item, path: event.target.value }
                              : item,
                          ),
                        )
                      }
                      placeholder={t("workspace.projectRootPathPlaceholder")}
                      className={`h-8 min-w-0 flex-1 rounded-lg border bg-bg px-2.5 font-mono text-[12px] outline-none ${
                        pathInvalid
                          ? "border-warning focus:border-warning"
                          : "border-line focus:border-accent"
                      }`}
                    />
                    <IconButton
                      label={t("common.remove")}
                      className="h-7 w-7 shrink-0"
                      onClick={() =>
                        setRoots((prev) =>
                          prev.filter((item) => item.id !== row.id),
                        )
                      }
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("runtime.cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={!canSubmit}
          >
            {t("workspace.projectCreateSubmit")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
