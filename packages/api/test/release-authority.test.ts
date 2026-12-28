/**
 * The api-hosted freeze/mutation authority and the public /version.json
 * route. The receipt assertions here deliberately mirror the patched
 * map-storage image's own response validators (parseFreezeStatus and
 * parseMutationReceipt in patch-map-storage-source.mjs) and the api's
 * release-freeze client: if a shape drifts, this suite must fail before
 * either consumer does in production.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  deterministicLeaseId,
  registerReleaseAuthorityRoutes,
} from "../src/routes/release-authority.ts";
import { registerVersionRoute } from "../src/routes/version.ts";
import { parseVersionProjection } from "../src/live-release-version.ts";

const STATUS_TOKEN = "status-token-0123456789abcdef0123456789abcdef";
const MUTATION_TOKEN = "mutation-token-0123456789abcdef0123456789abcdef";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const REQUEST_ID = "0be2f5b0-a725-4f4d-9c17-8e12e83b76fd";
const HOLDER_EPOCH = "19f9d14e-7c44-4c1d-9948-461d7e8579df";

let dir: string;
let app: FastifyInstance;
let freezeFlagPath: string;
let versionFilePath: string;

function command(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: "release-staff-mutation-command@2",
    environment: "preview",
    scope: "world-state",
    holder: "map-storage",
    holderEpoch: HOLDER_EPOCH,
    requestId: REQUEST_ID,
    ...overrides,
  };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "mt-authority-"));
  freezeFlagPath = join(dir, "deploy-freeze");
  versionFilePath = join(dir, "version.json");
  app = Fastify();
  registerReleaseAuthorityRoutes(app, {
    statusToken: STATUS_TOKEN,
    mutationToken: MUTATION_TOKEN,
    freezeFlagPath,
  });
  registerVersionRoute(app, { versionFilePath });
  await app.ready();
});

afterEach(() => {
  rmSync(freezeFlagPath, { force: true });
  rmSync(versionFilePath, { force: true });
});

afterAll(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("freeze status", () => {
  it("requires the exact status bearer", async () => {
    for (const headers of [
      {},
      { authorization: "Bearer wrong" },
      { authorization: `Bearer ${MUTATION_TOKEN}` },
    ]) {
      const res = await app.inject({ method: "GET", url: "/internal/freezes/preview", headers });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: "forbidden" });
    }
  });

  it("answers the exact inactive projection the map-storage patch parses", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/internal/freezes/preview",
      headers: { authorization: `Bearer ${STATUS_TOKEN}` },
    });
    expect(res.statusCode).toBe(200);
    // Exact keys: the patch's parseFreezeStatus rejects any extra field.
    expect(res.json()).toEqual({
      schemaVersion: "release-freeze-status@1",
      environment: "preview",
      active: false,
    });
  });
});

describe("mutation leases", () => {
  it("requires the mutation bearer, not the status bearer", async () => {
    for (const headers of [{}, { authorization: `Bearer ${STATUS_TOKEN}` }]) {
      const res = await app.inject({
        method: "POST",
        url: "/internal/mutations/begin",
        headers,
        payload: command(),
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("rejects malformed commands exactly as the retired authority did", async () => {
    const bad: Record<string, unknown>[] = [
      command({ schemaVersion: "release-staff-mutation-command@1" }),
      command({ environment: "production" }),
      command({ scope: "code" }),
      command({ holder: "publisher" }),
      command({ holderEpoch: "not-a-uuid" }),
      command({ requestId: "not-a-uuid" }),
      command({ extra: true }),
      {},
    ];
    for (const payload of bad) {
      const res = await app.inject({
        method: "POST",
        url: "/internal/mutations/begin",
        headers: { authorization: `Bearer ${MUTATION_TOKEN}` },
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: "invalid_mutation_command" });
    }
  });

  it("issues begin/end receipts that satisfy the map-storage patch validator", async () => {
    const begin = await app.inject({
      method: "POST",
      url: "/internal/mutations/begin",
      headers: { authorization: `Bearer ${MUTATION_TOKEN}` },
      payload: command(),
    });
    expect(begin.statusCode).toBe(201);
    const beginReceipt = begin.json() as Record<string, unknown>;
    // Mirror of parseMutationReceipt: exact keys, echoed identity, UUID lease,
    // created disposition with a null releasedAt.
    expect(Object.keys(beginReceipt).sort()).toEqual([
      "acquiredAt",
      "disposition",
      "environment",
      "holder",
      "holderEpoch",
      "leaseId",
      "releasedAt",
      "requestId",
      "schemaVersion",
      "scope",
    ]);
    expect(beginReceipt.schemaVersion).toBe("release-staff-mutation-result@2");
    expect(beginReceipt.environment).toBe("preview");
    expect(beginReceipt.scope).toBe("world-state");
    expect(beginReceipt.holder).toBe("map-storage");
    expect(beginReceipt.holderEpoch).toBe(HOLDER_EPOCH);
    expect(beginReceipt.requestId).toBe(REQUEST_ID);
    expect(beginReceipt.leaseId).toMatch(UUID);
    expect(beginReceipt.disposition).toBe("created");
    expect(typeof beginReceipt.acquiredAt).toBe("string");
    expect(beginReceipt.releasedAt).toBeNull();

    const end = await app.inject({
      method: "POST",
      url: "/internal/mutations/end",
      headers: { authorization: `Bearer ${MUTATION_TOKEN}` },
      payload: command(),
    });
    expect(end.statusCode).toBe(200);
    const endReceipt = end.json() as Record<string, unknown>;
    expect(endReceipt.disposition).toBe("released");
    // The consumers' only cross-receipt requirement: begin and end agree.
    expect(endReceipt.leaseId).toBe(beginReceipt.leaseId);
    expect(endReceipt.acquiredAt).toBe(beginReceipt.acquiredAt);
    expect(typeof endReceipt.releasedAt).toBe("string");
  });

  it("echoes the api holder so the api's own client validates its receipts", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/internal/mutations/begin",
      headers: { authorization: `Bearer ${MUTATION_TOKEN}` },
      payload: command({ holder: "api" }),
    });
    expect(res.statusCode).toBe(201);
    expect((res.json() as Record<string, unknown>).holder).toBe("api");
  });

  it("refuses new leases while the deploy freeze flag exists, but still closes", async () => {
    writeFileSync(freezeFlagPath, "");
    const begin = await app.inject({
      method: "POST",
      url: "/internal/mutations/begin",
      headers: { authorization: `Bearer ${MUTATION_TOKEN}` },
      payload: command(),
    });
    expect(begin.statusCode).toBe(409);
    // Exact single-key error: the patch pattern-matches this to say
    // "Shared map mutations are frozen during release activation".
    expect(begin.json()).toEqual({ error: "freeze_active" });

    const end = await app.inject({
      method: "POST",
      url: "/internal/mutations/end",
      headers: { authorization: `Bearer ${MUTATION_TOKEN}` },
      payload: command(),
    });
    expect(end.statusCode).toBe(200);
  });

  it("derives stable, well-formed lease ids", () => {
    expect(deterministicLeaseId(REQUEST_ID)).toBe(deterministicLeaseId(REQUEST_ID));
    expect(deterministicLeaseId(REQUEST_ID)).toMatch(UUID);
    expect(deterministicLeaseId("f2b0c9a4-5d7e-4b1a-9c3d-2e4f6a8b0c1d")).toMatch(UUID);
    expect(deterministicLeaseId(REQUEST_ID)).not.toBe(
      deterministicLeaseId("f2b0c9a4-5d7e-4b1a-9c3d-2e4f6a8b0c1d"),
    );
  });
});

describe("version projection route", () => {
  it("serves the deploy-written projection verbatim, uncached", async () => {
    const projection = {
      schemaVersion: "world-release-public-version@1",
      releaseVersion: "0.1.9",
      gitSha: "b".repeat(40),
      buildId: "2026-08-09T00-00-00Z-abcdef1",
    };
    writeFileSync(versionFilePath, JSON.stringify(projection));
    const res = await app.inject({ method: "GET", url: "/version.json" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual(projection);
    expect(parseVersionProjection(res.json())).not.toBeNull();
  });

  it("answers 503 for a missing or malformed projection", async () => {
    const cases: (string | null)[] = [
      null,
      "{not json",
      JSON.stringify({ releaseVersion: "0.1.9", buildId: "x" }),
      JSON.stringify({
        schemaVersion: "world-release-public-version@1",
        releaseVersion: "0.1.9",
        gitSha: "not-a-sha",
        buildId: "x",
      }),
    ];
    for (const contents of cases) {
      rmSync(versionFilePath, { force: true });
      if (contents !== null) writeFileSync(versionFilePath, contents);
      const res = await app.inject({ method: "GET", url: "/version.json" });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: "release_version_unavailable" });
    }
  });
});
