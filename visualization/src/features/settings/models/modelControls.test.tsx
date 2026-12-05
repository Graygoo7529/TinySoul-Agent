// @vitest-environment jsdom
/**
 * OrderableRow pointer-capture reorder contract: only the grip initiates a
 * reorder drag, sibling slots displace live as the pointer crosses midpoints,
 * releasing without crossing a midpoint is a no-op, Escape / pointercancel
 * aborts cleanly without committing, and keyboard ArrowUp/ArrowDown on the
 * grip moves one step.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OptionalNumberInput, OrderableRow } from "./modelControls";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function pointer(
  type: string,
  init: { clientY?: number; pointerId?: number; button?: number } = {},
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    clientY: init.clientY ?? 0,
    pointerId: init.pointerId ?? 1,
    button: init.button ?? 0,
  });
  return event;
}

describe("OrderableRow pointer-capture reorder", () => {
  let host: HTMLDivElement;
  let root: Root;
  let moves: Array<{ from: number; to: number }>;

  beforeEach(async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    moves = [];
    await act(async () => {
      root.render(
        <div>
          {["alpha", "beta", "gamma"].map((name, index) => (
            <OrderableRow
              key={name}
              index={index}
              count={3}
              disabled={false}
              onMove={(target) => moves.push({ from: index, to: target })}
              onRemove={null}
              ariaLabel={`Row ${index + 1}`}
            >
              <input aria-label={`Input ${name}`} defaultValue={name} />
            </OrderableRow>
          ))}
        </div>,
      );
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const slots = () => [...host.querySelectorAll<HTMLDivElement>("[data-orderable-slot]")];
  const grips = () =>
    slots().map(
      (slot) => slot.querySelector<HTMLButtonElement>("button")!,
    );

  it("ignores pointerdown on inner form controls and only starts drag from the grip", async () => {
    const innerInput = host.querySelector<HTMLInputElement>('input[aria-label="Input alpha"]')!;
    await act(async () => {
      innerInput.dispatchEvent(pointer("pointerdown", { clientY: 0 }));
      window.dispatchEvent(pointer("pointermove", { clientY: 90 }));
      window.dispatchEvent(pointer("pointerup", { clientY: 90 }));
    });
    expect(moves).toEqual([]);
    expect(slots()[0]!.hasAttribute("data-dragging")).toBe(false);
  });

  it("displaces crossed sibling slots live while dragging down and commits target index on release", async () => {
    // In jsdom (zero DOM rects), virtual slot stride is 42px:
    // index 0 center = 0, index 1 center = 42, index 2 center = 84.
    await act(async () => {
      grips()[0]!.dispatchEvent(pointer("pointerdown", { clientY: 0, pointerId: 7 }));
    });
    expect(slots()[0]!.getAttribute("data-dragging")).toBe("true");

    await act(async () => {
      window.dispatchEvent(pointer("pointermove", { clientY: 95, pointerId: 7 }));
    });
    // Both slot 1 and slot 2 shift up by one stride (-42px) while slot 0 floats at +95px.
    expect(slots()[1]!.style.transform).toContain("-42px");
    expect(slots()[2]!.style.transform).toContain("-42px");

    await act(async () => {
      window.dispatchEvent(pointer("pointerup", { clientY: 95, pointerId: 7 }));
    });
    expect(moves).toEqual([{ from: 0, to: 2 }]);
    expect(slots()[0]!.hasAttribute("data-dragging")).toBe(false);
    expect(slots()[1]!.style.transform).toBe("");
    expect(slots()[2]!.style.transform).toBe("");
  });

  it("drags upward across midpoints and does not commit small movements within the same slot", async () => {
    // Small jiggle within half-stride -> no move committed
    await act(async () => {
      grips()[2]!.dispatchEvent(pointer("pointerdown", { clientY: 100 }));
      window.dispatchEvent(pointer("pointermove", { clientY: 85 }));
      window.dispatchEvent(pointer("pointerup", { clientY: 85 }));
    });
    expect(moves).toEqual([]);

    // Drag index 2 above index 1 midpoint (100 - 42 = 58 -> move to clientY 45)
    await act(async () => {
      grips()[2]!.dispatchEvent(pointer("pointerdown", { clientY: 100 }));
      window.dispatchEvent(pointer("pointermove", { clientY: 45 }));
    });
    expect(slots()[1]!.style.transform).toContain("42px");
    await act(async () => {
      window.dispatchEvent(pointer("pointerup", { clientY: 45 }));
    });
    expect(moves).toEqual([{ from: 2, to: 1 }]);
  });

  it("cancels cleanly on Escape or pointercancel without committing", async () => {
    await act(async () => {
      grips()[0]!.dispatchEvent(pointer("pointerdown", { clientY: 0 }));
      window.dispatchEvent(pointer("pointermove", { clientY: 95 }));
    });
    expect(slots()[1]!.style.transform).toContain("-42px");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(moves).toEqual([]);
    expect(slots()[0]!.hasAttribute("data-dragging")).toBe(false);
    expect(slots()[1]!.style.transform).toBe("");

    await act(async () => {
      grips()[0]!.dispatchEvent(pointer("pointerdown", { clientY: 0 }));
      window.dispatchEvent(pointer("pointermove", { clientY: 95 }));
      window.dispatchEvent(pointer("pointercancel"));
    });
    expect(moves).toEqual([]);
  });

  it("supports keyboard ArrowUp and ArrowDown directly on the grip handle", async () => {
    await act(async () => {
      grips()[1]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }),
      );
      grips()[1]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    expect(moves).toEqual([
      { from: 1, to: 0 },
      { from: 1, to: 2 },
    ]);
  });
});

describe("OptionalNumberInput", () => {
  let host: HTMLDivElement;
  let root: Root;

  function setValue(input: HTMLInputElement, value: string): void {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("distinguishes 0 from unset, rejects negative/float values, and clears to null", async () => {
    const onCommit = vi.fn<(next: number | null) => void>();
    await act(async () => {
      root.render(
        <OptionalNumberInput
          ariaLabel="Display Order"
          integer
          min={0}
          placeholder="Unset"
          clearLabel="Clear display order"
          value={null}
          onCommit={onCommit}
        />,
      );
    });

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Display Order"]')!;
    expect(input.value).toBe("");
    expect(host.querySelector('button[aria-label="Clear display order"]')).toBeNull();

    // Negative and decimal inputs mark invalid without committing
    await act(async () => setValue(input, "-1"));
    await act(async () => {
      input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(onCommit).not.toHaveBeenCalled();

    await act(async () => setValue(input, "1.5"));
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(onCommit).not.toHaveBeenCalled();

    // Escape restores empty formatted state
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(input.value).toBe("");
    expect(input.getAttribute("aria-invalid")).toBe("false");

    // 0 is a valid explicit rank
    await act(async () => setValue(input, "0"));
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(0);

    // Rerender with value=0 and verify the clear button commits null
    onCommit.mockClear();
    await act(async () => {
      root.render(
        <OptionalNumberInput
          ariaLabel="Display Order"
          integer
          min={0}
          placeholder="Unset"
          clearLabel="Clear display order"
          value={0}
          onCommit={onCommit}
        />,
      );
    });
    expect(input.value).toBe("0");
    const clearBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Clear display order"]')!;
    expect(clearBtn).not.toBeNull();
    await act(async () => clearBtn.click());
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(null);
  });
});
