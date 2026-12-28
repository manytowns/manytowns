import { parseManagerForm } from "../manager.ts";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../../config.ts";
import type { BuildingRecord } from "@manytowns/wa-maps/packs/building-bands.ts";
import {
  BUILDINGS_CAPABLE_PATHS,
  placementContextError,
  type BuildingRoom,
  type BuildingsAdminService,
  type StoredBuilding,
} from "./buildings.ts";
import { registerBuildingsRoutes } from "./buildings-routes.ts";
import { clearStudioTmjCache } from "./buildings-studio-data.ts";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
  internalMapStorageUrl: "http://map-storage:3000",
} as ApiConfig;

// A buildings-capable room (the /add route refuses paths no compiler pass
// consumes — see BUILDINGS_CAPABLE_PATHS).
const room: BuildingRoom = {
  id: "room-a",
  worldId: "world-a",
  path: "maps/sandbox/build-sandbox.wam",
  name: "Build Sandbox",
};

const nonCapableRoom: BuildingRoom = {
  id: "room-b",
  worldId: "world-a",
  path: "maps/plot-a.wam",
  name: "Plot A",
};

// Everything enabled by default; individual tests narrow it.
const ALL_ENABLED = new Set([
  "roof:slate-mauve",
  "roof:shingle-bluegrey",
  "wall:brick-red",
  "wall:brick-rose",
  "storefront:storefront-cream",
]);

function service(overrides: Partial<BuildingsAdminService> = {}): BuildingsAdminService {
  return {
    loadRooms: async () => [room, nonCapableRoom],
    loadRoom: async (id) =>
      id === room.id ? room : id === nonCapableRoom.id ? nonCapableRoom : undefined,
    loadBuildings: async () => [],
    enabledFamilies: async () => ALL_ENABLED,
    create: async () => {},
    update: async () => {},
    remove: async () => {},
    ...overrides,
  };
}

const apps: FastifyInstance[] = [];

async function managerApp(svc: BuildingsAdminService): Promise<FastifyInstance> {
  const app = Fastify();
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, parseManagerForm(body as string)),
  );
  app.addHook("preHandler", async (request) => {
    (
      request as FastifyRequest & {
        staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
      }
    ).staffPlayer = { id: "staff-player", authentikSub: "staff-sub", isStaff: true, isGm: true };
  });
  registerBuildingsRoutes(app, config, svc);
  await app.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

// A valid banded add body (footprint seated low so it is geometrically fine).
const addBody = (over: Record<string, string | string[]> = {}) => {
  const base: Record<string, string | string[]> = {
    roomId: "room-a",
    kind: "banded",
    roofRecipe: "pyramid-hip",
    roofFamily: "slate-mauve",
    roofFamilyMansard: "shingle-bluegrey",
    x: "4",
    y: "20",
    width: "5",
    depth: "2",
    floors: "brick-red",
    storefront: "storefront-cream",
    ...over,
  };
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(base)) {
    if (Array.isArray(v)) v.forEach((item) => params.append(k, item));
    else params.append(k, v);
  }
  return params.toString();
};

describe("registerBuildingsRoutes", () => {
  it("lists a room's buildings and an add form filtered to enabled families", async () => {
    const buildings: StoredBuilding[] = [
      {
        id: "b1",
        roomId: "room-a",
        createdBy: "staff-player",
        createdAt: new Date("2026-08-11T00:00:00.000Z"),
        updatedAt: new Date("2026-08-11T00:00:00.000Z"),
        kind: "banded",
        x: 4,
        y: 20,
        width: 5,
        depth: 2,
        roofRecipe: "pyramid-hip",
        roofFamily: "slate-mauve",
        floors: [{ family: "brick-red" }],
        storefront: "storefront-cream",
      },
    ];
    const app = await managerApp(
      service({
        loadBuildings: async () => buildings,
        enabledFamilies: async () => new Set(["roof:slate-mauve", "wall:brick-red"]),
      }),
    );
    const res = await app.inject({ method: "GET", url: "/buildings" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Add a building");
    expect(res.body).toContain('value="brick-red"');
    // A disabled wall family must not appear as an option.
    expect(res.body).not.toContain('value="brick-rose"');
    // The one-click placement remove is guarded by data-confirm (P3); the shared
    // admin confirm script turns that into a native confirm before the delete POST.
    expect(res.body).toContain('data-confirm="Remove this building placement');
  });

  it("creates a valid banded building and redirects", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create }));
    const res = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody(),
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("saved=1");
    expect(create).toHaveBeenCalledOnce();
    const [, record] = create.mock.calls[0]!;
    expect(record).toMatchObject({ kind: "banded", width: 5, roofFamily: "slate-mauve" });
  });

  it("collects repeated floor keys bottom-first, dropping the empty second floor", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create }));
    await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ floors: ["brick-red", ""] }),
    });
    const [, record] = create.mock.calls[0]!;
    expect(record.floors).toEqual([{ family: "brick-red" }]);
  });

  it("uses the mansard family select when kind is mansard", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create }));
    await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ kind: "mansard", width: "9" }),
    });
    const [, record] = create.mock.calls[0]!;
    expect(record).toMatchObject({ kind: "mansard", roofFamily: "shingle-bluegrey" });
    expect(record.roofRecipe).toBeUndefined();
  });

  it("rejects a family disabled in the room's world", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(
      service({
        create,
        enabledFamilies: async () => new Set(["wall:brick-red", "storefront:storefront-cream"]),
      }),
    );
    const res = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody(),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatch(/disabled in this world/);
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects an undersize footprint before writing", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create }));
    const res = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ width: "3" }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatch(/width ≥ 4/);
    expect(create).not.toHaveBeenCalled();
  });

  it("persists a sign over the door and rejects one that is no sign", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create }));
    const add = (doorSign: string) =>
      app.inject({
        method: "POST",
        url: "/buildings/add",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: addBody({ doorPrefab: "DOOR_TOWN_WHITE", doorCol: "2", doorSign }),
      });
    await add("HANGING_SHOP_SIGN_BAG");
    expect(create.mock.calls[0]?.[1].door).toEqual({
      prefab: "DOOR_TOWN_WHITE",
      col: 2,
      sign: "HANGING_SHOP_SIGN_BAG",
    });
    const refused = await add("DOOR_BOARD_BROWN");
    expect(refused.statusCode).toBe(400);
    expect(refused.body).toMatch(/unknown sign/);
    expect(create).toHaveBeenCalledOnce();
  });

  it("persists a catalog door and rejects one that leaves the facade", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create }));
    await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ doorPrefab: "DOOR_BOARD_BROWN", doorCol: "2" }),
    });
    expect(create).toHaveBeenCalledOnce();
    const [, record] = create.mock.calls[0]!;
    expect(record.door).toEqual({ prefab: "DOOR_BOARD_BROWN", col: 2 });

    const wide = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      // DOOR_DOUBLE_ARCHED_DARK is 2 tiles wide; col 4 on a 5-wide facade leaves it.
      payload: addBody({ doorPrefab: "DOOR_DOUBLE_ARCHED_DARK", doorCol: "4" }),
    });
    expect(wide.statusCode).toBe(400);
    expect(wide.body).toMatch(/does not fit at column 4/);

    const unknown = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ doorPrefab: "DOOR_NOT_REAL", doorCol: "1" }),
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.body).toMatch(/unknown door/);
    expect(create).toHaveBeenCalledOnce();
  });

  it("persists a catalog window style and rejects an unknown one", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create }));
    await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ windowPrefab: "WINDOW_BLUE_A" }),
    });
    expect(create).toHaveBeenCalledOnce();
    const [, record] = create.mock.calls[0]!;
    expect(record.windows).toEqual({ prefab: "WINDOW_BLUE_A" });

    const unknown = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ windowPrefab: "WINDOW_NOT_REAL" }),
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.body).toMatch(/unknown window style/);
    expect(create).toHaveBeenCalledOnce();
  });

  it("rejects a footprint that overlaps an existing building but allows flush edges", async () => {
    // The default addBody footprint is (4,20) 5×2 → occupies x 4..8, y 20..21.
    const stored = {
      id: "b-existing",
      roomId: "room-a",
      createdBy: "staff-player",
      createdAt: new Date("2026-08-11T00:00:00.000Z"),
      updatedAt: new Date("2026-08-11T00:00:00.000Z"),
      kind: "banded" as const,
      x: 6,
      y: 21,
      width: 4,
      depth: 3,
      roofRecipe: "pyramid-hip",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
    };
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create, loadBuildings: async () => [stored] }));

    const clash = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody(),
    });
    expect(clash.statusCode).toBe(400);
    expect(clash.body).toMatch(/overlaps the 4×3 building at \(6,21\)/);
    expect(create).not.toHaveBeenCalled();

    // Flush against the existing footprint's west edge (x 1..5 ends where 6 begins).
    const flush = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ x: "1", y: "21" }),
    });
    expect(flush.statusCode).toBe(302);
    expect(create).toHaveBeenCalledOnce();
  });

  it("removes a building for its room and redirects", async () => {
    const remove = vi.fn(async () => {});
    const app = await managerApp(service({ remove }));
    const res = await app.inject({
      method: "POST",
      url: "/buildings/b1/delete",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ roomId: "room-a" }).toString(),
    });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("removed=1");
    expect(remove).toHaveBeenCalledWith("room-a", "b1");
  });

  describe("room-map.json (the studio's placement backdrop)", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      clearStudioTmjCache();
    });

    it("404s an unknown room without touching map-storage", async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal("fetch", fetchSpy);
      const app = await managerApp(service());
      const res = await app.inject({ method: "GET", url: "/buildings/room-map.json?room=nope" });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "unknown_room" });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("answers available:false when the projection cannot be built", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("down", { status: 502 })),
      );
      const app = await managerApp(service());
      const res = await app.inject({ method: "GET", url: "/buildings/room-map.json?room=room-a" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ available: false });
    });

    it("serves the room render (layers, tileset handles, tone fallback)", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith(".wam")) {
            return new Response(JSON.stringify({ mapUrl: "plot-a.tmj" }), { status: 200 });
          }
          if (url.endsWith(".png")) {
            return new Response(new Uint8Array([137, 80, 78, 71]), {
              status: 200,
              headers: { "content-type": "image/png" },
            });
          }
          return new Response(
            JSON.stringify({
              width: 2,
              height: 2,
              tilewidth: 32,
              tileheight: 32,
              layers: [{ type: "tilelayer", name: "floor", data: [1, 1, 1, 0] }],
              tilesets: [
                { firstgid: 1, image: "tilesets/terrain.png", columns: 8, margin: 1, spacing: 2 },
              ],
            }),
            { status: 200 },
          );
        }),
      );
      const app = await managerApp(service());
      const res = await app.inject({ method: "GET", url: "/buildings/room-map.json?room=room-a" });
      expect(res.statusCode).toBe(200);
      const body = res.json() as Record<string, unknown>;
      expect(body.available).toBe(true);
      expect(body.cols).toBe(2);
      expect(body.rows).toBe(2);
      expect(body.tileWidth).toBe(32);
      expect(body.tones).toBe("1110");
      expect(body.tilesets).toEqual([
        {
          firstgid: 1,
          columns: 8,
          tileWidth: 32,
          tileHeight: 32,
          margin: 1,
          spacing: 2,
          imageIndex: 0,
        },
      ]);
      expect(res.headers["cache-control"]).toBe("no-store");

      const image = await app.inject({
        method: "GET",
        url: "/buildings/room-tileset.png?room=room-a&i=0",
      });
      expect(image.statusCode).toBe(200);
      expect(image.headers["content-type"]).toBe("image/png");

      const missing = await app.inject({
        method: "GET",
        url: "/buildings/room-tileset.png?room=room-a&i=9",
      });
      expect(missing.statusCode).toBe(404);
    });
  });
});

describe("placement-context validation (audit 1D)", () => {
  const banded = (over: Partial<BuildingRecord> = {}): BuildingRecord =>
    ({
      kind: "banded",
      x: 4,
      y: 20,
      width: 5,
      depth: 2,
      roofRecipe: "pyramid-hip",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
      storefront: "storefront-cream",
      ...over,
    }) as BuildingRecord;

  it("pins the compiler-consuming room list", () => {
    expect([...BUILDINGS_CAPABLE_PATHS]).toEqual(["maps/sandbox/build-sandbox.wam"]);
  });

  it("refuses saves into rooms no compiler pass consumes", async () => {
    const app = await managerApp(service());
    const res = await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ roomId: "room-b" }),
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("no release build consumes buildings for maps/plot-a.wam");
  });

  it("rejects out-of-bounds, overhang, rise, and blocked-cell placements", () => {
    const render = { cols: 30, rows: 30, tones: "0".repeat(900) };
    expect(placementContextError(banded(), render)).toBeNull();
    expect(placementContextError(banded({ x: -1 }), null)).toContain("outside the map");
    expect(placementContextError(banded({ x: 28 }), render)).toContain("leaves the");
    expect(placementContextError(banded({ y: 29 }), render)).toContain("leaves the");
    const mansard = banded({
      kind: "mansard",
      x: 0,
      width: 7,
      roofRecipe: undefined,
      roofFamily: "shingle-bluegrey",
      storefront: undefined,
    });
    expect(placementContextError(mansard, render)).toContain("overhangs one column");
    // A tall stack near the top edge rises past row 0.
    const tall = banded({
      y: 0,
      depth: 2,
      floors: [{ family: "brick-red" }, { family: "brick-red" }],
    });
    expect(placementContextError(tall, render)).toContain("rises");
    // A blocked (tone 3) cell under the footprint.
    const tones = ("0".repeat(20 * 30) + "0".repeat(5) + "3" + "0".repeat(900 - 20 * 30 - 6)).slice(
      0,
      900,
    );
    expect(
      placementContextError(banded({ x: 5, y: 20, width: 2, depth: 1 }), {
        cols: 30,
        rows: 30,
        tones,
      }),
    ).toContain("blocked cell at (5, 20)");
    // Unreachable map storage: only the data-free checks apply.
    expect(placementContextError(banded({ x: 900 }), null)).toBeNull();
    expect(placementContextError(banded({ y: 0 }), null)).toContain("rises");
  });

  it("counts the walls that rise behind the footprint, less the building's own", () => {
    // Seven rows of wall stand on this footprint: 15 to 21.
    const tones = [..."0".repeat(900)];
    tones[16 * 30 + 6] = "3";
    const ground = { cols: 30, rows: 30, tones: tones.join("") };
    expect(placementContextError(banded(), ground)).toContain("blocked cell at (6, 16)");
    // Editing: the map still shows the old walls, one tile over.
    expect(placementContextError(banded(), ground, banded({ x: 5 }))).toBeNull();
  });
});

describe("cabins", () => {
  const CABINS = new Set([...ALL_ENABLED, "roof:plank-brown", "wall:log"]);
  const cabinBody = (over: Record<string, string> = {}) =>
    addBody({
      kind: "timber",
      roofRecipe: "steep-porch",
      roofFamily: "plank-brown",
      width: "6",
      depth: "1",
      floors: "log",
      storefront: "",
      ...over,
    });
  const post = (app: FastifyInstance, url: string, payload: string) =>
    app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload,
    });

  it("places one with a door and windows", async () => {
    const create = vi.fn(async (_roomId: string, _record: BuildingRecord, _actor: string) => {});
    const app = await managerApp(service({ create, enabledFamilies: async () => CABINS }));
    const res = await post(
      app,
      "/buildings/add",
      cabinBody({ doorPrefab: "DOOR_BOARD_BROWN", doorCol: "2", windowPrefab: "WINDOW_BLUE_A" }),
    );
    expect(res.statusCode).toBe(302);
    expect(create.mock.calls[0]![1]).toEqual({
      kind: "timber",
      x: 4,
      y: 20,
      width: 6,
      depth: 1,
      roofRecipe: "steep-porch",
      roofFamily: "plank-brown",
      floors: [{ family: "log" }],
      door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
      windows: { prefab: "WINDOW_BLUE_A" },
    });
  });

  it("answers a check with the reason and the outline, and saves nothing", async () => {
    const create = vi.fn(async () => {});
    const neighbour = {
      id: "b-1",
      roomId: "room-a",
      createdBy: null,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      kind: "timber",
      x: 8,
      y: 20,
      width: 6,
      depth: 1,
      roofRecipe: "low-gable",
      roofFamily: "plank-brown",
      floors: [{ family: "log" }],
    } as StoredBuilding;
    const app = await managerApp(
      service({
        create,
        enabledFamilies: async () => CABINS,
        loadBuildings: async () => [neighbour],
      }),
    );
    const clash = (await post(app, "/buildings/check", cabinBody())).json();
    expect(clash.reason).toContain("overlaps the 6×1 building at (8,20)");
    expect(clash.shape.walls.length).toBeGreaterThan(0);
    expect(clash.shape.deck).toContainEqual([4, 20]);
    const itself = await post(app, "/buildings/check", cabinBody({ editingId: "b-1" }));
    expect(itself.json().reason).toBeNull();
    // Nothing sensible to draw when the record itself is wrong.
    const odd = (await post(app, "/buildings/check", cabinBody({ width: "7" }))).json();
    expect(odd).toEqual({ reason: 'recipe "steep-porch" needs an even width', shape: null });
    const vast = (await post(app, "/buildings/check", cabinBody({ width: "100000000" }))).json();
    expect(vast.reason).toContain("at most 100 tiles wide");
    expect(create).not.toHaveBeenCalled();
  });
});

describe("studio lifecycle (audit 2E)", () => {
  const stored = (over: Partial<StoredBuilding> = {}): StoredBuilding =>
    ({
      id: "b-1",
      roomId: "room-a",
      createdBy: "staff-player",
      createdAt: new Date("2026-08-11T00:00:00.000Z"),
      updatedAt: new Date("2026-08-11T00:00:00.000Z"),
      kind: "banded",
      x: 4,
      y: 20,
      width: 5,
      depth: 2,
      roofRecipe: "pyramid-hip",
      roofFamily: "slate-mauve",
      floors: [{ family: "brick-red" }],
      storefront: "storefront-cream",
      ...over,
    }) as StoredBuilding;

  it("records the real staff actor on create", async () => {
    const create = vi.fn(async () => {});
    const app = await managerApp(service({ create }));
    await app.inject({
      method: "POST",
      url: "/buildings/add",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody(),
    });
    expect(create).toHaveBeenCalledWith("room-a", expect.anything(), "staff-player");
  });

  it("updates in place under the same gates, excluding itself from overlap", async () => {
    const update = vi.fn(async () => {});
    const app = await managerApp(
      service({
        loadBuildings: async () => [stored(), stored({ id: "b-2", x: 14 })],
        update,
      }),
    );
    // Moving b-1 one tile east within its own old footprint: legal.
    const ok = await app.inject({
      method: "POST",
      url: "/buildings/b-1/update",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ x: "5" }),
    });
    expect(ok.statusCode).toBe(302);
    expect(update).toHaveBeenCalledWith("room-a", "b-1", expect.anything(), "staff-player");

    // Moving b-1 onto b-2: rejected by the sibling overlap.
    const clash = await app.inject({
      method: "POST",
      url: "/buildings/b-1/update",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody({ x: "14" }),
    });
    expect(clash.statusCode).toBe(400);
    expect(clash.body).toContain("overlaps the");

    const missing = await app.inject({
      method: "POST",
      url: "/buildings/b-404/update",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: addBody(),
    });
    expect(missing.statusCode).toBe(404);
  });

  it("?edit reopens the record in the studio posting to the update route", async () => {
    const app = await managerApp(service({ loadBuildings: async () => [stored()] }));
    const res = await app.inject({ method: "GET", url: "/buildings?room=room-a&edit=b-1" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('action="/manager/buildings/b-1/update"');
    expect(res.body).toContain("Editing a placed building");
  });

  it("?again reloads the saved record nudged past its own footprint", async () => {
    const app = await managerApp(service({ loadBuildings: async () => [stored()] }));
    const res = await app.inject({ method: "GET", url: "/buildings?room=room-a&again=b-1" });
    expect(res.statusCode).toBe(200);
    // restore.x = x + width = 9 rides in the studio config payload
    expect(res.body).toContain('"restore":{');
    expect(res.body).toContain('"x":9');
    expect(res.body).toContain('action="/manager/buildings/add"');
  });

  it("badges validity and attribution on rows", async () => {
    const millbrookRoom = {
      id: "room-a",
      worldId: "world-a",
      path: "maps/millbrook.wam",
      name: "Millbrook",
    };
    const app = await managerApp(
      service({
        loadRooms: async () => [millbrookRoom],
        loadRoom: async () => millbrookRoom,
        loadBuildings: async () => [
          stored({ door: { prefab: "DOOR_BOARD_BROWN", col: 1 } } as Partial<StoredBuilding>),
          stored({ id: "b-2", x: 14, roofFamily: "roof-not-enabled" }),
        ],
      }),
    );
    const res = await app.inject({ method: "GET", url: "/buildings?room=room-a" });
    expect(res.body).toContain(">will build</span>");
    expect(res.body).toContain(">will skip</span>");
    expect(res.body).toContain("staff-player");
    expect(res.body).toContain("<th>Placed by</th>");
  });
});
