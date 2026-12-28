import { describe, expect, it, vi } from "vitest";
import {
  observedPlotClaimSnapshot,
  observedPlotClaims,
  plotClaimQuotaViolations,
  preparePlotClaimReconciliation,
  reconcilePlotClaims,
  type ActivePlotClaim,
  type PlotClaimStore,
  type ResolvedPlotClaim,
} from "../tools/reconcile-plot-claims.ts";

const AREA_1 = "0a1c5903-f904-559f-8a75-c72eeca140b6";
const AREA_2 = "89b8e887-280a-572b-ac7a-a3d821181a1a";
const EDITOR_AREA = "67b3e9c6-4f18-4b9d-a742-8f3a2d6e1c05";
const ROOM = "maps/interiors/millbrook/tenement-48.wam";
const SHOP_ROOM = "maps/interiors/millbrook/shop-12.wam";
const MARKET_ROOM = "maps/markets/millbrook-square.wam";
const SANDBOX = "maps/sandbox/personal-area.wam";

function wam(areas: object[], plotType?: unknown): Buffer {
  return Buffer.from(
    JSON.stringify({
      version: "1.0.0",
      mapUrl: "./room.tmj",
      entities: {},
      areas,
      entityCollections: [],
      ...(plotType === undefined ? {} : { vendor: { manytowns: { plotType } } }),
    }),
  );
}

function area(id: string, name: string, ownerId: string | null): object {
  return {
    id,
    name,
    x: 32,
    y: 64,
    width: 96,
    height: 128,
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

function snapshot(entries: Readonly<Record<string, Buffer>>) {
  return {
    inventoryPaths: Object.keys(entries),
    snapshotBytes: new Map(Object.entries(entries)),
  };
}

function simpleStore(options: {
  players: Record<string, string>;
  active?: ActivePlotClaim[];
}): PlotClaimStore & { applied: ReturnType<typeof vi.fn> } {
  const applied = vi.fn(async (claims: readonly ResolvedPlotClaim[]) => ({
    inserted: claims.length,
    released: 0,
    active:
      options.active ??
      claims.map((claim, index) => ({
        id: `claim-${index + 1}`,
        roomPath: claim.roomPath,
        areaId: claim.areaId,
        areaName: claim.areaName,
        playerId: claim.playerId,
        plotType: claim.plotType,
      })),
  }));
  return {
    applied,
    async resolvePlayers(ownerIds) {
      return new Map(
        ownerIds
          .filter((ownerId) => options.players[ownerId] !== undefined)
          .map((ownerId) => [ownerId, options.players[ownerId]!]),
      );
    },
    applySnapshot: applied,
  };
}

interface HistoryRow extends ActivePlotClaim {
  claimedAt: Date;
  releasedAt: Date | null;
}

function historyStore(players: Record<string, string>): PlotClaimStore & { history: HistoryRow[] } {
  const history: HistoryRow[] = [];
  return {
    history,
    async resolvePlayers(ownerIds) {
      return new Map(
        ownerIds
          .filter((ownerId) => players[ownerId] !== undefined)
          .map((ownerId) => [ownerId, players[ownerId]!]),
      );
    },
    async applySnapshot(claims, authoritativeRooms, applyOptions = {}) {
      expect(
        claims.every((claim) => authoritativeRooms.get(claim.roomPath) === claim.plotType),
      ).toBe(true);
      await applyOptions.assertStillAuthoritative?.();
      const reconciledAt = applyOptions.testReconciledAt ?? new Date();
      const desired = new Map(claims.map((claim) => [`${claim.roomPath}\0${claim.areaId}`, claim]));
      let released = 0;
      for (const row of history.filter((candidate) => candidate.releasedAt === null)) {
        const claim = desired.get(`${row.roomPath}\0${row.areaId}`);
        if (!claim || claim.playerId !== row.playerId || claim.plotType !== row.plotType) {
          row.releasedAt = reconciledAt;
          released++;
        } else {
          row.areaName = claim.areaName;
        }
      }
      let inserted = 0;
      for (const claim of claims) {
        const active = history.find(
          (row) =>
            row.releasedAt === null &&
            row.roomPath === claim.roomPath &&
            row.areaId === claim.areaId,
        );
        if (active) continue;
        inserted++;
        history.push({
          id: `claim-${history.length + 1}`,
          roomPath: claim.roomPath,
          areaId: claim.areaId,
          areaName: claim.areaName,
          playerId: claim.playerId,
          plotType: claim.plotType,
          claimedAt: reconciledAt,
          releasedAt: null,
        });
      }
      return {
        inserted,
        released,
        active: history
          .filter((row) => row.releasedAt === null)
          .map(({ claimedAt: _claimedAt, releasedAt: _releasedAt, ...row }) => row),
      };
    },
  };
}

describe("plot-claim archive extraction", () => {
  it("uses only an exact supported marker and excludes claimed sandbox personal areas", () => {
    const result = observedPlotClaimSnapshot(
      snapshot({
        [ROOM]: wam([area(AREA_1, "unit-1", "mt:38886")], "home"),
        [SANDBOX]: wam([area(AREA_2, "sandbox-slot", "mt:38886")]),
      }),
    );
    expect(result.authoritativeRooms).toEqual([{ roomPath: ROOM, plotType: "home" }]);
    expect(result.claims).toEqual([
      {
        roomPath: ROOM,
        areaId: AREA_1,
        areaName: "unit-1",
        ownerId: "mt:38886",
        plotType: "home",
      },
    ]);
  });

  it("accepts a claimed editor UUIDv4 only when its room is marked as a plot", () => {
    const result = observedPlotClaimSnapshot(
      snapshot({
        [ROOM]: wam([area(EDITOR_AREA, "live-unit-1", "mt:38886")], "home"),
        [SANDBOX]: wam([area(EDITOR_AREA, "unavailable-live-unit", "mt:38886")]),
      }),
    );

    expect(result.authoritativeRooms).toEqual([{ roomPath: ROOM, plotType: "home" }]);
    expect(result.claims).toEqual([
      {
        roomPath: ROOM,
        areaId: EDITOR_AREA,
        areaName: "live-unit-1",
        ownerId: "mt:38886",
        plotType: "home",
      },
    ]);
  });

  it.each([
    ["shop", SHOP_ROOM],
    ["market", MARKET_ROOM],
  ] as const)("extracts a claimed %s with its exact authoritative type", (plotType, roomPath) => {
    const result = observedPlotClaimSnapshot(
      snapshot({ [roomPath]: wam([area(AREA_1, `${plotType}-1`, "mt:38886")], plotType) }),
    );

    expect(result).toEqual({
      authoritativeRooms: [{ roomPath, plotType }],
      claims: [
        {
          roomPath,
          areaId: AREA_1,
          areaName: `${plotType}-1`,
          ownerId: "mt:38886",
          plotType,
        },
      ],
    });
  });

  it("takes the stable name from the final archive and rejects unknown classifications", () => {
    expect(
      observedPlotClaims(
        snapshot({
          [ROOM]: wam([area(AREA_1, "unit-1", "mt:38886")], "home"),
        }),
      )[0]?.areaName,
    ).toBe("unit-1");
    expect(() =>
      observedPlotClaims(snapshot({ [ROOM]: wam([area(AREA_1, "unit-1", null)], "industrial") })),
    ).toThrow(/unsupported vendor\.manytowns\.plotType/);
  });

  it("rejects a claimed area that cannot be stored as a canonical drawn or compiled UUID", () => {
    expect(() =>
      observedPlotClaims(
        snapshot({
          [ROOM]: wam([area("not-a-uuid", "unit-1", "mt:38886")], "home"),
        }),
      ),
    ).toThrow(/non-canonical v4\/v5 area UUID/);
    expect(() =>
      observedPlotClaims(
        snapshot({
          [ROOM]: wam([area(AREA_1.toUpperCase(), "unit-1", "mt:38886")], "home"),
        }),
      ),
    ).toThrow(/non-canonical v4\/v5 area UUID/);
  });

  it("fails when archive enumeration and exact WAM bytes do not match", () => {
    expect(() =>
      observedPlotClaims({
        inventoryPaths: [ROOM],
        snapshotBytes: new Map([
          [ROOM, wam([], "home")],
          [SANDBOX, wam([])],
        ]),
      }),
    ).toThrow(/inventory and byte set do not match/);
  });
});

describe("plot-claim reconciliation", () => {
  it("preflights the empirical ownerId through durable game identity without mutating history", async () => {
    const persistence = simpleStore({ players: { "mt:38886": "player-42" } });
    const prepared = await preparePlotClaimReconciliation({
      archiveSnapshot: snapshot({
        [ROOM]: wam([area(AREA_1, "unit-1", "mt:38886")], "home"),
      }),
      store: persistence,
    });
    expect(prepared.claims).toEqual([
      expect.objectContaining({ ownerId: "mt:38886", playerId: "player-42" }),
    ]);
    expect(prepared.authoritativeRooms).toEqual([{ roomPath: ROOM, plotType: "home" }]);
    expect(persistence.applied).not.toHaveBeenCalled();
  });

  it("fails closed when a durable game ownerId cannot be resolved", async () => {
    const persistence = simpleStore({ players: {} });
    await expect(
      preparePlotClaimReconciliation({
        archiveSnapshot: snapshot({
          [ROOM]: wam([area(AREA_1, "unit-1", "unknown-user")], "home"),
        }),
        store: persistence,
      }),
    ).rejects.toThrow(/players\.game_user_uuid.*unknown-user/);
    expect(persistence.applied).not.toHaveBeenCalled();
  });

  it("keeps retained histories across transfer and typed-room removal, and is idempotent", async () => {
    const persistence = historyStore({ "wa-player-1": "player-1", "wa-player-2": "player-2" });
    const firstAt = new Date("2026-08-13T12:00:00.000Z");
    const secondAt = new Date("2026-08-13T13:00:00.000Z");
    const removedAt = new Date("2026-08-13T14:00:00.000Z");
    const firstSnapshot = snapshot({
      [ROOM]: wam([area(AREA_1, "unit-1", "wa-player-1")], "home"),
    });
    expect(
      await reconcilePlotClaims({
        archiveSnapshot: firstSnapshot,
        store: persistence,
        testReconciledAt: firstAt,
      }),
    ).toMatchObject({ inserted: 1, released: 0 });
    expect(
      await reconcilePlotClaims({
        archiveSnapshot: firstSnapshot,
        store: persistence,
        testReconciledAt: new Date("2026-08-13T12:30:00.000Z"),
      }),
    ).toMatchObject({ inserted: 0, released: 0 });

    expect(
      await reconcilePlotClaims({
        archiveSnapshot: snapshot({
          [ROOM]: wam([area(AREA_1, "unit-1", "wa-player-2")], "home"),
        }),
        store: persistence,
        testReconciledAt: secondAt,
      }),
    ).toMatchObject({ inserted: 1, released: 1 });
    expect(persistence.history).toHaveLength(2);
    expect(persistence.history[0]).toMatchObject({
      playerId: "player-1",
      claimedAt: firstAt,
      releasedAt: secondAt,
    });

    // The new archive still contains a sandbox WAM but omits the typed room.
    const removed = await reconcilePlotClaims({
      archiveSnapshot: snapshot({
        [SANDBOX]: wam([area(AREA_2, "sandbox-slot", "wa-player-2")]),
      }),
      store: persistence,
      testReconciledAt: removedAt,
    });
    expect(removed).toMatchObject({ inserted: 0, released: 1, active: [] });
    expect(persistence.history[1]).toMatchObject({
      playerId: "player-2",
      claimedAt: secondAt,
      releasedAt: removedAt,
    });
  });

  it("releases and reinserts a stable area when its authoritative plot type changes", async () => {
    const persistence = historyStore({ "wa-player-1": "player-1" });
    const claimedAt = new Date("2026-08-13T12:00:00.000Z");
    const reclassifiedAt = new Date("2026-08-13T13:00:00.000Z");

    await reconcilePlotClaims({
      archiveSnapshot: snapshot({
        [ROOM]: wam([area(AREA_1, "unit-1", "wa-player-1")], "home"),
      }),
      store: persistence,
      testReconciledAt: claimedAt,
    });
    expect(
      await reconcilePlotClaims({
        archiveSnapshot: snapshot({
          [ROOM]: wam([area(AREA_1, "unit-1", "wa-player-1")], "shop"),
        }),
        store: persistence,
        testReconciledAt: reclassifiedAt,
      }),
    ).toMatchObject({ inserted: 1, released: 1 });
    expect(persistence.history).toMatchObject([
      { plotType: "home", claimedAt, releasedAt: reclassifiedAt },
      { plotType: "shop", claimedAt: reclassifiedAt, releasedAt: null },
    ]);
  });

  it("surfaces per-type quota violations nonfatally and keeps every claim visible", async () => {
    const homeClaims: ActivePlotClaim[] = [
      {
        id: "claim-1",
        roomPath: ROOM,
        areaId: AREA_1,
        areaName: "unit-1",
        playerId: "player-42",
        plotType: "home",
      },
      {
        id: "claim-2",
        roomPath: ROOM,
        areaId: AREA_2,
        areaName: "unit-2",
        playerId: "player-42",
        plotType: "home",
      },
    ];
    const shopClaims: ActivePlotClaim[] = [
      {
        id: "claim-3",
        roomPath: SHOP_ROOM,
        areaId: AREA_1,
        areaName: "shop-floor-1",
        playerId: "player-42",
        plotType: "shop",
      },
      {
        id: "claim-4",
        roomPath: SHOP_ROOM,
        areaId: AREA_2,
        areaName: "shop-floor-2",
        playerId: "player-42",
        plotType: "shop",
      },
    ];
    const marketClaim: ActivePlotClaim = {
      id: "claim-5",
      roomPath: MARKET_ROOM,
      areaId: AREA_1,
      areaName: "market-stall-1",
      playerId: "player-42",
      plotType: "market",
    };
    const active = [...homeClaims, ...shopClaims, marketClaim];
    const persistence = simpleStore({ players: { "mt:38886": "player-42" }, active });
    const result = await reconcilePlotClaims({
      archiveSnapshot: snapshot({
        [ROOM]: wam(
          [area(AREA_1, "unit-1", "mt:38886"), area(AREA_2, "unit-2", "mt:38886")],
          "home",
        ),
      }),
      store: persistence,
    });
    expect(result.active).toEqual(active);
    expect(result.violations).toEqual([
      { playerId: "player-42", plotType: "home", claims: homeClaims },
      { playerId: "player-42", plotType: "shop", claims: shopClaims },
    ]);
  });

  it("allows one active home, shop, and market for the same player", () => {
    const claims: ActivePlotClaim[] = [
      {
        id: "claim-home",
        roomPath: ROOM,
        areaId: AREA_1,
        areaName: "unit-1",
        playerId: "player-42",
        plotType: "home",
      },
      {
        id: "claim-shop",
        roomPath: SHOP_ROOM,
        areaId: AREA_1,
        areaName: "shop-floor",
        playerId: "player-42",
        plotType: "shop",
      },
      {
        id: "claim-market",
        roomPath: MARKET_ROOM,
        areaId: AREA_1,
        areaName: "market-stall",
        playerId: "player-42",
        plotType: "market",
      },
    ];

    expect(plotClaimQuotaViolations(claims)).toEqual([]);
  });
});
