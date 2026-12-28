import { describe, expect, it } from "vitest";
import { RoomBuilder } from "../src/builder.ts";
import {
  paintMaterializedCornerSurfaceV1,
  planMaterializedCornerSurfaceV1,
} from "../src/lowering/materialized-corner-surface.ts";
import { cellMaskFromPoints, createCellMask, type CellMaskFrameV1 } from "../src/spec/cell-mask.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK, terrainTileId } from "../src/synthetic-pack.ts";
import type { TmjMap, TmjTileLayer } from "../src/tmj.ts";

const FRAME: CellMaskFrameV1 = {
  coordinateSpace: "room",
  frameId: "room/test/materialized-surface",
  x: 0,
  y: 0,
  width: 4,
  height: 3,
};

function tileLayer(map: TmjMap, name: string): TmjTileLayer | undefined {
  return map.layers.find(
    (layer): layer is TmjTileLayer => layer.type === "tilelayer" && layer.name === name,
  );
}

describe("materialized corner-surface lowering", () => {
  it("preserves legacy full-grid ground bytes through the shared renderer-only seam", () => {
    const cornerGrid = Array.from({ length: FRAME.height + 1 }, (_, y) =>
      Array.from({ length: FRAME.width + 1 }, (_, x) =>
        x >= 1 && x <= 3 && y >= 1 && y <= 2 ? 2 : 1,
      ),
    );
    const fullMask = createCellMask(
      FRAME,
      Array.from({ length: FRAME.height }, (_, rowOffset) => ({
        rowOffset,
        startOffset: 0,
        endOffset: FRAME.width,
      })),
    );
    const plan = planMaterializedCornerSurfaceV1({
      band: "ground",
      frame: FRAME,
      pack: SYNTHETIC_PACK,
      wangSetName: "ground",
      cornerGrid,
      writeMask: fullMask,
    });
    const materialized = new RoomBuilder(FRAME.width, FRAME.height);
    materialized.registerPack(SYNTHETIC_PACK);
    paintMaterializedCornerSurfaceV1(materialized, plan);

    const legacy = new RoomBuilder(FRAME.width, FRAME.height);
    legacy.registerPack(SYNTHETIC_PACK);
    legacy.paintCornerTerrain(legacy.layer("ground"), SYNTHETIC_PACK.name, "ground", cornerGrid);

    expect(tileLayer(materialized.build(), "ground")!.data).toEqual(
      tileLayer(legacy.build(), "ground")!.data,
    );
  });

  it("writes exactly the semantic mask without adding or clearing collision", () => {
    const writeMask = cellMaskFromPoints(FRAME, [
      { x: 1, y: 1 },
      { x: 2, y: 1 },
    ]);
    const plan = planMaterializedCornerSurfaceV1({
      band: "water",
      frame: FRAME,
      pack: SYNTHETIC_PACK,
      wangSetName: "ground",
      cornerGrid: Array.from({ length: FRAME.height + 1 }, () =>
        new Array<number>(FRAME.width + 1).fill(1),
      ),
      writeMask,
    });
    const room = new RoomBuilder(FRAME.width, FRAME.height);
    room.registerPack(SYNTHETIC_PACK);
    room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
    room.collide(0, 0);

    paintMaterializedCornerSurfaceV1(room, plan);

    const map = room.build();
    const water = tileLayer(map, "water")!;
    const collision = tileLayer(map, "collisions")!;
    const expectedGid = room.gid(SYNTHETIC_PACK.name, terrainTileId(1, 1, 1, 1));
    expect(water.data.filter((gid) => gid !== 0)).toEqual([expectedGid, expectedGid]);
    expect(water.data[1 * FRAME.width + 1]).toBe(expectedGid);
    expect(water.data[1 * FRAME.width + 2]).toBe(expectedGid);
    expect(collision.data.filter((gid) => gid !== 0)).toEqual([
      room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE),
    ]);
    expect(collision.data[0]).toBe(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  });

  it("supports an exact renderer-only write mask on the paths band", () => {
    const writeMask = cellMaskFromPoints(FRAME, [{ x: 2, y: 1 }]);
    const plan = planMaterializedCornerSurfaceV1({
      band: "paths",
      frame: FRAME,
      pack: SYNTHETIC_PACK,
      wangSetName: "ground",
      cornerGrid: Array.from({ length: FRAME.height + 1 }, () =>
        new Array<number>(FRAME.width + 1).fill(2),
      ),
      writeMask,
    });
    const room = new RoomBuilder(FRAME.width, FRAME.height);
    room.registerPack(SYNTHETIC_PACK);

    paintMaterializedCornerSurfaceV1(room, plan);

    const paths = tileLayer(room.build(), "paths")!;
    expect(paths.data.filter((gid) => gid !== 0)).toEqual([
      room.gid(SYNTHETIC_PACK.name, terrainTileId(2, 2, 2, 2)),
    ]);
    expect(paths.data[1 * FRAME.width + 2]).not.toBe(0);
    expect(paths.data[1 * FRAME.width + 1]).toBe(0);
  });

  it("rejects missing signatures, sentinels, colliding art, and frame drift during planning", () => {
    const selected = cellMaskFromPoints(FRAME, [{ x: 1, y: 1 }]);
    const allRock = Array.from({ length: FRAME.height + 1 }, () =>
      new Array<number>(FRAME.width + 1).fill(2),
    );
    const missingRock = {
      ...SYNTHETIC_PACK,
      wangSets: SYNTHETIC_PACK.wangSets.map((set) => ({
        ...set,
        tiles: set.tiles.filter((tile) => tile.tileId !== terrainTileId(2, 2, 2, 2)),
      })),
    };
    expect(() =>
      planMaterializedCornerSurfaceV1({
        band: "water",
        frame: FRAME,
        pack: missingRock,
        wangSetName: "ground",
        cornerGrid: allRock,
        writeMask: selected,
      }),
    ).toThrow(/no tile for wangid/);

    const allNone = Array.from({ length: FRAME.height + 1 }, () =>
      new Array<number>(FRAME.width + 1).fill(0),
    );
    expect(() =>
      planMaterializedCornerSurfaceV1({
        band: "paths",
        frame: FRAME,
        pack: SYNTHETIC_PACK,
        wangSetName: "ground",
        cornerGrid: allNone,
        writeMask: selected,
      }),
    ).toThrow(/did not resolve to drawable Wang art/);

    expect(() =>
      planMaterializedCornerSurfaceV1({
        band: "water",
        frame: FRAME,
        pack: {
          ...SYNTHETIC_PACK,
          collides: [terrainTileId(1, 1, 1, 1)],
        },
        wangSetName: "ground",
        cornerGrid: Array.from({ length: FRAME.height + 1 }, () =>
          new Array<number>(FRAME.width + 1).fill(1),
        ),
        writeMask: selected,
      }),
    ).toThrow(/colliding art tile/);

    expect(() =>
      planMaterializedCornerSurfaceV1({
        band: "water",
        frame: FRAME,
        pack: SYNTHETIC_PACK,
        wangSetName: "ground",
        cornerGrid: allRock,
        writeMask: cellMaskFromPoints({ ...FRAME, frameId: "room/test/other" }, [{ x: 1, y: 1 }]),
      }),
    ).toThrow(/must exactly equal.*coordinate space, identity, origin, and extent/);
  });

  it("resolves every GID before creating a physical layer", () => {
    const plan = planMaterializedCornerSurfaceV1({
      band: "ground",
      frame: FRAME,
      pack: SYNTHETIC_PACK,
      wangSetName: "ground",
      cornerGrid: Array.from({ length: FRAME.height + 1 }, () =>
        new Array<number>(FRAME.width + 1).fill(1),
      ),
      writeMask: cellMaskFromPoints(FRAME, [{ x: 0, y: 0 }]),
    });
    const room = new RoomBuilder(FRAME.width, FRAME.height);

    expect(() => paintMaterializedCornerSurfaceV1(room, plan)).toThrow(/not registered/);
    expect(tileLayer(room.build(), "ground")).toBeUndefined();
  });
});
