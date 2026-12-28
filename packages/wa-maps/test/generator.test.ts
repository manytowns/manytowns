import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterAll, describe, expect, it } from "vitest";
import { resolveCornerTerrain, resolveEdgePaths, WangLookup } from "../src/autotile.ts";
import type { WangSetDef } from "../src/pack.ts";
import { buildTestRoom } from "../src/rooms/test-room.ts";
import { SYNTHETIC_PACK, terrainTileId, writeSyntheticPng } from "../src/synthetic-pack.ts";
import type { TmjTileLayer } from "../src/tmj.ts";
import { lintTmj, validateWam } from "../src/validate.ts";
import { areaProps, buildWam, SPATIAL_AUDIO_EXTENSION_SUBTYPE } from "../src/wam.ts";
import { TEST_ENTITY_COLLECTIONS } from "./runtime-fixture.ts";

const tmp = mkdtempSync(join(tmpdir(), "wa-maps-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const groundSet = SYNTHETIC_PACK.wangSets[0]!;

describe("synthetic pack coherence", () => {
  it("should annotate every tile id consistently with the terrainTileId formula", () => {
    for (const tile of groundSet.tiles) {
      const [, tr, , br, , bl, , tl] = tile.wangId;
      expect(terrainTileId(tl!, tr!, br!, bl!)).toBe(tile.tileId);
    }
    expect(groundSet.tiles).toHaveLength(16);
  });

  it("should write a PNG with the declared atlas dimensions", () => {
    const path = join(tmp, "synthetic.png");
    writeSyntheticPng(path);
    const png = PNG.sync.read(readFileSync(path));
    expect(png.width).toBe(SYNTHETIC_PACK.imageWidth);
    expect(png.height).toBe(SYNTHETIC_PACK.imageHeight);
  });
});

describe("corner terrain resolution", () => {
  const grid = (w: number, h: number, fill: number) =>
    Array.from({ length: h + 1 }, () => Array.from({ length: w + 1 }, () => fill));

  it("should resolve uniform grids to the uniform tiles", () => {
    expect(resolveCornerTerrain(grid(3, 2, 1), groundSet, 3, 2)).toEqual(
      new Array(6).fill(terrainTileId(1, 1, 1, 1)),
    );
    expect(resolveCornerTerrain(grid(3, 2, 2), groundSet, 3, 2)).toEqual(
      new Array(6).fill(terrainTileId(2, 2, 2, 2)),
    );
  });

  it("should propagate a single rock corner into all four touching cells", () => {
    const corners = grid(2, 2, 1);
    corners[1]![1] = 2; // shared corner of all four cells
    const tiles = resolveCornerTerrain(corners, groundSet, 2, 2);
    expect(tiles[0]).toBe(terrainTileId(1, 1, 2, 1)); // cell (0,0): BR corner
    expect(tiles[1]).toBe(terrainTileId(1, 1, 1, 2)); // cell (1,0): BL corner
    expect(tiles[2]).toBe(terrainTileId(1, 2, 1, 1)); // cell (0,1): TR corner
    expect(tiles[3]).toBe(terrainTileId(2, 1, 1, 1)); // cell (1,1): TL corner
  });

  it("should reject a grid with wrong dimensions", () => {
    expect(() => resolveCornerTerrain(grid(3, 3, 1), groundSet, 3, 2)).toThrow(/height\+1/);
  });

  it("should name the missing combination when annotation is incomplete", () => {
    const partial: WangSetDef = {
      name: "partial",
      type: "corner",
      colors: ["a", "b"],
      tiles: [{ tileId: 0, wangId: [0, 1, 0, 1, 0, 1, 0, 1] }],
    };
    const corners = grid(1, 1, 1);
    corners[0]![0] = 2;
    expect(() => resolveCornerTerrain(corners, partial, 1, 1)).toThrow(/no tile for wangid/);
  });
});

describe("edge path resolution", () => {
  // Fake 16-tile edge set: tile id = bitmask (top=1, right=2, bottom=4, left=8)
  const edgeSet: WangSetDef = {
    name: "roads",
    type: "edge",
    colors: ["road"],
    tiles: Array.from({ length: 16 }, (_, id) => ({
      tileId: id,
      wangId: [id & 1 ? 1 : 0, 0, id & 2 ? 1 : 0, 0, id & 4 ? 1 : 0, 0, id & 8 ? 1 : 0, 0],
    })),
  };

  it("should resolve a plus-shaped road with correct junction tiles", () => {
    // 3x3 with a plus: center + 4 arms
    const presence = [
      [false, true, false],
      [true, true, true],
      [false, true, false],
    ];
    const tiles = resolveEdgePaths(presence, edgeSet, 3, 3);
    expect(tiles[1 * 3 + 1]).toBe(1 + 2 + 4 + 8); // center: all four edges
    expect(tiles[0 * 3 + 1]).toBe(4); // top arm: connects downward only
    expect(tiles[1 * 3 + 0]).toBe(2); // left arm: connects rightward only
    expect(tiles[2 * 3 + 1]).toBe(1); // bottom arm: connects upward only
    expect(tiles[0 * 3 + 0]).toBe(-1); // absent cell
  });
});

describe("variant picking", () => {
  it("should pick deterministically among duplicate annotations", () => {
    const dupes: WangSetDef = {
      name: "dupes",
      type: "corner",
      colors: ["a"],
      tiles: [
        { tileId: 5, wangId: [0, 1, 0, 1, 0, 1, 0, 1] },
        { tileId: 9, wangId: [0, 1, 0, 1, 0, 1, 0, 1] },
      ],
    };
    const lookup = new WangLookup(dupes);
    const first = lookup.resolve([0, 1, 0, 1, 0, 1, 0, 1], 7, 3);
    expect(lookup.resolve([0, 1, 0, 1, 0, 1, 0, 1], 7, 3)).toBe(first);
    // Different cells should (for these coords) exercise both variants
    const picks = new Set(
      Array.from({ length: 32 }, (_, i) => lookup.resolve([0, 1, 0, 1, 0, 1, 0, 1], i, i * 3)),
    );
    expect(picks.size).toBeGreaterThan(1);
  });
});

describe("test room", () => {
  const viewer = "http://app.manytowns.localhost/characters";

  it("should pass the TMJ lints and WAM schema", () => {
    const { tmj, wam } = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    expect(lintTmj(tmj)).toEqual([]);
    expect(validateWam(wam)).toEqual([]);
  });

  it("should build byte-identical output across runs (deterministic ids)", () => {
    const a = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    const b = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("should pair the stage listener to the speaker zone by name", () => {
    const { wam } = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    const speaker = wam.areas
      .flatMap((a) => a.properties)
      .find((p) => p.type === "speakerMegaphone") as { name?: string };
    const listener = wam.areas
      .flatMap((a) => a.properties)
      .find((p) => p.type === "listenerMegaphone") as {
      speakerZoneName?: string;
    };
    expect(speaker?.name).toBeDefined();
    expect(listener?.speakerZoneName).toBe(speaker?.name);
  });
});

describe("spatial audio WAM helpers", () => {
  it("should emit schema-valid room-spatial vendor metadata", () => {
    const wam = buildWam({
      mapUrl: "./voice-test.tmj",
      name: "voice-test",
      entityCollections: TEST_ENTITY_COLLECTIONS,
      vendor: { manytowns: { voiceMode: "roomSpatial" } },
      areas: [],
    });

    expect(validateWam(wam)).toEqual([]);
    expect(wam.vendor).toMatchObject({
      manytowns: { voiceMode: "roomSpatial" },
    });
  });

  it("should emit schema-valid spatial audio zones as extension modules", () => {
    const wam = buildWam({
      mapUrl: "./audio-test.tmj",
      name: "audio-test",
      entityCollections: TEST_ENTITY_COLLECTIONS,
      areas: [
        {
          name: "machine-room-hum",
          tiles: { x: 2, y: 3, width: 4, height: 2 },
          properties: [
            areaProps.spatialAudioZone("./audio/machine-room.ogg", {
              volume: 0.6,
              loop: true,
              nearRadius: 0,
              farRadius: 320,
              minGain: 0.02,
            }),
          ],
        },
      ],
    });

    expect(validateWam(wam)).toEqual([]);
    expect(wam.areas[0]!.properties[0]).toMatchObject({
      type: "extensionModule",
      subtype: SPATIAL_AUDIO_EXTENSION_SUBTYPE,
      data: {
        kind: "spatialAudio",
        mode: "zone",
        audioLink: "./audio/machine-room.ogg",
        volume: 0.6,
        loop: true,
        nearRadius: 0,
        farRadius: 320,
        minGain: 0.02,
      },
    });
  });

  it("should support explicit point-source coordinates", () => {
    const wam = buildWam({
      mapUrl: "./audio-test.tmj",
      name: "audio-test",
      entityCollections: TEST_ENTITY_COLLECTIONS,
      areas: [
        {
          name: "radio",
          tiles: { x: 1, y: 1, width: 1, height: 1 },
          properties: [
            areaProps.spatialAudioPoint("./audio/radio.ogg", {
              source: { x: 64, y: 80 },
              volume: 0.8,
              farRadius: 224,
            }),
          ],
        },
      ],
    });

    expect(validateWam(wam)).toEqual([]);
    expect(wam.areas[0]!.properties[0]).toMatchObject({
      subtype: SPATIAL_AUDIO_EXTENSION_SUBTYPE,
      data: {
        mode: "point",
        audioLink: "./audio/radio.ogg",
        x: 64,
        y: 80,
        volume: 0.8,
        farRadius: 224,
      },
    });
  });
});

describe("lint guards", () => {
  const viewer = "http://app.manytowns.localhost/characters";

  it("should catch dangling GIDs", () => {
    const { tmj } = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    const ground = tmj.layers.find((l) => l.name === "ground");
    if (ground?.type !== "tilelayer") throw new Error("no ground layer");
    ground.data[0] = 9999;
    expect(lintTmj(tmj).join("\n")).toMatch(/resolves to no tileset/);
  });

  it("should catch data-length mismatches", () => {
    const { tmj } = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    const ground = tmj.layers.find((l) => l.name === "ground");
    if (ground?.type !== "tilelayer") throw new Error("no ground layer");
    ground.data = ground.data.slice(0, 10);
    expect(lintTmj(tmj).join("\n")).toMatch(/data length/);
  });

  it("should catch a missing floorLayer", () => {
    const { tmj } = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    tmj.layers = tmj.layers.filter((l) => l.name !== "floorLayer");
    expect(lintTmj(tmj).join("\n")).toMatch(/floorLayer/);
  });

  it("should reject duplicate collision tile layers anywhere in the layer tree", () => {
    const { tmj } = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    const collisions = tmj.layers.find(
      (layer): layer is TmjTileLayer => layer.type === "tilelayer" && layer.name === "collisions",
    );
    if (!collisions) throw new Error("no collisions layer");
    const groupId = tmj.nextlayerid++;
    const duplicateId = tmj.nextlayerid++;
    tmj.layers.push({
      id: groupId,
      type: "group",
      name: "nested-fixture",
      x: 0,
      y: 0,
      visible: true,
      opacity: 1,
      layers: [{ ...structuredClone(collisions), id: duplicateId }],
    });

    expect(lintTmj(tmj)).toContain(
      'found 2 tile layers named "collisions"; expected at most one across the full layer tree',
    );
  });

  it("should catch invalid WAM areas", () => {
    const { wam } = buildTestRoom(viewer, TEST_ENTITY_COLLECTIONS);
    delete (wam.areas[0] as Partial<(typeof wam.areas)[0]>).name;
    expect(validateWam(wam).join("\n")).toMatch(/name/);
  });
});
