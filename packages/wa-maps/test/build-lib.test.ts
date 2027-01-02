import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { NO_GAME_ROOMS } from "../src/game-rooms.ts";
import { NPC_MOVEMENT_DRIVER_GLOBAL } from "../client/npc-movement-driver-script.ts";
import { NPC_DRIVER_GLOBAL } from "../client/npc-driver-script.ts";
import {
  buildAllRooms,
  composeRoomClientScript,
  makeBuildId,
  rewritePackGeometry,
  stageDrCollection,
  stampBuildId,
  withBuildFilename,
  type RoomOut,
} from "../src/build-lib.ts";
import { assertExitsResolve, roundTripErrors } from "../src/validate.ts";
import { STAFF_OWNED_AREA_PROPERTY_TYPES, type WamArea, type WamFile } from "../src/wam.ts";
import type { ProcessedPack } from "../packs/types.ts";
import {
  TEST_ENTITY_COLLECTIONS,
  TEST_MAPS_BASE_URL,
  TEST_PLAY_BASE_URL,
} from "./runtime-fixture.ts";
import { blankPlan } from "../src/plan/edit.ts";
import { setTownSlug } from "../src/plan/map-plan.ts";
import type { GameMaps } from "../src/game-maps.ts";
import { buildBuildSandbox } from "./fixtures/legacy/source/sandbox.ts";

/**
 * Regression locks for the pure build steps extracted from build.ts (#39
 * decomposition steps 5-10). These exercise the steps directly — no DB, no
 * real dist/ — which was impossible while build.ts ran everything on import.
 */

describe("makeBuildId", () => {
  it("is deterministic given an injected clock + pid", () => {
    const id = makeBuildId(new Date("2026-03-04T05:06:07.089Z"), 255);
    expect(id).toBe("2026-03-04T05-06-07-089Z-73"); // pid 255 → base36 "73"
  });
  it("colon-and-dot-frees the timestamp so it is path-safe", () => {
    const id = makeBuildId(new Date("2026-01-02T03:04:05.006Z"), 1);
    expect(id).not.toMatch(/[:.]/);
  });
});

describe("stageDrCollection", () => {
  it("copies the pre-composed collection into dist, and fails closed when absent", () => {
    const root = mkdtempSync(join(tmpdir(), "mt-stage-"));
    const src = join(root, "assets", "mt-collection");
    const dest = join(root, "dist", "collections", "props");
    try {
      // Not composed/synced yet → fail closed (gen must not silently ship WAMs that
      // reference a collection that isn't there).
      expect(() => stageDrCollection(src, dest)).toThrow(/not composed/);

      // Composed (as it would be on a dev machine + synced) → copied whole.
      mkdirSync(join(src, "props", "rocks"), { recursive: true });
      writeFileSync(join(src, "PropCollection.json"), '{"collectionName":"World Props"}');
      writeFileSync(join(src, "props", "rocks", "BONE_PILE.png"), "png");
      stageDrCollection(src, dest);
      expect(existsSync(join(dest, "PropCollection.json"))).toBe(true);
      expect(existsSync(join(dest, "props", "rocks", "BONE_PILE.png"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stages only captured prop bytes without reopening the live source tree", () => {
    const root = mkdtempSync(join(tmpdir(), "mt-stage-snapshot-"));
    const dest = join(root, "dist", "collections", "props");
    try {
      stageDrCollection(
        "/source/tree/must-not-be-opened",
        dest,
        new Map([
          ["PropCollection.json", Buffer.from('{"captured":true}\n')],
          ["props/fixture.png", Buffer.from("captured-png")],
        ]),
      );

      expect(readFileSync(join(dest, "PropCollection.json"), "utf8")).toBe('{"captured":true}\n');
      expect(readFileSync(join(dest, "props", "fixture.png"), "utf8")).toBe("captured-png");
      expect(() =>
        stageDrCollection(
          "/unused",
          join(root, "unsafe"),
          new Map([
            ["PropCollection.json", Buffer.from("{}")],
            ["../escape.png", Buffer.from("bad")],
          ]),
        ),
      ).toThrow(/unsafe path/u);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("stampBuildId", () => {
  it("creates map-storage-safe physical asset names", () => {
    expect(withBuildFilename("tilesets/terrain.png", "build-1")).toBe(
      "tilesets/terrain.build-1.png",
    );
    expect(withBuildFilename("npc-driver.v2.js", "build-1")).toBe("npc-driver.v2.build-1.js");
    expect(() => withBuildFilename("terrain.png?version=old", "build-1")).toThrow(/query/);
  });

  it("appends the buildId property to every room's tmj", () => {
    const rooms: RoomOut[] = [
      { path: "a", tmj: { properties: [] }, wam: {} },
      { path: "b", tmj: {}, wam: {} }, // no properties array yet
    ];
    stampBuildId(rooms, "BID-1");
    for (const r of rooms) {
      const props = (r.tmj as { properties: { name: string; value: string }[] }).properties;
      expect(props).toContainEqual({
        name: "buildId",
        type: "string",
        value: "BID-1",
      });
    }
  });

  it("versions the WAM map and every mutable tileset URL with the same build id", () => {
    const room: RoomOut = {
      path: "demo/test",
      wam: { mapUrl: "./test.tmj" },
      tmj: {
        properties: [{ name: "script", type: "string", value: "test.js" }],
        tilesets: [{ image: "tilesets/terrain.png" }, { image: "tilesets/props.png" }],
      },
    };

    stampBuildId([room], "BID-2");

    expect((room.wam as { mapUrl: string }).mapUrl).toBe("./test.tmj?v=BID-2");
    expect(
      (room.tmj as { properties: { name: string; value: string }[] }).properties.find(
        (property) => property.name === "script",
      )?.value,
    ).toBe("test.BID-2.js");
    expect((room.tmj as { tilesets: { image: string }[] }).tilesets).toEqual([
      { image: "tilesets/terrain.BID-2.png" },
      { image: "tilesets/props.BID-2.png" },
    ]);
  });
});

describe("rewritePackGeometry", () => {
  it("does not let an already-extruded pack bypass source policy", () => {
    const already = {
      pack: { name: "already", extruded: true, tileWidth: 32, tileHeight: 32 },
      source: { image: "bogus/not-cataloged.png", tileSize: 16 },
    } as unknown as ProcessedPack;

    expect(() => rewritePackGeometry([already])).toThrow(/not under assets/);
  });

  it("remains idempotent for an allowed pack with shipped geometry", () => {
    const already = {
      pack: { name: "already", extruded: true, tileWidth: 32, tileHeight: 32 },
      source: {
        image: "/repo/assets/home-objects/objects.png",
        tileSize: 32,
      },
    } as unknown as ProcessedPack;

    expect(() => rewritePackGeometry([already])).not.toThrow();
    expect(already.pack.tileWidth).toBe(32);
  });

  it("rejects an already-extruded pack with inconsistent shipped geometry", () => {
    const malformed = {
      pack: { name: "malformed", extruded: true, tileWidth: 16, tileHeight: 16 },
      source: {
        image: "/repo/assets/home-objects/objects.png",
        tileSize: 32,
      },
    } as unknown as ProcessedPack;

    expect(() => rewritePackGeometry([malformed])).toThrow(
      /extruded pack "malformed" emits 16x16px tiles, expected 32x32px/,
    );
  });
});

/** Layer names including those nested in the "above" group. */
function flattenLayerNames(layer: { name: string; type: string; layers?: unknown[] }): string[] {
  if (layer.type === "group" && Array.isArray(layer.layers)) {
    return layer.layers.flatMap((child) =>
      flattenLayerNames(child as { name: string; type: string; layers?: unknown[] }),
    );
  }
  return [layer.name];
}

describe("buildAllRooms", () => {
  setTownSlug("millbrook");
  const town = {
    ...blankPlan("Town", 30, 20),
    areas: [{ name: "way-out", x: 4, y: 5, w: 2, h: 1, exit: { url: "./lobby/module-lobby.wam" } }],
  };
  const options = {
    playBaseUrl: TEST_PLAY_BASE_URL,
    mapsBaseUrl: TEST_MAPS_BASE_URL,
    viewerUrl: "https://app.example.com/characters",
    modules: [],
    legacy: false,
  };
  const production = buildAllRooms({ ...options, town });
  const built = buildAllRooms({ ...options, town, diagnostics: true });
  const paths = built.rooms.map(({ path }) => path);
  const graphRooms = built.rooms as { path: string; wam: WamFile }[];
  const game = (rooms: GameMaps["rooms"]): GameMaps => ({
    world: {
      schemaVersion: "world-spec@1",
      id: "fixture",
      name: "Fixture",
      profiles: [],
      hubs: [],
      components: [],
      rooms: [],
    },
    town: () => [],
    rooms,
    inEveryRoom: { ...NO_GAME_ROOMS, town: "millbrook" },
    placedProps: {},
    overlayOptions: () => ({}),
  });

  it("emits zero rooms without a game or supplied town, including with the former legacy flag", () => {
    for (const legacy of [false, true]) {
      const empty = buildAllRooms({ ...options, legacy });
      expect(empty.rooms).toEqual([]);
      expect(empty.galleryLegend).toEqual({});
    }
    expect(buildAllRooms({ ...options, game: game(() => []) }).rooms).toEqual([]);
  });

  it("emits only a supplied town and generic utility rooms in production", () => {
    expect(production.rooms.map(({ path }) => path)).toEqual([
      "millbrook",
      "lobby/module-lobby",
      "lobby/lounge",
    ]);
    expect(production.galleryLegend).toEqual({});
    for (const legacy of [false, true]) {
      const normal = buildAllRooms({ ...options, town, legacy });
      expect(normal.rooms.map(({ path }) => path)).not.toContain("sandbox/build-sandbox");
      expect(normal.rooms.map(({ path }) => path)).not.toContain("hub/settlement");
      expect(normal.rooms.map(({ path }) => path)).not.toContain("demo/outpost");
      expect(normal.rooms.some(({ path }) => /^(test|zoo|demo)\//u.test(path))).toBe(false);
    }
  });

  it("emits isolated proof rooms and galleries only for an explicit diagnostic build", () => {
    for (const path of [
      "test/generator-test",
      "test/spatial-bot",
      "zoo/lobby",
      "zoo/buildings",
      "zoo/composition",
      "zoo/depth",
      "zoo/elevation",
    ])
      expect(paths).toContain(path);
    expect(paths).not.toContain("sandbox/build-sandbox");
    expect(paths).not.toContain("hub/settlement");
    expect(paths).not.toContain("demo/outpost");
    expect(Array.isArray(built.lobby.doors)).toBe(true);
    expect(Object.keys(built.galleryLegend).length).toBeGreaterThan(0);
  });

  it("passes saved placements and the legacy choice to a game without modifying them", () => {
    const roomBuildings = {
      "sandbox/build-sandbox": [
        {
          kind: "banded" as const,
          x: 3,
          y: 14,
          width: 5,
          depth: 2,
          roofRecipe: "pyramid-hip" as const,
          roofFamily: "slate-mauve",
          floors: [{ family: "brick-red" }],
          storefront: "storefront-cream",
        },
      ],
    };
    const before = structuredClone(roomBuildings);
    const rooms = vi.fn(
      ({ entityCollections, roomBuildings }: Parameters<GameMaps["rooms"]>[0]) => {
        const room = buildBuildSandbox({
          lobbyUrl: "../lobby/module-lobby.wam",
          entityCollections,
          buildings: roomBuildings["sandbox/build-sandbox"],
        });
        return [{ path: "sandbox/build-sandbox", ...room }];
      },
    );
    const supplied = buildAllRooms({
      ...options,
      town,
      game: game(rooms),
      roomBuildings,
      legacy: true,
    });
    expect(rooms).toHaveBeenCalledWith({
      entityCollections: TEST_ENTITY_COLLECTIONS,
      viewerUrl: options.viewerUrl,
      roomBuildings,
      legacy: true,
    });
    expect(roomBuildings).toEqual(before);
    const sandbox = supplied.rooms.find(({ path }) => path === "sandbox/build-sandbox")!;
    expect(sandbox).toBeDefined();
    const wam = sandbox.wam as WamFile;
    const plots = wam.areas.flatMap(({ properties }) =>
      properties.filter(({ type }) => type === "personalAreaPropertyData"),
    );
    expect(plots).toHaveLength(6);
    expect(plots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ownerId: null, accessClaimMode: "dynamic" }),
      ]),
    );
    const layerNames = (
      sandbox.tmj as { layers: { name: string; type: string; layers?: unknown[] }[] }
    ).layers.flatMap(flattenLayerNames);
    expect(layerNames.some((name) => name.startsWith("structures@"))).toBe(true);
  });

  it("emits no staff-owned focus or group-control area properties", () => {
    const forbidden = new Set<string>(STAFF_OWNED_AREA_PROPERTY_TYPES);
    expect(
      graphRooms.flatMap(({ path, wam }) =>
        wam.areas.flatMap((area) =>
          area.properties
            .filter(({ type }) => forbidden.has(type))
            .map(({ type }) => `${path}:${area.name}:${type}`),
        ),
      ),
    ).toEqual([]);
  });

  it("keeps unique room paths, collection URLs and round-trip exits in the diagnostic fixture", () => {
    expect(new Set(paths).size).toBe(paths.length);
    for (const room of built.rooms)
      expect((room.wam as WamFile).entityCollections).toEqual(TEST_ENTITY_COLLECTIONS);
    expect(() => assertExitsResolve(graphRooms)).not.toThrow();
    expect(roundTripErrors(graphRooms, "lobby/module-lobby")).toEqual([]);
  });

  it("rejects dangling and one-way mutations of the explicit diagnostic graph", () => {
    const exit = (name: string, url: string): WamArea => ({
      id: name,
      name,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      visible: true,
      properties: [{ id: `${name}-exit`, type: "exit", url }],
    });
    const dangling = structuredClone(graphRooms);
    dangling
      .find(({ path }) => path === "lobby/module-lobby")!
      .wam.areas.push(exit("dangling", "./missing-room.wam"));
    expect(() => assertExitsResolve(dangling)).toThrow(/missing-room/u);
    const oneWay = structuredClone(graphRooms);
    const lobby = oneWay.find(({ path }) => path === "lobby/module-lobby")!;
    lobby.wam.areas.push(exit("one-way", "./graph-test-trap.wam"));
    const wam = structuredClone(lobby.wam);
    wam.mapUrl = "./graph-test-trap.tmj";
    wam.areas = [];
    oneWay.push({ path: "lobby/graph-test-trap", wam });
    expect(() => assertExitsResolve(oneWay)).not.toThrow();
    expect(roundTripErrors(oneWay, "lobby/module-lobby")).toEqual([
      expect.stringMatching(/graph-test-trap.*one-way trap/u),
    ]);
  });

  it("keeps the diagnostic spatial-bot range isolated from ambient audio", () => {
    const spatial = built.rooms.find(({ path }) => path === "test/spatial-bot")?.wam as WamFile;
    expect(spatial).toMatchObject({ vendor: { manytowns: { voiceMode: "roomSpatial" } } });
    expect(
      spatial.areas
        .flatMap(({ properties }) => properties)
        .some(({ type }) => type === "extensionModule"),
    ).toBe(false);
  });
});

describe("composeRoomClientScript (player-facing room scripts)", () => {
  const chatPanelUrl = "https://app.example.com/chat/panel";

  it("composes the movement driver before the chat panel opener in an ordinary room", () => {
    const s = composeRoomClientScript("demo/mainstreet", {
      lobbyDoors: [],
      game: NO_GAME_ROOMS,
      chatPanelUrl,
    });
    expect(s).toContain(NPC_MOVEMENT_DRIVER_GLOBAL);
    expect(s).not.toContain(NPC_DRIVER_GLOBAL);
    expect(s).toContain("/chat/panel");
    expect(s).toContain("openCoWebSite");
    expect(s.indexOf(NPC_MOVEMENT_DRIVER_GLOBAL)).toBeLessThan(s.indexOf("const CHAT_PANEL_URL"));
  });

  it("keeps the movement driver in the hermetic build without adding the panel", () => {
    const script = composeRoomClientScript("demo/mainstreet", {
      lobbyDoors: [],
      game: NO_GAME_ROOMS,
    });
    expect(script).toContain(NPC_MOVEMENT_DRIVER_GLOBAL);
    expect(script).not.toContain(NPC_DRIVER_GLOBAL);
    expect(script).not.toContain("openCoWebSite");
  });

  it("composes the lobby door script, movement driver, and panel opener", () => {
    const lobbyOnly = composeRoomClientScript("lobby/module-lobby", {
      lobbyDoors: [],
      game: NO_GAME_ROOMS,
    });
    const lobbyPlusPanel = composeRoomClientScript("lobby/module-lobby", {
      lobbyDoors: [],
      game: NO_GAME_ROOMS,
      chatPanelUrl,
    });
    expect(lobbyOnly).toContain("const DOORS =");
    expect(lobbyOnly).toContain(NPC_MOVEMENT_DRIVER_GLOBAL);
    expect(lobbyOnly).not.toContain(NPC_DRIVER_GLOBAL);
    expect(lobbyOnly).not.toContain("/chat/panel");
    expect(lobbyPlusPanel).toContain("/chat/panel");
    expect(lobbyPlusPanel.indexOf("const DOORS =")).toBeLessThan(
      lobbyPlusPanel.indexOf(NPC_MOVEMENT_DRIVER_GLOBAL),
    );
    expect(lobbyPlusPanel.indexOf(NPC_MOVEMENT_DRIVER_GLOBAL)).toBeLessThan(
      lobbyPlusPanel.indexOf("const CHAT_PANEL_URL"),
    );
  });

  it("composes Millbrook's NPC runtime before the chat panel opener", () => {
    const npcOnly = composeRoomClientScript("millbrook", { lobbyDoors: [], game: NO_GAME_ROOMS });
    const composed = composeRoomClientScript("millbrook", {
      lobbyDoors: [],
      game: NO_GAME_ROOMS,
      chatPanelUrl,
    });

    expect(npcOnly).toContain('const NPCS_URL = "/chat/npcs.json"');
    expect(npcOnly).toContain(NPC_MOVEMENT_DRIVER_GLOBAL);
    expect(npcOnly).not.toContain(NPC_DRIVER_GLOBAL);
    expect(npcOnly).not.toContain("openCoWebSite");
    expect(composed).toContain('const NPCS_URL = "https://app.example.com/chat/npcs.json"');
    expect(composed).toContain("openCoWebSite");
    expect(composed.indexOf("const NPCS_URL")).toBeLessThan(
      composed.indexOf(NPC_MOVEMENT_DRIVER_GLOBAL),
    );
    expect(composed.indexOf(NPC_MOVEMENT_DRIVER_GLOBAL)).toBeLessThan(
      composed.indexOf("const CHAT_PANEL_URL"),
    );
  });
});
