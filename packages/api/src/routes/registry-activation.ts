import type { FastifyInstance } from "fastify";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import {
  activateRoomManifest,
  ManifestActivationError,
  MAX_ROOM_MANIFEST_BYTES,
  parseRoomManifestDocument,
} from "../registry/manifest-activation.ts";
import { matchesSecret } from "../secret-equality.ts";

const ACTIVATION_RESPONSE_SCHEMA_VERSION = "room-manifest-activation@1" as const;

/** Dedicated map-storage -> registry activation boundary. */
export function registerRegistryActivationRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
): void {
  app.addHook("preHandler", async (request, reply) => {
    if (!matchesSecret(request.headers.authorization, `Bearer ${config.registryActivationToken}`)) {
      return reply.code(403).send({ error: "forbidden" });
    }
  });

  app.post<{ Body: unknown }>(
    "/internal/registry/activate",
    { bodyLimit: MAX_ROOM_MANIFEST_BYTES },
    async (request, reply) => {
      const parsed = parseRoomManifestDocument(request.body);
      if (!parsed.ok) {
        return reply.code(400).send({
          schemaVersion: ACTIVATION_RESPONSE_SCHEMA_VERSION,
          error: "invalid_manifest",
        });
      }

      // The canonical-ceremony identity headers died with the release
      // ceremony (R100). Their presence now means a retired client: refuse
      // loudly rather than silently ignoring an identity we cannot verify.
      const ceremonyHeaders = [
        "x-manytowns-release-approval-id",
        "x-manytowns-release-record-sha256",
        "x-manytowns-release-approval-sha256",
        "x-manytowns-release-archive-sha256",
        "x-manytowns-release-operation-id",
        "x-manytowns-release-operation-request-id",
      ].filter((name) => request.headers[name] !== undefined);
      if (ceremonyHeaders.length > 0) {
        return reply.code(409).send({
          schemaVersion: ACTIVATION_RESPONSE_SCHEMA_VERSION,
          error: "canonical_publication_retired",
        });
      }

      try {
        // Ordinary activation: the registry derives each room's world from
        // the manifest paths itself (fail-closed on ambiguity inside).
        const result = await activateRoomManifest(db, parsed.manifest);
        return reply.code(200).send({
          schemaVersion: ACTIVATION_RESPONSE_SCHEMA_VERSION,
          manifestCount: result.manifestCount,
          matchedCount: result.matchedCount,
          createdCount: result.created.length,
          orphanedCount: result.orphaned.length,
        });
      } catch (error) {
        if (error instanceof ManifestActivationError) {
          const statusCode =
            error.code === "retired-collision" || error.code === "target-world-mismatch"
              ? 409
              : 503;
          return reply.code(statusCode).send({
            schemaVersion: ACTIVATION_RESPONSE_SCHEMA_VERSION,
            error: error.code,
            count: error.count,
          });
        }
        request.log.error({ err: error }, "canonical registry release authority unavailable");
        return reply.code(503).send({
          schemaVersion: ACTIVATION_RESPONSE_SCHEMA_VERSION,
          error: "release_authority_unavailable",
        });
      }
    },
  );
}
