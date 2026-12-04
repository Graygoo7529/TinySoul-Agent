/**
 * API-01: liveness, runtime status and host restart.
 * GET /v2/health is anonymous; /status and /restart still go through the
 * authenticated transport (a Bearer header on /health is harmless).
 */

import type {
  CommandReceipt,
  HealthStatus,
  ReasoningEffortOverridePatch,
  RuntimeReasoningEfforts,
  RuntimeStatus,
} from "../types";
import type { RequestOptions, V2Transport } from "../transport";

export class HealthClient {
  constructor(private readonly transport: V2Transport) {}

  /** GET /v2/health — anonymous process liveness. */
  health(options?: RequestOptions): Promise<HealthStatus> {
    return this.transport.get<HealthStatus>("/health", options);
  }

  /** GET /v2/status — instance/project identity, ready flag, runtime. */
  status(options?: RequestOptions): Promise<RuntimeStatus> {
    return this.transport.get<RuntimeStatus>("/status", options);
  }

  /**
   * POST /v2/restart — ask the host to rebuild the Agent generation. The
   * receipt carries the new runtime projection; the Endpoint instance and
   * event cursor stay stable (docs/endpoint/runtime.md).
   */
  restart(options?: RequestOptions): Promise<CommandReceipt> {
    return this.transport.post<CommandReceipt>("/restart", options);
  }

  /** GET /v2/runtime/reasoning-efforts — live generation choices & overrides. */
  getReasoningEfforts(options?: RequestOptions): Promise<RuntimeReasoningEfforts> {
    return this.transport.get<RuntimeReasoningEfforts>(
      "/runtime/reasoning-efforts",
      options,
    );
  }

  /** PATCH /v2/runtime/reasoning-efforts — apply live overrides atomically. */
  patchReasoningEfforts(
    generationId: string,
    overrides: ReasoningEffortOverridePatch[],
    options?: RequestOptions,
  ): Promise<RuntimeReasoningEfforts> {
    return this.transport.patch<RuntimeReasoningEfforts>(
      "/runtime/reasoning-efforts",
      {
        ...options,
        body: { generation_id: generationId, overrides },
      },
    );
  }

  /** DELETE /v2/runtime/reasoning-efforts — clear live overrides (all or one profile). */
  clearReasoningEfforts(
    generationId: string,
    profile?: string,
    options?: RequestOptions,
  ): Promise<RuntimeReasoningEfforts> {
    return this.transport.delete<RuntimeReasoningEfforts>(
      "/runtime/reasoning-efforts",
      {
        ...options,
        query: {
          generation_id: generationId,
          ...(profile !== undefined && { profile }),
        },
      },
    );
  }
}
