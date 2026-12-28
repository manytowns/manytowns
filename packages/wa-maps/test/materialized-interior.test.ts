import { describe, expect, it } from "vitest";
import { importedColors, PACK_LPCT_BRICKS } from "../packs/lpc-imported.ts";
import { PACK_LPCR_BRICK_EDGING } from "../packs/lpc-revised.ts";
import { RoomBuilder } from "../src/builder.ts";
import { cellMaskFromPoints, createCellMask, type CellMaskFrameV1 } from "../src/spec/cell-mask.ts";
import { paintMaterializedRectShell } from "../src/rooms/interior.ts";
import { brickEdgingKit } from "../src/rooms/wall-kits.ts";
import { GID_MASK, type TmjTileLayer } from "../src/tmj.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/test-materialized-shell",
  x: 0,
  y: 0,
  width: 10,
  height: 8,
};

function fullFloor() {
  return createCellMask(
    FRAME,
    Array.from({ length: FRAME.height }, (_, rowOffset) => ({
      rowOffset,
      startOffset: 0,
      endOffset: FRAME.width,
    })),
  );
}

function puncturedWall(doorX = 4) {
  const points = [];
  for (let y = 0; y < FRAME.height; y++) {
    for (let x = 0; x < FRAME.width; x++) {
      const perimeter = x === 0 || x === FRAME.width - 1 || y === 0 || y === FRAME.height - 1;
      const doorway = y === FRAME.height - 1 && (x === doorX || x === doorX + 1);
      if (perimeter && !doorway) points.push({ x, y });
    }
  }
  return cellMaskFromPoints(FRAME, points);
}

function builderAndPaint(doorX = 4) {
  const room = new RoomBuilder(FRAME.width, FRAME.height);
  room.registerPack(PACK_LPCR_BRICK_EDGING.pack);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const floorColor = colors["Square_Brick_Grey"];
  if (floorColor == null) throw new Error("test pack is missing Square_Brick_Grey");
  const wall = brickEdgingKit("grey");
  paintMaterializedRectShell(room, {
    bounds: { x: 0, y: 0, width: FRAME.width, height: FRAME.height },
    floorVisualMask: fullFloor(),
    wallVisualMask: puncturedWall(doorX),
    floor: {
      pack: PACK_LPCT_BRICKS.pack.name,
      wangSet: "Terrains (legacy)",
      color: floorColor,
    },
    wall,
  });
  return { room, wall };
}

function tileLayers(room: RoomBuilder): TmjTileLayer[] {
  return room
    .build()
    .layers.flatMap((layer) => (layer.type === "group" ? layer.layers : [layer]))
    .filter((layer): layer is TmjTileLayer => layer.type === "tilelayer");
}

describe("paintMaterializedRectShell", () => {
  it("paints only the supplied punctured wall mask and never creates collision", () => {
    const { room, wall } = builderAndPaint();
    const layers = tileLayers(room);
    const structures = layers.find((layer) => layer.name === "structures");
    if (!structures) throw new Error("missing structures layer");

    expect(layers.map((layer) => layer.name)).toEqual(["ground", "structures"]);
    expect(structures.data.filter((gid) => (gid & GID_MASK) !== 0)).toHaveLength(30);
    expect(structures.data[7 * FRAME.width + 4]! & GID_MASK).toBe(0);
    expect(structures.data[7 * FRAME.width + 5]! & GID_MASK).toBe(0);
    expect(structures.data[7 * FRAME.width + 3]! & GID_MASK).toBe(room.gid(wall.pack, wall.s));
    expect(structures.data[7 * FRAME.width + 6]! & GID_MASK).toBe(room.gid(wall.pack, wall.s));
  });

  it("moves a materialized opening without a hidden door-cut authority", () => {
    const { room } = builderAndPaint(2);
    const structures = tileLayers(room).find((layer) => layer.name === "structures");
    if (!structures) throw new Error("missing structures layer");

    expect(structures.data[7 * FRAME.width + 2]! & GID_MASK).toBe(0);
    expect(structures.data[7 * FRAME.width + 3]! & GID_MASK).toBe(0);
    expect(structures.data[7 * FRAME.width + 4]! & GID_MASK).not.toBe(0);
  });

  it("fails closed on non-perimeter wall cells before painting", () => {
    const room = new RoomBuilder(FRAME.width, FRAME.height);
    room.registerPack(PACK_LPCR_BRICK_EDGING.pack);
    room.registerPack(PACK_LPCT_BRICKS.pack);
    const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
    const floorColor = colors["Square_Brick_Grey"];
    if (floorColor == null) throw new Error("test pack is missing Square_Brick_Grey");

    expect(() =>
      paintMaterializedRectShell(room, {
        bounds: { x: 0, y: 0, width: FRAME.width, height: FRAME.height },
        floorVisualMask: fullFloor(),
        wallVisualMask: cellMaskFromPoints(FRAME, [{ x: 4, y: 4 }]),
        floor: {
          pack: PACK_LPCT_BRICKS.pack.name,
          wangSet: "Terrains (legacy)",
          color: floorColor,
        },
        wall: brickEdgingKit("grey"),
      }),
    ).toThrow(/not on the placed shell perimeter/);
  });

  it("rejects incomplete floor geometry and mismatched room frames", () => {
    const room = new RoomBuilder(FRAME.width, FRAME.height);
    room.registerPack(PACK_LPCR_BRICK_EDGING.pack);
    room.registerPack(PACK_LPCT_BRICKS.pack);
    const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
    const floorColor = colors["Square_Brick_Grey"];
    if (floorColor == null) throw new Error("test pack is missing Square_Brick_Grey");
    const base = {
      bounds: { x: 0, y: 0, width: FRAME.width, height: FRAME.height },
      floor: {
        pack: PACK_LPCT_BRICKS.pack.name,
        wangSet: "Terrains (legacy)",
        color: floorColor,
      },
      wall: brickEdgingKit("grey"),
    };

    expect(() =>
      paintMaterializedRectShell(room, {
        ...base,
        floorVisualMask: cellMaskFromPoints(FRAME, [{ x: 1, y: 1 }]),
        wallVisualMask: puncturedWall(),
      }),
    ).toThrow(/full rectangular floor mask/);

    expect(() =>
      paintMaterializedRectShell(room, {
        ...base,
        floorVisualMask: fullFloor(),
        wallVisualMask: {
          ...puncturedWall(),
          frame: { ...FRAME, frameId: "room/different" },
        },
      }),
    ).toThrow(/must exactly equal/);
  });
});
