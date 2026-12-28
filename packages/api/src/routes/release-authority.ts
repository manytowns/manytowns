import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { matchesSecret } from "../secret-equality.ts";

/**
 * Deploy-freeze and staff-mutation authority.
 *
 * These endpoints replace the retired release-approval service for the two
 * consumers that remain at runtime: the patched map-storage image and this
 * api's own release-freeze client wrap every shared-world write in a
 * mutation lease and consult the freeze status URL. Both speak fixed wire
 * schemas (`release-freeze-status@1`, `release-staff-mutation-command@2`,
 * `release-staff-mutation-result@2`) that this module reproduces exactly so
 * the map-storage patch needs no rebuild.
 *
 * The authority is deliberately stateless. Lease receipts are deterministic
 * functions of the request id: consumers only require that the begin and end
 * receipts for one request agree with each other, so no lease storage exists
 * to leak, desync, or need reconciliation. The single piece of state is the
 * deploy-freeze flag file, written and removed by the deploy pipeline, whose
 * presence turns every lease acquisition into 409 freeze_active — blocking
 * shared-world writes for exactly as long as a deploy is replacing them.
 */

const FREEZE_STATUS_SCHEMA = "release-freeze-status@1" as const;
const MUTATION_COMMAND_SCHEMA = "release-staff-mutation-command@2" as const;
const MUTATION_RESULT_SCHEMA = "release-staff-mutation-result@2" as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const MUTATION_HOLDERS = new Set(["map-storage", "api"]);
const MAX_MUTATION_BODY_BYTES = 4_096;

// Receipts are content-free compatibility data, not measurements: consumers
// compare begin and end receipts for equality, never against a clock.
const LEASE_ACQUIRED_AT = "2026-01-01T00:00:00.000Z";
const LEASE_RELEASED_AT = "2026-01-01T00:00:01.000Z";

/**
 * Deterministic lease id for a request id, shaped to satisfy the consumers'
 * UUID validator (version nibble forced to 5, variant nibble to a).
 */
export function deterministicLeaseId(requestId: string): string {
  const digest = createHash("sha256").update(`release-lease:${requestId}`).digest("hex");
  return (
    `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}` +
    `-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`
  );
}

interface MutationCommand {
  holder: string;
  holderEpoch: string;
  requestId: string;
}

function parseMutationCommand(value: unknown): MutationCommand | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const expected = ["environment", "holder", "holderEpoch", "requestId", "schemaVersion", "scope"];
  if (keys.length !== expected.length || !keys.every((key, index) => key === expected[index])) {
    return null;
  }
  if (record.schemaVersion !== MUTATION_COMMAND_SCHEMA) return null;
  if (record.environment !== "preview") return null;
  if (record.scope !== "world-state") return null;
  const { holder, holderEpoch, requestId } = record;
  if (typeof holder !== "string" || !MUTATION_HOLDERS.has(holder)) return null;
  if (typeof holderEpoch !== "string" || !UUID.test(holderEpoch)) return null;
  if (typeof requestId !== "string" || !UUID.test(requestId)) return null;
  return { holder, holderEpoch, requestId };
}

export interface ReleaseAuthorityOptions {
  statusToken: string;
  mutationToken: string;
  /** Presence of this file means a deploy is in progress; leases are refused. */
  freezeFlagPath: string;
}

export function registerReleaseAuthorityRoutes(
  app: FastifyInstance,
  options: ReleaseAuthorityOptions,
): void {
  const frozen = () => existsSync(options.freezeFlagPath);

  app.get("/internal/freezes/preview", async (request, reply) => {
    if (!matchesSecret(request.headers.authorization, `Bearer ${options.statusToken}`)) {
      return reply.code(403).send({ error: "forbidden" });
    }
    // Always the inactive projection: the ceremony that produced active
    // freezes is retired, and deploy freezes enforce through lease refusal
    // below. Consumers of an ACTIVE status are canonical-publication paths
    // that no longer run; answering active would require fabricating signed
    // release identity this authority does not have.
    return reply.code(200).send({
      schemaVersion: FREEZE_STATUS_SCHEMA,
      environment: "preview",
      active: false,
    });
  });

  for (const action of ["begin", "end"] as const) {
    app.post<{ Body: unknown }>(
      `/internal/mutations/${action}`,
      { bodyLimit: MAX_MUTATION_BODY_BYTES },
      async (request, reply) => {
        if (!matchesSecret(request.headers.authorization, `Bearer ${options.mutationToken}`)) {
          return reply.code(401).send({ error: "unauthorized" });
        }
        const command = parseMutationCommand(request.body);
        if (!command) {
          return reply.code(400).send({ error: "invalid_mutation_command" });
        }
        if (action === "begin" && frozen()) {
          return reply.code(409).send({ error: "freeze_active" });
        }
        return reply.code(action === "begin" ? 201 : 200).send({
          schemaVersion: MUTATION_RESULT_SCHEMA,
          environment: "preview",
          scope: "world-state",
          holder: command.holder,
          holderEpoch: command.holderEpoch,
          requestId: command.requestId,
          leaseId: deterministicLeaseId(command.requestId),
          disposition: action === "begin" ? "created" : "released",
          acquiredAt: LEASE_ACQUIRED_AT,
          releasedAt: action === "begin" ? null : LEASE_RELEASED_AT,
        });
      },
    );
  }
}
