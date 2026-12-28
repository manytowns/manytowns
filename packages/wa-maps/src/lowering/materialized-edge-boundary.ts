import { WangLookup } from "../autotile.ts";
import type { RoomBuilder } from "../builder.ts";
import type { TilesetPack } from "../pack.ts";
import type { CellMaskV1 } from "../spec/cell-mask.ts";

export interface MaterializedEdgeBoundaryBindingV1 {
  pack: string;
  wangSet: string;
  color: number;
}

export interface MaterializedEdgeBoundaryTileV1 {
  x: number;
  y: number;
  localId: number;
}

export interface MaterializedEdgeBoundaryPaintPlanV1 {
  kind: "materialized-edge-boundary-paint-plan-v1";
  packName: string;
  wangSetName: string;
  tiles: MaterializedEdgeBoundaryTileV1[];
}

function maskPoints(mask: CellMaskV1): Array<{ x: number; y: number }> {
  return mask.spans.flatMap((span) => {
    const y = mask.frame.y + span.rowOffset;
    return Array.from(
      { length: span.endOffset - span.startOffset },
      (_, index) => ({
        x: mask.frame.x + span.startOffset + index,
        y,
      }),
    );
  });
}

/**
 * Resolve every edge-Wang role before a RoomBuilder exists. A missing role,
 * invalid color, colliding art tile, or mismatched pack therefore fails
 * atomically before any layer mutation.
 */
export function planMaterializedEdgeBoundaryV1(input: {
  pack: TilesetPack;
  binding: MaterializedEdgeBoundaryBindingV1;
  visualMask: CellMaskV1;
}): MaterializedEdgeBoundaryPaintPlanV1 {
  if (input.binding.pack !== input.pack.name) {
    throw new TypeError(
      `edge boundary binding pack ${JSON.stringify(input.binding.pack)} does not match ${JSON.stringify(input.pack.name)}`,
    );
  }
  const wangSet = input.pack.wangSets.find(
    (candidate) => candidate.name === input.binding.wangSet,
  );
  if (!wangSet) {
    throw new TypeError(
      `edge boundary pack ${JSON.stringify(input.pack.name)} has no Wang set ${JSON.stringify(input.binding.wangSet)}`,
    );
  }
  if (wangSet.type !== "edge") {
    throw new TypeError(
      `edge boundary Wang set ${JSON.stringify(wangSet.name)} must be an edge set`,
    );
  }
  if (
    !Number.isSafeInteger(input.binding.color) ||
    input.binding.color < 1 ||
    input.binding.color > wangSet.colors.length
  ) {
    throw new RangeError(
      `edge boundary color ${input.binding.color} lies outside Wang set ${JSON.stringify(wangSet.name)}`,
    );
  }

  const points = maskPoints(input.visualMask);
  const present = new Set(points.map(({ x, y }) => `${x},${y}`));
  const lookup = new WangLookup(wangSet);
  const collidingIds = new Set(input.pack.collides);
  const color = input.binding.color;
  const tiles = points.map(({ x, y }) => {
    const mask =
      (present.has(`${x},${y - 1}`) ? 1 : 0) |
      (present.has(`${x + 1},${y}`) ? 2 : 0) |
      (present.has(`${x},${y + 1}`) ? 4 : 0) |
      (present.has(`${x - 1},${y}`) ? 8 : 0);
    const wangId = [
      mask & 1 ? color : 0,
      0,
      mask & 2 ? color : 0,
      0,
      mask & 4 ? color : 0,
      0,
      mask & 8 ? color : 0,
      0,
    ];
    const localId = lookup.resolve(wangId, x, y);
    if (
      !Number.isSafeInteger(localId) ||
      localId < 0 ||
      localId >= input.pack.tileCount
    ) {
      throw new RangeError(
        `edge boundary Wang role ${mask} resolved tile ${localId} outside pack ${JSON.stringify(input.pack.name)}`,
      );
    }
    if (collidingIds.has(localId)) {
      throw new TypeError(
        `edge boundary Wang role ${mask} resolved colliding art tile ${localId}`,
      );
    }
    return { x, y, localId };
  });

  return {
    kind: "materialized-edge-boundary-paint-plan-v1",
    packName: input.pack.name,
    wangSetName: wangSet.name,
    tiles,
  };
}

/** Paint preflighted art only; MapIR spatial collision remains authoritative. */
export function paintMaterializedEdgeBoundaryV1(
  room: RoomBuilder,
  plan: MaterializedEdgeBoundaryPaintPlanV1,
): void {
  room.paintResolvedEdgeFeature(
    plan.packName,
    `${plan.wangSetName}-edge`,
    plan.tiles,
    { collide: false },
  );
}
