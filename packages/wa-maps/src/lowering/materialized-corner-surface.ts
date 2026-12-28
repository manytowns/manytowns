import { resolveCornerTerrain } from "../autotile.ts";
import { RoomBuilder } from "../builder.ts";
import type { TilesetPack } from "../pack.ts";
import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "../spec/cell-mask.ts";

export type MaterializedCornerSurfaceBandV1 = "ground" | "water" | "paths";

/**
 * Fully resolved, renderer-only corner surface.
 *
 * The planner owns all validation and Wang lookup. The painter receives only
 * pack-local tile IDs that are already proven drawable and an exact semantic
 * write mask, so it cannot invent geometry or collision.
 */
export interface MaterializedCornerSurfacePaintPlanV1 {
  band: MaterializedCornerSurfaceBandV1;
  frame: CellMaskFrameV1;
  packName: string;
  localIds: number[];
  writeMask: CellMaskV1;
}

function forEachMaskCell(mask: CellMaskV1, visit: (x: number, y: number) => void): void {
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (let x = mask.frame.x + span.startOffset; x < mask.frame.x + span.endOffset; x += 1) {
      visit(x, y);
    }
  }
}

/**
 * Resolve a complete room corner grid before RoomBuilder mutation.
 *
 * `writeMask` is the sole authority for physical layer writes. Every selected
 * cell must resolve exactly, remain inside the pack, and use renderer-only art.
 */
export function planMaterializedCornerSurfaceV1(input: {
  band: MaterializedCornerSurfaceBandV1;
  frame: CellMaskFrameV1;
  pack: TilesetPack;
  wangSetName: string;
  cornerGrid: number[][];
  writeMask: CellMaskV1;
}): MaterializedCornerSurfacePaintPlanV1 {
  if (input.frame.coordinateSpace !== "room" || input.frame.x !== 0 || input.frame.y !== 0) {
    throw new TypeError("materialized RoomBuilder surfaces require a room frame at origin (0,0)");
  }
  assertCellMaskV1(input.writeMask);
  assertCellMaskFrameEqual(input.writeMask.frame, input.frame);
  const wangSet = input.pack.wangSets.find((candidate) => candidate.name === input.wangSetName);
  if (!wangSet) {
    throw new TypeError(
      `Wang set ${JSON.stringify(input.wangSetName)} is absent from pack ${JSON.stringify(input.pack.name)}`,
    );
  }
  if (wangSet.type !== "corner") {
    throw new TypeError(
      `Wang set ${JSON.stringify(input.wangSetName)} in pack ${JSON.stringify(input.pack.name)} must be a corner set`,
    );
  }

  const localIds = resolveCornerTerrain(
    input.cornerGrid,
    wangSet,
    input.frame.width,
    input.frame.height,
  );
  const collidingIds = new Set(input.pack.collides);
  forEachMaskCell(input.writeMask, (x, y) => {
    const index = (y - input.frame.y) * input.frame.width + (x - input.frame.x);
    const localId = localIds[index];
    if (localId === undefined || localId === -1) {
      throw new TypeError(
        `${input.band} surface cell (${x},${y}) did not resolve to drawable Wang art`,
      );
    }
    if (!Number.isSafeInteger(localId) || localId < 0 || localId >= input.pack.tileCount) {
      throw new RangeError(
        `${input.band} surface cell (${x},${y}) resolved outside pack ${JSON.stringify(input.pack.name)}`,
      );
    }
    if (collidingIds.has(localId)) {
      throw new TypeError(
        `${input.band} surface cell (${x},${y}) resolved through colliding art tile ${localId}`,
      );
    }
  });

  return {
    band: input.band,
    frame: structuredClone(input.frame),
    packName: input.pack.name,
    localIds,
    writeMask: structuredClone(input.writeMask),
  };
}

/**
 * Paint one preflighted surface without creating or clearing collision.
 *
 * GIDs are also resolved before layer creation so a mismatched compatibility
 * profile fails atomically.
 */
export function paintMaterializedCornerSurfaceV1(
  room: RoomBuilder,
  plan: MaterializedCornerSurfacePaintPlanV1,
): void {
  const gids = plan.localIds.map((localId) =>
    localId === -1 ? 0 : room.gid(plan.packName, localId),
  );
  const layer = room.layer(plan.band);
  forEachMaskCell(plan.writeMask, (x, y) => {
    const index = (y - plan.frame.y) * plan.frame.width + (x - plan.frame.x);
    layer.set(x, y, gids[index]!);
  });
}
