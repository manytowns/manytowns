import { describe, expect, it } from "vitest";
import { LPC_ROAD_DARK, PACK_LPC_ROAD_MARKINGS, PACK_LPC_SIDEWALK } from "../packs/lpc-roads.ts";
import { RoomBuilder } from "../src/builder.ts";
import { outsideBandCells, roadSurfaceCells } from "../src/builder/stamps/roads.ts";
import { buildHall } from "../src/rooms/zoo/hall.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { bandLayer } from "./layers.ts";

function makeRoom(width = 24, height = 24): RoomBuilder {
  const room = new RoomBuilder(width, height);
  room.registerPack(PACK_LPC_SIDEWALK.pack);
  room.registerPack(PACK_LPC_ROAD_MARKINGS.pack);
  // Geometry-compatible surface fixture for the imported dark-asphalt pack.
  room.registerPack({
    ...SYNTHETIC_PACK,
    name: LPC_ROAD_DARK.surface.pack,
    collides: [],
    wangSets: [
      {
        name: LPC_ROAD_DARK.surface.wangSet,
        type: "corner",
        colors: ["street"],
        tiles: [
          {
            tileId: 0,
            wangId: [0, 1, 0, 1, 0, 1, 0, 1],
          },
        ],
      },
    ],
  });
  room.registerPack(SYNTHETIC_PACK);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

const line = (
  from: { x: number; y: number },
  to: { x: number; y: number },
): { x: number; y: number }[] => {
  const cells = [];
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  if (dx !== 0 && dy !== 0) throw new Error("test line must be orthogonal");
  for (let x = from.x, y = from.y; x !== to.x + dx || y !== to.y + dy; x += dx, y += dy)
    cells.push({ x, y });
  return cells;
};

describe("road geometry", () => {
  it("expands a centerline to an exact-width, deduplicated surface", () => {
    const cells = roadSurfaceCells(
      [
        { x: 4, y: 4 },
        { x: 5, y: 4 },
      ],
      3,
    );
    expect(cells).toHaveLength(12);
    expect(cells).toContainEqual({ x: 3, y: 3 });
    expect(cells).toContainEqual({ x: 6, y: 5 });
  });

  it("derives a one-cell outer band without retaining inner cells", () => {
    const inner = roadSurfaceCells([{ x: 4, y: 4 }], 3);
    const band = outsideBandCells(inner, 1);
    expect(band).toHaveLength(16);
    expect(band).toContainEqual({ x: 2, y: 2 });
    expect(band).not.toContainEqual({ x: 4, y: 4 });
  });
});

describe("paintRoadNetwork", () => {
  it("paints a T junction as surface, sidewalk, and the exact edge-WANG marking", () => {
    const room = makeRoom();
    const centerline = [
      ...line({ x: 10, y: 6 }, { x: 10, y: 14 }),
      ...line({ x: 10, y: 10 }, { x: 15, y: 10 }),
    ];
    room.paintRoadNetwork(LPC_ROAD_DARK, centerline, {
      width: 5,
      markingStyle: "solid",
    });
    const map = room.build();
    const paths = bandLayer(map, "paths")!;
    const sidewalks = bandLayer(map, "sidewalks")!;
    const decals = bandLayer(map, "decals")!;
    const markingSet = map.tilesets.find(
      (tileset) => tileset.name === PACK_LPC_ROAD_MARKINGS.pack.name,
    )!;

    expect(paths.data[10 * map.width + 10]).not.toBe(0);
    expect(sidewalks.data[8 * map.width + 7]).not.toBe(0);
    // N+E+S is mask 7, annotated as local tile 4.
    expect(decals.data[10 * map.width + 10]).toBe(markingSet.firstgid + 4);
    expect(map.layers.findIndex((layer) => layer.name === "paths")).toBeLessThan(
      map.layers.findIndex((layer) => layer.name === "sidewalks"),
    );
    expect(map.layers.findIndex((layer) => layer.name === "sidewalks")).toBeLessThan(
      map.layers.findIndex((layer) => layer.name === "decals"),
    );
    expect(bandLayer(map, "collisions")).toBeUndefined();
  });

  it("defaults to a dashed divider and clears junction centers", () => {
    const room = makeRoom();
    room.paintRoadNetwork(LPC_ROAD_DARK, line({ x: 6, y: 10 }, { x: 11, y: 10 }), {
      width: 7,
    });
    const map = room.build();
    const decals = bandLayer(map, "decals")!;
    const firstgid = map.tilesets.find(
      (tileset) => tileset.name === PACK_LPC_ROAD_MARKINGS.pack.name,
    )!.firstgid;
    expect(
      Array.from({ length: 6 }, (_, offset) => decals.data[10 * map.width + 6 + offset]),
    ).toEqual([23, 22, 23, 22, 23, 22].map((localId) => firstgid + localId));

    const junctionRoom = makeRoom();
    junctionRoom.paintRoadNetwork(
      LPC_ROAD_DARK,
      [...line({ x: 10, y: 6 }, { x: 10, y: 14 }), ...line({ x: 10, y: 10 }, { x: 15, y: 10 })],
      { width: 7 },
    );
    const junctionMap = junctionRoom.build();
    expect(bandLayer(junctionMap, "decals")!.data[10 * junctionMap.width + 10]).toBe(0);
  });

  it("paints a paved area without creating road surface or collision", () => {
    const room = makeRoom();
    room.paintPavedArea(LPC_ROAD_DARK.sidewalk!, roadSurfaceCells([{ x: 10, y: 10 }], 5));
    const map = room.build();
    expect(bandLayer(map, "sidewalks")!.data[10 * map.width + 10]).not.toBe(0);
    expect(bandLayer(map, "paths")).toBeUndefined();
    expect(bandLayer(map, "collisions")).toBeUndefined();
  });

  it("rejects invalid widths, edge overflow, and isolated marked cells before painting", () => {
    expect(() => roadSurfaceCells([{ x: 4, y: 4 }], 0)).toThrow(/positive integer/);

    const edgeRoom = makeRoom(12, 12);
    expect(() =>
      edgeRoom.paintRoadNetwork(LPC_ROAD_DARK, line({ x: 1, y: 3 }, { x: 1, y: 8 }), { width: 3 }),
    ).toThrow(/road sidewalk cell.*outside/i);
    expect(bandLayer(edgeRoom.build(), "paths")).toBeUndefined();

    const isolatedRoom = makeRoom();
    expect(() =>
      isolatedRoom.paintRoadNetwork(LPC_ROAD_DARK, [{ x: 10, y: 10 }], {
        width: 5,
      }),
    ).toThrow(/isolated cell/);
    expect(bandLayer(isolatedRoom.build(), "paths")).toBeUndefined();

    const evenRoom = makeRoom();
    expect(() =>
      evenRoom.paintRoadNetwork(LPC_ROAD_DARK, line({ x: 8, y: 10 }, { x: 14, y: 10 }), {
        width: 4,
      }),
    ).toThrow(/odd width/);
    expect(bandLayer(evenRoom.build(), "paths")).toBeUndefined();

    const narrowRoom = makeRoom();
    expect(() =>
      narrowRoom.paintRoadNetwork(LPC_ROAD_DARK, line({ x: 8, y: 10 }, { x: 14, y: 10 }), {
        width: 3,
      }),
    ).toThrow(/each lane is at least two tiles/);
    expect(bandLayer(narrowRoom.build(), "paths")).toBeUndefined();
  });
});

describe("road gallery sizing", () => {
  it("honors the larger declared bay in the composed roads hall", () => {
    const { tmj, wam } = buildHall("roads", {
      lobbyUrl: "../lobby/module-lobby.wam",
      entityCollections: [],
    });
    expect(tmj.width).toBe(70);
    expect(tmj.height).toBe(43);
    expect(wam.areas.map(({ name }) => name)).toEqual(["door-to-lobby"]);
  });
});

describe("road pack contracts", () => {
  it("covers all 15 non-empty corner and edge masks exactly once", () => {
    const sidewalk = PACK_LPC_SIDEWALK.pack.wangSets[0]!;
    const markings = PACK_LPC_ROAD_MARKINGS.pack.wangSets[0]!;
    expect(sidewalk.type).toBe("corner");
    expect(markings.type).toBe("edge");
    const cornerMasks = sidewalk.tiles
      .map(
        ({ wangId: [, topRight, , bottomRight, , bottomLeft, , topLeft] }) =>
          (topLeft ? 8 : 0) | (topRight ? 4 : 0) | (bottomRight ? 2 : 0) | (bottomLeft ? 1 : 0),
      )
      .sort((a, b) => a - b);
    const edgeMasks = markings.tiles
      .map(
        ({ wangId: [north, , east, , south, , west] }) =>
          (north ? 1 : 0) | (east ? 2 : 0) | (south ? 4 : 0) | (west ? 8 : 0),
      )
      .sort((a, b) => a - b);
    expect(cornerMasks).toEqual(Array.from({ length: 15 }, (_, index) => index + 1));
    expect(edgeMasks).toEqual(Array.from({ length: 15 }, (_, index) => index + 1));
    expect(PACK_LPC_ROAD_MARKINGS.retoneLut).toBe(true);
    expect(PACK_LPC_ROAD_MARKINGS.retone).toBeUndefined();
  });
});
