import { describe, expect, it, vi } from "vitest";
import { and, asc, eq, isNull, schema, sql, type Db } from "@manytowns/db";
import {
  createDatabasePlotClaimStore,
  reconcilePlotClaims,
} from "@manytowns/wa-maps/tools/reconcile-plot-claims.ts";
import type { PlotTypeV1 } from "@manytowns/wa-maps/src/plot-classification-contract.ts";
import { createPlayerBan } from "../../src/player-management/moderation.ts";
import { createPlotClaimLifecycleService } from "../../src/plot-claim-lifecycle.ts";
import { databasePlotClaimDecision } from "../../src/routes/plot-claim-reconciliation.ts";
import { config, db } from "../support/api-harness.ts";

interface TestArea {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  properties: Array<Record<string, unknown>>;
}

interface TestWam {
  version: string;
  mapUrl: string;
  entities: Record<string, unknown>;
  areas: TestArea[];
  entityCollections: unknown[];
  vendor: { manytowns: { plotType: PlotTypeV1 } };
}

function testArea(areaId: string, ownerId: string | null): TestArea {
  return {
    id: areaId,
    name: "unit-1",
    x: 32,
    y: 64,
    width: 224,
    height: 160,
    properties: [
      {
        type: "personalAreaPropertyData",
        accessClaimMode: "dynamic",
        allowedTags: [],
        ownerId,
      },
    ],
  };
}

function testWam(areaId: string, ownerId: string | null, plotType: PlotTypeV1 = "home"): TestWam {
  return {
    version: "1.0.0",
    mapUrl: "./unit.tmj",
    entities: {
      "kept-chair": { id: "kept-chair", x: 96, y: 96, prefabRef: "furniture/chair" },
    },
    areas: [testArea(areaId, ownerId)],
    entityCollections: [],
    vendor: { manytowns: { plotType } },
  };
}

function ownerId(wam: TestWam): unknown {
  return wam.areas[0]?.properties[0]?.ownerId;
}

function mapStorageHarness(roomPath: string, initialWam: TestWam) {
  let wam = structuredClone(initialWam);
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input : input.url,
    );
    const headers = new Headers(init?.headers);
    if (headers.get("authorization") !== `Bearer ${config.mapStorageAuthenticationToken}`) {
      return new Response("forbidden", { status: 403 });
    }
    if (url.pathname === "/internal/plot-claims/settlement-fence") {
      return (init?.method ?? "GET") === "POST"
        ? new Response(null, { status: 204 })
        : new Response("method", { status: 405 });
    }
    if (url.pathname.slice(1) !== roomPath) return new Response("not found", { status: 404 });
    if ((init?.method ?? "GET") === "GET") {
      return Response.json(wam);
    }
    if (init?.method !== "PATCH") return new Response("method", { status: 405 });
    const operations = JSON.parse(String(init.body)) as Array<{
      op: string;
      path: string;
      value: unknown;
    }>;
    if (
      operations.length !== 3 ||
      operations[0]?.op !== "test" ||
      operations[0].path !== "/vendor/manytowns/plotType" ||
      operations[0].value !== wam.vendor.manytowns.plotType ||
      operations[1]?.op !== "test" ||
      operations[1].path !== "/areas" ||
      JSON.stringify(operations[1].value) !== JSON.stringify(wam.areas) ||
      operations[2]?.op !== "replace" ||
      operations[2].path !== "/areas" ||
      !Array.isArray(operations[2].value)
    ) {
      return new Response("stale patch", { status: 400 });
    }
    wam = { ...wam, areas: structuredClone(operations[2].value) as TestArea[] };
    return new Response(null, { status: 204 });
  });
  return {
    fetchImpl,
    get wam() {
      return structuredClone(wam);
    },
    setOwner(nextOwnerId: string | null) {
      wam.areas[0]!.properties[0] = {
        ...wam.areas[0]!.properties[0],
        ownerId: nextOwnerId,
      };
    },
  };
}

async function createPlayers(label: string) {
  const nonce = crypto.randomUUID();
  const [staff, owner, other] = await db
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
        authentikSub: `${label}-owner-${nonce}`,
        gameUserUuid: `${label}-owner-wa-${nonce}`,
        email: `${label}-owner-${nonce}@example.test`,
        displayName: `${label} Owner`,
      },
      {
        authentikSub: `${label}-other-${nonce}`,
        gameUserUuid: `${label}-other-wa-${nonce}`,
        email: `${label}-other-${nonce}@example.test`,
        displayName: `${label} Other`,
      },
    ])
    .returning();
  return { staff: staff!, owner: owner!, other: other! };
}

async function insertClaim(input: {
  roomPath: string;
  areaId: string;
  playerId: string;
  areaName?: string;
  plotType?: PlotTypeV1;
}) {
  const [claim] = await db
    .insert(schema.plotClaims)
    .values({
      roomPath: input.roomPath,
      areaId: input.areaId,
      areaName: input.areaName ?? "unit-1",
      playerId: input.playerId,
      plotType: input.plotType ?? "home",
    })
    .returning();
  return claim!;
}

async function completeArchiveSnapshot(roomPath: string, wam: TestWam) {
  const activeClaims = await db
    .select({
      roomPath: schema.plotClaims.roomPath,
      areaId: schema.plotClaims.areaId,
      areaName: schema.plotClaims.areaName,
      ownerId: schema.players.gameUserUuid,
    })
    .from(schema.plotClaims)
    .innerJoin(schema.players, eq(schema.players.id, schema.plotClaims.playerId))
    .where(isNull(schema.plotClaims.releasedAt));
  const completeWams = new Map<string, TestWam>([[roomPath, structuredClone(wam)]]);
  for (const active of activeClaims) {
    const existing = completeWams.get(active.roomPath);
    if (existing?.areas.some((area) => area.id === active.areaId)) continue;
    const area = testArea(active.areaId, active.ownerId);
    area.name = active.areaName;
    if (existing) {
      existing.areas.push(area);
    } else {
      completeWams.set(active.roomPath, {
        ...testWam(active.areaId, active.ownerId),
        areas: [area],
      });
    }
  }
  const inventoryPaths = [...completeWams.keys()].sort();
  return {
    inventoryPaths,
    snapshotBytes: new Map(
      inventoryPaths.map((path) => [path, Buffer.from(JSON.stringify(completeWams.get(path)!))]),
    ),
  };
}

export function registerPlotClaimLifecycleCases(): void {
  describe("plot claim lifecycle", () => {
    it("reconciles a live editor plot without a rebuild and preserves its claim through resize", async () => {
      const { owner } = await createPlayers("claim-live-stable-resize");
      const areaId = crypto.randomUUID();
      const roomPath = `maps/interiors/claim-live-${crypto.randomUUID()}.wam`;
      const liveWam = testWam(areaId, owner.gameUserUuid);
      const store = createDatabasePlotClaimStore(db);

      const first = await reconcilePlotClaims({
        archiveSnapshot: await completeArchiveSnapshot(roomPath, liveWam),
        store,
      });
      expect(first).toMatchObject({ inserted: 1, released: 0 });

      const initialClaim = await db.query.plotClaims.findFirst({
        where: and(
          eq(schema.plotClaims.roomPath, roomPath),
          eq(schema.plotClaims.areaId, areaId),
          isNull(schema.plotClaims.releasedAt),
        ),
      });
      expect(initialClaim).toMatchObject({
        roomPath,
        areaId,
        playerId: owner.id,
        releasedAt: null,
      });
      expect(initialClaim?.claimedAt).toBeInstanceOf(Date);

      const resizedWam = structuredClone(liveWam);
      Object.assign(resizedWam.areas[0]!, {
        x: 96,
        y: 128,
        width: 320,
        height: 224,
      });
      const second = await reconcilePlotClaims({
        archiveSnapshot: await completeArchiveSnapshot(roomPath, resizedWam),
        store,
      });
      expect(second).toMatchObject({ inserted: 0, released: 0 });

      const retainedClaim = await db.query.plotClaims.findFirst({
        where: and(
          eq(schema.plotClaims.roomPath, roomPath),
          eq(schema.plotClaims.areaId, areaId),
          isNull(schema.plotClaims.releasedAt),
        ),
      });
      expect(retainedClaim).toMatchObject({
        id: initialClaim!.id,
        roomPath,
        areaId,
        playerId: owner.id,
        releasedAt: null,
      });
      expect(retainedClaim?.claimedAt).toEqual(initialClaim?.claimedAt);
    });

    it.each(["home", "shop", "market"] as const)(
      "lets only the owner release a %s claim and preserves every furnished entity",
      async (plotType) => {
        const { owner, other } = await createPlayers(`claim-self-release-${plotType}`);
        const areaId = crypto.randomUUID();
        const roomPath = `maps/interiors/claim-self-${crypto.randomUUID()}.wam`;
        const claim = await insertClaim({ roomPath, areaId, playerId: owner.id, plotType });
        const maps = mapStorageHarness(roomPath, testWam(areaId, owner.gameUserUuid, plotType));
        const releaseBoundary: string[] = [];
        const orderedFetch = vi.fn<typeof fetch>(async (input, init) => {
          if (init?.method === "PATCH") {
            const requested = await db.query.playerAdminAudit.findMany({
              where: and(
                eq(schema.playerAdminAudit.targetPlayerId, owner.id),
                eq(schema.playerAdminAudit.action, "plot.release.self"),
                eq(schema.playerAdminAudit.outcome, "requested"),
              ),
            });
            expect(requested).toHaveLength(1);
            expect(requested[0]?.before).toMatchObject({ claimId: claim.id, plotType });
            const beforeDatabaseClose = await db.query.plotClaims.findFirst({
              where: eq(schema.plotClaims.id, claim.id),
            });
            expect(beforeDatabaseClose?.releasedAt).toBeNull();
            releaseBoundary.push("requested:map:active");
          }
          return maps.fetchImpl(input, init);
        });
        const lifecycle = createPlotClaimLifecycleService(db, config, {
          fetchImpl: orderedFetch,
        });

        await expect(
          lifecycle.releaseOwnClaim({ playerId: other.id, claimId: claim.id }),
        ).rejects.toMatchObject({ code: "plot_claim_not_found", statusCode: 404 });
        expect(maps.fetchImpl).not.toHaveBeenCalled();

        const furnitureBefore = maps.wam.entities;
        await expect(
          lifecycle.releaseOwnClaim({ playerId: owner.id, claimId: claim.id }),
        ).resolves.toMatchObject({
          released: [{ id: claim.id, playerId: owner.id, plotType }],
          furniturePolicy: "preserve",
        });
        expect(ownerId(maps.wam)).toBeNull();
        expect(maps.wam.entities).toEqual(furnitureBefore);
        expect(releaseBoundary).toEqual(["requested:map:active"]);

        // A retained POST retry settles against the released history without
        // risking a second PATCH or clearing a later claimant.
        await expect(
          lifecycle.releaseOwnClaim({ playerId: owner.id, claimId: claim.id }),
        ).resolves.toMatchObject({
          released: [{ id: claim.id, playerId: owner.id, plotType }],
          furniturePolicy: "preserve",
        });
        expect(maps.fetchImpl.mock.calls.map((call) => call[1]?.method ?? "GET")).toEqual([
          "GET",
          "PATCH",
          "GET",
        ]);

        const retained = await db.query.plotClaims.findFirst({
          where: eq(schema.plotClaims.id, claim.id),
        });
        expect(retained?.releasedAt).toBeInstanceOf(Date);
        const audit = await db.query.playerAdminAudit.findMany({
          where: and(
            eq(schema.playerAdminAudit.targetPlayerId, owner.id),
            eq(schema.playerAdminAudit.action, "plot.release.self"),
          ),
          orderBy: asc(schema.playerAdminAudit.id),
        });
        expect(audit.map((row) => row.outcome)).toEqual([
          "requested",
          "succeeded",
          "requested",
          "succeeded",
        ]);
        expect(audit[0]?.before).toMatchObject({ plotType });
        expect(audit[1]?.after).toMatchObject({ furniturePolicy: "preserve" });
        expect(audit[3]?.after).toMatchObject({ alreadyReleased: true });
        expect(new Set(audit.map((row) => row.correlationId)).size).toBe(2);
        await expect(
          databasePlotClaimDecision(db, {
            roomPath,
            areaId,
            ownerId: owner.gameUserUuid,
          }),
        ).resolves.toBe(true);
        await db
          .update(schema.players)
          .set({ identityActive: false })
          .where(eq(schema.players.id, owner.id));
        await expect(
          databasePlotClaimDecision(db, {
            roomPath,
            areaId,
            ownerId: owner.gameUserUuid,
          }),
        ).resolves.toBe(false);
      },
    );

    it("keeps a stalled release fenced after the old claim closes until its exact terminal", async () => {
      const { owner, other } = await createPlayers("claim-release-durable-fence");
      const areaId = crypto.randomUUID();
      const roomPath = `maps/interiors/claim-fence-${crypto.randomUUID()}.wam`;
      const claim = await insertClaim({ roomPath, areaId, playerId: owner.id });
      const maps = mapStorageHarness(roomPath, testWam(areaId, owner.gameUserUuid));

      let announceObserved!: () => void;
      const observed = new Promise<void>((resolve) => {
        announceObserved = resolve;
      });
      let resumeRelease!: () => void;
      const resumed = new Promise<void>((resolve) => {
        resumeRelease = resolve;
      });
      let pauseFirstRead = true;
      const stalledFetch = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input : input.url,
        );
        if (
          pauseFirstRead &&
          url.pathname.slice(1) === roomPath &&
          (init?.method ?? "GET") === "GET"
        ) {
          pauseFirstRead = false;
          announceObserved();
          await resumed;
        }
        return maps.fetchImpl(input, init);
      });
      const stalledLifecycle = createPlotClaimLifecycleService(db, config, {
        fetchImpl: stalledFetch,
      });
      const completingLifecycle = createPlotClaimLifecycleService(db, config, {
        fetchImpl: maps.fetchImpl,
      });

      // A has observed active C1 and durably recorded its request, but pauses
      // before reading or mutating the WAM.
      const releaseA = stalledLifecycle.releaseOwnClaim({ playerId: owner.id, claimId: claim.id });
      await observed;
      const requestedRows = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, owner.id),
          eq(schema.playerAdminAudit.action, "plot.release.self"),
          eq(schema.playerAdminAudit.outcome, "requested"),
        ),
      });
      const requested = requestedRows.find(
        (row) =>
          row.before !== null &&
          typeof row.before === "object" &&
          !Array.isArray(row.before) &&
          (row.before as Record<string, unknown>).claimId === claim.id,
      );
      expect(requested).toBeDefined();
      const exactBefore = requested!.before as Record<string, unknown>;

      // A correlation id is not schema-unique. No terminal that differs on any
      // identity field may close A's admission fence.
      await db.insert(schema.playerAdminAudit).values([
        {
          correlationId: requested!.correlationId,
          actorPlayerId: other.id,
          targetPlayerId: owner.id,
          targetAuthentikSub: owner.authentikSub,
          action: requested!.action,
          outcome: "succeeded",
          before: exactBefore,
          reason: "actor mismatch terminal fixture",
        },
        {
          correlationId: requested!.correlationId,
          actorPlayerId: owner.id,
          targetPlayerId: other.id,
          targetAuthentikSub: other.authentikSub,
          action: requested!.action,
          outcome: "succeeded",
          before: exactBefore,
          reason: "target mismatch terminal fixture",
        },
        {
          correlationId: requested!.correlationId,
          actorPlayerId: owner.id,
          targetPlayerId: owner.id,
          targetAuthentikSub: owner.authentikSub,
          action: "plot.release.staff",
          outcome: "succeeded",
          before: exactBefore,
          reason: "action mismatch terminal fixture",
        },
        ...(["claimId", "roomPath", "areaId", "ownerId"] as const).map((field) => ({
          correlationId: requested!.correlationId,
          actorPlayerId: owner.id,
          targetPlayerId: owner.id,
          targetAuthentikSub: owner.authentikSub,
          action: requested!.action,
          outcome: "succeeded",
          before: { ...exactBefore, [field]: `mismatched-${field}` },
          reason: `${field} mismatch terminal fixture`,
        })),
      ]);

      // B releases C1 completely. A's request must continue fencing the same
      // tuple and stable owner even though C1 is no longer the active row.
      await completingLifecycle.releaseOwnClaim({ playerId: owner.id, claimId: claim.id });
      expect(ownerId(maps.wam)).toBeNull();
      await expect(
        databasePlotClaimDecision(db, {
          roomPath,
          areaId,
          ownerId: owner.gameUserUuid,
        }),
      ).resolves.toBe(false);
      const replacement = await db.query.plotClaims.findFirst({
        where: and(
          eq(schema.plotClaims.roomPath, roomPath),
          eq(schema.plotClaims.areaId, areaId),
          isNull(schema.plotClaims.releasedAt),
        ),
      });
      expect(replacement).toBeUndefined();

      const patchCount = maps.fetchImpl.mock.calls.filter(
        (call) => call[1]?.method === "PATCH",
      ).length;
      resumeRelease();
      await expect(releaseA).resolves.toMatchObject({ released: [{ id: claim.id }] });
      expect(maps.fetchImpl.mock.calls.filter((call) => call[1]?.method === "PATCH").length).toBe(
        patchCount,
      );
      expect(ownerId(maps.wam)).toBeNull();
      await expect(
        databasePlotClaimDecision(db, {
          roomPath,
          areaId,
          ownerId: owner.gameUserUuid,
        }),
      ).resolves.toBe(true);
    });

    it("records release intent before a served-owner conflict can fail the operation", async () => {
      const { owner, other } = await createPlayers("claim-release-intent");
      const areaId = crypto.randomUUID();
      const roomPath = `maps/interiors/claim-intent-${crypto.randomUUID()}.wam`;
      const claim = await insertClaim({ roomPath, areaId, playerId: owner.id });
      const maps = mapStorageHarness(roomPath, testWam(areaId, other.gameUserUuid));
      const lifecycle = createPlotClaimLifecycleService(db, config, {
        fetchImpl: maps.fetchImpl,
      });

      await expect(
        lifecycle.releaseOwnClaim({ playerId: owner.id, claimId: claim.id }),
      ).rejects.toMatchObject({ code: "claim_owner_changed", statusCode: 409 });
      expect(ownerId(maps.wam)).toBe(other.gameUserUuid);

      const audit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, owner.id),
          eq(schema.playerAdminAudit.action, "plot.release.self"),
          eq(schema.playerAdminAudit.reason, "Player released their property plot."),
        ),
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]?.outcome).toBe("requested");
      await expect(
        databasePlotClaimDecision(db, {
          roomPath,
          areaId,
          ownerId: owner.gameUserUuid,
        }),
      ).resolves.toBe(false);
    });

    it("keeps a staff revoke released through reconciliation and permits a new claimant", async () => {
      const { staff, owner, other } = await createPlayers("claim-revoke-reclaim");
      const areaId = crypto.randomUUID();
      const roomPath = `maps/interiors/claim-revoke-${crypto.randomUUID()}.wam`;
      const oldClaim = await insertClaim({ roomPath, areaId, playerId: owner.id });
      const maps = mapStorageHarness(roomPath, testWam(areaId, owner.gameUserUuid));
      const lifecycle = createPlotClaimLifecycleService(db, config, {
        fetchImpl: maps.fetchImpl,
      });

      await lifecycle.revokeClaim({
        actorPlayerId: staff.id,
        targetPlayerId: owner.id,
        claimId: oldClaim.id,
        reason: "Return an abandoned unit to circulation",
      });
      expect(ownerId(maps.wam)).toBeNull();

      const store = createDatabasePlotClaimStore(db);
      const afterRelease = await reconcilePlotClaims({
        archiveSnapshot: await completeArchiveSnapshot(roomPath, maps.wam),
        store,
      });
      expect(afterRelease).toMatchObject({ inserted: 0, released: 0 });
      expect(afterRelease.active.some((claim) => claim.id === oldClaim.id)).toBe(false);

      maps.setOwner(other.gameUserUuid);
      const afterReclaim = await reconcilePlotClaims({
        archiveSnapshot: await completeArchiveSnapshot(roomPath, maps.wam),
        store,
      });
      expect(afterReclaim).toMatchObject({ inserted: 1, released: 0 });
      expect(afterReclaim.active).toContainEqual(
        expect.objectContaining({
          roomPath,
          areaId,
          playerId: other.id,
        }),
      );
      const history = await db.query.plotClaims.findMany({
        where: and(eq(schema.plotClaims.roomPath, roomPath), eq(schema.plotClaims.areaId, areaId)),
      });
      expect(history).toHaveLength(2);
      expect(history.find((row) => row.id === oldClaim.id)?.releasedAt).toBeInstanceOf(Date);
    });

    it("drains a pre-intent native claim before a world ban enumerates housing", async () => {
      const { staff, owner } = await createPlayers("claim-world-ban-fence");
      const areaId = crypto.randomUUID();
      const roomPath = `maps/interiors/claim-ban-fence-${crypto.randomUUID()}.wam`;
      const maps = mapStorageHarness(roomPath, testWam(areaId, owner.gameUserUuid));
      let projectedClaimId: string | null = null;
      const settlementOrder: string[] = [];
      const orderedDb = new Proxy(db, {
        get(target, property) {
          if (property !== "transaction") return Reflect.get(target, property, target);
          return async (
            callback: Parameters<Db["transaction"]>[0],
            transactionConfig?: Parameters<Db["transaction"]>[1],
          ) => {
            settlementOrder.push("transaction");
            return target.transaction(callback, transactionConfig);
          };
        },
      });
      const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input : input.url,
        );
        if (
          url.pathname === "/internal/plot-claims/settlement-fence" &&
          projectedClaimId === null
        ) {
          settlementOrder.push("fence");
          // This models a native claim authorized just before the world-ban
          // intent: it finishes reconciliation while the settlement fence is
          // queued behind its retained map-storage permit.
          await expect(
            databasePlotClaimDecision(db, {
              roomPath,
              areaId,
              ownerId: owner.gameUserUuid,
            }),
          ).resolves.toBe(false);
          projectedClaimId = (await insertClaim({ roomPath, areaId, playerId: owner.id })).id;
        }
        return maps.fetchImpl(input, init);
      });
      const lifecycle = createPlotClaimLifecycleService(orderedDb, config, { fetchImpl });

      await createPlayerBan(
        orderedDb,
        {
          playerId: owner.id,
          actorPlayerId: staff.id,
          scope: "world",
          reason: "Drain an already-authorized native claim before banning",
        },
        lifecycle.prepareWorldBanRelease,
      );

      expect(settlementOrder).toEqual(["fence", "transaction"]);
      expect(projectedClaimId).not.toBeNull();
      expect(ownerId(maps.wam)).toBeNull();
      const projected = await db.query.plotClaims.findFirst({
        where: eq(schema.plotClaims.id, projectedClaimId!),
      });
      expect(projected?.releasedAt).toBeInstanceOf(Date);
      await expect(
        databasePlotClaimDecision(db, {
          roomPath,
          areaId,
          ownerId: owner.gameUserUuid,
        }),
      ).resolves.toBe(false);
    });

    it("revalidates a world-ban expiry after preparation before the transaction can commit", async () => {
      const { staff, owner } = await createPlayers("claim-world-ban-expiry");
      const requestNow = new Date("2000-01-01T00:00:00.000Z");
      const expiresAt = new Date("2000-01-01T00:01:00.000Z");
      const finalize = vi.fn(async () => ({
        released: [],
        releasedAt: requestNow,
        furniturePolicy: "preserve" as const,
      }));
      const prepare = vi.fn(async () => finalize);

      await expect(
        createPlayerBan(
          db,
          {
            playerId: owner.id,
            actorPlayerId: staff.id,
            scope: "world",
            reason: "Do not commit a ban that expired while housing settled",
            expiresAt,
            now: requestNow,
          },
          prepare,
        ),
      ).rejects.toThrow("invalid_ban_expiry");

      expect(prepare).toHaveBeenCalledOnce();
      expect(finalize).toHaveBeenCalledOnce();
      await expect(
        db.query.playerBans.findFirst({ where: eq(schema.playerBans.playerId, owner.id) }),
      ).resolves.toBeUndefined();
      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, owner.id),
          eq(
            schema.playerAdminAudit.reason,
            "Do not commit a ban that expired while housing settled",
          ),
        ),
        orderBy: asc(schema.playerAdminAudit.id),
      });
      expect(audits.map((row) => `${row.action}:${row.outcome}`)).toEqual([
        "player.ban:requested",
        "player.ban:failed",
      ]);
    });

    it("rechecks expiry inside the final ban insert after waiting on its table lock", async () => {
      const { staff, owner } = await createPlayers("claim-world-ban-insert-expiry");
      const areaId = crypto.randomUUID();
      const roomPath = `maps/interiors/claim-ban-insert-expiry-${crypto.randomUUID()}.wam`;
      const claim = await insertClaim({ roomPath, areaId, playerId: owner.id });
      const maps = mapStorageHarness(roomPath, testWam(areaId, owner.gameUserUuid));
      const lifecycle = createPlotClaimLifecycleService(db, config, { fetchImpl: maps.fetchImpl });
      let reportTableLockAcquired!: () => void;
      let releaseTableLock!: () => void;
      const tableLockAcquired = new Promise<void>((resolve) => {
        reportTableLockAcquired = resolve;
      });
      const tableLockRelease = new Promise<void>((resolve) => {
        releaseTableLock = resolve;
      });
      const tableLock = db.transaction(async (tx) => {
        await tx.execute(sql`LOCK TABLE player_bans IN ACCESS EXCLUSIVE MODE`);
        reportTableLockAcquired();
        await tableLockRelease;
      });
      await tableLockAcquired;

      const expiresAt = new Date(Date.now() + 2_000);
      const outcome = createPlayerBan(
        db,
        {
          playerId: owner.id,
          actorPlayerId: staff.id,
          scope: "world",
          reason: "Reject a ban that expires while its final insert is blocked",
          expiresAt,
          now: new Date(),
        },
        lifecycle.prepareWorldBanRelease,
      ).then(
        (ban) => ({ status: "fulfilled" as const, ban }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );

      try {
        let insertBlocked = false;
        while (Date.now() <= expiresAt.getTime()) {
          const observed = await db.execute(sql`
            SELECT EXISTS (
              SELECT 1
              FROM pg_stat_activity
              WHERE datname = current_database()
                AND pid <> pg_backend_pid()
                AND wait_event_type = 'Lock'
                AND lower(query) LIKE '%insert into player_bans%'
            ) AS blocked
          `);
          if ((observed.rows[0] as { blocked?: unknown } | undefined)?.blocked === true) {
            insertBlocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(insertBlocked).toBe(true);
        await new Promise((resolve) =>
          setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now() + 50)),
        );
      } finally {
        releaseTableLock();
        await tableLock;
      }

      const settled = await outcome;
      expect(settled.status).toBe("rejected");
      if (settled.status === "rejected") {
        expect(settled.error).toEqual(expect.objectContaining({ message: "invalid_ban_expiry" }));
      }
      expect(ownerId(maps.wam)).toBeNull();
      await expect(
        db.query.plotClaims.findFirst({
          where: and(eq(schema.plotClaims.id, claim.id), isNull(schema.plotClaims.releasedAt)),
        }),
      ).resolves.toMatchObject({ id: claim.id });
      await expect(
        db.query.playerBans.findFirst({ where: eq(schema.playerBans.playerId, owner.id) }),
      ).resolves.toBeUndefined();
      const audits = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, owner.id),
          eq(
            schema.playerAdminAudit.reason,
            "Reject a ban that expires while its final insert is blocked",
          ),
        ),
      });
      expect(audits.map((row) => `${row.action}:${row.outcome}`).sort()).toEqual([
        "player.ban:failed",
        "player.ban:requested",
        "plot.release.world_ban:requested",
      ]);
    });

    it("commits a world-ban release atomically and rolls the DB claim back when the ban fails", async () => {
      const { staff, owner, other } = await createPlayers("claim-world-ban");
      const firstAreaId = crypto.randomUUID();
      const firstRoomPath = `maps/interiors/claim-ban-${crypto.randomUUID()}.wam`;
      const firstClaim = await insertClaim({
        roomPath: firstRoomPath,
        areaId: firstAreaId,
        playerId: owner.id,
      });
      const firstMaps = mapStorageHarness(firstRoomPath, testWam(firstAreaId, owner.gameUserUuid));
      const firstLifecycle = createPlotClaimLifecycleService(db, config, {
        fetchImpl: firstMaps.fetchImpl,
      });

      const ban = await createPlayerBan(
        db,
        {
          playerId: owner.id,
          actorPlayerId: staff.id,
          scope: "world",
          reason: "World removal must return scarce housing",
        },
        firstLifecycle.prepareWorldBanRelease,
      );
      expect(ban.scope).toBe("world");
      expect(ownerId(firstMaps.wam)).toBeNull();
      await expect(
        db.query.plotClaims.findFirst({
          where: and(eq(schema.plotClaims.id, firstClaim.id), isNull(schema.plotClaims.releasedAt)),
        }),
      ).resolves.toBeUndefined();
      const committedAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, owner.id),
          eq(schema.playerAdminAudit.reason, "World removal must return scarce housing"),
        ),
      });
      expect(committedAudit.map((row) => `${row.action}:${row.outcome}`).sort()).toEqual([
        "player.ban:requested",
        "player.ban:succeeded",
        "plot.release.world_ban:requested",
        "plot.release.world_ban:succeeded",
      ]);
      expect(new Set(committedAudit.map((row) => row.correlationId)).size).toBe(1);
      await expect(
        databasePlotClaimDecision(db, {
          roomPath: firstRoomPath,
          areaId: firstAreaId,
          ownerId: owner.gameUserUuid,
        }),
      ).resolves.toBe(false);

      const successfulReleaseAudits = committedAudit.filter(
        (row) => row.action === "plot.release.world_ban",
      );
      expect(successfulReleaseAudits.map((row) => row.outcome).sort()).toEqual([
        "requested",
        "succeeded",
      ]);
      expect(successfulReleaseAudits.map((row) => row.before)).toEqual([
        expect.objectContaining({ claimId: firstClaim.id }),
        expect.objectContaining({ claimId: firstClaim.id }),
      ]);

      const failedAreaId = crypto.randomUUID();
      const failedRoomPath = `maps/interiors/claim-ban-fail-${crypto.randomUUID()}.wam`;
      const failedClaim = await insertClaim({
        roomPath: failedRoomPath,
        areaId: failedAreaId,
        playerId: other.id,
      });
      const failedMaps = mapStorageHarness(
        failedRoomPath,
        testWam(failedAreaId, other.gameUserUuid),
      );
      const failedLifecycle = createPlotClaimLifecycleService(db, config, {
        fetchImpl: failedMaps.fetchImpl,
      });

      await expect(
        createPlayerBan(
          db,
          {
            playerId: other.id,
            actorPlayerId: staff.id,
            scope: "world",
            reason: "Injected failed ban must roll back the claim mirror",
          },
          async (input) => {
            const finalize = await failedLifecycle.prepareWorldBanRelease(input);
            return async (tx, transactionInput) => {
              await finalize(tx, transactionInput);
              throw new Error("injected_ban_failure");
            };
          },
        ),
      ).rejects.toThrow("injected_ban_failure");
      expect(ownerId(failedMaps.wam)).toBeNull();
      const stillActive = await db.query.plotClaims.findFirst({
        where: and(eq(schema.plotClaims.id, failedClaim.id), isNull(schema.plotClaims.releasedAt)),
      });
      expect(stillActive?.id).toBe(failedClaim.id);
      const failedBan = await db.query.playerBans.findFirst({
        where: and(
          eq(schema.playerBans.playerId, other.id),
          eq(schema.playerBans.reason, "Injected failed ban must roll back the claim mirror"),
        ),
      });
      expect(failedBan).toBeUndefined();
      const rolledBackReleaseAudit = await db.query.playerAdminAudit.findMany({
        where: and(
          eq(schema.playerAdminAudit.targetPlayerId, other.id),
          eq(schema.playerAdminAudit.reason, "Injected failed ban must roll back the claim mirror"),
        ),
      });
      expect(rolledBackReleaseAudit.map((row) => `${row.action}:${row.outcome}`).sort()).toEqual([
        "player.ban:failed",
        "player.ban:requested",
        "plot.release.world_ban:requested",
      ]);
      await expect(
        databasePlotClaimDecision(db, {
          roomPath: `maps/interiors/post-failed-ban-${crypto.randomUUID()}.wam`,
          areaId: crypto.randomUUID(),
          ownerId: other.gameUserUuid,
        }),
      ).resolves.toBe(true);
    });
  });
}
