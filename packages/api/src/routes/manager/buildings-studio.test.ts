import { afterEach, describe, expect, it, vi } from "vitest";
import { buildingWindowLayout, shopWindows } from "@manytowns/wa-maps/packs/building-bands.ts";
import type { ApiConfig } from "../../config.ts";
import {
  clearStudioTmjCache,
  fetchRoomRender,
  resolveRoomTilesetImage,
  studioConfigPayload,
  STUDIO_MAX_UPPER_FLOORS,
} from "./buildings-studio-data.ts";
import { renderBuildingsPage } from "./buildings-page.ts";
import type { BuildingRoom, StoredBuilding } from "./buildings.ts";

/**
 * The Buildings studio's server half: the config payload the client script
 * boots from, the room-map projection (including its SSRF refusal), and the
 * studio markup contract the script depends on. The interactive behavior
 * itself was verified against a real browser via the preview:pages gallery.
 */

const room: BuildingRoom = {
  id: "room-a",
  worldId: "world-a",
  path: "maps/settlement/mainstreet.wam",
  name: "Main Street",
};

const ENABLED = new Set([
  "roof:slate-mauve",
  "roof:shingle-rust",
  "wall:brick-red",
  "wall:brick-rose",
  "storefront:storefront-cream",
]);

const placed: StoredBuilding = {
  id: "b-1",
  roomId: room.id,
  createdBy: "staff-player",
  createdAt: new Date("2026-08-11T00:00:00.000Z"),
  updatedAt: new Date("2026-08-11T00:00:00.000Z"),
  kind: "banded",
  x: 3,
  y: 4,
  width: 5,
  depth: 3,
  roofRecipe: "pyramid-hip",
  roofFamily: "slate-mauve",
  floors: [{ family: "brick-red" }],
};

describe("studio config payload", () => {
  it("filters families to the world's enabled set and carries atlas rects", () => {
    const payload = studioConfigPayload(room.id, room.path, [placed], ENABLED);
    expect(payload.families.wall.map((f) => f.id)).toEqual(["brick-red", "brick-rose"]);
    expect(payload.families.storefront.map((f) => f.id)).toEqual(["storefront-cream"]);
    // Disabled families never reach the client.
    for (const list of Object.values(payload.families)) {
      for (const family of list) {
        expect(
          ENABLED.has(`roof:${family.id}`) ||
            ENABLED.has(`wall:${family.id}`) ||
            ENABLED.has(`storefront:${family.id}`),
        ).toBe(true);
      }
    }
    // The generated atlas indexes every enabled family we ship.
    expect(payload.families.wall.every((f) => f.rect)).toBe(true);
  });

  it("exposes only placeable recipes and the grammar's real constraints", () => {
    const payload = studioConfigPayload(room.id, room.path, [], ENABLED);
    expect(payload.constraints.recipes.map((r) => r.id)).toEqual([
      "pyramid-hip",
      "long-ridge",
      "steep-hip",
      "steep-hip-dormers",
      "side-gable",
      "side-gable-dormers",
    ]);
    expect(payload.constraints.mansardMinWidth).toBe(7);
    expect(payload.constraints.maxUpperFloors).toBe(STUDIO_MAX_UPPER_FLOORS);
  });

  it("projects placements for the map and threads the P10 restore record", () => {
    const payload = studioConfigPayload(room.id, room.path, [placed], ENABLED, {
      kind: "banded",
      x: 9,
    });
    expect(payload.placements).toEqual([
      {
        kind: "banded",
        x: 3,
        y: 4,
        width: 5,
        depth: 3,
        roofRecipe: "pyramid-hip",
        roofFamily: "slate-mauve",
        floors: ["brick-red"],
      },
    ]);
    expect(payload.restore).toEqual({ kind: "banded", x: 9 });
  });

  it("serves the facade-door catalog with real prefab dimensions and swatch rects", () => {
    const payload = studioConfigPayload(room.id, room.path, [], ENABLED);
    expect(payload.doors.length).toBeGreaterThan(20);
    const board = payload.doors.find((d) => d.name === "DOOR_BOARD_BROWN");
    expect(board).toMatchObject({ name: "DOOR_BOARD_BROWN", w: 1, h: 2 });
    expect(board?.rect).toBeDefined();
    const double = payload.doors.find((d) => d.name === "DOOR_DOUBLE_ARCHED_DARK");
    expect(double?.w).toBe(2);
  });

  it("serves the window-style catalog with dimensions and swatch rects", () => {
    const payload = studioConfigPayload(room.id, room.path, [], ENABLED);
    expect(payload.windows.length).toBeGreaterThan(50);
    const blue = payload.windows.find((w) => w.name === "WINDOW_BLUE_A");
    expect(blue).toMatchObject({ name: "WINDOW_BLUE_A", w: 1, h: 2 });
    expect(blue?.rect).toBeDefined();
  });

  it("offers cabins, and sends a placed one's outline", () => {
    const cabin: StoredBuilding = {
      ...placed,
      kind: "timber",
      width: 10,
      roofRecipe: "pavilion",
      roofFamily: "plank-brown",
      floors: [{ family: "log" }],
    };
    const payload = studioConfigPayload(
      room.id,
      room.path,
      [cabin, placed],
      new Set([...ENABLED, "roof:plank-brown", "wall:log"]),
    );
    expect(payload.families.timberRoof.map((f) => f.id)).toEqual(["plank-brown"]);
    expect(payload.families.timberWall.map((f) => f.id)).toEqual(["log"]);
    // Cabin materials keep out of the brick pickers.
    expect(payload.families.roof.map((f) => f.id)).toEqual(["slate-mauve"]);
    expect(payload.constraints.timber.find((r) => r.id === "pavilion")).toMatchObject({
      walls: false,
      evenWidth: true,
    });
    expect(payload.placements[0]?.shape?.roof.length).toBeGreaterThan(0);
    expect(payload.placements[1]?.shape).toBeUndefined();
  });

  it("threads a placement's door and windows onto the map payload", () => {
    const payload = studioConfigPayload(
      room.id,
      room.path,
      [
        {
          ...placed,
          door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
          windows: { prefab: "WINDOW_BLUE_A" },
        },
      ],
      ENABLED,
    );
    expect(payload.placements[0]?.door).toEqual({ prefab: "DOOR_BOARD_BROWN", col: 2 });
    expect(payload.placements[0]?.windows).toEqual({ prefab: "WINDOW_BLUE_A" });
  });

  it("carries the compiler's real stamp metrics for the frontage ghost", () => {
    const payload = studioConfigPayload(room.id, room.path, [], ENABLED);
    expect(payload.stamp.rowsPerFloor).toBe(3);
    expect(payload.stamp.storefrontRows).toBe(3);
    expect(payload.stamp.roofRows["pyramid-hip"]).toEqual({ rows: 3, finial: true });
    expect(payload.stamp.roofRows["long-ridge"]).toEqual({ rows: 3, finial: false });
    expect(payload.stamp.roofRows["steep-hip"]).toEqual({ rows: 4, finial: false });
    // Its lowest row lies over the wall's top one.
    expect(payload.stamp.roofRows["side-gable"]).toEqual({ rows: 3, finial: false });
    expect(payload.stamp.mansardRoofRows).toBe(5);
  });

  it("places the preview's windows by the same rules as the map build", () => {
    const html = renderBuildingsPage([room], room, [], ENABLED, {});
    const source = html.slice(
      html.indexOf("function windowColumns("),
      html.indexOf("// ---- canvas helpers"),
    );
    const { stamp } = studioConfigPayload(room.id, room.path, [], ENABLED);
    const page = new Function("CONFIG", `${source};return {windowLayout,shopWindows};`)({
      stamp,
    }) as {
      windowLayout: (...args: unknown[]) => { col: number; rowsUp: number }[];
      shopWindows: typeof shopWindows;
    };
    for (let width = 4; width <= 24; width++) {
      const doors = [undefined, ...Array.from({ length: width - 1 }, (_, col) => col)].flatMap(
        (col) => (col === undefined ? [undefined] : [1, 2].map((w) => ({ col, w }))),
      );
      for (const door of doors) {
        expect(page.shopWindows(width, door)).toEqual(shopWindows(width, door));
        for (const window of [1, 2, 3].map((w) => ({ w, h: w === 3 ? 3 : 2 }))) {
          for (const storefront of [false, true]) {
            const drawn = page.windowLayout(width, 2, storefront, window.w, window.h, door);
            expect(drawn.map(({ col, rowsUp }) => ({ col, rowsUp }))).toEqual(
              buildingWindowLayout({
                width,
                wallFloors: 2,
                storefront,
                window,
                ...(door ? { door } : {}),
              }),
            );
          }
        }
      }
    }
  });
});

describe("room-map render", () => {
  const config = { internalMapStorageUrl: "http://map-storage:3000" } as ApiConfig;

  afterEach(() => {
    vi.unstubAllGlobals();
    clearStudioTmjCache();
  });

  function stubFetch(routes: Record<string, unknown>): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        for (const [suffix, body] of Object.entries(routes)) {
          if (url.endsWith(suffix)) {
            if (body instanceof Response) return body.clone();
            return new Response(JSON.stringify(body), { status: 200 });
          }
        }
        return new Response("not found", { status: 404 });
      }),
    );
  }

  // Layers nested in a Tiled GROUP — the live mainstreet map does this, and a
  // top-level-only walk (the v1 bug) sees none of them.
  const tmj = (over: Record<string, unknown> = {}) => ({
    width: 3,
    height: 2,
    tilewidth: 32,
    tileheight: 32,
    layers: [
      {
        type: "group",
        name: "world",
        layers: [
          { type: "tilelayer", name: "floor", data: [1, 1, 0, 1, 1, 1] },
          { type: "tilelayer", name: "furniture", data: [0, 5, 0, 0, 0, 0] },
        ],
      },
      { type: "tilelayer", name: "collisions", data: [0, 0, 0, 9, 0, 0] },
      { type: "objectgroup", name: "objects" },
    ],
    tilesets: [
      {
        firstgid: 1,
        image: "tilesets/terrain.png",
        columns: 8,
        tilewidth: 32,
        tileheight: 32,
        margin: 1,
        spacing: 2,
      },
      { firstgid: 65, source: "external.tsx" },
      { firstgid: 99, image: "tilesets/evil.svg", columns: 4 },
    ],
    ...over,
  });

  it("flattens grouped layers, reduces tones, and hands out tileset handles", async () => {
    stubFetch({
      "/maps/settlement/mainstreet.wam": { mapUrl: "mainstreet.tmj" },
      "/maps/settlement/mainstreet.tmj": tmj(),
    });
    const render = await fetchRoomRender(config, room.path);
    expect(render).not.toBeNull();
    expect(render?.cols).toBe(3);
    expect(render?.rows).toBe(2);
    expect(render?.tileWidth).toBe(32);
    // Grouped layers included, object layers skipped, draw order preserved.
    expect(render?.layers.map((l) => l.name)).toEqual(["floor", "furniture", "collisions"]);
    // floor→1, floor+furniture→2, collision layer→3, nothing→0.
    expect(render?.tones).toBe("120311");
    // Only embedded .png tilesets survive; handles carry no internal paths.
    // The anti-bleed gutters ride along — ignoring them skews every source
    // rect by 2px per column/row (the live mainstreet symptom).
    expect(render?.tilesets).toEqual([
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
    expect(JSON.stringify(render)).not.toContain("tilesets/terrain.png");
  });

  it("refuses a WAM whose mapUrl leaves the internal origin", async () => {
    stubFetch({
      "/maps/settlement/mainstreet.wam": { mapUrl: "https://evil.example/exfil.tmj" },
    });
    expect(await fetchRoomRender(config, room.path)).toBeNull();
  });

  it("fails soft on bad paths, oversize dims, and fetch errors", async () => {
    expect(await fetchRoomRender(config, "maps/../.env")).toBeNull();
    expect(await fetchRoomRender(config, "not-a-map")).toBeNull();
    stubFetch({
      "/maps/settlement/other.wam": { mapUrl: "other.tmj" },
      "/maps/settlement/other.tmj": tmj({ width: 9999 }),
    });
    expect(await fetchRoomRender(config, "maps/settlement/other.wam")).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("down");
      }),
    );
    expect(await fetchRoomRender(config, "maps/settlement/down.wam")).toBeNull();
  });

  it("streams a tileset image only from the internal origin", async () => {
    const png = new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { "content-type": "image/png", "content-length": "4" },
    });
    stubFetch({
      "/maps/settlement/art.wam": { mapUrl: "art.tmj" },
      "/maps/settlement/art.tmj": tmj(),
      "/maps/settlement/tilesets/terrain.png": png,
    });
    const ok = await resolveRoomTilesetImage(config, "maps/settlement/art.wam", 0);
    expect(ok).not.toBeNull();
    expect(await resolveRoomTilesetImage(config, "maps/settlement/art.wam", 5)).toBeNull();
    expect(await resolveRoomTilesetImage(config, "maps/settlement/art.wam", -1)).toBeNull();
  });
});

describe("studio page markup", () => {
  it("renders the studio shell, config island, and synced hidden form", () => {
    const html = renderBuildingsPage([room], room, [placed], ENABLED, {});
    expect(html).toContain('id="studio"');
    expect(html).toContain('id="studio-elev"');
    expect(html).toContain('id="studio-map"');
    expect(html).toContain('id="studio-config"');
    // The hidden form speaks the unchanged legacy contract.
    for (const name of [
      "roomId",
      "kind",
      "roofRecipe",
      "roofFamily",
      "roofFamilyMansard",
      "x",
      "y",
      "width",
      "depth",
      "storefront",
    ]) {
      expect(html).toContain(`name="${name}"`);
    }
    expect(html).toContain('action="/manager/buildings/add"');
    // The config island carries the room's placements for the map render.
    const island = html.match(
      /<script type="application\/json" id="studio-config">(.*?)<\/script>/s,
    );
    expect(island).toBeTruthy();
    const payload = JSON.parse(island?.[1] ?? "{}") as { placements: unknown[]; roomId: string };
    expect(payload.roomId).toBe(room.id);
    expect(payload.placements).toHaveLength(1);
    // No-JS staff keep the legacy form.
    expect(html).toContain("<noscript>");
    // The audit table + guarded delete survive below the studio.
    expect(html).toContain("data-confirm=");
  });

  it("threads the rejected submission into the island (P10)", () => {
    const html = renderBuildingsPage([room], room, [], ENABLED, {
      error: "Can't place that building — mansard needs width ≥ 7 (got 5).",
      restore: {
        kind: "mansard",
        x: 4,
        y: 5,
        width: 5,
        depth: 3,
        roofFamily: "shingle-rust",
        floors: [{ family: "brick-red" }],
      },
    });
    expect(html).toContain("err-note");
    const island = html.match(
      /<script type="application\/json" id="studio-config">(.*?)<\/script>/s,
    );
    const payload = JSON.parse(island?.[1] ?? "{}") as {
      restore?: { kind: string; width: number };
    };
    expect(payload.restore?.kind).toBe("mansard");
    expect(payload.restore?.width).toBe(5);
  });

  it("points at Materials when no wall families are enabled", () => {
    const html = renderBuildingsPage([room], room, [], new Set<string>(), {});
    expect(html).toContain("/manager/materials");
    expect(html).not.toContain('id="studio-config"');
  });
});
