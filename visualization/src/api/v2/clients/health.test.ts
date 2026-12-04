import { describe, expect, it } from "vitest";

import reasoningEfforts from "../../../../test/fixtures/contracts/reasoning-efforts.json";
import runtimeStatus from "../../../../test/fixtures/contracts/runtime-status.json";
import { HealthClient } from "./health";
import { bodyJson, createTestTransport, jsonResponse, queryOf } from "./testing";

describe("HealthClient", () => {
  it("health, status and restart hit the expected routes", async () => {
    const { transport, requests } = createTestTransport((request) =>
      request.url.endsWith("/v2/status")
        ? jsonResponse(runtimeStatus)
        : request.url.endsWith("/v2/restart")
          ? jsonResponse({ accepted: true, state: "restarting" }, 202)
          : jsonResponse({ ok: true }),
    );
    const client = new HealthClient(transport);

    expect(await client.health()).toEqual({ ok: true });
    const status = await client.status();
    expect(status.protocol_version).toBe(2);
    expect(status.instance_id).toBe("instance_1");
    expect(status.runtime.generation_id).toBe("generation_1");
    const receipt = await client.restart();
    expect(receipt.accepted).toBe(true);

    expect(requests.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
      ["GET", "/v2/health"],
      ["GET", "/v2/status"],
      ["POST", "/v2/restart"],
    ]);
  });

  it("get/patch/clear reasoning-efforts bind generation_id on writes", async () => {
    const { transport, requests } = createTestTransport(() =>
      jsonResponse(reasoningEfforts),
    );
    const client = new HealthClient(transport);

    const fetched = await client.getReasoningEfforts();
    expect(fetched.supported).toBe(true);
    expect(fetched.choices.example).toEqual(["low", "high"]);

    await client.patchReasoningEfforts("gen_1", [
      { profile: "frame-phase1", model_id: "example", effort: "high" },
    ]);
    await client.clearReasoningEfforts("gen_1", "frame-phase1");

    expect(requests.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
      ["GET", "/v2/runtime/reasoning-efforts"],
      ["PATCH", "/v2/runtime/reasoning-efforts"],
      ["DELETE", "/v2/runtime/reasoning-efforts"],
    ]);
    expect(bodyJson(requests[1]!)).toEqual({
      generation_id: "gen_1",
      overrides: [{ profile: "frame-phase1", model_id: "example", effort: "high" }],
    });
    expect(queryOf(requests[2]!, "generation_id")).toBe("gen_1");
    expect(queryOf(requests[2]!, "profile")).toBe("frame-phase1");
  });
});
