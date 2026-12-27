import { message, resolveText, effectiveLocale, type UiText } from "../../i18n";
/**
 * Directory tree derivation for the Workspace page (plan §10/P06).
 *
 * The manifest is the committed index: the tree is a pure projection of its
 * records — explicit directory records plus the parent segments implied by
 * every resource path. Directories sort before files, then alphabetically.
 * Path validation mirrors the owner ref rules; the backend stays
 * authoritative.
 *
 * The shared presentation mapping lives here too: fileKindIcon gives one
 * muted type icon per manifest record (tree rows), and TAG_TONES keeps the
 * tree and the FilePanel header reading the same tag the same way.
 */

import {
  Braces,
  File,
  FileCode,
  FileText,
  FolderKanban,
  Image,
  type LucideIcon,
} from "lucide-react";

import type { WorkspaceResourceRecord } from "../../api/v2/types";

const MARKDOWN_SUFFIXES = new Set([".md", ".markdown"]);
const TRANSIENT_SYSTEM_TOP_DIRS = new Set([
  "inputs",
  "jobs",
  "mcp",
  "connections",
]);

/** True when a Workspace path represents a `.project.md` project descriptor. */
export function isProjectMarkdownPath(path: string): boolean {
  return path.toLowerCase().endsWith(".project.md");
}

/**
 * True when a Workspace path or record is read-only / inside managed `inputs/`.
 * Used to guard default upload/create prefixes, drop targets, drag-move, and F2 rename.
 */
export function isManagedReadOnlyPath(
  path: string,
  record?: WorkspaceResourceRecord | null,
): boolean {
  if (record?.read_only === true) return true;
  if (path === "") return false;
  const first = path.split("/")[0]?.toLowerCase() ?? "";
  return first === "inputs";
}

export function isTransientSystemDirectory(path: string): boolean {
  if (path === "" || path.includes("/")) return false;
  return TRANSIENT_SYSTEM_TOP_DIRS.has(path.toLowerCase());
}

/** Classify pin state: explicit manual pin vs derived project/inherited pin vs unpinned. */
export type WorkspacePinVisualState = "explicit" | "derived" | "none";

export function classifyPinState(
  record: WorkspaceResourceRecord | null,
): WorkspacePinVisualState {
  if (record === null || record.pinned !== true) return "none";
  const sources = Array.isArray(record.pin_sources) ? record.pin_sources : [];
  if (sources.includes("explicit")) return "explicit";
  return "derived";
}
const CODE_SUFFIXES = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".rs", ".go", ".java", ".c", ".h", ".cpp", ".hpp", ".cs",
  ".rb", ".php", ".sh", ".ps1", ".css", ".scss", ".html", ".vue", ".sql",
]);
const DATA_SUFFIXES = new Set([".json", ".jsonc", ".toml", ".yaml", ".yml"]);

/**
 * The muted type icon for one manifest record: recognized suffixes get their
 * shape with a soft existing token, images follow media_type, and anything
 * unrecognized stays a plain gray File — never a guessed type.
 */
export function fileKindIcon(record: WorkspaceResourceRecord): {
  Icon: LucideIcon;
  className: string;
} {
  if (isProjectMarkdownPath(record.relative_path) || record.project != null) {
    return { Icon: FolderKanban, className: "text-domain-workspace opacity-85" };
  }
  if (record.media_type.startsWith("image/")) {
    return { Icon: Image, className: "text-domain-home opacity-75" };
  }
  const suffix = record.suffix.toLowerCase();
  if (MARKDOWN_SUFFIXES.has(suffix)) {
    return { Icon: FileText, className: "text-info opacity-75" };
  }
  if (CODE_SUFFIXES.has(suffix)) {
    return { Icon: FileCode, className: "text-success opacity-75" };
  }
  if (DATA_SUFFIXES.has(suffix)) {
    return { Icon: Braces, className: "text-warning opacity-75" };
  }
  return { Icon: File, className: "text-fg-faint" };
}

const MEDIA_TYPE_LABELS: Record<string, UiText> = {
  "text/markdown": "Markdown",
  "text/plain": message("workspace.type.plainText"),
  "text/x-python": "Python",
  "application/json": "JSON",
  "application/toml": "TOML",
  "application/yaml": "YAML",
  "text/csv": "CSV",
  "text/tab-separated-values": "TSV",
  "text/html": "HTML",
  "text/css": "CSS",
  "text/javascript": "JavaScript",
  "text/typescript": "TypeScript",
  "application/xml": "XML",
  "application/sql": "SQL",
  "text/x-shellscript": "Shell",
  "text/x-powershell": "PowerShell",
  "text/x-msdos-batch": "Batch",
  "image/png": message("workspace.type.pngImage"),
  "image/jpeg": message("workspace.type.jpegImage"),
  "image/gif": message("workspace.type.gifImage"),
  "image/webp": message("workspace.type.webpImage"),
  "application/pdf": "PDF",
  "application/msword": message("workspace.type.wordDocument"),
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": message("workspace.type.wordDocument"),
  "application/vnd.ms-powerpoint": "PowerPoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "inode/directory": message("workspace.type.directory"),
  "application/octet-stream": message("workspace.type.binary"),
};

/**
 * Readable label for a manifest media type, mirroring the backend's own
 * classification vocabulary. Unknown values pass through unchanged; an empty
 * media type renders nothing.
 */
export function mediaTypeLabel(mediaType: string): string | null {
  if (mediaType === "") return null;
  return resolveText(MEDIA_TYPE_LABELS[mediaType] ?? mediaType, effectiveLocale());
}

export interface DirectoryStats {
  /** Direct child files. */
  files: number;
  /** Direct child directories. */
  subdirs: number;
  /** Total bytes of the direct child files. */
  totalBytes: number;
}

/**
 * Direct-child statistics of one directory, aggregated from the already
 * loaded manifest — the same scope as expanding the tree node one level.
 */
export function directoryStats(
  records: WorkspaceResourceRecord[],
  dirPath: string,
): DirectoryStats {
  const prefix = `${dirPath}/`;
  let files = 0;
  let subdirs = 0;
  let totalBytes = 0;
  for (const record of records) {
    if (!record.relative_path.startsWith(prefix)) continue;
    const rest = record.relative_path.slice(prefix.length);
    if (rest.includes("/")) continue;
    if (record.kind === "directory") {
      subdirs += 1;
    } else {
      files += 1;
      totalBytes += record.size;
    }
  }
  return { files, subdirs, totalBytes };
}

export interface WorkspaceTreeNode {
  /** Workspace-relative POSIX path (the root itself is never a node). */
  path: string;
  name: string;
  kind: "directory" | "file";
  /** The manifest record of an explicit directory or of the file itself. */
  record: WorkspaceResourceRecord | null;
  children: WorkspaceTreeNode[];
}

export function buildWorkspaceTree(
  records: WorkspaceResourceRecord[],
): WorkspaceTreeNode[] {
  const root: WorkspaceTreeNode = {
    path: "",
    name: "",
    kind: "directory",
    record: null,
    children: [],
  };
  const directories = new Map<string, WorkspaceTreeNode>([["", root]]);

  const ensureDirectory = (path: string): WorkspaceTreeNode => {
    const existing = directories.get(path);
    if (existing !== undefined) return existing;
    const parentPath = parentOf(path);
    const parent = ensureDirectory(parentPath);
    const node: WorkspaceTreeNode = {
      path,
      name: path.slice(parentPath === "" ? 0 : parentPath.length + 1),
      kind: "directory",
      record: null,
      children: [],
    };
    parent.children.push(node);
    directories.set(path, node);
    return node;
  };

  for (const record of records) {
    const path = record.relative_path;
    if (path === "") continue;
    if (record.kind === "directory") {
      ensureDirectory(path).record = record;
      continue;
    }
    const parentPath = parentOf(path);
    const parent = ensureDirectory(parentPath);
    parent.children.push({
      path,
      name: path.slice(parentPath === "" ? 0 : parentPath.length + 1),
      kind: "file",
      record,
      children: [],
    });
  }

  const nodeSortRank = (node: WorkspaceTreeNode, isRootLevel: boolean): number => {
    if (node.kind === "directory") {
      if (isRootLevel && isTransientSystemDirectory(node.path)) {
        // Place transient system directories (`inputs`, `jobs`, `mcp`, `connections`)
        // below `.project.md` and user-pinned files so active work stays prominent.
        return 3;
      }
      return node.record?.pinned === true ? 0 : 1;
    }
    if (isProjectMarkdownPath(node.path) || node.record?.project != null) {
      return 2;
    }
    if (node.record?.pinned === true) {
      return 2;
    }
    return 4;
  };

  const sortLevel = (nodes: WorkspaceTreeNode[], isRootLevel: boolean): void => {
    nodes.sort((a, b) => {
      const rankDiff =
        nodeSortRank(a, isRootLevel) - nodeSortRank(b, isRootLevel);
      if (rankDiff !== 0) return rankDiff;
      if (a.kind === "file" && b.kind === "file") {
        const aProj = isProjectMarkdownPath(a.path) ? 0 : 1;
        const bProj = isProjectMarkdownPath(b.path) ? 0 : 1;
        if (aProj !== bProj) return aProj - bProj;
      }
      return a.name.localeCompare(b.name);
    });
    for (const node of nodes) sortLevel(node.children, false);
  };
  sortLevel(root.children, true);
  return root.children;
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Top-level directory paths, for the search scope choices. */
export function topLevelDirectories(
  records: WorkspaceResourceRecord[],
): string[] {
  const dirs = new Set<string>();
  for (const record of records) {
    const path = record.relative_path;
    if (path === "") continue;
    const slash = path.indexOf("/");
    if (slash > 0) dirs.add(path.slice(0, slash));
    else if (record.kind === "directory") dirs.add(path);
  }
  return [...dirs].sort((a, b) => a.localeCompare(b));
}

/** Client-side workspace path check (mirrors the owner ref rules). */
export function isValidWorkspacePath(path: string): boolean {
  if (
    path === "" ||
    path.includes("\\") ||
    path.startsWith("/") ||
    path.includes("\0")
  ) {
    return false;
  }
  for (const part of path.split("/")) {
    if (part === "" || part === "." || part === ".." || part.includes(":")) {
      return false;
    }
  }
  return true;
}

/** Normalize a user-typed path: optional prefix and edge slashes stripped. */
export function normalizeWorkspacePath(input: string): string {
  let value = input.trim();
  if (value.startsWith("workspace:")) value = value.slice("workspace:".length);
  while (value.startsWith("/")) value = value.slice(1);
  while (value.endsWith("/")) value = value.slice(0, -1);
  return value;
}
