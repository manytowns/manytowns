import { and, asc, eq, schema } from "@manytowns/db";
import type {
  PlotClassificationRoomV1,
  PlotTypeV1,
} from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { describe, expect, it, vi } from "vitest";
import {
  createPlotAuthoringService,
  type LivePlotAreaInput,
  type PlotRectangle,
} from "../../src/plot-authoring.ts";
import type {
  PlotOccupancyService,
  StaffHousingAdministrationView,
  StaffHousingUnitView,
} from "../../src/plot-occupancy.ts";
import { config, db } from "../support/api-harness.ts";

type OverlayPolicy = "regenerate" | "merge" | "frozen";

interface TestWam {
  areas: LivePlotAreaInput[];
  vendor: { manytowns: { plotType: PlotTypeV1 } };
}

function testWam(areas: LivePlotAreaInput[], plotType: PlotTypeV1 = "home"): TestWam {
  return {
    areas,
    vendor: { manytowns: { plotType } },
  };
}

function testArea(
  areaId: string,
  ownerId: string | null,
  rectangle: PlotRectangle = { x: 100, y: 100, width: 100, height: 100 },
): LivePlotAreaInput {
  return {
    id: areaId,
    name: `plot-${areaId}`,
    ...rectangle,
    properties: [
      {
        type: "personalAreaPropertyData",
        id: `personal-${areaId}`,
        accessClaimMode: "dynamic",
        allowedTags: [],
        ownerId,
      },
    ],
  };
}

function personalOwner(area: LivePlotAreaInput | undefined): unknown {
  const personal = area?.properties.find(
    (property) =>
      property !== null &&
      typeof property === "object" &&
      !Array.isArray(property) &&
      (property as { type?: unknown }).type === "personalAreaPropertyData",
  );
  return (personal as { ownerId?: unknown } | undefined)?.ownerId;
}

async function createPlayers(label: string) {
  const nonce = crypto.randomUUID();
  const [staff, tenant] = await db
    .insert(schema.players)
    .values([
      {
        authentikSub: `${label}-staff-${nonce}`,
        gameUserUuid: `${label}-staff-wa-${nonce}`,
        email: `${label}-staff-${nonce}@example.test`,
        displayName: `${label} Staff`,
        isStaff: true,
        isGm: true,
      },
      {
        authentikSub: `${label}-tenant-${nonce}`,
        gameUserUuid: `${label}-tenant-wa-${nonce}`,
        email: `${label}-tenant-${nonce}@example.test`,
        displayName: `${label} Tenant`,
      },
    ])
    .returning();
  return { staff: staff!, tenant: tenant! };
}

async function insertRoom(overlayPolicy: OverlayPolicy): Promise<string> {
  const world = await db.query.worlds.findFirst({
    where: eq(schema.worlds.isDefault, true),
  });
  if (!world) throw new Error("the API test database has no default world");

  const nonce = crypto.randomUUID();
  const roomPath = `maps/interiors/plot-authoring-${nonce}.wam`;
  await db.insert(schema.rooms).values({
    worldId: world.id,
    path: roomPath,
    name: `Plot authoring ${nonce}`,
    overlayPolicy,
  });
  return roomPath;
}

function housingUnit(input: {
  roomPath: string;
  area: LivePlotAreaInput;
  plotType?: PlotTypeV1;
  owner: {
    ownerId: string;
    playerId: string;
    displayName: string;
    email: string;
  } | null;
  claim: { id: string; claimedAt: Date } | null;
}): StaffHousingUnitView {
  return {
    roomPath: input.roomPath,
    areaId: input.area.id,
    areaName: input.area.name,
    plotType: input.plotType ?? "home",
    x: input.area.x,
    y: input.area.y,
    width: input.area.width,
    height: input.area.height,
    availability: input.owner ? "taken" : "vacant",
    owner: input.owner,
    activeClaimId: input.claim?.id ?? null,
    claimedAt: input.claim?.claimedAt ?? null,
    projectionState: input.owner ? "matched" : "none",
  };
}

function occupancy(
  rooms: Array<string | PlotClassificationRoomV1>,
  units: StaffHousingUnitView[],
  plotType: PlotTypeV1 = "home",
): PlotOccupancyService {
  const administration: StaffHousingAdministrationView = {
    plotRooms: rooms.map((room) =>
      typeof room === "string" ? ({ path: room, plotType } as PlotClassificationRoomV1) : room,
    ),
    units,
    history: [],
  };
  return {
    listHousingAvailability: vi.fn(async () => []),
    listHousingAdministration: vi.fn(async () => administration),
  };
}

function mapStorageHarness(
  roomPath: string,
  initialWam: TestWam,
  options: {
    beforePatch?: () => Promise<void>;
    patchStatus?: number;
    wamAfterFirstGet?: TestWam;
  } = {},
) {
  let wam = structuredClone(initialWam);
  let getCount = 0;
  const methods: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const method = init?.method ?? "GET";
    methods.push(method);
    expect(url.pathname).toBe(`/${roomPath}`);
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${config.mapStorageAuthenticationToken}`,
    );

    if (method === "GET") {
      const response = Response.json(wam);
      getCount += 1;
      if (getCount === 1 && options.wamAfterFirstGet) {
        wam = structuredClone(options.wamAfterFirstGet);
      }
      return response;
    }
    if (method !== "PATCH") return new Response("method not allowed", { status: 405 });

    await options.beforePatch?.();
    if (options.patchStatus) {
      return new Response("map-storage patch failed", { status: options.patchStatus });
    }

    const operations = JSON.parse(String(init?.body)) as Array<{
      op: string;
      path: string;
      value: unknown;
    }>;
    expect(operations).toHaveLength(3);
    expect(operations[0]).toEqual({
      op: "test",
      path: "/vendor/manytowns/plotType",
      value: wam.vendor.manytowns.plotType,
    });
    expect(operations[1]).toEqual({ op: "test", path: "/areas", value: wam.areas });
    expect(operations[2]).toMatchObject({ op: "replace", path: "/areas" });
    expect(Array.isArray(operations[2]?.value)).toBe(true);
    wam = {
      ...wam,
      areas: structuredClone(operations[2]!.value) as LivePlotAreaInput[],
    };
    return new Response(null, { status: 204 });
  });

  return {
    fetchImpl,
    methods,
    get wam() {
      return structuredClone(wam);
    },
    setAreas(areas: LivePlotAreaInput[]) {
      wam = { ...wam, areas: structuredClone(areas) };
    },
  };
}

async function insertClaim(input: {
  roomPath: string;
  area: LivePlotAreaInput;
  playerId: string;
  plotType?: PlotTypeV1;
}) {
  const [claim] = await db
    .insert(schema.plotClaims)
    .values({
      roomPath: input.roomPath,
      areaId: input.area.id,
      areaName: input.area.name,
      playerId: input.playerId,
      plotType: input.plotType ?? "home",
    })
    .returning();
  return claim!;
}

function occupiedOwner(tenant: Awaited<ReturnType<typeof createPlayers>>["tenant"]) {
  return {
    ownerId: tenant.gameUserUuid,
    playerId: tenant.id,
    displayName: tenant.displayName,
    email: tenant.email,
  };
}

export function registerPlotAuthoringCases(): void {
  describe("plot authoring service", () => {
    it("projects all exact plot classifications onto studio room views", async () => {
      const { staff } = await createPlayers("plot-authoring-room-types");
      const roomPaths = await Promise.all([
        insertRoom("merge"),
        insertRoom("merge"),
        insertRoom("merge"),
      ]);
      const plotTypes = ["home", "shop", "market"] as const;
      const classifiedRooms = roomPaths.map(
        (path, index) => ({ path, plotType: plotTypes[index]! }) as PlotClassificationRoomV1,
      );
      const fetchImpl = vi.fn<typeof fetch>();
      const service = createPlotAuthoringService(db, config, occupancy(classifiedRooms, []), {
        fetchImpl,
      });

      const studio = await service.loadStudio(staff.id);

      expect(
        studio.rooms
          .filter((room) => roomPaths.includes(room.roomPath))
          .map((room) => [room.roomPath, room.plotType, room.authoringAvailable])
          .sort(([left], [right]) => String(left).localeCompare(String(right))),
      ).toEqual(
        classifiedRooms
          .map((room) => [room.path, room.plotType, true])
          .sort(([left], [right]) => String(left).localeCompare(String(right))),
      );
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("expands an occupied UUIDv4 plot while preserving its identity, owner, claim, and tenant audit", async () => {
      const { staff, tenant } = await createPlayers("plot-authoring-resize");
      const roomPath = await insertRoom("merge");
      const area = testArea(crypto.randomUUID(), tenant.gameUserUuid);
      const claim = await insertClaim({ roomPath, area, playerId: tenant.id });
      const unit = housingUnit({
        roomPath,
        area,
        owner: occupiedOwner(tenant),
        claim,
      });
      const auditsForActor = () =>
        db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.actorPlayerId, staff.id),
            eq(schema.playerAdminAudit.action, "plot.resize.staff"),
          ),
          orderBy: asc(schema.playerAdminAudit.id),
        });
      const maps = mapStorageHarness(roomPath, testWam([area]), {
        beforePatch: async () => {
          const audits = await auditsForActor();
          expect(audits).toHaveLength(1);
          expect(audits[0]).toMatchObject({
            actorPlayerId: staff.id,
            targetPlayerId: tenant.id,
            targetAuthentikSub: tenant.authentikSub,
            action: "plot.resize.staff",
            outcome: "requested",
          });
          expect(audits[0]?.before).toMatchObject({
            roomPath,
            areaId: area.id,
            plotType: "home",
            affectedTenant: {
              playerId: tenant.id,
              ownerId: tenant.gameUserUuid,
            },
          });
        },
      });
      const service = createPlotAuthoringService(db, config, occupancy([roomPath], [unit]), {
        fetchImpl: maps.fetchImpl,
      });

      await expect(
        service.resizePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: area.id,
          rectangle: { x: 80, y: 80, width: 140, height: 140 },
          expectedClaimId: claim.id,
          confirmation: "RESIZE",
        }),
      ).resolves.toMatchObject({
        action: "plot.resize.staff",
        roomPath,
        areaId: area.id,
      });

      expect(maps.wam.areas).toHaveLength(1);
      expect(maps.wam.areas[0]).toMatchObject({
        id: area.id,
        name: area.name,
        x: 80,
        y: 80,
        width: 140,
        height: 140,
      });
      expect(personalOwner(maps.wam.areas[0])).toBe(tenant.gameUserUuid);

      const retainedClaim = await db.query.plotClaims.findFirst({
        where: eq(schema.plotClaims.id, claim.id),
      });
      expect(retainedClaim).toMatchObject({
        id: claim.id,
        roomPath,
        areaId: area.id,
        areaName: area.name,
        playerId: tenant.id,
        claimedAt: claim.claimedAt,
        releasedAt: null,
      });

      const audits = await auditsForActor();
      expect(audits.map((audit) => audit.outcome)).toEqual(["requested", "succeeded"]);
      expect(new Set(audits.map((audit) => audit.correlationId)).size).toBe(1);
      for (const audit of audits) {
        expect(audit).toMatchObject({
          actorPlayerId: staff.id,
          targetPlayerId: tenant.id,
          targetAuthentikSub: tenant.authentikSub,
          action: "plot.resize.staff",
        });
        for (const projection of [audit.before, audit.after]) {
          const auditProjection = projection as Record<string, unknown>;
          expect(auditProjection.plotType).toBe("home");
          const affectedTenant = auditProjection.affectedTenant;
          expect(affectedTenant).toEqual({
            playerId: tenant.id,
            ownerId: tenant.gameUserUuid,
          });
          expect(affectedTenant).not.toHaveProperty("displayName");
          expect(affectedTenant).not.toHaveProperty("email");
        }
      }
    });

    it("retains requested tenant intent when map-storage PATCH fails", async () => {
      const { staff, tenant } = await createPlayers("plot-authoring-patch-failure");
      const roomPath = await insertRoom("merge");
      const area = testArea(crypto.randomUUID(), tenant.gameUserUuid);
      const claim = await insertClaim({ roomPath, area, playerId: tenant.id });
      const maps = mapStorageHarness(roomPath, testWam([area]), { patchStatus: 500 });
      const service = createPlotAuthoringService(
        db,
        config,
        occupancy(
          [roomPath],
          [
            housingUnit({
              roomPath,
              area,
              owner: occupiedOwner(tenant),
              claim,
            }),
          ],
        ),
        { fetchImpl: maps.fetchImpl },
      );

      await expect(
        service.resizePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: area.id,
          rectangle: { x: 75, y: 75, width: 150, height: 150 },
          expectedClaimId: claim.id,
          confirmation: "RESIZE",
        }),
      ).rejects.toMatchObject({ code: "plot_authoring_unavailable", statusCode: 503 });
      expect(maps.wam.areas).toEqual([area]);

      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.actorPlayerId, staff.id),
          eq(schema.playerAdminAudit.action, "plot.resize.staff"),
        ),
        orderBy: asc(schema.playerAdminAudit.id),
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        targetPlayerId: tenant.id,
        targetAuthentikSub: tenant.authentikSub,
        outcome: "requested",
      });
    });

    it.each(["resize", "create"] as const)(
      "rejects a %s when the served geometry overlaps despite a distant occupancy snapshot",
      async (kind) => {
        const { staff } = await createPlayers(`plot-authoring-overlap-${kind}`);
        const roomPath = await insertRoom("merge");
        const proposedRectangle = { x: 80, y: 80, width: 140, height: 140 };
        const targetArea = testArea(
          crypto.randomUUID(),
          null,
          kind === "resize" ? { x: 100, y: 100, width: 100, height: 100 } : proposedRectangle,
        );
        const liveOtherArea = testArea(crypto.randomUUID(), null, {
          x: 210,
          y: 100,
          width: 50,
          height: 50,
        });
        const projectedOtherArea = testArea(liveOtherArea.id, null, {
          x: 500,
          y: 500,
          width: 50,
          height: 50,
        });
        const units = [
          housingUnit({
            roomPath,
            area: projectedOtherArea,
            owner: null,
            claim: null,
          }),
        ];
        if (kind === "resize") {
          units.unshift(housingUnit({ roomPath, area: targetArea, owner: null, claim: null }));
        }
        const servedAreas = kind === "resize" ? [targetArea, liveOtherArea] : [liveOtherArea];
        const maps = mapStorageHarness(roomPath, testWam(servedAreas));
        const service = createPlotAuthoringService(db, config, occupancy([roomPath], units), {
          fetchImpl: maps.fetchImpl,
        });

        const mutation =
          kind === "resize"
            ? service.resizePlot({
                actorPlayerId: staff.id,
                roomPath,
                areaId: targetArea.id,
                rectangle: proposedRectangle,
                expectedClaimId: null,
                confirmation: "RESIZE",
              })
            : service.authorizeEditorMutation({
                actorOwnerId: staff.gameUserUuid,
                roomPath,
                mutation: {
                  kind: "create",
                  areaId: targetArea.id,
                  area: targetArea,
                },
              });
        await expect(mutation).rejects.toMatchObject({
          code: "invalid_plot_mutation",
          statusCode: 409,
        });

        const action = kind === "resize" ? "plot.resize.staff" : "plot.create.staff";
        const audits = await db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.actorPlayerId, staff.id),
            eq(schema.playerAdminAudit.action, action),
          ),
        });
        expect(audits).toEqual([]);
        expect(maps.methods).not.toContain("PATCH");
        expect(maps.wam.areas).toEqual(servedAreas);
      },
    );

    it("refuses a resize when the confirmed claim is stale", async () => {
      const { staff, tenant } = await createPlayers("plot-authoring-stale-claim");
      const roomPath = await insertRoom("merge");
      const area = testArea(crypto.randomUUID(), tenant.gameUserUuid);
      const claim = await insertClaim({ roomPath, area, playerId: tenant.id });
      const maps = mapStorageHarness(roomPath, testWam([area]));
      const service = createPlotAuthoringService(
        db,
        config,
        occupancy(
          [roomPath],
          [
            housingUnit({
              roomPath,
              area,
              owner: occupiedOwner(tenant),
              claim,
            }),
          ],
        ),
        { fetchImpl: maps.fetchImpl },
      );

      await expect(
        service.resizePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: area.id,
          rectangle: { x: 75, y: 75, width: 150, height: 150 },
          expectedClaimId: crypto.randomUUID(),
          confirmation: "RESIZE",
        }),
      ).rejects.toMatchObject({ code: "plot_projection_unsettled", statusCode: 409 });

      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.actorPlayerId, staff.id),
          eq(schema.playerAdminAudit.action, "plot.resize.staff"),
        ),
      });
      expect(audits).toEqual([]);
      expect(maps.methods).not.toContain("PATCH");
      expect(maps.wam.areas).toEqual([area]);
    });

    it("refuses a resize when plot metadata changes between the manager reads", async () => {
      const { staff } = await createPlayers("plot-authoring-metadata-drift");
      const roomPath = await insertRoom("merge");
      const baseArea = testArea(crypto.randomUUID(), null);
      const initialArea: LivePlotAreaInput = {
        ...baseArea,
        name: "Vacant plot before concurrent edit",
        properties: [
          { type: "openWebsite", url: "https://old.example.test" },
          ...structuredClone(baseArea.properties),
        ],
      };
      const changedArea: LivePlotAreaInput = {
        ...initialArea,
        name: "Vacant plot after concurrent edit",
        properties: [
          { type: "openWebsite", url: "https://new.example.test" },
          ...structuredClone(baseArea.properties),
        ],
      };
      const changedWam = testWam([changedArea]);
      const maps = mapStorageHarness(roomPath, testWam([initialArea]), {
        wamAfterFirstGet: changedWam,
      });
      const service = createPlotAuthoringService(
        db,
        config,
        occupancy(
          [roomPath],
          [housingUnit({ roomPath, area: initialArea, owner: null, claim: null })],
        ),
        { fetchImpl: maps.fetchImpl },
      );

      await expect(
        service.resizePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: initialArea.id,
          rectangle: { x: 75, y: 75, width: 150, height: 150 },
          expectedClaimId: null,
          confirmation: "RESIZE",
        }),
      ).rejects.toMatchObject({ code: "plot_projection_unsettled", statusCode: 409 });

      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.actorPlayerId, staff.id),
          eq(schema.playerAdminAudit.action, "plot.resize.staff"),
        ),
      });
      expect(audits).toEqual([]);
      expect(maps.methods).toEqual(["GET", "GET"]);
      expect(maps.wam).toEqual(changedWam);
    });

    it("refuses to delete an occupied plot", async () => {
      const { staff, tenant } = await createPlayers("plot-authoring-occupied-delete");
      const roomPath = await insertRoom("merge");
      const area = testArea(crypto.randomUUID(), tenant.gameUserUuid);
      const claim = await insertClaim({ roomPath, area, playerId: tenant.id });
      const maps = mapStorageHarness(roomPath, testWam([area]));
      const service = createPlotAuthoringService(
        db,
        config,
        occupancy(
          [roomPath],
          [
            housingUnit({
              roomPath,
              area,
              owner: occupiedOwner(tenant),
              claim,
            }),
          ],
        ),
        { fetchImpl: maps.fetchImpl },
      );

      await expect(
        service.deletePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: area.id,
          confirmation: "DELETE",
        }),
      ).rejects.toMatchObject({
        code: "occupied_delete_requires_revoke",
        statusCode: 409,
      });
      expect(maps.methods).toEqual(["GET"]);
      expect(maps.wam.areas).toEqual([area]);
    });

    it.each(["home", "shop", "market"] as const)(
      "deletes a vacant %s plot with an exact-type map-storage CAS and audit",
      async (plotType) => {
        const { staff } = await createPlayers(`plot-authoring-vacant-${plotType}-delete`);
        const roomPath = await insertRoom("merge");
        const area = testArea(crypto.randomUUID(), null);
        const maps = mapStorageHarness(roomPath, testWam([area], plotType));
        const service = createPlotAuthoringService(
          db,
          config,
          occupancy(
            [roomPath],
            [housingUnit({ roomPath, area, plotType, owner: null, claim: null })],
            plotType,
          ),
          { fetchImpl: maps.fetchImpl },
        );

        const permit = await service.deletePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: area.id,
          confirmation: "DELETE",
        });
        expect(permit).toMatchObject({
          action: "plot.delete.staff",
          roomPath,
          areaId: area.id,
        });
        expect(maps.wam.areas).toEqual([]);
        expect(maps.methods).toContain("PATCH");

        const audits = await db.query.playerAdminAudit.findMany({
          where: eq(schema.playerAdminAudit.correlationId, permit.correlationId),
          orderBy: asc(schema.playerAdminAudit.id),
        });
        expect(audits.map((audit) => audit.outcome)).toEqual(["requested", "succeeded"]);
        for (const audit of audits) {
          expect(audit.before).toMatchObject({ roomPath, areaId: area.id, plotType });
          expect(audit.after).toMatchObject({ roomPath, areaId: area.id, plotType });
        }
      },
    );

    it("rejects a served marker that differs from the exact classified plot type", async () => {
      const { staff } = await createPlayers("plot-authoring-marker-mismatch");
      const roomPath = await insertRoom("merge");
      const area = testArea(crypto.randomUUID(), null);
      const maps = mapStorageHarness(roomPath, testWam([area], "market"));
      const service = createPlotAuthoringService(
        db,
        config,
        occupancy(
          [roomPath],
          [housingUnit({ roomPath, area, plotType: "shop", owner: null, claim: null })],
          "shop",
        ),
        { fetchImpl: maps.fetchImpl },
      );

      await expect(
        service.deletePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: area.id,
          confirmation: "DELETE",
        }),
      ).rejects.toMatchObject({ code: "room_not_home", statusCode: 409 });
      expect(maps.methods).toEqual(["GET"]);
      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.actorPlayerId, staff.id),
          eq(schema.playerAdminAudit.action, "plot.delete.staff"),
        ),
      });
      expect(audits).toEqual([]);
    });

    it("rejects a registered room that has no plot classification", async () => {
      const { staff } = await createPlayers("plot-authoring-non-home");
      const roomPath = await insertRoom("merge");
      const fetchImpl = vi.fn<typeof fetch>();
      const service = createPlotAuthoringService(db, config, occupancy([], []), {
        fetchImpl,
      });

      await expect(
        service.deletePlot({
          actorPlayerId: staff.id,
          roomPath,
          areaId: crypto.randomUUID(),
          confirmation: "DELETE",
        }),
      ).rejects.toMatchObject({ code: "room_not_home", statusCode: 409 });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it.each(["frozen", "regenerate"] as const)(
      "rejects a %s property room because it is not merge-managed",
      async (overlayPolicy) => {
        const { staff } = await createPlayers(`plot-authoring-${overlayPolicy}`);
        const roomPath = await insertRoom(overlayPolicy);
        const fetchImpl = vi.fn<typeof fetch>();
        const service = createPlotAuthoringService(db, config, occupancy([roomPath], []), {
          fetchImpl,
        });

        await expect(
          service.deletePlot({
            actorPlayerId: staff.id,
            roomPath,
            areaId: crypto.randomUUID(),
            confirmation: "DELETE",
          }),
        ).rejects.toMatchObject({ code: "overlay_policy_not_merge", statusCode: 409 });
        expect(fetchImpl).not.toHaveBeenCalled();
      },
    );

    it("blocks non-merge overlay policy for property rooms while permitting unclassified rooms", async () => {
      const { staff } = await createPlayers("plot-authoring-overlay-transition");
      const homeRoomPath = await insertRoom("merge");
      const nonHomeRoomPath = await insertRoom("merge");
      const fetchImpl = vi.fn<typeof fetch>();
      const service = createPlotAuthoringService(db, config, occupancy([homeRoomPath], []), {
        fetchImpl,
      });

      for (const nextOverlayPolicy of ["frozen", "regenerate"] as const) {
        await expect(
          service.assertOverlayPolicyChangeAllowed({
            actorPlayerId: staff.id,
            roomPath: homeRoomPath,
            nextOverlayPolicy,
          }),
        ).rejects.toMatchObject({ code: "overlay_policy_not_merge", statusCode: 409 });
        await expect(
          service.assertOverlayPolicyChangeAllowed({
            actorPlayerId: staff.id,
            roomPath: nonHomeRoomPath,
            nextOverlayPolicy,
          }),
        ).resolves.toBeUndefined();
      }
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("rejects a live UUIDv4 create that copies a non-null owner", async () => {
      const { staff, tenant } = await createPlayers("plot-authoring-copied-owner");
      const roomPath = await insertRoom("merge");
      const occupiedArea = testArea(crypto.randomUUID(), tenant.gameUserUuid);
      const copiedArea = {
        ...testArea(crypto.randomUUID(), null, {
          x: 300,
          y: 300,
          width: 100,
          height: 100,
        }),
        properties: structuredClone(occupiedArea.properties),
      };
      const maps = mapStorageHarness(roomPath, testWam([occupiedArea]));
      const service = createPlotAuthoringService(db, config, occupancy([roomPath], []), {
        fetchImpl: maps.fetchImpl,
      });

      expect(personalOwner(copiedArea)).toBe(tenant.gameUserUuid);
      await expect(
        service.authorizeEditorMutation({
          actorOwnerId: staff.gameUserUuid,
          roomPath,
          mutation: {
            kind: "create",
            areaId: copiedArea.id,
            area: copiedArea,
          },
        }),
      ).rejects.toMatchObject({ code: "invalid_plot_mutation", statusCode: 409 });

      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.actorPlayerId, staff.id),
          eq(schema.playerAdminAudit.action, "plot.create.staff"),
        ),
      });
      expect(audits).toEqual([]);
      expect(maps.methods).toEqual(["GET"]);
    });

    it("completes an authorized editor mutation after demotion exactly once under concurrency", async () => {
      const { staff } = await createPlayers("plot-authoring-concurrent-completion");
      const roomPath = await insertRoom("merge");
      const area = testArea(crypto.randomUUID(), null);
      const maps = mapStorageHarness(roomPath, testWam([]));
      const service = createPlotAuthoringService(db, config, occupancy([roomPath], []), {
        fetchImpl: maps.fetchImpl,
      });

      const permit = await service.authorizeEditorMutation({
        actorOwnerId: staff.gameUserUuid,
        roomPath,
        mutation: { kind: "create", areaId: area.id, area },
      });
      await db
        .update(schema.players)
        .set({ isStaff: false, isGm: false })
        .where(eq(schema.players.id, staff.id));
      maps.setAreas([area]);

      const completion = {
        ...permit,
        actorOwnerId: staff.gameUserUuid,
      };
      await Promise.all([
        service.completeEditorMutation(completion),
        service.completeEditorMutation(completion),
      ]);

      const audits = await db.query.playerAdminAudit.findMany({
        where: eq(schema.playerAdminAudit.correlationId, permit.correlationId),
        orderBy: asc(schema.playerAdminAudit.id),
      });
      expect(audits.map((audit) => audit.outcome)).toEqual(["requested", "succeeded"]);
      expect(audits.filter((audit) => audit.outcome === "succeeded")).toHaveLength(1);
      expect(audits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actorPlayerId: staff.id,
            targetPlayerId: staff.id,
            action: "plot.create.staff",
          }),
        ]),
      );
      const demoted = await db.query.players.findFirst({
        where: eq(schema.players.id, staff.id),
      });
      expect(demoted).toMatchObject({ isStaff: false, isGm: false });
      expect(maps.methods).toEqual(["GET", "GET"]);
    });
  });
}
