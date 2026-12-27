// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { disconnect } from "../../app/connection";
import {
  bodyJson,
  errorResponse,
  FakeEndpoint,
  jsonResponse,
  makeStatus,
  queryOf,
  questionInteractionFixture,
  resetAppStores,
  waitingSnapshot,
  wireConnectedStores,
} from "../../app/testing";
import { t } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import { useTurnStore } from "../../store/turnStore";
import { ChatView } from "./ChatView";
import { composerAttachmentOptions } from "./composer/attachmentPrep";
import { useComposerDraft } from "./composer/composerDraft";
import { convergeEchoes } from "./interactions";
import { QuestionCard } from "./question/QuestionCard";
import { resetTurnController, syncFromStatus } from "./turnController";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ACTIVE = "2026-12-26";
const ARCHIVE = "2026-12-20";

let container: HTMLDivElement;
let root: Root;
let endpoint: FakeEndpoint;
let epoch: number;

beforeEach(() => {
  resetTurnController();
  resetAppStores();
  useComposerDraft.getState().clearAttachments();
  useComposerDraft.getState().setDraft("");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  endpoint = new FakeEndpoint();
  epoch = wireConnectedStores(
    endpoint,
    makeStatus({ activeDay: ACTIVE }),
  ).epoch;
  endpoint.get("/v2/session/turns", () =>
    jsonResponse({
      day: ACTIVE,
      items: [],
      next_continuation: null,
    }),
  );
  endpoint.get("/v2/requests", () => jsonResponse({ items: [] }));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  resetTurnController();
  resetAppStores();
});

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) {
      await Promise.resolve();
    }
  });
}

describe("Multimodal Chat Inputs, Position Badges, Pure-Image Append, Question Reply & Attachment Status", () => {
  it("preserves [A, A, B] duplicate image order, shows #1..#3 badges, reuses cached tickets after partial failure, and revokes Object URLs only on convergence", async () => {
    let createdCount = 0;
    const revoked: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      createdCount += 1;
      return `blob:local-img-${createdCount}`;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
      revoked.push(url);
    });

    const fileA = new window.File([new Uint8Array([1, 2, 3])], "a.png", {
      type: "image/png",
    });
    const fileB = new window.File([new Uint8Array([4, 5, 6])], "b.png", {
      type: "image/png",
    });

    // First attempt: 1st upload succeeds, 2nd upload fails -> zero POST /v2/requests!
    let uploadCall = 0;
    endpoint.post("/v2/workspace/inputs", () => {
      uploadCall += 1;
      if (uploadCall === 1) {
        return jsonResponse({ ticket: "in_ticket_1", day: ACTIVE });
      }
      if (uploadCall === 2) {
        return errorResponse(500, "workspace.io_error");
      }
      if (uploadCall === 3) {
        return jsonResponse({ ticket: "in_ticket_2", day: ACTIVE });
      }
      return jsonResponse({ ticket: "in_ticket_3", day: ACTIVE });
    });

    endpoint.post("/v2/requests", () =>
      jsonResponse({
        accepted: true,
        request_id: "req_mm_1",
        turn_id: `${ACTIVE}/1`,
        kind: "user",
        queued: false,
      }),
    );
    endpoint.get("/v2/requests/req_mm_1", () =>
      jsonResponse({
        request_id: "req_mm_1",
        turn_id: `${ACTIVE}/1`,
        kind: "user",
        state: "running",
        active_day: ACTIVE,
        cancel_requested: false,
        wait_reason: null,
        question: null,
        budget_request: null,
        jobs: [],
      }),
    );

    let formalArrived = false;
    endpoint.get("/v2/requests/req_mm_1/interactions", () =>
      jsonResponse({
        ref: `turn:${ACTIVE}/1`,
        turn_id: `${ACTIVE}/1`,
        day: ACTIVE,
        items: formalArrived
          ? [
              {
                id: "inp_1",
                ref: `turn:trace/${ACTIVE}/1#input/inp_1`,
                role: "user.input",
                text: "",
                attachments: [
                  "workspace:inputs/01.png",
                  "workspace:inputs/02.png",
                  "workspace:inputs/03.png",
                ],
                attachment_locators: [
                  { ref: "workspace:inputs/01.png", day: ACTIVE },
                  { ref: "workspace:inputs/02.png", day: ACTIVE },
                  { ref: "workspace:inputs/03.png", day: ACTIVE },
                ],
                attachment_status: "available",
              },
            ]
          : [],
        pending_items: [],
        next_continuation: null,
      }),
    );
    endpoint.get("/v2/workspace/blob", () =>
      new Response(new Uint8Array([137, 80, 78, 71]), {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }),
    );

    await act(async () => {
      root.render(<ChatView />);
    });
    await flush();

    // Add [A, A, B] + 1 active workspace image (`0` upload)
    act(() => {
      useComposerDraft.getState().addLocalFiles([fileA, fileA, fileB]);
      useComposerDraft.getState().addWorkspaceImage({
        ref: "workspace:diagrams/arch.png",
        day: ACTIVE,
        name: "arch.png",
      });
    });

    expect(
      container.querySelector('[data-testid="draft-attachment-pos-1"]')
        ?.textContent,
    ).toBe("#1");
    expect(
      container.querySelector('[data-testid="draft-attachment-pos-4"]')
        ?.textContent,
    ).toBe("#4");

    // Click Send (pure images, empty text!) -> 2nd upload fails -> no /v2/requests call, draft kept!
    const sendBtn = container.querySelector<HTMLButtonElement>(
      `button[title="${t("chat.composer.send")}"]`,
    )!;
    expect(sendBtn.disabled).toBe(false);
    await act(async () => {
      sendBtn.click();
    });
    await flush();
    expect(endpoint.calls("/v2/requests", "POST")).toHaveLength(0);
    expect(useComposerDraft.getState().attachments).toHaveLength(4);
    expect(revoked).toHaveLength(0);

    // Retry Send -> 1st ticket `in_ticket_1` is reused (only 2 more uploads for #2 & #3; #4 is direct workspace ref!)
    await act(async () => {
      sendBtn.click();
    });
    await flush();
    expect(uploadCall).toBe(4); // 1 (first try) + 1 (failed 2nd) + 2 (remaining two local files on retry)
    const createCalls = endpoint.calls("/v2/requests", "POST");
    expect(createCalls).toHaveLength(1);
    expect(bodyJson(createCalls[0]!)).toMatchObject({
      kind: "user",
      text: "",
      attachment_day: ACTIVE,
      attachments: [
        "in_ticket_1",
        "in_ticket_2",
        "in_ticket_3",
        "workspace:diagrams/arch.png",
      ],
    });
    // Before formal interaction converges, echo still holds the 3 local file preview URLs!
    expect(revoked).not.toContain("blob:local-img-1");
    expect(revoked).not.toContain("blob:local-img-2");
    expect(revoked).not.toContain("blob:local-img-3");

    // Converge formal interaction -> local Object URLs are now cleanly revoked!
    formalArrived = true;
    await act(async () => {
      await syncFromStatus(epoch);
    });
    await flush();
    expect(revoked).toEqual(
      expect.arrayContaining([
        "blob:local-img-1",
        "blob:local-img-2",
        "blob:local-img-3",
      ]),
    );
  });

  it("switches running turn button from Stop to Send when pure images are attached, and preserves draft on 409 turn.attachment_day_mismatch", async () => {
    epoch = wireConnectedStores(
      endpoint,
      makeStatus({
        activeDay: ACTIVE,
        activity: "user_turn",
        activeTurnId: "req_live_1",
      }),
    ).epoch;

    endpoint.get("/v2/requests/req_live_1", () =>
      jsonResponse({
        request_id: "req_live_1",
        turn_id: `${ACTIVE}/2`,
        kind: "user",
        state: "running",
        active_day: ACTIVE,
        cancel_requested: false,
        wait_reason: null,
        question: null,
        budget_request: null,
        jobs: [],
      }),
    );
    endpoint.get("/v2/requests/req_live_1/interactions", () =>
      jsonResponse({
        ref: `turn:${ACTIVE}/2`,
        turn_id: `${ACTIVE}/2`,
        day: ACTIVE,
        items: [
          {
            id: "inp_init",
            ref: `turn:trace/${ACTIVE}/2#input/inp_init`,
            role: "user.input",
            text: "Start task",
          },
        ],
        pending_items: [],
        next_continuation: null,
      }),
    );
    endpoint.post("/v2/workspace/inputs", () =>
      jsonResponse({ ticket: "in_append_1", day: ACTIVE }),
    );
    endpoint.post("/v2/requests/req_live_1/input", () =>
      errorResponse(409, "turn.attachment_day_mismatch"),
    );

    await act(async () => {
      await syncFromStatus(epoch);
      root.render(<ChatView />);
    });
    await flush();

    // Empty text + 0 attachments during active turn -> shows Stop button!
    expect(
      container.querySelector(`button[title="${t("chat.composer.stop")}"]`),
    ).not.toBeNull();

    // Attach 1 pure image (no text!) -> immediately switches to Send button!
    const img = new window.File([new Uint8Array([9, 9])], "chart.png", {
      type: "image/png",
    });
    act(() => {
      useComposerDraft.getState().addLocalFiles([img]);
    });
    expect(
      container.querySelector(`button[title="${t("chat.composer.stop")}"]`),
    ).toBeNull();
    const sendBtn = container.querySelector<HTMLButtonElement>(
      `button[title="${t("chat.composer.send")}"]`,
    )!;
    expect(sendBtn.disabled).toBe(false);

    // Submit -> backend returns 409 turn.attachment_day_mismatch -> draft attachment is restored with cleared ticket!
    await act(async () => {
      sendBtn.click();
    });
    await flush();
    const appendCalls = endpoint.calls("/v2/requests/req_live_1/input", "POST");
    expect(appendCalls).toHaveLength(1);
    expect(bodyJson(appendCalls[0]!)).toMatchObject({
      text: "",
      attachments: ["in_append_1"],
      attachment_day: ACTIVE,
    });
    const firstDraft = useComposerDraft.getState().attachments[0];
    expect(firstDraft).toBeDefined();
    expect(
      firstDraft?.kind === "local" ? firstDraft.staged : undefined,
    ).toBeUndefined();
  });

  it("submits question reply attachments under answer.attachments + top-level attachment_day and renders zero blob fetches for expired/unavailable status", async () => {
    const qItem = questionInteractionFixture();
    const liveQ = waitingSnapshot().question!;
    endpoint.post("/v2/workspace/inputs", () =>
      jsonResponse({ ticket: "in_reply_1", day: ACTIVE }),
    );
    endpoint.post("/v2/requests/contract-turn/reply", () =>
      jsonResponse({ accepted: true, record_id: `reply_${liveQ.question_id}` }),
    );
    useTurnStore.setState({
      requestId: "contract-turn",
      turnId: "contract-turn",
      day: ACTIVE,
      snapshot: {
        ...waitingSnapshot(),
        request_id: "contract-turn",
        turn_id: "contract-turn",
      },
    });

    await act(async () => {
      root.render(
        <QuestionCard
          epoch={epoch}
          turnId="contract-turn"
          item={qItem}
          live={liveQ}
          reply={null}
        />,
      );
    });

    // Attach an image to QuestionForm — Reply stays disabled until an option is chosen
    const fileInput = container.querySelector<HTMLInputElement>(
      '[data-testid="question-image-input"]',
    )!;
    const replyImg = new window.File([new Uint8Array([7, 8])], "proof.png", {
      type: "image/png",
    });
    await act(async () => {
      Object.defineProperty(fileInput, "files", {
        value: [replyImg],
        configurable: true,
      });
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const submitBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === t("chat.question.reply"),
    ) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Choose option A and submit
    const radio = container.querySelector<HTMLInputElement>(
      'input[type="radio"]',
    )!;
    await act(async () => {
      radio.click();
    });
    expect(submitBtn.disabled).toBe(false);
    await act(async () => {
      submitBtn.click();
    });
    await flush();

    const replyCalls = endpoint.calls(
      "/v2/requests/contract-turn/reply",
      "POST",
    );
    expect(replyCalls).toHaveLength(1);
    expect(bodyJson(replyCalls[0]!)).toEqual({
      question_id: liveQ.question_id,
      attachment_day: ACTIVE,
      answer: {
        kind: "choice",
        option_id: liveQ.options[0]!.id,
        attachments: ["in_reply_1"],
      },
    });

    // Now mount an archived QuestionCard whose reply has `attachment_status: "expired"` -> 0 blob fetches!
    const blobSpy = vi.fn(() => {
      throw new Error("must not call /v2/workspace/blob on expired attachments");
    });
    endpoint.get("/v2/workspace/blob", blobSpy);

    await act(async () => {
      root.render(
        <QuestionCard
          epoch={epoch}
          turnId="archived-turn"
          item={{ ...qItem, answered: true }}
          live={null}
          reply={{
            kind: "interaction",
            id: "rep_old",
            ref: `session:turn/${ARCHIVE}/1#reply/1`,
            role: "user.reply",
            question_id: liveQ.question_id,
            answer: {
              kind: "choice",
              option_id: liveQ.options[0]!.id,
              attachments: ["workspace:inputs/old.png"],
            },
            attachments: ["workspace:inputs/old.png"],
            attachment_locators: [
              { ref: "workspace:inputs/old.png", day: ARCHIVE },
            ],
            attachment_status: "expired",
          }}
        />,
      );
    });
    await flush();
    expect(blobSpy).not.toHaveBeenCalled();
    expect(
      container.querySelector('[data-testid="message-attachments-expired"]'),
    ).not.toBeNull();
    expect(queryOf).toBeDefined();
  });

  it("enforces cumulative 10 MiB batch byte budget, supports draft tray reordering, keeps reply echo alive across pending_items, and clears draft on disconnect", () => {
    // 1. Three 4 MiB files -> first two succeed (8 MiB), third exceeds 10 MiB batch budget!
    const fourMb = new Uint8Array(4 * 1024 * 1024);
    const f1 = new window.File([fourMb], "one.png", { type: "image/png" });
    const f2 = new window.File([fourMb], "two.png", { type: "image/png" });
    const f3 = new window.File([fourMb], "three.png", { type: "image/png" });
    const added = useComposerDraft
      .getState()
      .addLocalFiles([f1, f2, f3], composerAttachmentOptions());
    expect(added).toBe(2);
    expect(useComposerDraft.getState().attachments.map((a) => a.name)).toEqual([
      "one.png",
      "two.png",
    ]);
    expect(useAppStore.getState().toasts.length).toBeGreaterThanOrEqual(1);

    // 2. Reordering swaps #1 and #2 positions cleanly
    useComposerDraft.getState().reorderAttachments(0, 1);
    expect(useComposerDraft.getState().attachments.map((a) => a.name)).toEqual([
      "two.png",
      "one.png",
    ]);

    // 3. Question reply echo is NOT consumed while only in `pending_items` (preventing premature blob revocation),
    // and converges once formal `user.reply` enters `items`!
    const replyEcho = {
      echoId: "echo_rep_1",
      kind: "reply" as const,
      requestId: "req_1",
      questionId: "q_1",
      text: "Option A",
      state: "accepted" as const,
      error: null,
      turnClosed: false,
    };
    const duringPending = convergeEchoes(
      [replyEcho],
      [],
      [
        {
          sequence: 1,
          kind: "reply",
          record_id: "reply_q_1",
          state: "pending",
          accepted_at: "2026-12-26T10:00:00Z",
          payload: { question_id: "q_1" },
        },
      ],
      "req_1",
    );
    expect(duringPending.consumed).toEqual([]);
    expect(duringPending.waiting).toHaveLength(1);

    const afterFormal = convergeEchoes(
      [replyEcho],
      [
        {
          kind: "interaction",
          id: "int_rep_1",
          ref: "turn:trace/2026-12-26/1#entry/2",
          role: "user.reply",
          question_id: "q_1",
        },
      ],
      [],
      "req_1",
    );
    expect(afterFormal.consumed).toEqual(["echo_rep_1"]);

    // 4. `disconnect()` clears `useComposerDraft` so attachments/refs never leak across hosts
    disconnect();
    expect(useComposerDraft.getState().attachments).toHaveLength(0);
    expect(useComposerDraft.getState().draft).toBe("");
  });
});
