// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetAppStores } from "../../../app/testing";
import { resetPresentation } from "../../../features/settings/presentationController";
import { MarkdownEditor, SLASH_MENU_ITEMS } from "./MarkdownEditor";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

if (typeof Range !== "undefined") {
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0);
  Range.prototype.getClientRects ??= () =>
    ({
      length: 0,
      item: () => null,
      [Symbol.iterator]: function* () {},
    }) as unknown as DOMRectList;
}

describe("MarkdownEditor rich blocks, slash menu, and heading shortcuts", () => {
  let container: HTMLDivElement;
  let portalHost: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetPresentation();
    resetAppStores();
    portalHost = document.createElement("div");
    portalHost.id = "root";
    document.body.appendChild(portalHost);
    container = document.createElement("div");
    portalHost.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    portalHost.remove();
    resetPresentation();
    resetAppStores();
  });

  it("exposes the concise 4-item slash menu definition (code, math, quote, table)", () => {
    expect(SLASH_MENU_ITEMS.map((item) => item.id)).toEqual([
      "code",
      "math",
      "quote",
      "table",
    ]);
  });

  it("round-trips $$ display math blocks with live KaTeX preview and updates Markdown on edit", async () => {
    const onChange = vi.fn();
    const initial = "# Notes\n\n$$\nE = mc^2\n$$\n";
    await act(async () => {
      root.render(
        <MarkdownEditor
          value={initial}
          onChange={onChange}
          onSaveShortcut={() => undefined}
          ariaLabel="Editor"
        />,
      );
    });

    expect(container.querySelector(".cb-math .katex")).not.toBeNull();
    const formulaInput = container.querySelector<HTMLTextAreaElement>(
      "textarea",
    )!;
    expect(formulaInput).not.toBeNull();
    expect(formulaInput.value).toBe("E = mc^2");

    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      setter?.call(formulaInput, "a^2 + b^2 = c^2");
      formulaInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(onChange).toHaveBeenCalled();
    const calls = onChange.mock.calls;
    const latestMarkdown = calls[calls.length - 1]?.[0] as string;
    expect(latestMarkdown).toContain("$$\na^2 + b^2 = c^2\n$$");
  });

  it("toggles H1 / H2 / H3 with Ctrl+1 / Ctrl+2 / Ctrl+3 and updates code block language", async () => {
    let currentValue = "Heading candidate\n\n```python\ndef run():\n    return 1\n```";
    const onSave = vi.fn();
    await act(async () => {
      root.render(
        <MarkdownEditor
          value={currentValue}
          onChange={(next) => {
            currentValue = next;
          }}
          onSaveShortcut={onSave}
          ariaLabel="Editor"
        />,
      );
    });

    const editable = container.querySelector<HTMLElement>('[role="textbox"]')!;
    expect(editable).not.toBeNull();

    // Live syntax decoration inside code block
    expect(container.querySelector(".md-editor-code-pre .hljs-keyword")).not.toBeNull();

    // Toggle H1 -> H2 -> H3 via Ctrl+1/2/3
    await act(async () => {
      editable.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "1",
          code: "Digit1",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(currentValue).toMatch(/^#\s+Heading candidate/m);

    await act(async () => {
      editable.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "2",
          code: "Digit2",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(currentValue).toMatch(/^##\s+Heading candidate/m);

    await act(async () => {
      editable.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "3",
          code: "Digit3",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(currentValue).toMatch(/^###\s+Heading candidate/m);

    // Switch code block language via NodeView selector
    const langSelect = container.querySelector<HTMLSelectElement>("select")!;
    expect(langSelect.value).toBe("python");
    await act(async () => {
      langSelect.value = "rust";
      langSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(currentValue).toContain("```rust");

    // Save shortcut (Ctrl+S)
    await act(async () => {
      editable.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          code: "KeyS",
          ctrlKey: true,
          bubbles: true,
        }),
      );
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("decorates focused empty top-level paragraphs with a non-intrusive slash hint without altering serialized Markdown", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <MarkdownEditor
          value=""
          onChange={onChange}
          onSaveShortcut={() => undefined}
          ariaLabel="Editor"
        />,
      );
    });

    const emptyParagraph = container.querySelector<HTMLParagraphElement>(
      "p[data-slash-placeholder]",
    );
    expect(emptyParagraph).not.toBeNull();
    expect(emptyParagraph?.getAttribute("data-slash-placeholder")).toContain("/");
    expect(onChange).not.toHaveBeenCalled();
  });
});
