import type { RoomBuilder } from "../builder.ts";
import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  cellMaskEquals,
  createCellMask,
  type CellMaskV1,
} from "../spec/cell-mask.ts";
import type { TilePointV1, TileRectV1 } from "../spec/schema-types.ts";
import { GID_MASK } from "../tmj.ts";
import type { WallKit } from "./wall-kits.ts";

/** A corner-wang material: the pack + wangset + 1-based wang color index. */
export interface WangMaterial {
  pack: string;
  wangSet: string;
  color: number;
}

/** Discriminate a nine-slice WallKit from a corner-wang WangMaterial. Kept
 * local so this generic primitive stays runtime-decoupled from any pack. */
const isWallKit = (m: WangMaterial | WallKit): m is WallKit => "nw" in m;

export type DoorSide = "n" | "s" | "e" | "w";

/** A tile-space rect (the door threshold; feeds an exit/entry AreaSpec 1:1). */
export interface DoorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RoomShell {
  bounds: { x: number; y: number; w: number; h: number };
  /** Walkable interior (inside the walls) — place spawns/props here. */
  interior: { x: number; y: number; w: number; h: number };
  /**
   * Cut a walkable doorway through a wall: clears the wall ART and COLLISION
   * across the wall's full thickness, and RETURNS the threshold tile rect. The
   * caller derives the exit/entry area from this exact rect, so the opening and
   * the exit can never drift apart — the hand-sync bug (antechamber.ts hand-
   * typed the door gap at (7,H-1) and the exit rect at x:7 in two places) this
   * primitive removes by construction.
   */
  cutDoor(side: DoorSide, pos: number, width?: number): DoorRect;
}

export function paintCornerWangFloorRect(
  room: RoomBuilder,
  bounds: TileRectV1,
  floor: WangMaterial,
): void {
  const grid = Array.from({ length: room.height + 1 }, () =>
    new Array<number>(room.width + 1).fill(0),
  );
  for (let y = bounds.y; y <= bounds.y + bounds.height; y++) {
    for (let x = bounds.x; x <= bounds.x + bounds.width; x++) {
      grid[y]![x] = floor.color;
    }
  }
  room.paintCornerTerrain(room.layer("ground"), floor.pack, floor.wangSet, grid, {
    rect: {
      x: bounds.x,
      y: bounds.y,
      w: bounds.width,
      h: bounds.height,
    },
  });
}

function wallKitTileForCell(bounds: TileRectV1, wall: WallKit, point: TilePointV1): number {
  const left = point.x === bounds.x;
  const right = point.x === bounds.x + bounds.width - 1;
  const top = point.y === bounds.y;
  const bottom = point.y === bounds.y + bounds.height - 1;

  if (top && left) return wall.nw;
  if (top && right) return wall.ne;
  if (bottom && left) return wall.sw;
  if (bottom && right) return wall.se;
  if (top) return wall.n;
  if (bottom) return wall.s;
  if (left) return wall.w;
  if (right) return wall.e;
  throw new Error(
    `materialized wall cell (${point.x},${point.y}) is not on the placed shell perimeter`,
  );
}

function paintWallKitCells(
  room: RoomBuilder,
  bounds: TileRectV1,
  wall: WallKit,
  cells: Iterable<TilePointV1>,
): void {
  const structures = room.layer("structures");
  for (const point of cells) {
    structures.set(point.x, point.y, room.gid(wall.pack, wallKitTileForCell(bounds, wall, point)));
  }
}

function* maskPoints(mask: CellMaskV1): Iterable<TilePointV1> {
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (let x = mask.frame.x + span.startOffset; x < mask.frame.x + span.endOffset; x += 1) {
      yield { x, y };
    }
  }
}

function assertMaterializedBounds(room: RoomBuilder, bounds: TileRectV1): void {
  for (const [name, value] of Object.entries(bounds)) {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`materialized shell bounds.${name} must be a safe integer`);
    }
  }
  if (
    bounds.width < 1 ||
    bounds.height < 1 ||
    bounds.x < 0 ||
    bounds.y < 0 ||
    bounds.x + bounds.width > room.width ||
    bounds.y + bounds.height > room.height
  ) {
    throw new RangeError(`materialized shell bounds must fit inside ${room.width}x${room.height}`);
  }
}

export interface MaterializedRectShellPaint {
  bounds: TileRectV1;
  floorVisualMask: CellMaskV1;
  wallVisualMask: CellMaskV1;
  floor: WangMaterial;
  wall: WallKit;
}

/**
 * Paint the renderer-specific visual half of an already materialized
 * rectangular shell.
 *
 * The supplied masks are the sole authority for which cells render. This
 * function never derives or mutates collision, discovers an interior, or cuts
 * an opening from authored parameters.
 */
export function paintMaterializedRectShell(
  room: RoomBuilder,
  paint: MaterializedRectShellPaint,
): void {
  const { bounds, floorVisualMask, wallVisualMask, floor, wall } = paint;
  assertMaterializedBounds(room, bounds);
  assertCellMaskV1(floorVisualMask);
  assertCellMaskV1(wallVisualMask);
  assertCellMaskFrameEqual(floorVisualMask.frame, wallVisualMask.frame);
  const frame = floorVisualMask.frame;
  if (
    frame.coordinateSpace !== "room" ||
    frame.x !== 0 ||
    frame.y !== 0 ||
    frame.width !== room.width ||
    frame.height !== room.height
  ) {
    throw new TypeError("materialized shell masks must use the complete RoomBuilder room frame");
  }

  const expectedFloor = createCellMask(
    frame,
    Array.from({ length: bounds.height }, (_, offset) => ({
      rowOffset: bounds.y + offset,
      startOffset: bounds.x,
      endOffset: bounds.x + bounds.width,
    })),
  );
  if (!cellMaskEquals(floorVisualMask, expectedFloor)) {
    throw new Error("the first materialized shell lowerer requires a full rectangular floor mask");
  }

  // Validate the entire wall mask before creating any layer or writing a tile.
  const wallCells = [...maskPoints(wallVisualMask)];
  for (const point of wallCells) {
    wallKitTileForCell(bounds, wall, point);
  }

  paintCornerWangFloorRect(room, bounds, floor);
  paintWallKitCells(room, bounds, wall, wallCells);
}

/**
 * Stamp a rectangular INTERIOR: a solid floor fill and a collided
 * wall ring, painted over corner-wang floor + wall sets. The wall ring COLLIDES
 * as it is painted — the coupling that keeps the enclosure honest, so the
 * reachability lint can prove the only way in or out is a cut door. The north
 * wall is `northRows` tiles tall (top-down convention: the north face reads
 * above the floor); E/W/S are a 1-tile ring. The floor fills the WHOLE rect
 * (under the walls too) so a cut door reveals floor, not void.
 *
 * This is STRUCTURE. Furniture / deco is a separate pass (owner-decoupled).
 * Contract: the caller has registered the floor + wall packs and called
 * setColliderGid (e.g. via interiorShell) before this runs.
 */
export function stampRoom(
  room: RoomBuilder,
  opts: {
    x: number;
    y: number;
    w: number;
    h: number;
    floor: WangMaterial;
    /** Corner-wang material OR an explicit nine-slice WallKit. */
    wall: WangMaterial | WallKit;
    /** North-wall height in tiles (default 2). Corner-wang path only; a
     * WallKit ring is always 1 tile thick. */
    northRows?: number;
  },
): RoomShell {
  const { x, y, w, h, floor, wall } = opts;
  const northRows = opts.northRows ?? 2;
  const MW = room.width;
  const MH = room.height;
  const grid = (fill: number) =>
    Array.from({ length: MH + 1 }, () => new Array<number>(MW + 1).fill(fill));

  // A border-ring tile: the north band (northRows tall), plus W/E columns and
  // the S row. The whole ring is wall; everything inside is floor.
  const isRing = (tx: number, ty: number) =>
    ty < y + northRows || tx === x || tx === x + w - 1 || ty === y + h - 1;

  // Floor: solid fill across the whole rect (under the walls too, so a cut door
  // reveals floor).
  paintCornerWangFloorRect(room, { x, y, width: w, height: h }, floor);

  const structures = room.layer("structures");
  if (isWallKit(wall)) {
    // Explicit nine-slice ring: one wall tile per border cell, chosen by
    // ring role — no autotiling, no wangset decode. The kit ring is always a
    // 1-tile band (northRows is a corner-wang concept and does not apply).
    const cells: TilePointV1[] = [];
    for (let tx = x; tx < x + w; tx++) {
      cells.push({ x: tx, y }, { x: tx, y: y + h - 1 });
    }
    for (let ty = y + 1; ty < y + h - 1; ty++) {
      cells.push({ x, y: ty }, { x: x + w - 1, y: ty });
    }
    paintWallKitCells(room, { x, y, width: w, height: h }, wall, cells);
  } else {
    // Corner-wang walls: fill each ring tile's four vertices with the wall
    // color so the ring resolves to solid wall + inward-facing edges; interior
    // tiles stay all-base and the resolver skips them.
    const wallGrid = grid(0);
    for (let ty = y; ty < y + h; ty++)
      for (let tx = x; tx < x + w; tx++)
        if (isRing(tx, ty)) {
          wallGrid[ty]![tx] = wall.color;
          wallGrid[ty]![tx + 1] = wall.color;
          wallGrid[ty + 1]![tx] = wall.color;
          wallGrid[ty + 1]![tx + 1] = wall.color;
        }
    room.paintCornerTerrain(structures, wall.pack, wall.wangSet, wallGrid, {
      rect: { x, y, w, h },
    });
  }

  // Collision COUPLED TO THE ART: the corner-wang resolver bleeds wall edge
  // tiles one cell inward past isRing, so colliding isRing alone leaves those
  // visible wall cells walkable (the player stands "in" the wall). Collide
  // every cell that actually carries wall art instead — the paint IS the
  // collision, by construction. A cell is a wall cell iff structures != 0.
  const isWallCell = (tx: number, ty: number) =>
    (structures.layer.data[ty * MW + tx]! & GID_MASK) !== 0;
  for (let ty = y; ty < y + h; ty++)
    for (let tx = x; tx < x + w; tx++) if (isWallCell(tx, ty)) room.collide(tx, ty);

  // Interior = the floor-only region (no wall art), scanned so it adapts to
  // whatever thickness the resolver produced rather than guessing the bleed.
  let ix0 = x + w;
  let iy0 = y + h;
  let ix1 = x - 1;
  let iy1 = y - 1;
  for (let ty = y; ty < y + h; ty++)
    for (let tx = x; tx < x + w; tx++)
      if (!isWallCell(tx, ty)) {
        ix0 = Math.min(ix0, tx);
        iy0 = Math.min(iy0, ty);
        ix1 = Math.max(ix1, tx);
        iy1 = Math.max(iy1, ty);
      }

  const clear = (tx: number, ty: number) => {
    structures.set(tx, ty, 0);
    room.clearCollision(tx, ty);
  };
  // Clear a door slot: from the outer wall edge inward, remove wall cells until
  // the interior floor is reached, so the opening spans the FULL wall depth
  // (not just the outer tile) whatever the resolver's thickness.
  const clearInward = (sx: number, sy: number, dx: number, dy: number): void => {
    let cx = sx;
    let cy = sy;
    while (cx >= x && cx < x + w && cy >= y && cy < y + h && isWallCell(cx, cy)) {
      clear(cx, cy);
      cx += dx;
      cy += dy;
    }
  };

  return {
    bounds: { x, y, w, h },
    interior: { x: ix0, y: iy0, w: ix1 - ix0 + 1, h: iy1 - iy0 + 1 },
    cutDoor(side, pos, width = 2) {
      if (side === "n") {
        for (let d = 0; d < width; d++) clearInward(x + pos + d, y, 0, 1);
        return { x: x + pos, y, width, height: 1 };
      }
      if (side === "s") {
        for (let d = 0; d < width; d++) clearInward(x + pos + d, y + h - 1, 0, -1);
        return { x: x + pos, y: y + h - 1, width, height: 1 };
      }
      if (side === "w") {
        for (let d = 0; d < width; d++) clearInward(x, y + pos + d, 1, 0);
        return { x, y: y + pos, width: 1, height: width };
      }
      for (let d = 0; d < width; d++) clearInward(x + w - 1, y + pos + d, -1, 0);
      return { x: x + w - 1, y: y + pos, width: 1, height: width };
    },
  };
}
