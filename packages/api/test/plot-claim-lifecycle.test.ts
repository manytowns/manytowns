import { describe, expect, it, vi } from "vitest";
import {
  clearServedPlotOwner,
  PlotClaimLifecycleError,
  type ActivePlotClaimAuthority,
} from "../src/plot-claim-lifecycle.ts";

const ROOM_PATH = "maps/interiors/millbrook/tenement-48.wam";
const ROOM_URL = `http://map-storage.test/${ROOM_PATH}`;
const TARGET_AREA_ID = "0a1c5903-f904-559f-8a75-c72eeca140b6";
const EXPECTED_OWNER_ID = "wa-owner-123";
const MAP_STORAGE_TOKEN = "map-storage-owner-clear-token";

const config = {
  internalMapStorageUrl: "http://map-storage.test",
  mapStorageAuthenticationToken: MAP_STORAGE_TOKEN,
};

const claim: ActivePlotClaimAuthority = {
  id: "4b3a7b17-ccdb-4ec8-b2e4-a916ec66ee61",
  roomPath: ROOM_PATH,
  areaId: TARGET_AREA_ID,
  areaName: "Tenement 48",
  playerId: "71b88840-a9fd-4318-97fd-4a16172f6de0",
  plotType: "home",
  claimedAt: new Date("2026-08-15T12:00:00.000Z"),
  ownerId: EXPECTED_OWNER_ID,
  targetAuthentikSub: "authentik|plot-owner",
};

interface FixtureArea {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  properties: Array<Record<string, unknown>>;
}

interface FixtureWam {
  version: string;
  mapUrl: string;
  metadata: Record<string, unknown>;
  vendor: Record<string, unknown>;
  entityCollections: Array<Record<string, unknown>>;
  entities: Record<string, Record<string, unknown>>;
  areas: FixtureArea[];
}

interface JsonPatchOperation {
  op: string;
  path: string;
  value?: unknown;
}

interface RecordedRequest {
  url: string;
  method: "GET" | "PATCH";
  headers: Headers;
  body?: JsonPatchOperation[];
  credentials?: RequestCredentials;
  redirect?: RequestRedirect;
}

type PatchOutcome = number | Error;

function fixtureWam(
  ownerId: string | null,
  plotType: ActivePlotClaimAuthority["plotType"] = claim.plotType,
): FixtureWam {
  return {
    version: "1.0.0",
    mapUrl: "./tenement-48.tmj",
    metadata: {
      name: "Millbrook Tenements",
      description: "Metadata must survive owner release",
      custom: { retained: true },
    },
    vendor: { manytowns: { plotType, retained: "vendor-data" } },
    entityCollections: [{ url: "../collections/manytowns.json", type: "file" }],
    entities: {
      "retained-furniture": {
        x: 48,
        y: 80,
        name: "Retained furniture",
        prefabRef: { collectionName: "World Props", id: "mt:fixture:chair" },
        properties: [],
      },
    },
    areas: [
      {
        id: "other-area",
        name: "Other plot",
        x: 0,
        y: 0,
        width: 96,
        height: 128,
        visible: true,
        properties: [
          {
            id: "other-personal-area",
            type: "personalAreaPropertyData",
            accessClaimMode: "dynamic",
            allowedTags: [],
            ownerId: "other-owner",
          },
        ],
      },
      {
        id: TARGET_AREA_ID,
        name: "Tenement 48",
        x: 128,
        y: 64,
        width: 96,
        height: 128,
        visible: true,
        properties: [
          {
            id: "target-description",
            type: "areaDescriptionProperties",
            description: "Keep every non-owner property",
          },
          {
            id: "target-personal-area",
            type: "personalAreaPropertyData",
            accessClaimMode: "dynamic",
            allowedTags: ["housing-reviewer"],
            ownerId,
            serverData: { retained: true },
          },
        ],
      },
      {
        id: "ambient-area",
        name: "Ambient audio",
        x: 256,
        y: 0,
        width: 64,
        height: 64,
        visible: false,
        properties: [{ id: "silence", type: "silent" }],
      },
    ],
  };
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

class MapStorageHarness {
  readonly requests: RecordedRequest[] = [];
  readonly fetch = vi.fn<typeof globalThis.fetch>();
  private readIndex = 0;
  private patchIndex = 0;

  constructor(
    private readonly reads: FixtureWam[],
    private readonly patchOutcomes: PatchOutcome[] = [],
  ) {
    this.fetch.mockImplementation(async (input, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method !== "GET" && method !== "PATCH") {
        throw new Error(`unexpected map-storage method ${method}`);
      }
      const body =
        method === "PATCH" && typeof init?.body === "string"
          ? (JSON.parse(init.body) as JsonPatchOperation[])
          : undefined;
      this.requests.push({
        url: String(input),
        method,
        headers: new Headers(init?.headers),
        ...(body ? { body } : {}),
        ...(init?.credentials ? { credentials: init.credentials } : {}),
        ...(init?.redirect ? { redirect: init.redirect } : {}),
      });

      if (method === "GET") {
        const value = this.reads[this.readIndex++];
        if (!value) throw new Error("unexpected extra served-WAM read");
        return jsonResponse(value);
      }

      if (!body) throw new Error("PATCH body was not JSON text");
      const outcome = this.patchOutcomes[this.patchIndex++];
      if (outcome instanceof Error) throw outcome;
      if (outcome === undefined) throw new Error("unexpected extra owner-clear PATCH");
      return new Response(null, { status: outcome });
    });
  }
}

function targetOwnerProperty(wam: FixtureWam): Record<string, unknown> {
  const target = wam.areas.find((area) => area.id === TARGET_AREA_ID);
  const property = target?.properties.find(
    (candidate) => candidate.type === "personalAreaPropertyData",
  );
  if (!property) throw new Error("fixture target personal area is missing");
  return property;
}

function expectAuthenticatedRequest(request: RecordedRequest): void {
  expect(request.url).toBe(ROOM_URL);
  expect(request.headers.get("authorization")).toBe(`Bearer ${MAP_STORAGE_TOKEN}`);
  expect(request.credentials).toBe("omit");
  expect(request.redirect).toBe("error");
}

function expectTypeBoundedPatch(harness: MapStorageHarness): void {
  const patchRequests = harness.requests.filter((request) => request.method === "PATCH");
  for (const request of patchRequests) {
    expect(request.body).toBeDefined();
    expect(
      request.body?.every(
        (operation) =>
          operation.path === "/vendor/manytowns/plotType" || operation.path === "/areas",
      ),
    ).toBe(true);
    expect(request.body?.some((operation) => operation.path === "/")).toBe(false);
  }
}

describe("clearServedPlotOwner", () => {
  it("rejects a noncanonical projection path before any map-storage request", async () => {
    const fetchImpl = vi.fn<typeof fetch>();

    await expect(
      clearServedPlotOwner(config, { ...claim, roomPath: "../outside-map-storage.wam" }, fetchImpl),
    ).rejects.toMatchObject({
      code: "claim_projection_invalid",
      statusCode: 503,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each(["home", "shop", "market"] as const)(
    "authenticates a type-bound areas-level CAS for a %s claim and changes only the target ownerId",
    async (plotType) => {
      const typedClaim = { ...claim, plotType };
      const initial = fixtureWam(EXPECTED_OWNER_ID, plotType);
      const harness = new MapStorageHarness([initial], [204]);

      await clearServedPlotOwner(config, typedClaim, harness.fetch);

      expect(harness.requests.map(({ method }) => method)).toEqual(["GET", "PATCH"]);
      for (const request of harness.requests) expectAuthenticatedRequest(request);
      expect(harness.requests[0]!.headers.get("cache-control")).toBe("no-cache");
      expect(harness.requests[1]!.headers.get("content-type")).toBe("application/json-patch+json");

      const patch = harness.requests[1]!.body;
      expect(patch).toHaveLength(3);
      expect(patch?.[0]).toEqual({
        op: "test",
        path: "/vendor/manytowns/plotType",
        value: plotType,
      });
      expect(patch?.[1]).toEqual({ op: "test", path: "/areas", value: initial.areas });
      expect(patch?.[2]).toMatchObject({ op: "replace", path: "/areas" });

      const projected = {
        ...structuredClone(initial),
        areas: patch?.[2]?.value as FixtureArea[],
      };
      const expected = structuredClone(initial);
      targetOwnerProperty(expected).ownerId = null;
      expect(projected).toEqual(expected);
      expect(targetOwnerProperty(initial).ownerId).toBe(EXPECTED_OWNER_ID);
      expectTypeBoundedPatch(harness);
    },
  );

  it("refuses an authenticated release when the served plot type no longer matches the claim", async () => {
    const harness = new MapStorageHarness([fixtureWam(EXPECTED_OWNER_ID, "market")]);

    await expect(
      clearServedPlotOwner(config, { ...claim, plotType: "shop" }, harness.fetch),
    ).rejects.toMatchObject({
      name: "PlotClaimLifecycleError",
      code: "claim_authority_conflict",
      statusCode: 409,
    });

    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.method).toBe("GET");
    expectAuthenticatedRequest(harness.requests[0]!);
  });

  it("treats an already-null owner as a GET-only idempotent success", async () => {
    const harness = new MapStorageHarness([fixtureWam(null)]);

    await clearServedPlotOwner(config, claim, harness.fetch);

    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.method).toBe("GET");
    expectAuthenticatedRequest(harness.requests[0]!);
  });

  it("refuses to clear a nonowner or replacement owner without PATCH", async () => {
    const harness = new MapStorageHarness([fixtureWam("replacement-owner")]);

    await expect(clearServedPlotOwner(config, claim, harness.fetch)).rejects.toMatchObject({
      name: "PlotClaimLifecycleError",
      code: "claim_owner_changed",
      statusCode: 409,
    });

    expect(harness.requests).toHaveLength(1);
    expect(harness.requests[0]!.method).toBe("GET");
    expectAuthenticatedRequest(harness.requests[0]!);
  });

  it.each([
    ["failed", 503],
    ["lost", new TypeError("map-storage response was lost")],
  ])("settles a %s PATCH response by re-reading a null owner", async (_label, outcome) => {
    const harness = new MapStorageHarness(
      [fixtureWam(EXPECTED_OWNER_ID), fixtureWam(null)],
      [outcome],
    );

    await clearServedPlotOwner(config, claim, harness.fetch);

    expect(harness.requests.map(({ method }) => method)).toEqual(["GET", "PATCH", "GET"]);
    for (const request of harness.requests) expectAuthenticatedRequest(request);
    expectTypeBoundedPatch(harness);
  });

  it("retries an unchanged old owner after a failed PATCH, then errors", async () => {
    const harness = new MapStorageHarness(
      [fixtureWam(EXPECTED_OWNER_ID), fixtureWam(EXPECTED_OWNER_ID), fixtureWam(EXPECTED_OWNER_ID)],
      [503, 503],
    );

    const failure = clearServedPlotOwner(config, claim, harness.fetch);
    await expect(failure).rejects.toEqual(
      expect.objectContaining<Partial<PlotClaimLifecycleError>>({
        name: "PlotClaimLifecycleError",
        code: "plot_release_unavailable",
        statusCode: 503,
      }),
    );
    await expect(failure).rejects.toHaveProperty("message", "plot_release_unavailable");

    expect(harness.requests.map(({ method }) => method)).toEqual([
      "GET",
      "PATCH",
      "GET",
      "PATCH",
      "GET",
    ]);
    for (const request of harness.requests) expectAuthenticatedRequest(request);
    expectTypeBoundedPatch(harness);
  });

  it("settles a lost second PATCH response with one final authoritative read", async () => {
    const harness = new MapStorageHarness(
      [fixtureWam(EXPECTED_OWNER_ID), fixtureWam(EXPECTED_OWNER_ID), fixtureWam(null)],
      [503, new TypeError("second map-storage response was lost")],
    );

    await expect(clearServedPlotOwner(config, claim, harness.fetch)).resolves.toBeUndefined();

    expect(harness.requests.map(({ method }) => method)).toEqual([
      "GET",
      "PATCH",
      "GET",
      "PATCH",
      "GET",
    ]);
    for (const request of harness.requests) expectAuthenticatedRequest(request);
    expectTypeBoundedPatch(harness);
  });
});
