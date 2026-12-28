/**
 * mergeStaffOverlays — the deploy fetch-merge-reship runner (Map Manager).
 * Uses a temp dist/ dir with injected DB policies + fetch + validate, so the
 * pipeline is exercised without a live DB or map-storage.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GameMaps } from "../src/game-maps.ts";
import {
  assertClaimableRoomsUseDurableOverlays,
  mergeStaffOverlays,
  preserveStaffOverlays,
  staffWipeManifest,
  type MergeStaffOverlaysOptions,
} from "../tools/merge-staff-overlays.ts";
import type { OverlayPolicy } from "../tools/merge-overlays.ts";

/** A game with no rooms of its own and no rules about its dressing. */
const GAME = {
  world: { schemaVersion: "world-spec@1", id: "test-world", rooms: [], edges: [] },
  overlayOptions: () => ({}),
} as unknown as Pick<GameMaps, "world" | "overlayOptions">;

let dist: string;
let backupRoot: string;

/** A minimal compiled WAM written to dist/<rel>. */
function writeCompiled(rel: string, wam: object) {
  const file = join(dist, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(wam));
}
const readDist = (rel: string) => JSON.parse(readFileSync(join(dist, rel), "utf8"));

const COMPILED = {
  version: "1.0.0",
  mapUrl: "./mainstreet.tmj?v=NEW",
  entities: {},
  areas: [{ id: "0a1c5903-f904-559f-8a75-c72eeca140b6", name: "the-drag" }],
  entityCollections: [],
};
const SERVED = {
  version: "1.0.0",
  mapUrl: "./mainstreet.tmj?v=OLD",
  entities: { "ent-1": { prefabRef: "chair" } }, // staff prop
  areas: [{ id: "0a1c5903-f904-559f-8a75-c72eeca140b6", name: "the-drag" }],
  entityCollections: [],
};
const PERSONAL_AREA_ID = "1af64c34-9c11-5aa6-95a1-c23cc23b1a55";
const RENAMED_PERSONAL_AREA_ID = "25033dd6-419d-5af0-8d64-785a83c6651e";
const EDITOR_PERSONAL_AREA_ID = "67b3e9c6-4f18-4b9d-a742-8f3a2d6e1c05";
const SECOND_EDITOR_PERSONAL_AREA_ID = "9e1b9f35-61ac-4e4e-b34b-d0c4aee9d4b1";

function personalArea(id: string, name: string, ownerId: string | null) {
  return {
    id,
    name,
    x: 32,
    y: 64,
    width: 96,
    height: 128,
    visible: true,
    properties: [
      {
        id: "b7f58ef9-56a4-55e7-89a9-e66ceff6bbdb",
        type: "personalAreaPropertyData",
        accessClaimMode: "dynamic",
        allowedTags: [],
        ownerId,
      },
    ],
  };
}

function run(
  policies: Record<string, OverlayPolicy>,
  fetchImpl: typeof fetch,
  extra: Partial<MergeStaffOverlaysOptions> = {},
) {
  return mergeStaffOverlays({
    distDir: dist,
    mapStorageUrl: "http://map-storage:3000",
    directory: "maps",
    loadPolicies: async () => new Map(Object.entries(policies)),
    validateImpl: () => [], // pass validation by default
    fetchImpl,
    ...extra,
  });
}

/** fetch stub: /maps → inventory listing `invPaths`; a WAM path → `body`. */
function stub(body: object, invPaths: string[] = ["maps/demo/mainstreet.wam"]): typeof fetch {
  return (async (url: string) => {
    if (String(url).endsWith("/maps")) {
      return new Response(
        JSON.stringify({ maps: Object.fromEntries(invPaths.map((p) => [p, {}])) }),
        {
          status: 200,
        },
      );
    }
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  dist = mkdtempSync(join(tmpdir(), "p2-overlays-"));
  backupRoot = mkdtempSync(join(tmpdir(), "p2-overlay-backups-"));
  writeCompiled("demo/mainstreet.wam", COMPILED);
});
afterEach(() => {
  rmSync(dist, { recursive: true, force: true });
  rmSync(backupRoot, { recursive: true, force: true });
});

describe("mergeStaffOverlays", () => {
  it("does nothing (no fetches) when every room is on regenerate", async () => {
    let fetched = false;
    const res = await run({ "maps/demo/mainstreet.wam": "regenerate" }, (async () => {
      fetched = true;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch);
    expect(fetched).toBe(false); // not even the /maps inventory is fetched
    expect(res.merged).toEqual([]);
    expect(readDist("demo/mainstreet.wam").entities).toEqual({}); // untouched compiler WAM
  });

  it("the release orchestrator still snapshots all-regenerate rooms for review-window OCC", async () => {
    const fetchImpl = vi.fn(stub(SERVED));
    const result = await preserveStaffOverlays({
      distDir: dist,
      mapStorageUrl: "http://map-storage:3000",
      directory: "maps",
      game: GAME,
      backupRoot,
      timestamp: "snapshot-1",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      loadPolicies: async () => new Map([["maps/demo/mainstreet.wam", "regenerate"]]),
      validateImpl: () => [],
    });
    expect(result.skipped).toBe(true);
    expect(result.backup.snapshotBytes.get("maps/demo/mainstreet.wam")?.toString()).toContain(
      '"ent-1"',
    );
    expect(result.merge.regenerated).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2); // one inventory + one raw WAM; merge refetches neither
  });

  it("refuses a regenerate policy for any compiled claimable personal-area room", async () => {
    const path = "maps/demo/mainstreet.wam";
    writeCompiled("demo/mainstreet.wam", {
      ...COMPILED,
      areas: [...COMPILED.areas, personalArea(PERSONAL_AREA_ID, "plot-1", null)],
    });
    const fetchImpl = vi.fn(stub(SERVED));

    await expect(
      preserveStaffOverlays({
        distDir: dist,
        mapStorageUrl: "http://map-storage:3000",
        directory: "maps",
        game: GAME,
        backupRoot,
        timestamp: "snapshot-claimable-regenerate",
        fetchImpl: fetchImpl as unknown as typeof fetch,
        loadPolicies: async () => new Map([[path, "regenerate"]]),
        validateImpl: () => [],
      }),
    ).rejects.toThrow(/claimable personal-area rooms.*regenerate.*mainstreet\.wam/s);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  /**
   * Shipping 0.3.0 found that a NEW claimable room could not be released at all:
   * preparation demanded a registry row, but registry rows are created by
   * activation, which runs after upload. An unregistered room is judged on the
   * policy the compiler declares instead of on the regenerate default.
   */
  describe("claimable-room guard for rooms the registry does not know yet", () => {
    const NEW_ROOM = "maps/interiors/millbrook/tenement-22.wam";
    const claimable = { areas: [personalArea(PERSONAL_AREA_ID, "plot-1", null)] };
    const plain = { areas: [{ id: "0a1c5903-f904-559f-8a75-c72eeca140b6", name: "the-drag" }] };
    const compiled = (wam: object) => new Map([[NEW_ROOM, wam]]) as never;

    it("allows a first deploy the compiler declares as merge", () => {
      expect(() =>
        assertClaimableRoomsUseDurableOverlays(
          new Map(),
          compiled(claimable),
          new Map([[NEW_ROOM, "merge"]]),
        ),
      ).not.toThrow();
    });

    it("still refuses a first deploy the compiler declares as regenerate", () => {
      expect(() =>
        assertClaimableRoomsUseDurableOverlays(
          new Map(),
          compiled(claimable),
          new Map([[NEW_ROOM, "regenerate"]]),
        ),
      ).toThrow(/claimable personal-area rooms.*tenement-22/s);
    });

    it("refuses a claimable room of unknown provenance (declared by neither registry nor spec)", () => {
      expect(() =>
        assertClaimableRoomsUseDurableOverlays(new Map(), compiled(claimable), new Map()),
      ).toThrow(/claimable personal-area rooms.*tenement-22/s);
    });

    it("judges a REGISTERED room on its live policy, not on what the compiler declares", () => {
      // The case the guard exists for: the room can already hold claims, so a
      // declared merge must not excuse a live regenerate.
      expect(() =>
        assertClaimableRoomsUseDurableOverlays(
          new Map([[NEW_ROOM, "regenerate" as OverlayPolicy]]),
          compiled(claimable),
          new Map([[NEW_ROOM, "merge"]]),
        ),
      ).toThrow(/claimable personal-area rooms.*tenement-22/s);
    });

    it("leaves non-claimable rooms free to regenerate", () => {
      expect(() =>
        assertClaimableRoomsUseDurableOverlays(new Map(), compiled(plain), new Map()),
      ).not.toThrow();
    });
  });

  it("merges a served overlay into dist for a merge room (staff entities preserved)", async () => {
    const res = await run({ "maps/demo/mainstreet.wam": "merge" }, stub(SERVED));
    expect(res.merged).toEqual(["maps/demo/mainstreet.wam"]);
    const out = readDist("demo/mainstreet.wam");
    expect(out.entities).toEqual({ "ent-1": { prefabRef: "chair" } }); // staff prop kept
    expect(out.mapUrl).toBe("./mainstreet.tmj?v=NEW"); // fresh compiler buildId
  });

  it("merges from the one captured raw-byte snapshot without a second fetch", async () => {
    const fetchImpl = (() => {
      throw new Error("unexpected live refetch");
    }) as unknown as typeof fetch;
    const path = "maps/demo/mainstreet.wam";
    const res = await run({ [path]: "merge" }, fetchImpl, {
      servedSnapshot: {
        inventoryPaths: [path],
        snapshotBytes: new Map([[path, Buffer.from(JSON.stringify(SERVED))]]),
      },
    });
    expect(res.merged).toEqual([path]);
    expect(readDist("demo/mainstreet.wam").entities).toEqual({
      "ent-1": { prefabRef: "chair" },
    });
  });

  it("carries a claimed personal-area owner through a simulated rebuild", async () => {
    const path = "maps/demo/mainstreet.wam";
    writeCompiled("demo/mainstreet.wam", {
      ...COMPILED,
      areas: [...COMPILED.areas, personalArea(PERSONAL_AREA_ID, "unit-1", null)],
    });
    const claimedServed = {
      ...SERVED,
      areas: [
        ...SERVED.areas,
        {
          ...personalArea(PERSONAL_AREA_ID, "stale-unit-name", "player-stable-id"),
          visible: false,
        },
      ],
    };

    await run(
      { [path]: "merge" },
      (() => {
        throw new Error("unexpected live refetch");
      }) as unknown as typeof fetch,
      {
        servedSnapshot: {
          inventoryPaths: [path],
          snapshotBytes: new Map([[path, Buffer.from(JSON.stringify(claimedServed))]]),
        },
      },
    );

    const unit = readDist("demo/mainstreet.wam").areas.find(
      (area: { id: string }) => area.id === PERSONAL_AREA_ID,
    );
    expect(unit.name).toBe("unit-1");
    expect(unit.x).toBe(32);
    expect(unit.properties[0].ownerId).toBe("player-stable-id");
  });

  it("preserves a resized editor-authored plot wholesale through a merge release", async () => {
    const path = "maps/demo/mainstreet.wam";
    writeCompiled("demo/mainstreet.wam", {
      ...COMPILED,
      vendor: { manytowns: { plotType: "home" } },
    });
    const editorPlot = {
      ...personalArea(EDITOR_PERSONAL_AREA_ID, "live-unit-1", "player-stable-id"),
      x: 160,
      y: 96,
      width: 288,
      height: 192,
      visible: false,
    };
    const servedWithResizedPlot = {
      ...SERVED,
      areas: [...SERVED.areas, editorPlot],
      vendor: { manytowns: { plotType: "home" } },
    };

    const result = await preserveStaffOverlays({
      distDir: dist,
      mapStorageUrl: "http://map-storage:3000",
      directory: "maps",
      game: GAME,
      backupRoot,
      timestamp: "editor-plot-resized",
      fetchImpl: stub(servedWithResizedPlot),
      loadPolicies: async () => new Map([[path, "merge"]]),
      validateImpl: () => [],
    });

    expect(result.wipes).toEqual([]);
    expect(result.merge.merged).toEqual([path]);
    const preserved = readDist("demo/mainstreet.wam").areas.find(
      (area: { id: string }) => area.id === EDITOR_PERSONAL_AREA_ID,
    );
    expect(preserved).toEqual(editorPlot);
    expect(preserved.properties[0].ownerId).toBe("player-stable-id");
  });

  it.each(["home", "shop", "market"] as const)(
    "refuses release preparation when a retained editor plot overlaps a compiled %s plot",
    async (plotType) => {
      const path = "maps/demo/mainstreet.wam";
      const compiledPlot = {
        ...COMPILED,
        areas: [...COMPILED.areas, personalArea(PERSONAL_AREA_ID, "compiled-unit", null)],
        vendor: { manytowns: { plotType } },
      };
      writeCompiled("demo/mainstreet.wam", compiledPlot);
      const servedWithOverlappingEditorPlot = {
        ...SERVED,
        areas: [
          ...SERVED.areas,
          {
            ...personalArea(EDITOR_PERSONAL_AREA_ID, "live-editor-unit", "player-stable-id"),
            x: 96,
            y: 96,
            width: 96,
            height: 96,
          },
        ],
        vendor: { manytowns: { plotType } },
      };

      await expect(
        preserveStaffOverlays({
          distDir: dist,
          mapStorageUrl: "http://map-storage:3000",
          directory: "maps",
          game: GAME,
          backupRoot,
          timestamp: "overlapping-editor-plot",
          fetchImpl: stub(servedWithOverlappingEditorPlot),
          loadPolicies: async () => new Map([[path, "merge"]]),
          validateImpl: () => [],
        }),
      ).rejects.toThrow(
        new RegExp(
          `overlay merge ABORTED.*final ${plotType} WAM.*${PERSONAL_AREA_ID}.*${EDITOR_PERSONAL_AREA_ID}.*overlap`,
          "s",
        ),
      );
      expect(readDist("demo/mainstreet.wam")).toEqual(compiledPlot);
    },
  );

  it("refuses release preparation when two retained editor plots overlap", async () => {
    const path = "maps/demo/mainstreet.wam";
    const compiledHome = {
      ...COMPILED,
      vendor: { manytowns: { plotType: "home" } },
    };
    writeCompiled("demo/mainstreet.wam", compiledHome);
    const servedWithOverlappingEditorPlots = {
      ...SERVED,
      areas: [
        ...SERVED.areas,
        personalArea(EDITOR_PERSONAL_AREA_ID, "live-editor-unit-1", "player-1"),
        {
          ...personalArea(SECOND_EDITOR_PERSONAL_AREA_ID, "live-editor-unit-2", "player-2"),
          x: 64,
          y: 96,
        },
      ],
      vendor: { manytowns: { plotType: "home" } },
    };

    await expect(run({ [path]: "merge" }, stub(servedWithOverlappingEditorPlots))).rejects.toThrow(
      new RegExp(
        `overlay merge ABORTED.*${EDITOR_PERSONAL_AREA_ID}.*${SECOND_EDITOR_PERSONAL_AREA_ID}.*overlap`,
        "s",
      ),
    );
    expect(readDist("demo/mainstreet.wam")).toEqual(compiledHome);
  });

  it.each([
    [
      "malformed",
      [personalArea("not-a-uuid", "malformed-editor-unit", "player-stable-id")],
      /malformed plot id/,
    ],
    [
      "non-canonical uppercase",
      [
        personalArea(
          EDITOR_PERSONAL_AREA_ID.toUpperCase(),
          "uppercase-editor-unit",
          "player-stable-id",
        ),
      ],
      /malformed plot id/,
    ],
    [
      "duplicate",
      [
        personalArea(EDITOR_PERSONAL_AREA_ID, "duplicate-unit-1", "player-stable-id"),
        {
          ...personalArea(EDITOR_PERSONAL_AREA_ID, "duplicate-unit-2", "another-player"),
          x: 320,
        },
      ],
      new RegExp(`duplicate personal-area plot id ${EDITOR_PERSONAL_AREA_ID}`),
    ],
  ])("rejects %s personal-area ids in the final plot WAM", async (_caseName, plots, error) => {
    const path = "maps/demo/mainstreet.wam";
    const compiledHome = {
      ...COMPILED,
      vendor: { manytowns: { plotType: "home" } },
    };
    writeCompiled("demo/mainstreet.wam", compiledHome);

    await expect(
      run(
        { [path]: "merge" },
        stub({
          ...SERVED,
          areas: [...SERVED.areas, ...plots],
          vendor: { manytowns: { plotType: "home" } },
        }),
      ),
    ).rejects.toThrow(error);
    expect(readDist("demo/mainstreet.wam")).toEqual(compiledHome);
  });

  it.each([
    ["touching edges", 128],
    ["separated rectangles", 160],
  ])("allows final typed plots with %s", async (_caseName, editorX) => {
    const path = "maps/demo/mainstreet.wam";
    writeCompiled("demo/mainstreet.wam", {
      ...COMPILED,
      areas: [...COMPILED.areas, personalArea(PERSONAL_AREA_ID, "compiled-unit", null)],
      vendor: { manytowns: { plotType: "home" } },
    });
    const editorPlot = {
      ...personalArea(EDITOR_PERSONAL_AREA_ID, "live-editor-unit", "player-stable-id"),
      x: editorX,
      y: 64,
      width: 32,
      height: 128,
    };
    const servedWithEditorPlot = {
      ...SERVED,
      areas: [...SERVED.areas, editorPlot],
      vendor: { manytowns: { plotType: "home" } },
    };

    const result = await run({ [path]: "merge" }, stub(servedWithEditorPlot));

    expect(result.merged).toEqual([path]);
    expect(
      readDist("demo/mainstreet.wam").areas.find(
        (area: { id: string }) => area.id === EDITOR_PERSONAL_AREA_ID,
      ),
    ).toEqual(editorPlot);
  });

  it("treats a room ABSENT from the inventory as a genuine first deploy (ships compiler WAM)", async () => {
    const res = await run({ "maps/demo/mainstreet.wam": "merge" }, stub(SERVED, [])); // empty inventory
    expect(res.firstDeploy).toEqual(["maps/demo/mainstreet.wam"]);
    expect(res.merged).toEqual([]);
    expect(readDist("demo/mainstreet.wam").entities).toEqual({}); // compiler WAM as-is
  });

  it("ABORTS (never wipes) when a room IS in the inventory but its WAM 404s — no transient-404 wipe", async () => {
    const inInvBut404 = (async (url: string) => {
      if (String(url).endsWith("/maps")) {
        return new Response(JSON.stringify({ maps: { "maps/demo/mainstreet.wam": {} } }), {
          status: 200,
        });
      }
      return new Response("gone", { status: 404 });
    }) as unknown as typeof fetch;
    await expect(run({ "maps/demo/mainstreet.wam": "merge" }, inInvBut404)).rejects.toThrow(
      /ABORTED.*in the served inventory but its WAM could not be fetched.*404/s,
    );
    expect(readDist("demo/mainstreet.wam").entities).toEqual({}); // dist left as compiler WAM
  });

  it("ABORTS if the served-map inventory itself is unreachable", async () => {
    const noInv = (async (url: string) =>
      String(url).endsWith("/maps")
        ? new Response("down", { status: 503 })
        : new Response("{}", { status: 200 })) as unknown as typeof fetch;
    await expect(run({ "maps/demo/mainstreet.wam": "merge" }, noInv)).rejects.toThrow(
      /ABORTED.*cannot read the served-map inventory/,
    );
  });

  it("ABORTS on a 200 with the wrong inventory shape — no false first-deploy wipe", async () => {
    const wrongShape = (async (url: string) =>
      String(url).endsWith("/maps")
        ? new Response(JSON.stringify({ success: false }), { status: 200 }) // degraded 200
        : new Response("{}", { status: 200 })) as unknown as typeof fetch;
    await expect(run({ "maps/demo/mainstreet.wam": "merge" }, wrongShape)).rejects.toThrow(
      /unexpected shape/,
    );
    expect(readDist("demo/mainstreet.wam").entities).toEqual({}); // dist untouched (compiler WAM)
  });

  it("ABORTS if the merged WAM fails validation (never ships an invalid overlay)", async () => {
    await expect(
      run({ "maps/demo/mainstreet.wam": "merge" }, stub(SERVED), {
        validateImpl: () => ["areas[1]: two start areas"],
      }),
    ).rejects.toThrow(/failed WAM-schema validation/);
  });

  it("fail-closed applies per-room — a regenerate sibling never blocks on a fetch", async () => {
    writeCompiled("demo/other.wam", COMPILED);
    const res = await run(
      { "maps/demo/mainstreet.wam": "merge", "maps/demo/other.wam": "regenerate" },
      stub(SERVED),
    );
    expect(res.merged).toEqual(["maps/demo/mainstreet.wam"]);
    expect(res.regenerated).toBe(1); // other.wam untouched
  });
});

describe("staff-overlay wipe report (audit 1E)", () => {
  // Real editor entities/areas carry v4 uuids; the compiler mints v5.
  const EDITOR_ENTITY_ID = "34321302-8ea7-4aa6-822d-f80000deab57";
  const COMPILER_AREA_ID = "0a1c5903-f904-559f-8a75-c72eeca140b6";
  const DRESSED = {
    ...SERVED,
    entities: { [EDITOR_ENTITY_ID]: { prefabRef: "chair" } },
    areas: [
      { id: COMPILER_AREA_ID, name: "the-drag" },
      { id: "b7f4e2d1-9c3a-4f6e-8b2d-1a5c7e9f0d3b", name: "staff-zone" },
    ],
  };

  it("counts only editor-authored (v4) ids", () => {
    const compiledWams = new Map([["maps/demo/mainstreet.wam", COMPILED]]);
    const wipes = staffWipeManifest(
      new Map([["maps/demo/mainstreet.wam", "regenerate"]]),
      {
        inventoryPaths: ["maps/demo/mainstreet.wam"],
        snapshotBytes: new Map([
          ["maps/demo/mainstreet.wam", Buffer.from(JSON.stringify(DRESSED))],
        ]),
      },
      compiledWams,
    );
    expect(wipes).toEqual([{ path: "maps/demo/mainstreet.wam", entities: 1, areas: 1 }]);
    // v5-only content (the compiler's own) never triggers.
    expect(
      staffWipeManifest(
        new Map([["maps/demo/mainstreet.wam", "regenerate"]]),
        {
          inventoryPaths: ["maps/demo/mainstreet.wam"],
          snapshotBytes: new Map([
            ["maps/demo/mainstreet.wam", Buffer.from(JSON.stringify(SERVED))],
          ]),
        },
        compiledWams,
      ),
    ).toEqual([]);
    // merge rooms are the merge path's business, not the wipe report's.
    expect(
      staffWipeManifest(
        new Map([["maps/demo/mainstreet.wam", "merge"]]),
        {
          inventoryPaths: ["maps/demo/mainstreet.wam"],
          snapshotBytes: new Map([
            ["maps/demo/mainstreet.wam", Buffer.from(JSON.stringify(DRESSED))],
          ]),
        },
        compiledWams,
      ),
    ).toEqual([]);
  });

  it("preserveStaffOverlays refuses an unacknowledged wipe and lists the room", async () => {
    const opts = {
      distDir: dist,
      mapStorageUrl: "http://map-storage:3000",
      directory: "maps",
      game: GAME,
      backupRoot,
      timestamp: "wipe-1",
      fetchImpl: stub(DRESSED) as unknown as typeof fetch,
      loadPolicies: async () =>
        new Map<string, OverlayPolicy>([["maps/demo/mainstreet.wam", "regenerate"]]),
      validateImpl: () => [],
    };
    await expect(preserveStaffOverlays(opts)).rejects.toThrow(/staff-overlay wipe refused: 1 room/);

    const acknowledged = await preserveStaffOverlays({
      ...opts,
      timestamp: "wipe-2",
      allowWipe: true,
    });
    expect(acknowledged.wipes).toEqual([
      { path: "maps/demo/mainstreet.wam", entities: 1, areas: 1 },
    ]);
    expect(acknowledged.merge.regenerated).toBe(1);
  });

  it("reports editor dressing when a merge or frozen room leaves the compiler archive", () => {
    const snapshot = {
      inventoryPaths: ["maps/demo/mainstreet.wam"],
      snapshotBytes: new Map([["maps/demo/mainstreet.wam", Buffer.from(JSON.stringify(DRESSED))]]),
    };
    for (const policy of ["merge", "frozen"] as const) {
      expect(
        staffWipeManifest(new Map([["maps/demo/mainstreet.wam", policy]]), snapshot, new Map()),
      ).toEqual([{ path: "maps/demo/mainstreet.wam", entities: 1, areas: 1 }]);
    }
  });
});

describe("personal-area claim wipe report", () => {
  const path = "maps/demo/mainstreet.wam";
  const servedClaim = {
    ...SERVED,
    areas: [...SERVED.areas, personalArea(PERSONAL_AREA_ID, "unit-1", "player-stable-id")],
  };
  const freshSameUnit = {
    ...COMPILED,
    areas: [...COMPILED.areas, personalArea(PERSONAL_AREA_ID, "unit-1", null)],
  };
  const freshRenamedUnit = {
    ...COMPILED,
    areas: [...COMPILED.areas, personalArea(RENAMED_PERSONAL_AREA_ID, "unit-renamed", null)],
  };
  const freshMovedUnit = {
    ...COMPILED,
    areas: [...COMPILED.areas, { ...personalArea(PERSONAL_AREA_ID, "unit-1", null), x: 64 }],
  };
  const snapshot = {
    inventoryPaths: [path],
    snapshotBytes: new Map([[path, Buffer.from(JSON.stringify(servedClaim))]]),
  };

  it("reports deliberate plot-classification removal even for a frozen room", () => {
    const classifiedServed = {
      ...servedClaim,
      vendor: { manytowns: { plotType: "home" } },
    };
    const classificationSnapshot = {
      inventoryPaths: [path],
      snapshotBytes: new Map([[path, Buffer.from(JSON.stringify(classifiedServed))]]),
    };
    expect(
      staffWipeManifest(
        new Map([[path, "frozen"]]),
        classificationSnapshot,
        new Map([[path, freshSameUnit]]),
      ),
    ).toEqual([
      {
        path,
        entities: 0,
        areas: 0,
        claims: [
          {
            areaId: PERSONAL_AREA_ID,
            areaName: "unit-1",
            ownerId: "player-stable-id",
            reason: "plot-classification-changed",
          },
        ],
      },
    ]);
  });

  it("reports a supported plot-type change instead of carrying a claim across quotas", () => {
    const classifiedServed = {
      ...servedClaim,
      vendor: { manytowns: { plotType: "home" } },
    };
    const reclassified = {
      ...freshSameUnit,
      vendor: { manytowns: { plotType: "shop" } },
    };
    expect(
      staffWipeManifest(
        new Map([[path, "frozen"]]),
        {
          inventoryPaths: [path],
          snapshotBytes: new Map([[path, Buffer.from(JSON.stringify(classifiedServed))]]),
        },
        new Map([[path, reclassified]]),
      ),
    ).toEqual([
      {
        path,
        entities: 0,
        areas: 0,
        claims: [
          {
            areaId: PERSONAL_AREA_ID,
            areaName: "unit-1",
            ownerId: "player-stable-id",
            reason: "plot-classification-changed",
          },
        ],
      },
    ]);
  });

  it("requires wipe acknowledgement for a frozen supported plot-type change", async () => {
    const classifiedServed = {
      ...servedClaim,
      vendor: { manytowns: { plotType: "shop" } },
    };
    writeCompiled("demo/mainstreet.wam", {
      ...freshSameUnit,
      vendor: { manytowns: { plotType: "market" } },
    });
    await expect(
      preserveStaffOverlays({
        distDir: dist,
        mapStorageUrl: "http://map-storage:3000",
        directory: "maps",
        game: GAME,
        backupRoot,
        timestamp: "frozen-plot-classification-change",
        fetchImpl: stub(classifiedServed),
        loadPolicies: async () => new Map([[path, "frozen"]]),
        validateImpl: () => [],
      }),
    ).rejects.toThrow(/WORLD_RELEASE_ALLOW_WIPE=1/);
  });

  it("reports a claimed unit whose compiler id was renamed without resurrecting it", () => {
    const wipes = staffWipeManifest(
      new Map([[path, "merge"]]),
      snapshot,
      new Map([[path, freshRenamedUnit]]),
    );
    expect(wipes).toEqual([
      {
        path,
        entities: 0,
        areas: 0,
        claims: [
          {
            areaId: PERSONAL_AREA_ID,
            areaName: "unit-1",
            ownerId: "player-stable-id",
            reason: "area-removed-or-renamed",
          },
        ],
      },
    ]);
  });

  it("reports a moved claim even though the name-derived compiler id is unchanged", () => {
    expect(
      staffWipeManifest(new Map([[path, "merge"]]), snapshot, new Map([[path, freshMovedUnit]])),
    ).toEqual([
      {
        path,
        entities: 0,
        areas: 0,
        claims: [
          {
            areaId: PERSONAL_AREA_ID,
            areaName: "unit-1",
            ownerId: "player-stable-id",
            reason: "area-moved",
          },
        ],
      },
    ]);
  });

  it("distinguishes preserved, regenerate, frozen, and removed-room claims", () => {
    expect(
      staffWipeManifest(new Map([[path, "merge"]]), snapshot, new Map([[path, freshSameUnit]])),
    ).toEqual([]);
    expect(
      staffWipeManifest(new Map([[path, "frozen"]]), snapshot, new Map([[path, freshRenamedUnit]])),
    ).toEqual([]);
    expect(
      staffWipeManifest(
        new Map([[path, "regenerate"]]),
        snapshot,
        new Map([[path, freshSameUnit]]),
      )[0]?.claims,
    ).toEqual([
      {
        areaId: PERSONAL_AREA_ID,
        areaName: "unit-1",
        ownerId: "player-stable-id",
        reason: "regenerate",
      },
    ]);
    expect(staffWipeManifest(new Map([[path, "frozen"]]), snapshot, new Map())[0]?.claims).toEqual([
      {
        areaId: PERSONAL_AREA_ID,
        areaName: "unit-1",
        ownerId: "player-stable-id",
        reason: "room-removed",
      },
    ]);
  });

  it("preserveStaffOverlays feeds current dist into the gate for a renamed unit", async () => {
    writeCompiled("demo/mainstreet.wam", freshRenamedUnit);
    await expect(
      preserveStaffOverlays({
        distDir: dist,
        mapStorageUrl: "http://map-storage:3000",
        directory: "maps",
        game: GAME,
        backupRoot,
        timestamp: "renamed-claim",
        fetchImpl: stub(servedClaim),
        loadPolicies: async () => new Map([[path, "merge"]]),
        validateImpl: () => [],
      }),
    ).rejects.toThrow(/personal-area claims this release would destroy/);
  });
});
