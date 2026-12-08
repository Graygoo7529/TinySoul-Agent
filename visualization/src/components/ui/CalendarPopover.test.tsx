// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  queryOf,
  resetAppStores,
  wireConnectedStores,
} from "../../app/testing";
import { t } from "../../i18n";
import { CalendarPopover } from "./CalendarPopover";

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
  vi.restoreAllMocks();
  resetAppStores();
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe("CalendarPopover", () => {
  it("enables recorded and active days, disables unrecorded or future days by default, and emits null for active day", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <CalendarPopover
          ariaLabel="Workspace day"
          days={[
            { day: ACTIVE, active: true, has_session: true, has_workspace: true, has_memory: true },
            { day: "2026-09-27", active: false, has_session: true, has_workspace: true, has_memory: false },
          ]}
          selectedDay="2026-09-27"
          activeDay={ACTIVE}
          onChange={onChange}
        />,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>("[data-day-picker-trigger]")!;
    expect(trigger.dataset.archived).toBe("true");
    expect(trigger.textContent).toBe("");
    expect(trigger.title).toContain("2026-09-27");

    await act(async () => {
      trigger.click();
    });
    await flush();

    const dialog = document.body.querySelector("[data-calendar-popover]")!;
    expect(dialog).not.toBeNull();

    const activeCell = dialog.querySelector<HTMLButtonElement>(`[data-day-option="${ACTIVE}"]`)!;
    const recordedCell = dialog.querySelector<HTMLButtonElement>('[data-day-option="2026-09-27"]')!;
    const unrecordedCell = dialog.querySelector<HTMLButtonElement>('[data-day-option="2026-09-26"]')!;
    const futureCell = dialog.querySelector<HTMLButtonElement>('[data-day-option="2026-09-30"]')!;

    expect(activeCell.disabled).toBe(false);
    expect(recordedCell.disabled).toBe(false);
    expect(recordedCell.getAttribute("aria-selected")).toBe("true");
    expect(unrecordedCell.disabled).toBe(true);
    expect(futureCell.disabled).toBe(true);
    // Dotless calendar cells: status is conveyed purely by luminous surface & rim styling
    expect(dialog.querySelectorAll(".rounded-full")).toHaveLength(0);

    // Clicking active day emits null when nullForActive=true (default)
    await act(async () => {
      activeCell.click();
    });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("allows picking any non-future date and emits explicit ISO strings when allowAnyPastDay and nullForActive=false are set", async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <CalendarPopover
          variant="pill"
          ariaLabel="Target day"
          selectedDay="2026-09-28"
          activeDay={ACTIVE}
          allowAnyPastDay
          nullForActive={false}
          extraRecordedDays={new Set(["2026-09-25", "2026-09-28"])}
          onChange={onChange}
        />,
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>("[data-day-picker-trigger]")!;
    await act(async () => {
      trigger.click();
    });
    await flush();

    const dialog = document.body.querySelector("[data-calendar-popover]")!;
    const customPastCell = dialog.querySelector<HTMLButtonElement>('[data-day-option="2026-09-20"]')!;
    expect(customPastCell.disabled).toBe(false);

    await act(async () => {
      customPastCell.click();
    });
    expect(onChange).toHaveBeenCalledWith("2026-09-20");
  });

  it("lazily pages earlier /v2/days when navigating to an older month", async () => {
    endpoint.get("/v2/days", () =>
      jsonResponse({
        items: [
          { day: "2026-08-15", active: false, has_session: true, has_workspace: true, has_memory: true },
        ],
        next_before: null,
      }),
    );

    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <CalendarPopover
          ariaLabel="Memory day"
          days={[
            { day: ACTIVE, active: true, has_session: true, has_workspace: false, has_memory: true },
            { day: "2026-09-12", active: false, has_session: true, has_workspace: false, has_memory: true },
          ]}
          selectedDay={null}
          activeDay={ACTIVE}
          onChange={onChange}
        />,
      );
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>("[data-day-picker-trigger]")!.click();
    });
    await flush();

    const prevBtn = document.body.querySelector<HTMLButtonElement>(
      `button[aria-label="${t("resources.calendar.prevMonth")}"]`,
    )!;
    await act(async () => {
      prevBtn.click();
    });
    await flush();

    const calls = endpoint.calls("/v2/days", "GET");
    expect(calls).toHaveLength(1);
    expect(queryOf(calls[0]!, "before")).toBe("2026-09-12");

    const augCell = document.body.querySelector<HTMLButtonElement>('[data-day-option="2026-08-15"]')!;
    expect(augCell.disabled).toBe(false);
    await act(async () => {
      augCell.click();
    });
    expect(onChange).toHaveBeenCalledWith("2026-08-15");
  });
});
