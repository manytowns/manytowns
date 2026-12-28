import type { FastifyInstance } from "fastify";
import { readVersionProjection } from "../live-release-version.ts";

/**
 * Public "what version is live" projection, served on the play origin.
 *
 * The body is the deploy-written projection file, revalidated on every read.
 * 503 mirrors the retired approval service's "no terminal release yet"
 * answer, which consumers already treat as "do not claim a version".
 */
export function registerVersionRoute(
  app: FastifyInstance,
  options: { versionFilePath: string },
): void {
  app.get("/version.json", async (_request, reply) => {
    const projection = await readVersionProjection(options.versionFilePath);
    if (!projection) {
      return reply
        .code(503)
        .header("cache-control", "no-store")
        .send({ error: "release_version_unavailable" });
    }
    return reply.code(200).header("cache-control", "no-store").send(projection);
  });
}
