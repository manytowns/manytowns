import { describe, expect, it } from "vitest";
import { importedColors, PACK_LPCT_BRICKS, PACK_LPCT_WALLS } from "../packs/lpc-imported.ts";
import { RoomBuilder } from "../src/builder.ts";
import { COLLIDER_TILE, SYNTHETIC_PACK } from "../src/synthetic-pack.ts";
import { cellKey } from "../src/interiors/lpc-wall-plan.ts";
import { resolveLpcWallBank } from "../src/interiors/lpc-wall-bank.ts";
import {
  lpcCompositeBindingFor,
  lpcWallMaterialById,
} from "../src/interiors/lpc-wall-materials.ts";
import {
  paintLpcCompositeWalls,
  paintMaterializedLpcRectShell,
  stampLpcRoom,
} from "../src/interiors/lpc-wall-paint.ts";
import type { FaceRole } from "../src/interiors/lpc-wall-plan.ts";
import {
  cellMaskContains,
  cellMaskFromPoints,
  type CellMaskFrameV1,
  type TilePointV1,
} from "../src/spec/cell-mask.ts";
import type { TileRectV1 } from "../src/spec/schema-types.ts";
import { materializeSouthFacingWallProjectionV1 } from "../src/spec/wall-face-projection.ts";
import { GID_MASK, type TmjMap, type TmjTileLayer } from "../src/tmj.ts";

const MATERIAL = lpcWallMaterialById("wall.lpc.brick");

function newRoom(width = 16, height = 12): RoomBuilder {
  const room = new RoomBuilder(width, height);
  room.registerPack(SYNTHETIC_PACK);
  room.registerPack(PACK_LPCT_BRICKS.pack);
  room.registerPack(PACK_LPCT_WALLS.pack);
  room.setColliderGid(room.gid(SYNTHETIC_PACK.name, COLLIDER_TILE));
  return room;
}

function floorMaterial() {
  const colors = importedColors(PACK_LPCT_BRICKS, "Terrains (legacy)");
  const color = colors["Square_Brick_Grey"];
  if (color == null) throw new Error("missing Square_Brick_Grey");
  return { pack: PACK_LPCT_BRICKS.pack.name, wangSet: "Terrains (legacy)", color };
}

function layerByName(tmj: TmjMap, name: string): TmjTileLayer {
  const layer = tmj.layers
    .flatMap((entry) => (entry.type === "group" ? entry.layers : [entry]))
    .find((entry): entry is TmjTileLayer => entry.type === "tilelayer" && entry.name === name);
  if (!layer) throw new Error(`missing layer ${name}`);
  return layer;
}

describe("stampLpcRoom", () => {
  it("collides exactly the wall-cell set and keeps door thresholds walkable", () => {
    const room = newRoom();
    const shell = stampLpcRoom(room, {
      x: 2,
      y: 1,
      w: 12,
      h: 9,
      floor: floorMaterial(),
      material: MATERIAL,
      pack: PACK_LPCT_WALLS.pack,
      doors: [{ side: "s", pos: 5, width: 2 }],
    });
    const tmj = room.build();
    const collisions = layerByName(tmj, "collisions");
    const collided = new Set<string>();
    collisions.data.forEach((gid, index) => {
      if ((gid & GID_MASK) !== 0)
        collided.add(cellKey(index % tmj.width, Math.floor(index / tmj.width)));
    });
    expect(collided).toEqual(new Set(shell.wallCells));
    // Door threshold cells are neither collided nor painted with wall art.
    const structures = layerByName(tmj, "structures");
    for (const doorX of [7, 8]) {
      expect(collided.has(cellKey(doorX, 9))).toBe(false);
      expect(structures.data[9 * tmj.width + doorX]! & GID_MASK).toBe(0);
    }
  });

  it("paints wall art on every wall cell and nothing outside the shell", () => {
    const room = newRoom();
    const shell = stampLpcRoom(room, {
      x: 2,
      y: 1,
      w: 12,
      h: 9,
      floor: floorMaterial(),
      material: MATERIAL,
      pack: PACK_LPCT_WALLS.pack,
    });
    const tmj = room.build();
    const structures = layerByName(tmj, "structures");
    const painted = new Set<string>();
    structures.data.forEach((gid, index) => {
      if ((gid & GID_MASK) !== 0) {
        painted.add(cellKey(index % tmj.width, Math.floor(index / tmj.width)));
      }
    });
    expect(painted).toEqual(new Set(shell.wallCells));
  });

  it("routes the north band through ceilings above in-band faces", () => {
    const room = newRoom();
    stampLpcRoom(room, {
      x: 2,
      y: 1,
      w: 12,
      h: 9,
      floor: floorMaterial(),
      material: MATERIAL,
      pack: PACK_LPCT_WALLS.pack,
    });
    const tmj = room.build();
    const structures = layerByName(tmj, "structures");
    const walls = tmj.tilesets.find((tileset) => tileset.name === PACK_LPCT_WALLS.pack.name)!;
    const bank = resolveLpcWallBank(
      PACK_LPCT_WALLS.pack,
      lpcCompositeBindingFor(MATERIAL, { faceRows: 1, facePlacement: "in-band" }),
    );
    const gidAt = (x: number, y: number) => structures.data[y * tmj.width + x]! & GID_MASK;
    // Mid-run north band: ceiling trimmed toward the face below, face fill under it.
    expect(gidAt(7, 1)).toBe(walls.firstgid + bank.ceiling.get("0011")!);
    expect(gidAt(7, 2)).toBe(walls.firstgid + bank.face.get("mid")!);
    // Interior geometry the shell reports matches the band.
    // (bounds y=1, northRows=2 -> interior starts at y=3.)
  });

  it("reports interior, door rects, and north wall row for the furnisher", () => {
    const room = newRoom();
    const shell = stampLpcRoom(room, {
      x: 2,
      y: 1,
      w: 12,
      h: 9,
      floor: floorMaterial(),
      material: MATERIAL,
      pack: PACK_LPCT_WALLS.pack,
      doors: [{ side: "s", pos: 5, width: 2 }],
    });
    expect(shell.interior).toEqual({ x: 3, y: 3, w: 10, h: 6 });
    expect(shell.northWallRow).toBe(2);
    expect(shell.doors).toEqual([
      {
        threshold: { x: 7, y: 9, width: 2, height: 1 },
        passage: { x: 7, y: 9, width: 2, height: 1 },
      },
    ]);
  });

  it("returns a one-tile threshold with a deeper passage through the north band", () => {
    const room = newRoom();
    const shell = stampLpcRoom(room, {
      x: 2,
      y: 1,
      w: 12,
      h: 9,
      floor: floorMaterial(),
      material: MATERIAL,
      pack: PACK_LPCT_WALLS.pack,
      doors: [{ side: "n", pos: 4, width: 2 }],
    });
    expect(shell.doors).toEqual([
      {
        threshold: { x: 6, y: 1, width: 2, height: 1 },
        passage: { x: 6, y: 1, width: 2, height: 2 },
      },
    ]);
    // The full passage is cut: no wall cell or collision anywhere in it.
    const tmj = room.build();
    const collisions = layerByName(tmj, "collisions");
    for (let dy = 0; dy < 2; dy += 1) {
      for (let dx = 0; dx < 2; dx += 1) {
        expect(shell.wallCells.has(cellKey(6 + dx, 1 + dy))).toBe(false);
        expect(collisions.data[(1 + dy) * tmj.width + 6 + dx]! & GID_MASK).toBe(0);
      }
    }
  });

  it("is deterministic across rebuilds", () => {
    const build = () => {
      const room = newRoom();
      stampLpcRoom(room, {
        x: 2,
        y: 1,
        w: 12,
        h: 9,
        floor: floorMaterial(),
        material: MATERIAL,
        pack: PACK_LPCT_WALLS.pack,
        doors: [{ side: "e", pos: 4, width: 2 }],
      });
      return JSON.stringify(room.build());
    };
    expect(build()).toBe(build());
  });

  it("rejects rooms too small for the band", () => {
    const room = newRoom();
    expect(() =>
      stampLpcRoom(room, {
        x: 0,
        y: 0,
        w: 12,
        h: 3,
        floor: floorMaterial(),
        material: MATERIAL,
        pack: PACK_LPCT_WALLS.pack,
      }),
    ).toThrow(/northRows/);
  });

  it.each([
    { x: -1, y: 1, w: 12, h: 9 },
    { x: 2, y: -1, w: 12, h: 9 },
    { x: 10, y: 1, w: 12, h: 9 },
    { x: 2, y: 5, w: 12, h: 9 },
  ])("rejects out-of-room shell bounds before painting: %o", (bounds) => {
    const room = newRoom();
    const before = JSON.stringify(room.build());
    expect(() =>
      stampLpcRoom(room, {
        ...bounds,
        floor: floorMaterial(),
        material: MATERIAL,
        pack: PACK_LPCT_WALLS.pack,
      }),
    ).toThrow(/exceed room/);
    expect(JSON.stringify(room.build())).toBe(before);
  });

  it("rejects a one-cell wall island between two south doors before painting", () => {
    const room = newRoom(10, 8);
    const twin = newRoom(10, 8);

    expect(() =>
      stampLpcRoom(room, {
        x: 1,
        y: 1,
        w: 8,
        h: 6,
        northRows: 2,
        floor: floorMaterial(),
        material: MATERIAL,
        pack: PACK_LPCT_WALLS.pack,
        doors: [
          { side: "s", pos: 1, width: 2 },
          { side: "s", pos: 4, width: 2 },
        ],
      }),
    ).toThrow(/1-tile wall between floors/);
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });
});

describe("stampLpcRoom door preflight", () => {
  const attempt =
    (doors: Parameters<typeof stampLpcRoom>[1]["doors"], northRows = 2) =>
    () =>
      stampLpcRoom(newRoom(), {
        x: 2,
        y: 1,
        w: 12,
        h: 9,
        northRows,
        floor: floorMaterial(),
        material: MATERIAL,
        pack: PACK_LPCT_WALLS.pack,
        doors,
      });

  it("rejects non-integer and non-positive door fields before painting", () => {
    expect(attempt([{ side: "s", pos: 2.5, width: 2 }])).toThrow(/safe integers/);
    expect(attempt([{ side: "s", pos: 2, width: 0 }])).toThrow(/at least 1/);
    expect(attempt([{ side: "s", pos: 2, width: -3 }])).toThrow(/at least 1/);
  });

  it("rejects cuts through ring corners on every side", () => {
    expect(attempt([{ side: "n", pos: 0, width: 2 }])).toThrow(/ring corners/);
    expect(attempt([{ side: "s", pos: 10, width: 2 }])).toThrow(/ring corners/);
    expect(attempt([{ side: "w", pos: 1, width: 2 }])).toThrow(/ring corners/); // inside the band
    expect(attempt([{ side: "e", pos: 7, width: 2 }])).toThrow(/ring corners/); // into the south row
  });

  it("rejects spans that run off the wall", () => {
    expect(attempt([{ side: "n", pos: 8, width: 4 }])).toThrow(/ring corners/);
    expect(attempt([{ side: "w", pos: 2, width: 40 }])).toThrow(/ring corners/);
  });

  it("rejects overlapping cuts on the same side and allows disjoint ones", () => {
    expect(
      attempt([
        { side: "s", pos: 2, width: 3 },
        { side: "s", pos: 4, width: 2 },
      ]),
    ).toThrow(/overlaps/);
    expect(
      attempt([
        { side: "s", pos: 2, width: 2 },
        { side: "s", pos: 6, width: 2 },
      ]),
    ).not.toThrow();
  });

  it("accepts a valid door on each of the four sides", () => {
    expect(
      attempt([
        { side: "n", pos: 2, width: 2 },
        { side: "s", pos: 5, width: 2 },
        { side: "w", pos: 3, width: 2 },
        { side: "e", pos: 4, width: 2 },
      ]),
    ).not.toThrow();
  });
});

describe("paintLpcCompositeWalls preflight (review B2)", () => {
  it("rejects a forged retired-signature ceiling pick and leaves the room byte-identical", () => {
    const room = newRoom();
    const twin = newRoom();
    const binding = lpcCompositeBindingFor(MATERIAL, { faceRows: 0 });
    expect(() =>
      paintLpcCompositeWalls(room, {
        pack: PACK_LPCT_WALLS.pack,
        binding,
        plan: { ceiling: [{ x: 2, y: 2, signature: "1111" }], faces: [] },
      }),
    ).toThrow(/unsupported ceiling signature "1111"/);
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });

  it("rejects a forged face role atomically — the plan's valid picks stay unpainted too", () => {
    const room = newRoom();
    const twin = newRoom();
    const binding = lpcCompositeBindingFor(MATERIAL, { faceRows: 1 });
    expect(() =>
      paintLpcCompositeWalls(room, {
        pack: PACK_LPCT_WALLS.pack,
        binding,
        plan: {
          ceiling: [{ x: 2, y: 2, signature: "0011" }],
          faces: [{ x: 2, y: 3, role: "diagonal" as FaceRole }],
        },
      }),
    ).toThrow(/unsupported face role "diagonal"/);
    // No partially created layer, no painted tile: byte-identical builds.
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });
});

describe("paintMaterializedLpcRectShell projected-face authority", () => {
  const bounds: TileRectV1 = { x: 2, y: 1, width: 12, height: 9 };
  const frame: CellMaskFrameV1 = {
    coordinateSpace: "room",
    frameId: "room/lpc-projected-face-test",
    x: 0,
    y: 0,
    width: 16,
    height: 12,
  };

  const pointsInRect = (rect: TileRectV1): TilePointV1[] =>
    Array.from({ length: rect.height }, (_, dy) =>
      Array.from({ length: rect.width }, (_, dx) => ({
        x: rect.x + dx,
        y: rect.y + dy,
      })),
    ).flat();

  const ringPoints = (northRows: number): TilePointV1[] =>
    pointsInRect(bounds).filter(
      ({ x, y }) =>
        y < bounds.y + northRows ||
        x === bounds.x ||
        x === bounds.x + bounds.width - 1 ||
        y === bounds.y + bounds.height - 1,
    );

  const facePoints = (): TilePointV1[] =>
    Array.from({ length: bounds.width - 2 }, (_, dx) => ({
      x: bounds.x + 1 + dx,
      y: bounds.y + 1,
    }));

  const floorVisualMask = cellMaskFromPoints(frame, pointsInRect(bounds));

  it("paints an in-band projection only after the declared primary and face masks agree", () => {
    const room = newRoom();
    const physicalWall = ringPoints(2);
    const faces = facePoints();
    const faceKeys = new Set(faces.map(({ x, y }) => cellKey(x, y)));
    const primary = physicalWall.filter(({ x, y }) => !faceKeys.has(cellKey(x, y)));

    paintMaterializedLpcRectShell(room, {
      bounds,
      floorVisualMask,
      primaryWallVisualMask: cellMaskFromPoints(frame, primary),
      projectedFace: {
        kind: "south-facing-wall-v1",
        placement: "in-band",
        rowCount: 1,
        mask: cellMaskFromPoints(frame, faces),
      },
      floor: floorMaterial(),
      floorPack: PACK_LPCT_BRICKS.pack,
      composite: lpcCompositeBindingFor(MATERIAL, {
        faceRows: 1,
        facePlacement: "in-band",
      }),
      pack: PACK_LPCT_WALLS.pack,
    });

    const tmj = room.build();
    const structures = layerByName(tmj, "structures");
    const painted = new Set<string>();
    structures.data.forEach((gid, index) => {
      if ((gid & GID_MASK) !== 0) {
        painted.add(cellKey(index % tmj.width, Math.floor(index / tmj.width)));
      }
    });
    expect(painted).toEqual(new Set(physicalWall.map(({ x, y }) => cellKey(x, y))));
    expect(faces).toHaveLength(10);
    expect(primary).toHaveLength(38);
  });

  it("treats an attached sibling wall as solid topology without painting it", () => {
    const room = newRoom();
    const physicalWallMask = cellMaskFromPoints(frame, ringPoints(2));
    const siblingPoints = pointsInRect({ x: 7, y: 3, width: 2, height: 4 });
    const siblingMask = cellMaskFromPoints(frame, siblingPoints);
    const projected = materializeSouthFacingWallProjectionV1({
      frame,
      bounds,
      wallVisualMask: physicalWallMask,
      solidWallMask: siblingMask,
      projection: {
        kind: "south-facing-wall-v1",
        placement: "in-band",
        rowCount: 1,
      },
    });

    expect(cellMaskContains(projected.projectedFace!.mask, { x: 6, y: 2 })).toBe(true);
    expect(cellMaskContains(projected.projectedFace!.mask, { x: 7, y: 2 })).toBe(false);
    paintMaterializedLpcRectShell(room, {
      bounds,
      floorVisualMask,
      primaryWallVisualMask: projected.primaryMask,
      solidWallMask: siblingMask,
      projectedFace: projected.projectedFace,
      floor: floorMaterial(),
      floorPack: PACK_LPCT_BRICKS.pack,
      composite: lpcCompositeBindingFor(MATERIAL, {
        faceRows: 1,
        facePlacement: "in-band",
      }),
      pack: PACK_LPCT_WALLS.pack,
    });

    const structures = layerByName(room.build(), "structures");
    expect(
      siblingPoints.every(({ x, y }) => (structures.data[y * frame.width + x]! & GID_MASK) === 0),
    ).toBe(true);
  });

  it("rejects overlapping sibling wall authority before mutating the builder", () => {
    const room = newRoom();
    const twin = newRoom();
    expect(() =>
      paintMaterializedLpcRectShell(room, {
        bounds,
        floorVisualMask,
        primaryWallVisualMask: cellMaskFromPoints(frame, ringPoints(1)),
        solidWallMask: cellMaskFromPoints(frame, [{ x: bounds.x, y: bounds.y }]),
        projectedFace: null,
        floor: floorMaterial(),
        floorPack: PACK_LPCT_BRICKS.pack,
        composite: lpcCompositeBindingFor(MATERIAL, { faceRows: 0 }),
        pack: PACK_LPCT_WALLS.pack,
      }),
    ).toThrow(/solidWallMask must be disjoint/);
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });

  it("rejects a forged projected face mask before mutating the builder", () => {
    const room = newRoom();
    const twin = newRoom();
    const faces = facePoints();
    expect(() =>
      paintMaterializedLpcRectShell(room, {
        bounds,
        floorVisualMask,
        primaryWallVisualMask: cellMaskFromPoints(frame, ringPoints(1)),
        projectedFace: {
          kind: "south-facing-wall-v1",
          placement: "overhang",
          rowCount: 1,
          mask: cellMaskFromPoints(frame, faces.slice(0, -1)),
        },
        floor: floorMaterial(),
        floorPack: PACK_LPCT_BRICKS.pack,
        composite: lpcCompositeBindingFor(MATERIAL, {
          faceRows: 1,
          facePlacement: "overhang",
        }),
        pack: PACK_LPCT_WALLS.pack,
      }),
    ).toThrow(/planned face cells must exactly equal projectedFace\.mask/);
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });

  it("rejects composite/projected geometry mismatch before mutating the builder", () => {
    const room = newRoom();
    const twin = newRoom();
    expect(() =>
      paintMaterializedLpcRectShell(room, {
        bounds,
        floorVisualMask,
        primaryWallVisualMask: cellMaskFromPoints(frame, ringPoints(1)),
        projectedFace: {
          kind: "south-facing-wall-v1",
          placement: "overhang",
          rowCount: 1,
          mask: cellMaskFromPoints(frame, facePoints()),
        },
        floor: floorMaterial(),
        floorPack: PACK_LPCT_BRICKS.pack,
        composite: lpcCompositeBindingFor(MATERIAL, {
          faceRows: 1,
          facePlacement: "in-band",
        }),
        pack: PACK_LPCT_WALLS.pack,
      }),
    ).toThrow(/composite face geometry must agree with projectedFace/);
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });

  it("rejects a malformed composite bank before its valid floor can mutate the builder", () => {
    const room = newRoom();
    const twin = newRoom();
    const faces = facePoints();
    const faceKeys = new Set(faces.map(({ x, y }) => cellKey(x, y)));
    const primary = ringPoints(2).filter(({ x, y }) => !faceKeys.has(cellKey(x, y)));
    const validBinding = lpcCompositeBindingFor(MATERIAL, {
      faceRows: 1,
      facePlacement: "in-band",
    });

    expect(() =>
      paintMaterializedLpcRectShell(room, {
        bounds,
        floorVisualMask,
        primaryWallVisualMask: cellMaskFromPoints(frame, primary),
        projectedFace: {
          kind: "south-facing-wall-v1",
          placement: "in-band",
          rowCount: 1,
          mask: cellMaskFromPoints(frame, faces),
        },
        floor: floorMaterial(),
        floorPack: PACK_LPCT_BRICKS.pack,
        composite: { ...validBinding, wallsColor: Number.MAX_SAFE_INTEGER },
        pack: PACK_LPCT_WALLS.pack,
      }),
    ).toThrow(/color .* outside wangset/);
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });

  it("rejects an out-of-range floor tile before either layer mutates the builder", () => {
    const room = newRoom();
    const twin = newRoom();
    const floor = floorMaterial();
    const invalidFloorPack = {
      ...PACK_LPCT_BRICKS.pack,
      wangSets: PACK_LPCT_BRICKS.pack.wangSets.map((wangSet) =>
        wangSet.name !== floor.wangSet
          ? wangSet
          : {
              ...wangSet,
              tiles: wangSet.tiles.map((tile) => {
                const corners = [1, 3, 5, 7].map((index) => tile.wangId[index]);
                return corners.every((color) => color === floor.color)
                  ? { ...tile, tileId: PACK_LPCT_BRICKS.pack.tileCount }
                  : tile;
              }),
            },
      ),
    };

    expect(() =>
      paintMaterializedLpcRectShell(room, {
        bounds,
        floorVisualMask,
        primaryWallVisualMask: cellMaskFromPoints(frame, ringPoints(1)),
        projectedFace: null,
        floor,
        floorPack: invalidFloorPack,
        composite: lpcCompositeBindingFor(MATERIAL, { faceRows: 0 }),
        pack: PACK_LPCT_WALLS.pack,
      }),
    ).toThrow(/out of range/);
    expect(JSON.stringify(room.build())).toBe(JSON.stringify(twin.build()));
  });
});
