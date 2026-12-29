import { describe, expect, it } from "vitest";
import { PROPS } from "../packs/prop-prefabs.ts";
import { MODULE_DOORS } from "../src/module-doors.ts";
import { slugToDistPath } from "../src/paths.ts";
import { buildAntechamber, slugBasename } from "../src/rooms/antechamber.ts";
import { buildLounge, loungePlan } from "../src/rooms/lounge.ts";
import { buildModuleLobby } from "../src/rooms/module-lobby.ts";
import { collisionWarnings, lintTmj, reachabilityErrors, validateWam } from "../src/validate.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";
import type { WamFile } from "../src/wam.ts";
import { TEST_ENTITY_COLLECTIONS } from "./runtime-fixture.ts";

const MODULES = [
  {
    name: "Wave 1: The Listening Station",
    description: "Static answers back.",
    slug: "maps/modules/wave1-listening-station.wam",
  },
  {
    name: "Wave 2: Grave Silence",
    description: null,
    slug: "maps/modules/wave2-grave-silence.wam",
  },
];

function collisionLayers(tmj: TmjMap): TmjTileLayer[] {
  return tmj.layers
    .flatMap((layer) => (layer.type === "group" ? layer.layers : [layer]))
    .filter(
      (layer): layer is TmjTileLayer => layer.type === "tilelayer" && layer.name === "collisions",
    );
}

describe("slug conventions", () => {
  it("should map slugs to dist paths under the upload directory", () => {
    expect(slugToDistPath("maps/modules/wave1.wam")).toBe("modules/wave1");
  });

  it("should reject slugs outside maps/ or without .wam", () => {
    expect(() => slugToDistPath("modules/wave1.wam")).toThrow(/maps\//);
    expect(() => slugToDistPath("maps/modules/wave1.tmj")).toThrow(/maps\//);
  });

  it("should derive tag basenames consistently with the api", () => {
    expect(slugBasename("maps/modules/wave1-listening-station.wam")).toBe(
      "wave1-listening-station",
    );
  });
});

/** The finished map stands in a margin, so ask where the way out landed. */
function doorway(tmj: TmjMap, wam: WamFile): { x: number; y: number } {
  const door = wam.areas.find(({ name }) => name === "door-out")!;
  return { x: door.x / tmj.tilewidth, y: door.y / tmj.tileheight };
}

const exitUrls = (wam: WamFile) =>
  wam.areas
    .flatMap((area) => area.properties)
    .flatMap((property) =>
      property.type === "exit" ? [(property as unknown as { url: string }).url] : [],
    );

describe("module room", () => {
  const { tmj, wam } = buildAntechamber(MODULES[0]!, {
    lobbyUrl: "../lobby/module-lobby.wam",
    entityCollections: TEST_ENTITY_COLLECTIONS,
  });

  it("should pass validation and leave every corner reachable", () => {
    expect(lintTmj(tmj)).toEqual([]);
    expect(validateWam(wam)).toEqual([]);
    expect(reachabilityErrors(tmj, wam)).toEqual([]);
    expect(collisionWarnings(tmj)).toEqual([]);
  });

  it("should exit only to the lobby", () => {
    expect(exitUrls(wam)).toEqual(["../lobby/module-lobby.wam"]);
  });

  it("should open its walls only at the doorway", () => {
    const layers = collisionLayers(tmj);
    expect(layers).toHaveLength(1);
    const { x, y } = doorway(tmj, wam);
    const solid = [-1, 0, 1, 2].map((dx) => layers[0]!.data[y * tmj.width + x + dx] !== 0);
    expect(solid).toEqual([true, false, false, true]);
  });

  it("should carry the module name as mapName", () => {
    const name = tmj.properties?.find((p) => p.name === "mapName");
    expect(name?.value).toBe(MODULES[0]!.name);
  });
});

describe("the Lounge", () => {
  it("should be a valid room whose way out leads to town", () => {
    const { tmj, wam } = buildLounge({
      townUrl: "../millbrook.wam",
      entityCollections: TEST_ENTITY_COLLECTIONS,
    });
    expect(lintTmj(tmj)).toEqual([]);
    expect(validateWam(wam)).toEqual([]);
    expect(reachabilityErrors(tmj, wam)).toEqual([]);
    expect(exitUrls(wam)).toEqual(["../millbrook.wam"]);
  });

  it("should keep the spots free that games use by position", () => {
    const { width, height, pieces, areas } = loungePlan();
    expect([width, height]).toEqual([19, 13]);
    expect(areas).toEqual([{ name: "game-table", x: 11, y: 5, w: 7, h: 6 }]);
    const taken = (x: number, y: number) =>
      pieces.some(({ prefab, x: left, y: base }) => {
        const { w, h } = PROPS[prefab]!;
        return x >= left && x < left + w && y <= base && y > base - h;
      });
    // The wall right of the stove with the floor before it, and the left edge of the game table.
    for (const x of [10, 11, 12, 13, 14]) expect(taken(x, 2)).toBe(false);
    for (const x of [11, 12, 13, 14]) for (const y of [3, 4]) expect(taken(x, y)).toBe(false);
    for (const y of [7, 8, 9]) expect(taken(11, y)).toBe(false);
  });
});

describe("module lobby", () => {
  const { tmj, wam, doors } = buildModuleLobby(MODULE_DOORS, {
    townUrl: "../millbrook.wam",
    entityCollections: TEST_ENTITY_COLLECTIONS,
  });

  it("should pass validation", () => {
    expect(lintTmj(tmj)).toEqual([]);
    expect(validateWam(wam)).toEqual([]);
    expect(reachabilityErrors(tmj, wam)).toEqual([]);
    expect(collisionWarnings(tmj)).toEqual([]);
  });

  it("should put an area in front of every door, and lead only to town", () => {
    expect(doors.map(({ door }) => door)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const floorLayer = tmj.layers.find((l) => l.type === "objectgroup" && l.name === "floorLayer");
    if (floorLayer?.type !== "objectgroup") throw new Error("no floorLayer");
    for (const { sensor, x, y } of doors) {
      const area = floorLayer.objects.find(({ name }) => name === sensor)!;
      expect(area.x + area.width / 2).toBe(x);
      expect(area.y - y).toBe(2 * tmj.tileheight);
    }
    // The schedule decides who goes through a door, so a door is not a way out.
    expect(exitUrls(wam)).toEqual(["../millbrook.wam"]);
  });

  it("should board up the spare doors on layers of their own", () => {
    const boarded = doors.flatMap(({ door, boards }) => (boards ? [{ door, boards }] : []));
    expect(boarded).toEqual([
      { door: 7, boards: "boards-7" },
      { door: 8, boards: "boards-8" },
    ]);
    for (const { boards } of boarded) {
      const layer = tmj.layers.find(({ name }) => name === boards);
      if (layer?.type !== "tilelayer") throw new Error(`no ${boards}`);
      expect(layer.data.filter(Boolean)).toHaveLength(2);
    }
  });

  it("should reference the emitted script by map property", () => {
    const script = tmj.properties?.find((p) => p.name === "script");
    expect(script?.value).toBe("module-lobby.js");
  });

  it("should include the explicitly captured editor prop collections", () => {
    expect(wam.entityCollections).toEqual(TEST_ENTITY_COLLECTIONS);
  });

  it("should stay a full room with few doors", () => {
    const small = buildModuleLobby(MODULES, {
      townUrl: "../millbrook.wam",
      entityCollections: TEST_ENTITY_COLLECTIONS,
    });
    expect(small.doors).toHaveLength(2);
    expect(lintTmj(small.tmj)).toEqual([]);
    expect(reachabilityErrors(small.tmj, small.wam)).toEqual([]);
  });
});

describe("the zoo (composition halls)", () => {
  // The hub/outpost integration tests retired with those rooms (gated behind
  // BUILD_LEGACY_ROOMS since the placement lints).
  // The gallery halls are the new integration surface: each hall's render
  // cases must lay out into a walkable room without a placement-lint throw.
  // The per-case assertions live in test/gallery.test.ts.
  it("builds every gallery hall room", async () => {
    const { halls } = await import("../src/gallery/index.ts");
    const { buildHall } = await import("../src/rooms/zoo/hall.ts");
    for (const hall of halls()) {
      expect(() =>
        buildHall(hall, {
          lobbyUrl: "../lobby/module-lobby.wam",
          entityCollections: TEST_ENTITY_COLLECTIONS,
        }),
      ).not.toThrow();
    }
  });
});

describe("collision linter (L11 orphan colliders)", () => {
  function collRoom(): RoomBuilder {
    const room = new RoomBuilder(16, 16);
    room.registerPack(SYNTHETIC_PACK);
    room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
    return room;
  }

  it("flags a genuine orphan collider (no art, not intentional)", () => {
    const room = collRoom();
    room.collide(5, 5); // stray footprint that missed its sprite
    const warns = collisionWarnings(room.build());
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("(5,5)");
  });

  it("does NOT flag sealRect pocket seals or collideTerrain cores", () => {
    const room = collRoom();
    room.sealRect(7, 7, 1, 1); // deliberate seal, bare ground
    room.collideTerrain(9, 9); // rock core, fill lives on ground
    expect(collisionWarnings(room.build())).toEqual([]);
  });

  it("still catches a stray when intentional cells are also present", () => {
    const room = collRoom();
    room.sealRect(7, 7, 1, 1);
    room.collide(5, 5); // stray amid legitimate seals
    const warns = collisionWarnings(room.build());
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("(5,5)");
    expect(warns[0]).not.toContain("(7,7)");
  });

  it("lets semantic lowerers mark externally applied terrain collision without mutating it", () => {
    const markerOnlyRoom = collRoom();
    expect(() => markerOnlyRoom.markIntentionalCollision(9, 9)).toThrow(
      "intentional collision marker (9,9) requires collision to exist first",
    );
    const markedOnly = markerOnlyRoom.build();
    expect(collisionWarnings(markedOnly)).toEqual([]);
    expect(
      markedOnly.layers.some((layer) => layer.type === "tilelayer" && layer.name === "collisions"),
    ).toBe(false);

    const room = collRoom();
    room.collide(9, 9);
    room.markIntentionalCollision(9, 9);
    expect(collisionWarnings(room.build())).toEqual([]);

    room.collide(5, 5);
    const warns = collisionWarnings(room.build());
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("(5,5)");
    expect(warns[0]).not.toContain("(9,9)");
  });
});
