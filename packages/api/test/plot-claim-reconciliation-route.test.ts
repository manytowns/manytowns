import { createHash } from "node:crypto";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import { renderPlotClassificationManifest } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import type { ApiConfig } from "../src/config.ts";
import {
  parsePublishedWamDigestManifest,
  registerPlotClaimReconciliationRoutes,
  type PlotClaimReconciliationRouteOptions,
} from "../src/routes/plot-claim-reconciliation.ts";
import { TEST_REGISTRY_ACTIVATION_TOKEN } from "./internal-secret-fixture.ts";

const ROOM_PATH = "maps/interiors/millbrook/tenement-48.wam";
const CLASSIFICATION_PATH = "maps/metadata/plot-classification.json";

function wam(ownerId: string | null): Buffer {
  return Buffer.from(
    JSON.stringify({
      version: "1.0.0",
      mapUrl: "./tenement-48.tmj",
      vendor: { manytowns: { plotType: "home" } },
      areas: [
        {
          id: "0a1c5903-f904-559f-8a75-c72eeca140b6",
          name: "unit-1",
          x: 32,
          y: 64,
          width: 96,
          height: 128,
          properties: [{ type: "personalAreaPropertyData", ownerId }],
        },
      ],
    }),
  );
}

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function requestBody(bytes: Buffer) {
  return {
    schemaVersion: "published-plot-claim-reconciliation@1",
    wams: [{ path: ROOM_PATH, sha256: digest(bytes) }],
  };
}

function servedFetch(roomBytes: Buffer | (() => Buffer)): typeof fetch {
  const classification = renderPlotClassificationManifest({
    schemaVersion: "plot-classification-manifest@1",
    rooms: [{ path: ROOM_PATH, plotType: "home" }],
  });
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const value = String(url);
    if (value === "http://map-storage.test/internal/published-wam-digests") {
      expect(new Headers(init?.headers).get("authorization")).toBe(
        `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}`,
      );
      const currentBytes = typeof roomBytes === "function" ? roomBytes() : roomBytes;
      return new Response(JSON.stringify(requestBody(currentBytes)), { status: 200 });
    }
    if (value === `http://map-storage.test/${ROOM_PATH}`) {
      const currentBytes = typeof roomBytes === "function" ? roomBytes() : roomBytes;
      return new Response(new Uint8Array(currentBytes), { status: 200 });
    }
    if (value === `http://map-storage.test/${CLASSIFICATION_PATH}`) {
      return new Response(new Uint8Array(classification), { status: 200 });
    }
    throw new Error(`unexpected fetch ${value}`);
  }) as unknown as typeof fetch;
}

async function fixture(options: {
  fetchImpl: typeof fetch;
  reconcile?: PlotClaimReconciliationRouteOptions["reconcile"];
  claimDecision?: PlotClaimReconciliationRouteOptions["claimDecision"];
}) {
  const app = Fastify();
  registerPlotClaimReconciliationRoutes(
    app,
    {
      internalMapStorageUrl: "http://map-storage.test",
      registryActivationToken: TEST_REGISTRY_ACTIVATION_TOKEN,
    } as ApiConfig,
    {} as Db,
    options,
  );
  await app.ready();
  return app;
}

describe("POST /internal/plot-claims/reconcile", () => {
  it("strictly parses the sorted exact digest manifest", () => {
    const bytes = wam("mt:38886");
    expect(parsePublishedWamDigestManifest(requestBody(bytes))).toEqual(requestBody(bytes));
    expect(parsePublishedWamDigestManifest({ ...requestBody(bytes), unexpected: true })).toBeNull();
    expect(
      parsePublishedWamDigestManifest({
        ...requestBody(bytes),
        wams: [
          { path: "maps/z.wam", sha256: "a".repeat(64) },
          { path: "maps/a.wam", sha256: "b".repeat(64) },
        ],
      }),
    ).toBeNull();
    expect(
      parsePublishedWamDigestManifest({
        schemaVersion: "published-plot-claim-reconciliation@1",
        wams: Array.from({ length: 513 }, (_, index) => ({
          path: `maps/limit/room-${String(index).padStart(3, "0")}.wam`,
          sha256: "a".repeat(64),
        })),
      }),
    ).toBeNull();
  });

  it("authorizes native claims through an exact fail-closed decision contract", async () => {
    const roomBytes = wam(null);
    const claimDecision = vi.fn(async () => true);
    const app = await fixture({
      fetchImpl: servedFetch(roomBytes),
      claimDecision,
      reconcile: vi.fn(),
    });
    const request = {
      schemaVersion: "plot-claim-decision@1",
      roomPath: ROOM_PATH,
      areaId: "0a1c5903-f904-559f-8a75-c72eeca140b6",
      ownerId: "claiming-player",
    };
    try {
      const denied = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/claim-decision",
        payload: request,
      });
      expect(denied.statusCode).toBe(403);

      const malformed = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/claim-decision",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: { ...request, unexpected: true },
      });
      expect(malformed.statusCode).toBe(400);

      const allowed = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/claim-decision",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: request,
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json()).toEqual({
        schemaVersion: "plot-claim-decision@1",
        allowed: true,
      });
      expect(claimDecision).toHaveBeenCalledWith({
        roomPath: ROOM_PATH,
        areaId: "0a1c5903-f904-559f-8a75-c72eeca140b6",
        ownerId: "claiming-player",
      });

      const maximumIdentity = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/claim-decision",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: { ...request, ownerId: "x".repeat(512) },
      });
      expect(maximumIdentity.statusCode).toBe(200);

      const oversizedIdentity = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/claim-decision",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: { ...request, ownerId: "x".repeat(513) },
      });
      expect(oversizedIdentity.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("reconciles the complete exact live world without a caller-supplied manifest", async () => {
    const roomBytes = wam("claiming-player");
    const fetchImpl = servedFetch(roomBytes);
    const reconcile = vi.fn(async (_input, assertStillAuthoritative) => {
      await assertStillAuthoritative();
      return {
        observed: 1,
        inserted: 1,
        released: 0,
        active: [],
        violations: [],
      };
    });
    const app = await fixture({ fetchImpl, reconcile });
    try {
      const denied = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile-live",
      });
      expect(denied.statusCode).toBe(403);

      const malformed = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile-live",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: {},
      });
      expect(malformed.statusCode).toBe(400);
      expect(fetchImpl).not.toHaveBeenCalled();

      const response = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile-live",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        schemaVersion: "published-plot-claim-reconciliation-result@1",
        observed: 1,
        inserted: 1,
        released: 0,
        violationCount: 0,
      });
      expect(reconcile).toHaveBeenCalledOnce();
      expect(fetchImpl).toHaveBeenCalledTimes(7);
    } finally {
      await app.close();
    }
  });

  it("authenticates, independently verifies exact live bytes and classification, then reconciles", async () => {
    const roomBytes = wam("mt:38886");
    const fetchImpl = servedFetch(roomBytes);
    const reconcile = vi.fn(
      async ({ snapshot, classificationManifest }, assertStillAuthoritative) => {
        expect(snapshot.inventoryPaths).toEqual([ROOM_PATH]);
        expect(snapshot.snapshotBytes.get(ROOM_PATH)).toEqual(roomBytes);
        expect(classificationManifest.rooms).toEqual([{ path: ROOM_PATH, plotType: "home" }]);
        await assertStillAuthoritative();
        return {
          observed: 1,
          inserted: 1,
          released: 0,
          active: [],
          violations: [],
        };
      },
    );
    const app = await fixture({ fetchImpl, reconcile });
    try {
      const denied = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile",
        payload: requestBody(roomBytes),
      });
      expect(denied.statusCode).toBe(403);
      expect(fetchImpl).not.toHaveBeenCalled();

      const response = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: requestBody(roomBytes),
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        schemaVersion: "published-plot-claim-reconciliation-result@1",
        observed: 1,
        inserted: 1,
        released: 0,
        violationCount: 0,
      });
      expect(reconcile).toHaveBeenCalledOnce();
      expect(fetchImpl).toHaveBeenCalledTimes(6);
    } finally {
      await app.close();
    }
  });

  it("returns candidate-not-live before any database mutation when a digest differs", async () => {
    const liveBytes = wam("new-owner");
    const candidateBytes = wam("old-owner");
    const reconcile = vi.fn();
    const app = await fixture({ fetchImpl: servedFetch(liveBytes), reconcile });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: requestBody(candidateBytes),
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "publication_candidate_not_live" });
      expect(reconcile).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("bounds chunked live responses before buffering or reconciling", async () => {
    const roomBytes = wam("mt:38886");
    let chunks = 0;
    const oversizedInventory = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunks++;
        controller.enqueue(new Uint8Array(1024 * 1024));
        if (chunks === 17) controller.close();
      },
    });
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === "http://map-storage.test/internal/published-wam-digests") {
        return new Response(oversizedInventory, { status: 200 });
      }
      throw new Error(`unexpected fetch ${String(url)}`);
    }) as unknown as typeof fetch;
    const reconcile = vi.fn();
    const app = await fixture({ fetchImpl, reconcile });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: requestBody(roomBytes),
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: "plot_claim_reconciliation_unavailable" });
      expect(reconcile).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("rechecks under the database writer seam so a timed-out stale request cannot overwrite B", async () => {
    const candidateBytes = wam("owner-a");
    let liveBytes = candidateBytes;
    let mutationAttempted = false;
    const reconcile = vi.fn(async (_input, assertStillAuthoritative) => {
      // Model A stalling after its initial proof until map-storage times out,
      // releases its mutex, and acknowledged publication B becomes live.
      liveBytes = wam("owner-b");
      await assertStillAuthoritative();
      mutationAttempted = true;
      throw new Error("unreachable stale mutation");
    });
    const app = await fixture({ fetchImpl: servedFetch(() => liveBytes), reconcile });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/internal/plot-claims/reconcile",
        headers: { authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}` },
        payload: requestBody(candidateBytes),
      });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({ error: "publication_candidate_not_live" });
      expect(reconcile).toHaveBeenCalledOnce();
      expect(mutationAttempted).toBe(false);
    } finally {
      await app.close();
    }
  });
});
