import { describe, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import {
  renderPlotClassificationManifest,
  type PlotTypeV1,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import type { ApiConfig } from "../src/config.ts";
import { createPlotOccupancyService } from "../src/plot-occupancy.ts";

const config = {
  internalMapStorageUrl: "http://map-storage.test:3000",
  mapStorageAuthenticationToken: "housing-reader-token",
} satisfies Pick<ApiConfig, "internalMapStorageUrl" | "mapStorageAuthenticationToken">;

const ROOM_A = "maps/interiors/autumn-ward-a.wam";
const ROOM_B = "maps/interiors/autumn-ward-new.wam";
const ROOM_C = "maps/interiors/autumn-ward-market.wam";
const AREA_A = "10000000-0000-4000-8000-000000000001";
const AREA_B = "20000000-0000-5000-8000-000000000002";
const AREA_C = "30000000-0000-4000-8000-000000000003";
const OWNER_CANARY = "wa-owner-canary-never-public";

function wam(
  areas: Array<{
    id: string;
    name: string;
    ownerId?: string | null;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  }>,
  options: { plotType?: PlotTypeV1 | null } = {},
): Record<string, unknown> {
  const plotType = options.plotType === undefined ? "home" : options.plotType;
  return {
    version: "1.0.0",
    mapUrl: "./room.tmj",
    entities: {},
    areas: areas.map((area) => ({
      id: area.id,
      name: area.name,
      x: area.x ?? 0,
      y: area.y ?? 0,
      width: area.width ?? 64,
      height: area.height ?? 64,
      properties: [
        {
          type: "personalAreaPropertyData",
          accessClaimMode: "dynamic",
          allowedTags: [],
          ...(Object.hasOwn(area, "ownerId") ? { ownerId: area.ownerId } : {}),
        },
      ],
    })),
    entityCollections: [],
    ...(plotType === null ? {} : { vendor: { manytowns: { plotType } } }),
  };
}

function response(url: string, body: BodyInit, status = 200, headers?: HeadersInit): Response {
  const result = new Response(body, { status, headers });
  Object.defineProperty(result, "url", { value: url });
  return result;
}

function occupancyHarness(
  rooms: ReadonlyMap<string, unknown>,
  options: {
    malformedPath?: string;
    unreadablePath?: string;
    plotTypes?: ReadonlyMap<string, PlotTypeV1>;
  } = {},
) {
  const paths = [...rooms.keys()].sort((left, right) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right)),
  );
  const manifest = renderPlotClassificationManifest({
    schemaVersion: "plot-classification-manifest@1",
    rooms: paths.map((path) => ({
      path: path as `maps/${string}.wam`,
      plotType: options.plotTypes?.get(path) ?? "home",
    })),
  });
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${config.mapStorageAuthenticationToken}`);
    expect(headers.get("cache-control")).toBe("no-cache");
    expect(init?.credentials).toBe("omit");
    expect(init?.redirect).toBe("error");
    if (url.pathname === "/maps/metadata/plot-classification.json") {
      return response(url.href, new Uint8Array(manifest), 200, {
        "content-type": "application/json",
      });
    }
    const roomPath = url.pathname.slice(1);
    if (roomPath === options.unreadablePath) return response(url.href, "unavailable", 503);
    if (roomPath === options.malformedPath) return response(url.href, "{not-json", 200);
    const room = rooms.get(roomPath);
    return room === undefined
      ? response(url.href, "not found", 404)
      : response(url.href, typeof room === "string" ? room : JSON.stringify(room), 200, {
          "content-type": "application/json",
        });
  });
  return {
    fetchImpl,
    service: createPlotOccupancyService({} as Db, config, { fetchImpl }),
  };
}

function administrationDb(
  historyRows: Array<Record<string, unknown>>,
  currentOwners: Array<Record<string, unknown>>,
  actor = { id: "90000000-0000-4000-8000-000000000009", isStaff: true, isGm: false },
): Db {
  return {
    query: {
      players: {
        findFirst: vi.fn(async () => actor),
      },
    },
    select: vi.fn((selection: Record<string, unknown>) => {
      if (Object.hasOwn(selection, "claimId")) {
        return {
          from: () => ({
            innerJoin: () => ({
              orderBy: async () => historyRows,
              where: () => ({
                orderBy: async () => historyRows,
              }),
            }),
          }),
        };
      }
      return {
        from: () => ({
          where: async () => currentOwners,
        }),
      };
    }),
  } as unknown as Db;
}

describe("served housing occupancy", () => {
  it("serializes public availability without owner fields or any owner identifier", async () => {
    const harness = occupancyHarness(
      new Map([
        [
          ROOM_A,
          wam([
            { id: AREA_A, name: "unit-1" },
            { id: AREA_B, name: "unit-2", ownerId: OWNER_CANARY },
          ]),
        ],
      ]),
    );

    const availability = await harness.service.listHousingAvailability();

    expect(availability).toEqual([
      {
        roomPath: ROOM_A,
        areaId: AREA_A,
        areaName: "unit-1",
        plotType: "home",
        availability: "vacant",
      },
      {
        roomPath: ROOM_A,
        areaId: AREA_B,
        areaName: "unit-2",
        plotType: "home",
        availability: "taken",
      },
    ]);
    const serialized = JSON.stringify(availability);
    expect(serialized).not.toContain(OWNER_CANARY);
    expect(serialized).not.toContain('"ownerId"');
    expect(serialized).not.toContain('"owner"');
    expect(serialized).not.toMatch(/owner/iu);
  });

  it("derives the complete mixed-type plot-room set from the served manifest", async () => {
    const harness = occupancyHarness(
      new Map([
        [ROOM_A, wam([{ id: AREA_A, name: "old-room-unit", ownerId: null }])],
        [ROOM_B, wam([{ id: AREA_B, name: "new-room-unit", ownerId: null }], { plotType: "shop" })],
        [
          ROOM_C,
          wam([{ id: AREA_C, name: "market-unit", ownerId: null }], {
            plotType: "market",
          }),
        ],
      ]),
      {
        plotTypes: new Map([
          [ROOM_A, "home"],
          [ROOM_B, "shop"],
          [ROOM_C, "market"],
        ]),
      },
    );

    await expect(harness.service.listHousingAvailability()).resolves.toEqual([
      expect.objectContaining({ roomPath: ROOM_A, areaName: "old-room-unit", plotType: "home" }),
      expect.objectContaining({ roomPath: ROOM_C, areaName: "market-unit", plotType: "market" }),
      expect.objectContaining({ roomPath: ROOM_B, areaName: "new-room-unit", plotType: "shop" }),
    ]);
    expect(harness.fetchImpl.mock.calls.map((call) => new URL(String(call[0])).pathname)).toEqual(
      expect.arrayContaining([
        "/maps/metadata/plot-classification.json",
        `/${ROOM_A}`,
        `/${ROOM_B}`,
        `/${ROOM_C}`,
      ]),
    );
  });

  it("has no plots of its own where no release has listed any, and still fails on a bad answer", async () => {
    const listing = (status: number) =>
      createPlotOccupancyService(administrationDb([], []), config, {
        fetchImpl: async (input) => response(String(input), "none", status),
      }).listHousingAdministration("90000000-0000-4000-8000-000000000009");
    await expect(listing(404)).resolves.toMatchObject({ plotRooms: [], units: [] });
    await expect(listing(503)).rejects.toThrow(/HTTP 503/u);
  });

  it("includes a classified home room with zero plots in the staff projection", async () => {
    const harness = occupancyHarness(
      new Map([
        [ROOM_A, wam([{ id: AREA_A, name: "occupied-room-unit", ownerId: null }])],
        [ROOM_B, wam([])],
      ]),
    );
    const service = createPlotOccupancyService(administrationDb([], []), config, {
      fetchImpl: harness.fetchImpl,
    });

    const view = await service.listHousingAdministration("90000000-0000-4000-8000-000000000009");

    expect(view.plotRooms).toEqual([
      { path: ROOM_A, plotType: "home" },
      { path: ROOM_B, plotType: "home" },
    ]);
    expect(view.units.map((unit) => unit.roomPath)).toEqual([ROOM_A]);
  });

  it("projects validated rectangle geometry to staff without adding it to public availability", async () => {
    const harness = occupancyHarness(
      new Map([
        [
          ROOM_A,
          wam([
            {
              id: AREA_A,
              name: "shaped-unit",
              ownerId: null,
              x: -12.5,
              y: 7.25,
              width: 96.5,
              height: 80.75,
            },
          ]),
        ],
      ]),
    );
    const service = createPlotOccupancyService(administrationDb([], []), config, {
      fetchImpl: harness.fetchImpl,
    });

    const staff = await service.listHousingAdministration("90000000-0000-4000-8000-000000000009");
    const availability = await service.listHousingAvailability();

    expect(staff.units[0]).toMatchObject({
      x: -12.5,
      y: 7.25,
      width: 96.5,
      height: 80.75,
    });
    expect(availability[0]).toEqual({
      roomPath: ROOM_A,
      areaId: AREA_A,
      areaName: "shaped-unit",
      plotType: "home",
      availability: "vacant",
    });
  });

  it("keeps public ordering and counts independent of which owner holds each taken unit", async () => {
    const first = occupancyHarness(
      new Map([
        [
          ROOM_A,
          wam([
            { id: AREA_A, name: "unit-1", ownerId: "owner-alpha" },
            { id: AREA_B, name: "unit-2", ownerId: "owner-beta" },
          ]),
        ],
      ]),
    );
    const swapped = occupancyHarness(
      new Map([
        [
          ROOM_A,
          wam([
            { id: AREA_A, name: "unit-1", ownerId: "owner-beta" },
            { id: AREA_B, name: "unit-2", ownerId: "owner-alpha" },
          ]),
        ],
      ]),
    );

    await expect(first.service.listHousingAvailability()).resolves.toEqual(
      await swapped.service.listHousingAvailability(),
    );
  });

  it("keeps staff occupancy WAM-authoritative while enriching matched, drifted, and released projections", async () => {
    const areaC = "30000000-0000-4000-8000-000000000003";
    const areaD = "40000000-0000-5000-8000-000000000004";
    const matchedPlayerId = "50000000-0000-4000-8000-000000000005";
    const replacementPlayerId = "60000000-0000-4000-8000-000000000006";
    const matchedAt = new Date("2026-08-01T12:00:00.000Z");
    const releasedAt = new Date("2026-07-15T12:00:00.000Z");
    const historyRows = [
      {
        claimId: "70000000-0000-4000-8000-000000000007",
        roomPath: ROOM_A,
        areaId: AREA_A,
        areaName: "vacant-but-stale",
        plotType: "home",
        playerId: "51000000-0000-4000-8000-000000000005",
        ownerId: "wa-stale",
        displayName: "Stale Owner",
        email: "stale@example.test",
        claimedAt: new Date("2026-07-20T12:00:00.000Z"),
        releasedAt: null,
      },
      {
        claimId: "71000000-0000-4000-8000-000000000007",
        roomPath: ROOM_A,
        areaId: AREA_B,
        areaName: "matched-home",
        plotType: "home",
        playerId: matchedPlayerId,
        ownerId: "wa-matched",
        displayName: "Matched Owner",
        email: "matched@example.test",
        claimedAt: matchedAt,
        releasedAt: null,
      },
      {
        claimId: "72000000-0000-4000-8000-000000000007",
        roomPath: ROOM_B,
        areaId: areaC,
        areaName: "native-pending",
        plotType: "shop",
        playerId: "52000000-0000-4000-8000-000000000005",
        ownerId: "wa-former",
        displayName: "Former Owner",
        email: "former@example.test",
        claimedAt: new Date("2026-07-01T12:00:00.000Z"),
        releasedAt,
      },
      {
        claimId: "73000000-0000-4000-8000-000000000007",
        roomPath: ROOM_B,
        areaId: areaD,
        areaName: "type-mismatch",
        plotType: "market",
        playerId: replacementPlayerId,
        ownerId: "wa-replacement",
        displayName: "Replacement Owner",
        email: "replacement@example.test",
        claimedAt: new Date("2026-08-02T12:00:00.000Z"),
        releasedAt: null,
      },
    ];
    const db = administrationDb(historyRows, [
      {
        ownerId: "wa-matched",
        playerId: matchedPlayerId,
        displayName: "Matched Owner",
        email: "matched@example.test",
      },
      {
        ownerId: "wa-replacement",
        playerId: replacementPlayerId,
        displayName: "Replacement Owner",
        email: "replacement@example.test",
      },
    ]);
    const harness = occupancyHarness(
      new Map([
        [
          ROOM_A,
          wam([
            { id: AREA_A, name: "vacant-but-stale", ownerId: null },
            { id: AREA_B, name: "matched-home", ownerId: "wa-matched" },
          ]),
        ],
        [
          ROOM_B,
          wam(
            [
              { id: areaC, name: "native-pending", ownerId: "wa-native-pending" },
              { id: areaD, name: "type-mismatch", ownerId: "wa-replacement" },
            ],
            { plotType: "shop" },
          ),
        ],
      ]),
      {
        plotTypes: new Map([
          [ROOM_A, "home"],
          [ROOM_B, "shop"],
        ]),
      },
    );
    const service = createPlotOccupancyService(db, config, {
      fetchImpl: harness.fetchImpl,
    });

    const view = await service.listHousingAdministration("90000000-0000-4000-8000-000000000009");

    expect(view.plotRooms).toEqual([
      { path: ROOM_A, plotType: "home" },
      { path: ROOM_B, plotType: "shop" },
    ]);
    expect(
      view.units.map((unit) => [unit.roomPath, unit.areaId, unit.plotType, unit.projectionState]),
    ).toEqual([
      [ROOM_A, AREA_A, "home", "stale"],
      [ROOM_A, AREA_B, "home", "matched"],
      [ROOM_B, areaC, "shop", "pending"],
      [ROOM_B, areaD, "shop", "pending"],
    ]);
    expect(view.units[0]).toMatchObject({
      availability: "vacant",
      owner: null,
      activeClaimId: null,
      claimedAt: null,
    });
    expect(view.units[1]).toMatchObject({
      x: 0,
      y: 0,
      width: 64,
      height: 64,
      availability: "taken",
      owner: { ownerId: "wa-matched", playerId: matchedPlayerId },
      activeClaimId: "71000000-0000-4000-8000-000000000007",
      claimedAt: matchedAt,
    });
    expect(view.units[2]).toMatchObject({
      plotType: "shop",
      availability: "taken",
      owner: { ownerId: "wa-native-pending", playerId: null },
      activeClaimId: null,
      claimedAt: null,
    });
    expect(view.units[3]).toMatchObject({
      plotType: "shop",
      availability: "taken",
      owner: { ownerId: "wa-replacement", playerId: replacementPlayerId },
      activeClaimId: null,
      claimedAt: null,
    });
    expect(view.history).toHaveLength(4);
    expect(view.history.find((row) => row.claimId === historyRows[2]!.claimId)).toMatchObject({
      plotType: "shop",
      releasedAt,
      owner: { displayName: "Former Owner" },
    });
  });

  it("refuses the staff projection before reading WAMs for a nonmoderator", async () => {
    const harness = occupancyHarness(
      new Map([[ROOM_A, wam([{ id: AREA_A, name: "must-not-be-read" }])]]),
    );
    const service = createPlotOccupancyService(
      administrationDb([], [], {
        id: "90000000-0000-4000-8000-000000000009",
        isStaff: false,
        isGm: false,
      }),
      config,
      { fetchImpl: harness.fetchImpl },
    );

    await expect(
      service.listHousingAdministration("90000000-0000-4000-8000-000000000009"),
    ).rejects.toMatchObject({ code: "moderator_permission_required", statusCode: 403 });
    expect(harness.fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["malformed", { malformedPath: ROOM_B }],
    ["unreadable", { unreadablePath: ROOM_B }],
  ])("rejects the complete view when one classified WAM is %s", async (_label, options) => {
    const harness = occupancyHarness(
      new Map([
        [ROOM_A, wam([{ id: AREA_A, name: "must-not-be-partial", ownerId: null }])],
        [ROOM_B, wam([{ id: AREA_B, name: "broken-room", ownerId: null }])],
      ]),
      options,
    );

    await expect(harness.service.listHousingAvailability()).rejects.toThrow();
  });

  it("rejects a classified room whose served WAM lacks its plot marker", async () => {
    const harness = occupancyHarness(
      new Map([[ROOM_A, wam([{ id: AREA_A, name: "unit-1", ownerId: null }], { plotType: null })]]),
    );

    await expect(harness.service.listHousingAvailability()).rejects.toThrow(
      /classification does not match home/u,
    );
  });

  it("rejects a supported served marker that differs from the manifest's exact plot type", async () => {
    const harness = occupancyHarness(
      new Map([
        [
          ROOM_A,
          wam([{ id: AREA_A, name: "wrong-type-unit", ownerId: null }], {
            plotType: "market",
          }),
        ],
      ]),
      { plotTypes: new Map([[ROOM_A, "shop"]]) },
    );

    await expect(harness.service.listHousingAvailability()).rejects.toThrow(
      /classification does not match shop/u,
    );
  });

  it("rejects a malformed area property list instead of silently omitting a plot", async () => {
    const malformed = wam([{ id: AREA_A, name: "must-not-disappear", ownerId: null }]);
    (malformed.areas as Array<Record<string, unknown>>)[0]!.properties = null;
    const harness = occupancyHarness(new Map([[ROOM_A, malformed]]));

    await expect(harness.service.listHousingAvailability()).rejects.toThrow(
      /invalid area property list/u,
    );
  });

  it.each([
    ["a missing x coordinate", { x: undefined }],
    ["a non-numeric y coordinate", { y: "7" }],
    ["zero width", { width: 0 }],
    ["negative height", { height: -1 }],
    ["an overflowing horizontal extent", { x: Number.MAX_VALUE, width: Number.MAX_VALUE }],
    ["an overflowing vertical extent", { y: Number.MAX_VALUE, height: Number.MAX_VALUE }],
  ])("rejects personal-area geometry with %s", async (_label, geometry) => {
    const malformed = wam([{ id: AREA_A, name: "malformed-geometry", ownerId: null }]);
    Object.assign((malformed.areas as Array<Record<string, unknown>>)[0]!, geometry);
    const harness = occupancyHarness(new Map([[ROOM_A, malformed]]));

    await expect(harness.service.listHousingAvailability()).rejects.toThrow(
      /personal-area geometry/u,
    );
  });

  it("rejects a syntactically valid JSON number that parses as non-finite geometry", async () => {
    const encoded = JSON.stringify(
      wam([{ id: AREA_A, name: "non-finite-geometry", ownerId: null }]),
    ).replace('"x":0', '"x":1e400');
    const harness = occupancyHarness(new Map([[ROOM_A, encoded]]));

    await expect(harness.service.listHousingAvailability()).rejects.toThrow(
      /non-finite personal-area geometry/u,
    );
  });

  it("enforces one aggregate byte budget across the manifest and every WAM", async () => {
    const manifest = renderPlotClassificationManifest({
      schemaVersion: "plot-classification-manifest@1",
      rooms: [{ path: ROOM_A, plotType: "home" }],
    });
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      return url.pathname === "/maps/metadata/plot-classification.json"
        ? response(url.href, new Uint8Array(manifest))
        : response(url.href, JSON.stringify(wam([{ id: AREA_A, name: "unit-1" }])));
    });
    const service = createPlotOccupancyService({} as Db, config, {
      fetchImpl,
      snapshotMaxBytes: manifest.byteLength + 1,
    });

    await expect(service.listHousingAvailability()).rejects.toThrow(/aggregate byte limit/u);
  });

  it("aborts sibling WAM reads when any classified room fails", async () => {
    const manifest = renderPlotClassificationManifest({
      schemaVersion: "plot-classification-manifest@1",
      rooms: [
        { path: ROOM_A, plotType: "home" },
        { path: ROOM_B, plotType: "home" },
      ],
    });
    let siblingAborted = false;
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/maps/metadata/plot-classification.json") {
        return response(url.href, new Uint8Array(manifest));
      }
      if (url.pathname === `/${ROOM_A}`) return response(url.href, "{not-json");
      if (url.pathname === `/${ROOM_B}`) {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => {
            siblingAborted = true;
            reject(signal?.reason ?? new Error("housing snapshot aborted"));
          };
          if (signal?.aborted) onAbort();
          else signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
      throw new Error(`unexpected read ${url.href}`);
    });
    const service = createPlotOccupancyService({} as Db, config, {
      fetchImpl,
      snapshotDeadlineMs: 1_000,
    });

    await expect(service.listHousingAvailability()).rejects.toThrow(/UTF-8 JSON/u);
    expect(siblingAborted).toBe(true);
  });

  it("rejects a redirected classification response instead of reading it", async () => {
    const manifest = renderPlotClassificationManifest({
      schemaVersion: "plot-classification-manifest@1",
      rooms: [],
    });
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const requested = String(input);
      const redirected = response(`${requested}/login`, new Uint8Array(manifest));
      Object.defineProperty(redirected, "redirected", { value: true });
      return redirected;
    });
    const service = createPlotOccupancyService({} as Db, config, { fetchImpl });

    await expect(service.listHousingAvailability()).rejects.toThrow(/redirected/u);
  });
});
