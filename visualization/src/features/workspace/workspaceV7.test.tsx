// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { JsonObject } from "../../api/v2/json";
import type { WorkspaceResourceRecord } from "../../api/v2/types";
import {
  bodyJson,
  errorResponse,
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  queryOf,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { t } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import { useInspectorStore } from "../../store/inspectorStore";
import { useComposerDraft } from "../chat/composer/composerDraft";
import { resetTurnController } from "../chat/turnController";
import { extractWorkspaceOutline, splitFrontmatter } from "./outlineModel";
import { resolveWorkspaceMoveTarget } from "./Sidebar";
import { useWorkspacePage } from "./store";
import { WorkspacePage } from "./WorkspacePage";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIVE = "2026-12-26";
const ARCHIVE = "2026-12-25";
const EXPIRED_DAY = "2026-08-01";

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let scrollSpy: ReturnType<typeof vi.fn>;
let originalScrollIntoView: typeof Element.prototype.scrollIntoView;

beforeEach(() => {
  resetTurnController();
  resetAppStores();
  useComposerDraft.getState().clearAttachments();
  useComposerDraft.getState().setDraft("");
  useInspectorStore.getState().close();
  useWorkspacePage.setState({
    day: null,
    ref: null,
    fragment: null,
    panel: "files",
    searchOpen: false,
    drafts: {},
    quickDraft: "",
    activeDocument: null,
    scrollState: { scrollable: false, progress: 0, activeOutlineId: null },
    activeControllers: null,
    returnFrom: null,
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  wireConnectedStores(endpoint, makeStatus({ activeDay: ACTIVE }));
  endpoint.get("/v2/days", () =>
    jsonResponse({
      items: [
        { day: ACTIVE, active: true },
        { day: ARCHIVE, active: false },
        { day: EXPIRED_DAY, active: false },
      ],
      next_before: null,
    }),
  );
  scrollSpy = vi.fn();
  originalScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollSpy as never;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
  resetTurnController();
  resetAppStores();
});

function v7Record(
  path: string,
  overrides: Partial<WorkspaceResourceRecord> = {},
): WorkspaceResourceRecord {
  const isInput = path === "inputs" || path.startsWith("inputs/");
  return {
    ref: `workspace:${path}`,
    relative_path: path,
    kind: "text",
    media_type: "text/markdown",
    suffix: ".md",
    summary: "Markdown, 128 bytes",
    size: 128,
    mtime_ns: 1000,
    pinned: false,
    pin_sources: [],
    project: null,
    can_pin: !isInput,
    read_only: isInput,
    ...overrides,
  };
}

function v7Manifest(
  day: string,
  records: WorkspaceResourceRecord[],
  explicitPins: string[] = [],
): Record<string, unknown> {
  return {
    schema_version: 7,
    day,
    explicit_pins: explicitPins,
    resources: records,
  };
}

function textPage(
  ref: string,
  day: string,
  text: string,
  page: { complete?: boolean; next?: string | null; editable?: boolean } = {},
): JsonObject {
  return {
    ref,
    locator: { ref, day },
    day,
    text,
    size: text.length,
    media_type: "text/markdown",
    editable: page.editable ?? true,
    truncated: false,
    complete: page.complete ?? true,
    next_continuation: page.next ?? null,
  };
}

async function renderPage(): Promise<void> {
  await act(async () => {
    root.render(<WorkspacePage />);
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function fileRow(path: string): HTMLButtonElement {
  const row = Array.from(container.querySelectorAll("button[title]")).find(
    (candidate) => candidate.getAttribute("title")?.split("\n")[0] === path,
  );
  if (!row) throw new Error(`file row "${path}" not rendered`);
  return row as HTMLButtonElement;
}

describe("Workspace v7 PIN, inputs/ read-only guard, copy, project view, and archive lifecycle", () => {
  it("distinguishes explicit vs derived PINs and informs when unpinning leaves derived project retention active", async () => {
    let records = [
      v7Record("projects/core.project.md", {
        pinned: true,
        pin_sources: ["project"],
        project: {
          title: "Core R&D",
          status: "valid",
          roots: [{ key: "repo", path: "D:/projects/core", exists: true }],
          linked_refs: ["workspace:notes/spec.md"],
          unresolved_refs: [],
          omitted_count: 0,
        },
      }),
      v7Record("notes/spec.md", {
        pinned: true,
        pin_sources: ["explicit", "workspace:projects/core.project.md"],
      }),
    ];

    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(v7Manifest(ACTIVE, records, ["workspace:notes/spec.md"])),
    );
    endpoint.post("/v2/workspace/pin", (req) => {
      const payload = bodyJson(req) as { refs: string[]; pinned?: boolean };
      expect(payload).toEqual({
        refs: ["workspace:notes/spec.md"],
        pinned: false,
      });
      records = [
        records[0]!,
        v7Record("notes/spec.md", {
          pinned: true,
          pin_sources: ["workspace:projects/core.project.md"],
        }),
      ];
      return jsonResponse({
        records: [records[1]],
        manifest: v7Manifest(ACTIVE, records, []),
      });
    });

    await renderPage();
    await flush();

    const projectPin = container.querySelector<HTMLButtonElement>(
      '[data-ws-pin-toggle="projects/core.project.md"]',
    );
    const specPin = container.querySelector<HTMLButtonElement>(
      '[data-ws-pin-toggle="notes/spec.md"]',
    );
    expect(projectPin?.dataset.wsPinState).toBe("derived");
    expect(specPin?.dataset.wsPinState).toBe("explicit");

    await act(async () => {
      specPin!.click();
    });
    await flush();

    const updatedPin = container.querySelector<HTMLButtonElement>(
      '[data-ws-pin-toggle="notes/spec.md"]',
    );
    expect(updatedPin?.dataset.wsPinState).toBe("derived");
    expect(
      useAppStore
        .getState()
        .toasts.some((item) =>
          JSON.stringify(item.text).includes("stillPinnedDerived"),
        ),
    ).toBe(true);
  });

  it("enforces read-only guards on inputs/ across drag, drop, New File prefix, F2, and copies to today with 409 conflict hint", async () => {
    expect(resolveWorkspaceMoveTarget("inputs/shot.png", "file", "notes")).toBeNull();
    expect(resolveWorkspaceMoveTarget("notes/a.md", "file", "inputs")).toBeNull();

    const inputImg = v7Record("inputs/1432-T01-01.png", {
      kind: "image",
      media_type: "image/png",
      suffix: ".png",
      size: 4096,
      can_pin: false,
      read_only: true,
    });
    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(v7Manifest(ACTIVE, [inputImg])),
    );
    endpoint.get("/v2/workspace/blob", () =>
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }),
    );

    let copyCalls = 0;
    endpoint.post("/v2/workspace/copy", (req) => {
      copyCalls += 1;
      const body = bodyJson(req) as { source_ref: string; target_ref: string };
      expect(body.source_ref).toBe("workspace:inputs/1432-T01-01.png");
      if (copyCalls === 1) {
        return errorResponse(409, "workspace.conflict");
      }
      const created = v7Record("assets/saved.png", {
        kind: "image",
        media_type: "image/png",
        suffix: ".png",
        size: 4096,
        can_pin: true,
        read_only: false,
      });
      return jsonResponse({
        record: created,
        manifest: v7Manifest(ACTIVE, [inputImg, created]),
      });
    });

    await renderPage();
    await flush();

    // `inputs` folder and child file row never mount `data-ws-drop-dir`
    const fileNodeEl = container.querySelector(
      '[data-ws-node-path="inputs/1432-T01-01.png"]',
    );
    expect(fileNodeEl?.getAttribute("data-ws-no-drop")).toBe("true");
    expect(fileNodeEl?.hasAttribute("data-ws-drop-dir")).toBe(false);

    await act(async () => {
      fileRow("inputs/1432-T01-01.png").click();
    });
    await flush();

    expect(container.textContent).toContain(t("workspace.managedInputReadOnly"));
    expect(
      container.querySelector(`button[aria-label="${t("workspace.moveRename")}"]`),
    ).toBeNull();
    expect(
      container.querySelector(`button[aria-label="${t("workspace.moveTrash")}"]`),
    ).toBeNull();

    // F2 shortcut is ignored on read-only input
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F2", bubbles: true }),
      );
    });
    expect(document.body.textContent).not.toContain(t("workspace.targetPath"));

    // New File pre-fill falls back to "" instead of "inputs/"
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          `button[aria-label="${t("workspace.newFile")}"]`,
        )!
        .click();
    });
    const newPathInput = document.body.querySelector<HTMLInputElement>(
      "input.font-mono",
    )!;
    expect(newPathInput.value).toBe("");
    await act(async () => {
      Array.from(document.body.querySelectorAll("button"))
        .find((b) => b.textContent?.trim() === t("runtime.cancel"))!
        .click();
    });

    // Copy to today's workspace pre-fills `assets/1432-T01-01.png`, surfaces 409 conflict inline, and succeeds after edit
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          `button[aria-label="${t("workspace.copyToToday")}"]`,
        )!
        .click();
    });
    const copyInput = document.body.querySelector<HTMLInputElement>(
      '[data-testid="ws-copy-target-input"]',
    )!;
    expect(copyInput.value).toBe("assets/1432-T01-01.png");

    await act(async () => {
      copyInput.form!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await flush();
    expect(
      document.body.querySelector('[data-testid="ws-copy-conflict-hint"]'),
    ).not.toBeNull();

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      setter.call(copyInput, "assets/saved.png");
      copyInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      copyInput.form!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await flush();
    expect(copyCalls).toBe(2);
    expect(container.textContent).toContain("saved.png");
  });

  it("strips YAML frontmatter without fake Setext H2s, preserves 1-based outline line numbers, highlights #root/<key> without loadMore loops, and cites project from CompanionDock", async () => {
    const projectSource = [
      "---",
      'title: "TinySoul Workbench"',
      "roots:",
      '  repo: "D:/project/TinySoul"',
      "pins:",
      "  - notes/architecture.md",
      "---",
      "",
      "# TinySoul Workbench",
      "",
      "## Architecture Notes",
      "Details.",
    ].join("\n");

    const split = splitFrontmatter(projectSource);
    expect(split.frontmatter).toContain("roots:");
    expect(split.bodyStartLine).toBe(8);

    const outline = extractWorkspaceOutline({
      text: projectSource,
      isMarkdown: true,
      suffix: ".md",
      mediaType: "text/markdown",
    });
    expect(outline.items.map((item) => ({ title: item.title, line: item.line }))).toEqual([
      { title: "TinySoul Workbench", line: 9 },
      { title: "Architecture Notes", line: 11 },
    ]);

    const projRecord = v7Record("projects/tinysoul.project.md", {
      pinned: true,
      pin_sources: ["project"],
      project: {
        title: "TinySoul Workbench",
        status: "valid",
        roots: [{ key: "repo", path: "D:/project/TinySoul", exists: true }],
        linked_refs: ["workspace:notes/architecture.md"],
        unresolved_refs: [],
        omitted_count: 0,
      },
    });

    endpoint.get("/v2/workspace/manifest", () =>
      jsonResponse(v7Manifest(ACTIVE, [projRecord])),
    );
    endpoint.get("/v2/workspace/resource", () =>
      jsonResponse(
        textPage("workspace:projects/tinysoul.project.md", ACTIVE, projectSource, {
          complete: false,
          next: "page-2-should-not-auto-fetch",
        }),
      ),
    );

    useWorkspacePage.getState().openFile({
      ref: "workspace:projects/tinysoul.project.md",
      day: null,
      fragment: "root/repo",
    });

    await renderPage();
    await flush();

    // Only the initial first page was read — `#root/repo` NEVER triggers `loadMore`!
    expect(endpoint.calls("/v2/workspace/resource")).toHaveLength(1);
    const rootSlot = container.querySelector<HTMLElement>(
      '[data-testid="ws-project-root-repo"]',
    );
    expect(rootSlot?.getAttribute("data-highlighted")).toBe("true");
    // YAML's last line `  - notes/architecture.md` + `---` is NOT rendered as a fake `<h2>`!
    const h2Texts = Array.from(container.querySelectorAll("h2")).map(
      (el) => el.textContent,
    );
    expect(h2Texts).toEqual(["Architecture Notes"]);

    // CompanionDock displays "引用当前项目" and inserts `workspace:projects/tinysoul.project.md#root/repo`
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="ws-dock-trigger-orb"]')!
        .click();
    });
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-testid="ws-dock-quick-chat"]')!
        .click();
    });
    const citeBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-dock-cite-project"]',
    );
    expect(citeBtn).not.toBeNull();
    await act(async () => {
      citeBtn!.click();
    });
    expect(useWorkspacePage.getState().quickDraft).toContain(
      "workspace:projects/tinysoul.project.md#root/repo",
    );
  });

  it("makes zero resource/blob requests on archived not_archived records (including tree hover), supports single-hop return, and renders 410 expired card while keeping Trash usable", async () => {
    const archivedRecords: WorkspaceResourceRecord[] = [
      v7Record("notes/pinned-guide.md", {
        pinned: true,
        pin_sources: ["explicit"],
        body_status: "not_archived",
      }),
      v7Record("notes/frozen.md", {
        pinned: false,
        pin_sources: [],
        body_status: "stored",
      }),
    ];
    const activeRecords: WorkspaceResourceRecord[] = [
      v7Record("notes/pinned-guide.md", {
        pinned: true,
        pin_sources: ["explicit"],
      }),
    ];

    endpoint.get("/v2/workspace/manifest", (req) => {
      const day = queryOf(req, "day");
      if (day === EXPIRED_DAY) {
        return errorResponse(410, "workspace.archive_expired");
      }
      if (day === ARCHIVE) {
        return jsonResponse(v7Manifest(ARCHIVE, archivedRecords));
      }
      return jsonResponse(v7Manifest(ACTIVE, activeRecords));
    });
    endpoint.get("/v2/workspace/resource", (req) => {
      const day = queryOf(req, "day");
      if (day === ARCHIVE) {
        throw new Error("must not request resource body for not_archived");
      }
      return jsonResponse(
        textPage("workspace:notes/pinned-guide.md", ACTIVE, "# Live Today Body"),
      );
    });
    endpoint.get("/v2/workspace/trash", () =>
      jsonResponse({ items: [], next_continuation: null }),
    );

    useWorkspacePage.setState({ day: ARCHIVE, ref: null, fragment: null });
    await renderPage();
    await flush();

    // Hovering `not_archived` `.md` row in file tree issues ZERO `/v2/workspace/resource` requests
    const pinnedRow = fileRow("notes/pinned-guide.md");
    await act(async () => {
      pinnedRow.dispatchEvent(
        new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }),
      );
      await new Promise((resolve) => setTimeout(resolve, 110));
    });
    expect(endpoint.calls("/v2/workspace/resource")).toHaveLength(0);

    // Selecting `not_archived` renders the historical record card with zero content fetches
    await act(async () => {
      pinnedRow.click();
    });
    await flush();
    expect(endpoint.calls("/v2/workspace/resource")).toHaveLength(0);
    expect(
      container.querySelector('[data-testid="ws-not-archived-card"]'),
    ).not.toBeNull();

    // Single-hop jump to today's same-path file + transient `← 2026-12-25 记录` return pill
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>(
          '[data-testid="ws-open-current-same-path"]',
        )!
        .click();
    });
    await flush();
    expect(useWorkspacePage.getState().day).toBeNull();
    expect(container.textContent).toContain("Live Today Body");
    const returnPill = container.querySelector<HTMLButtonElement>(
      '[data-testid="ws-return-archive-pill"]',
    );
    expect(returnPill?.textContent).toContain(ARCHIVE);

    await act(async () => {
      returnPill!.click();
    });
    await flush();
    expect(useWorkspacePage.getState().day).toBe(ARCHIVE);
    expect(
      container.querySelector('[data-testid="ws-not-archived-card"]'),
    ).not.toBeNull();

    // Switching to an expired archive day (`410`) renders `ws-archive-expired-card` while Trash remains accessible
    await act(async () => {
      useWorkspacePage.getState().setDay(EXPIRED_DAY);
    });
    await flush();
    expect(
      container.querySelector('[data-testid="ws-archive-expired-card"]'),
    ).not.toBeNull();

    const trashTabBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === t("workspace.trashTab"),
    )!;
    await act(async () => {
      trashTabBtn.click();
    });
    await flush();
    expect(endpoint.calls("/v2/workspace/trash").length).toBeGreaterThan(0);
  });
});
