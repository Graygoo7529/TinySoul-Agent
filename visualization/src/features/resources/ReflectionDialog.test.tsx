// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  bodyJson,
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { t } from "../../i18n";
import { ReflectionDialog } from "./ReflectionDialog";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIVE = "2026-09-29";

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;

beforeEach(() => {
  resetAppStores();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  wireConnectedStores(endpoint, makeStatus({ activeDay: ACTIVE }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetAppStores();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("ReflectionDialog", () => {
  it("defaults to Memory mode when defaultKind='memory', prioritizes pending daily days, and supports picking a custom day via CalendarPopover", async () => {
    endpoint.get("/v2/reflection", () =>
      jsonResponse({
        availability: {
          checked_day: ACTIVE,
          home_pending: true,
          home_change_count: 1,
          home_skill_memory_count: 0,
          memory_pending: true,
          memory_days: ["2026-09-28", "2026-09-27"],
          missing_daily_days: ["2026-09-27"],
          next_before: null,
          scanned_days: 3,
        },
      }),
    );
    endpoint.get("/v2/days", () =>
      jsonResponse({ items: [], next_before: null }),
    );
    endpoint.post("/v2/reflection", () =>
      jsonResponse({ accepted: true, request_id: "req-mem-1" }),
    );

    let closed = false;
    await act(async () => {
      root.render(
        <ReflectionDialog
          defaultKind="memory"
          onClose={() => {
            closed = true;
          }}
        />,
      );
    });
    await flush();

    // Native <input type="date"> is completely replaced by CalendarPopover
    expect(document.body.querySelector('input[type="date"]')).toBeNull();

    // Missing daily day ("2026-09-27") is pre-selected by default
    const checkedRadio = document.body.querySelector<HTMLInputElement>(
      'input[name="reflection-target-day"]:checked',
    );
    expect(checkedRadio?.closest("label")?.textContent).toContain("2026-09-27");

    // Pick a custom historical day ("2026-09-22") from CalendarPopover
    const pickerTrigger = document.body.querySelector<HTMLButtonElement>(
      "[data-day-picker-trigger]",
    )!;
    await act(async () => {
      pickerTrigger.click();
    });
    await flush();

    const customCell = document.body.querySelector<HTMLButtonElement>(
      '[data-day-option="2026-09-22"]',
    )!;
    await act(async () => {
      customCell.click();
    });
    await flush();

    const startBtn = Array.from(document.body.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes(t("resources.startMemoryReflection")),
    )!;
    expect(startBtn.className).toContain("aurora-sheath");
    await act(async () => {
      startBtn.click();
    });
    await flush();

    const posts = endpoint.calls("/v2/reflection", "POST");
    expect(posts).toHaveLength(1);
    const body = bodyJson(posts[0]) as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: "memory",
      target_day: "2026-09-22",
    });
    expect(closed).toBe(true);
  });
});
