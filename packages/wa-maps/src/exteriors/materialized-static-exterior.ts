import { RoomBuilder } from "../builder.ts";
import type { TilesetPack } from "../pack.ts";
import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  type CellMaskFrameV1,
  type CellMaskV1,
} from "../spec/cell-mask.ts";
import { compareUtf8 } from "../spec/validate-inputs.ts";

export type MaterializedStaticExteriorBandV1 = "structures" | "above-props";

/** Pack-boundary coordinates for one precomposed exterior sprite. */
export interface MaterializedStaticExteriorBindingV1 {
  packName: string;
  sourceColumn: number;
  sourceRow: number;
  widthTiles: number;
  heightTiles: number;
}

/**
 * One already-materialized visual contribution.
 *
 * The semantic planner, not this renderer, chooses the band, depth anchor, and
 * exact cells. Every cell of the bound sprite must appear in exactly one slice.
 */
export interface MaterializedStaticExteriorRenderSliceV1 {
  band: MaterializedStaticExteriorBandV1;
  anchorRow: number;
  mask: CellMaskV1;
}

export interface MaterializedStaticExteriorWriteV1 {
  layerName: string;
  x: number;
  y: number;
  localId: number;
}

export interface MaterializedStaticExteriorPaintPlanV1 {
  frame: CellMaskFrameV1;
  packName: string;
  /**
   * Preserved semantic authority for the caller's one collision pass.
   *
   * `paintMaterializedStaticExteriorV1` deliberately never applies, clears, or
   * marks it. Keeping it on the plan makes that separation reviewable.
   */
  collisionAuthority: CellMaskV1;
  writes: MaterializedStaticExteriorWriteV1[];
}

export interface MaterializedStaticExteriorPlacementPaintPlanV1 {
  placementId: string;
  plan: MaterializedStaticExteriorPaintPlanV1;
}

export interface MaterializedStaticExteriorExactWriteV1
  extends MaterializedStaticExteriorWriteV1 {
  placementId: string;
  packName: string;
}

export interface MaterializedStaticExteriorSetPaintPlanV1 {
  frame: CellMaskFrameV1;
  writes: MaterializedStaticExteriorExactWriteV1[];
}

function forEachMaskCell(mask: CellMaskV1, visit: (x: number, y: number) => void): void {
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (
      let x = mask.frame.x + span.startOffset;
      x < mask.frame.x + span.endOffset;
      x += 1
    ) {
      visit(x, y);
    }
  }
}

function assertPositiveSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(`${label} must be a positive safe integer`);
  }
}

function assertNonnegativeSafeInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`${label} must be a nonnegative safe integer`);
  }
}

function cellKey(x: number, y: number): string {
  return `${x},${y}`;
}

function layerNameFor(
  band: MaterializedStaticExteriorBandV1,
  anchorRow: number,
): string {
  return `${band}@${anchorRow}`;
}

/**
 * Resolve a static exterior against explicit render and collision authorities.
 *
 * This is the compatibility-profile boundary: pack-local source geometry is
 * resolved here and never enters RoomSpec/MapIR. The visual masks must form an
 * exact, non-overlapping partition of the sprite rectangle; collision may be
 * any reviewed subset of that rectangle and is only carried through.
 */
export function planMaterializedStaticExteriorV1(input: {
  frame: CellMaskFrameV1;
  pack: TilesetPack;
  binding: MaterializedStaticExteriorBindingV1;
  origin: { x: number; y: number };
  renderSlices: readonly MaterializedStaticExteriorRenderSliceV1[];
  collisionAuthority: CellMaskV1;
}): MaterializedStaticExteriorPaintPlanV1 {
  if (
    input.frame.coordinateSpace !== "room" ||
    input.frame.x !== 0 ||
    input.frame.y !== 0
  ) {
    throw new TypeError("materialized static exteriors require a room frame at origin (0,0)");
  }
  assertNonnegativeSafeInteger(input.origin.x, "origin.x");
  assertNonnegativeSafeInteger(input.origin.y, "origin.y");
  assertNonnegativeSafeInteger(input.binding.sourceColumn, "binding.sourceColumn");
  assertNonnegativeSafeInteger(input.binding.sourceRow, "binding.sourceRow");
  assertPositiveSafeInteger(input.binding.widthTiles, "binding.widthTiles");
  assertPositiveSafeInteger(input.binding.heightTiles, "binding.heightTiles");
  if (input.binding.packName !== input.pack.name) {
    throw new TypeError(
      `binding pack ${JSON.stringify(input.binding.packName)} does not match ${JSON.stringify(input.pack.name)}`,
    );
  }
  if (
    !Number.isSafeInteger(input.pack.columns) ||
    input.pack.columns < 1 ||
    !Number.isSafeInteger(input.pack.tileCount) ||
    input.pack.tileCount < 1 ||
    input.pack.tileCount % input.pack.columns !== 0
  ) {
    throw new TypeError(`pack ${JSON.stringify(input.pack.name)} has invalid tile geometry`);
  }
  if (input.pack.collides.length > 0) {
    throw new TypeError(
      `static exterior art pack ${JSON.stringify(input.pack.name)} must not carry collision`,
    );
  }
  const sourceRows = input.pack.tileCount / input.pack.columns;
  if (
    input.binding.sourceColumn + input.binding.widthTiles > input.pack.columns ||
    input.binding.sourceRow + input.binding.heightTiles > sourceRows
  ) {
    throw new RangeError("static exterior binding extends outside its source pack");
  }
  if (
    input.origin.x + input.binding.widthTiles > input.frame.width ||
    input.origin.y + input.binding.heightTiles > input.frame.height
  ) {
    throw new RangeError("static exterior sprite extends outside its room frame");
  }
  if (input.renderSlices.length < 1) {
    throw new TypeError("static exterior requires at least one materialized render slice");
  }

  assertCellMaskV1(input.collisionAuthority);
  assertCellMaskFrameEqual(input.collisionAuthority.frame, input.frame);
  forEachMaskCell(input.collisionAuthority, (x, y) => {
    if (
      x < input.origin.x ||
      x >= input.origin.x + input.binding.widthTiles ||
      y < input.origin.y ||
      y >= input.origin.y + input.binding.heightTiles
    ) {
      throw new RangeError(
        `collision authority cell (${x},${y}) lies outside the exterior sprite`,
      );
    }
  });

  const claimed = new Set<string>();
  const writes: MaterializedStaticExteriorWriteV1[] = [];
  for (const [sliceIndex, slice] of input.renderSlices.entries()) {
    if (slice.band !== "structures" && slice.band !== "above-props") {
      throw new TypeError(`renderSlices[${sliceIndex}].band is unsupported`);
    }
    if (
      !Number.isSafeInteger(slice.anchorRow) ||
      slice.anchorRow < 0 ||
      slice.anchorRow >= input.frame.height
    ) {
      throw new RangeError(`renderSlices[${sliceIndex}].anchorRow lies outside the room`);
    }
    assertCellMaskV1(slice.mask);
    assertCellMaskFrameEqual(slice.mask.frame, input.frame);
    forEachMaskCell(slice.mask, (x, y) => {
      if (
        x < input.origin.x ||
        x >= input.origin.x + input.binding.widthTiles ||
        y < input.origin.y ||
        y >= input.origin.y + input.binding.heightTiles
      ) {
        throw new RangeError(`render cell (${x},${y}) lies outside the exterior sprite`);
      }
      const key = cellKey(x, y);
      if (claimed.has(key)) {
        throw new TypeError(`render cell (${x},${y}) appears in more than one slice`);
      }
      claimed.add(key);
      const sourceColumn = input.binding.sourceColumn + x - input.origin.x;
      const sourceRow = input.binding.sourceRow + y - input.origin.y;
      const localId = sourceRow * input.pack.columns + sourceColumn;
      if (
        !Number.isSafeInteger(localId) ||
        localId < 0 ||
        localId >= input.pack.tileCount
      ) {
        throw new RangeError(`render cell (${x},${y}) resolved outside its source pack`);
      }
      writes.push({
        layerName: layerNameFor(slice.band, slice.anchorRow),
        x,
        y,
        localId,
      });
    });
  }

  const expectedCellCount = input.binding.widthTiles * input.binding.heightTiles;
  if (claimed.size !== expectedCellCount) {
    throw new TypeError(
      `render slices cover ${claimed.size}/${expectedCellCount} exterior sprite cells`,
    );
  }
  for (
    let y = input.origin.y;
    y < input.origin.y + input.binding.heightTiles;
    y += 1
  ) {
    for (
      let x = input.origin.x;
      x < input.origin.x + input.binding.widthTiles;
      x += 1
    ) {
      if (!claimed.has(cellKey(x, y))) {
        throw new TypeError(`render slices omit exterior sprite cell (${x},${y})`);
      }
    }
  }

  writes.sort(
    (left, right) =>
      compareUtf8(left.layerName, right.layerName) ||
      left.y - right.y ||
      left.x - right.x,
  );
  return {
    frame: structuredClone(input.frame),
    packName: input.pack.name,
    collisionAuthority: structuredClone(input.collisionAuthority),
    writes,
  };
}

/**
 * Flatten independently planned static exteriors into one exact-write plan.
 *
 * Static exteriors write through `TileLayerHandle.set`, so RoomBuilder's
 * stamp-overlap index cannot see them. This set-level preflight is therefore
 * the collision authority for direct visual writes: the same cell may appear
 * at different depth-layer names, but never twice on the same exact layer.
 */
export function planMaterializedStaticExteriorSetV1(
  placements: readonly MaterializedStaticExteriorPlacementPaintPlanV1[],
): MaterializedStaticExteriorSetPaintPlanV1 {
  if (placements.length < 1) {
    throw new TypeError("static exterior set requires at least one placement plan");
  }
  const frame = placements[0]!.plan.frame;
  const placementIds = new Set<string>();
  const claimed = new Map<string, string>();
  const writes: MaterializedStaticExteriorExactWriteV1[] = [];
  for (const [placementIndex, placement] of placements.entries()) {
    if (placement.placementId.length < 1) {
      throw new TypeError(`static exterior placement plan ${placementIndex} has no id`);
    }
    if (placementIds.has(placement.placementId)) {
      throw new TypeError(
        `static exterior placement plan id ${JSON.stringify(placement.placementId)} is duplicated`,
      );
    }
    placementIds.add(placement.placementId);
    assertCellMaskFrameEqual(placement.plan.frame, frame);
    for (const write of placement.plan.writes) {
      const key = `${write.layerName}:${write.x},${write.y}`;
      const priorPlacementId = claimed.get(key);
      if (priorPlacementId !== undefined) {
        throw new TypeError(
          `static exterior placements ${JSON.stringify(priorPlacementId)} and ${JSON.stringify(placement.placementId)} both claim ${key}`,
        );
      }
      claimed.set(key, placement.placementId);
      writes.push({
        placementId: placement.placementId,
        packName: placement.plan.packName,
        ...write,
      });
    }
  }
  writes.sort(
    (left, right) =>
      compareUtf8(left.layerName, right.layerName) ||
      left.y - right.y ||
      left.x - right.x ||
      compareUtf8(left.placementId, right.placementId) ||
      compareUtf8(left.packName, right.packName) ||
      left.localId - right.localId,
  );
  return { frame: structuredClone(frame), writes };
}

/** Paint a set-level plan only after every pack-local ID resolves. */
export function paintMaterializedStaticExteriorSetV1(
  room: RoomBuilder,
  plan: MaterializedStaticExteriorSetPaintPlanV1,
): void {
  if (
    plan.frame.coordinateSpace !== "room" ||
    plan.frame.x !== 0 ||
    plan.frame.y !== 0 ||
    plan.frame.width !== room.width ||
    plan.frame.height !== room.height
  ) {
    throw new TypeError("static exterior set plan frame does not match the RoomBuilder");
  }
  const occupied = new Set<string>();
  for (const [index, write] of plan.writes.entries()) {
    if (
      write.placementId.length < 1 ||
      write.packName.length < 1 ||
      !/^(?:structures|above-props)@[0-9]+$/.test(write.layerName) ||
      !Number.isSafeInteger(write.x) ||
      !Number.isSafeInteger(write.y) ||
      write.x < 0 ||
      write.x >= room.width ||
      write.y < 0 ||
      write.y >= room.height ||
      !Number.isSafeInteger(write.localId) ||
      write.localId < 0
    ) {
      throw new TypeError(`static exterior set write ${index} is invalid`);
    }
    const key = `${write.layerName}:${write.x},${write.y}`;
    if (occupied.has(key)) {
      throw new TypeError(`static exterior set write ${index} duplicates ${key}`);
    }
    occupied.add(key);
  }
  const resolved = plan.writes.map((write) => ({
    ...write,
    gid: room.gid(write.packName, write.localId),
  }));
  const layers = new Map<string, ReturnType<RoomBuilder["layer"]>>();
  for (const write of resolved) {
    let layer = layers.get(write.layerName);
    if (!layer) {
      layer = room.layer(write.layerName);
      layers.set(write.layerName, layer);
    }
    layer.set(write.x, write.y, write.gid);
  }
}

/**
 * Paint a completely preflighted exterior without touching collision.
 *
 * Every coordinate and GID resolves before the first physical layer is
 * created, so a stale compatibility profile fails atomically.
 */
export function paintMaterializedStaticExteriorV1(
  room: RoomBuilder,
  plan: MaterializedStaticExteriorPaintPlanV1,
): void {
  if (
    plan.frame.coordinateSpace !== "room" ||
    plan.frame.x !== 0 ||
    plan.frame.y !== 0 ||
    plan.frame.width !== room.width ||
    plan.frame.height !== room.height
  ) {
    throw new TypeError("static exterior plan frame does not match the RoomBuilder");
  }
  assertCellMaskV1(plan.collisionAuthority);
  assertCellMaskFrameEqual(plan.collisionAuthority.frame, plan.frame);
  const occupied = new Set<string>();
  for (const [index, write] of plan.writes.entries()) {
    if (
      !/^(?:structures|above-props)@[0-9]+$/.test(write.layerName) ||
      !Number.isSafeInteger(write.x) ||
      !Number.isSafeInteger(write.y) ||
      write.x < 0 ||
      write.x >= room.width ||
      write.y < 0 ||
      write.y >= room.height ||
      !Number.isSafeInteger(write.localId) ||
      write.localId < 0
    ) {
      throw new TypeError(`static exterior write ${index} is invalid`);
    }
    const key = `${write.layerName}:${write.x},${write.y}`;
    if (occupied.has(key)) {
      throw new TypeError(`static exterior write ${index} duplicates ${key}`);
    }
    occupied.add(key);
  }

  const resolved = plan.writes.map((write) => ({
    ...write,
    gid: room.gid(plan.packName, write.localId),
  }));
  const layers = new Map<string, ReturnType<RoomBuilder["layer"]>>();
  for (const write of resolved) {
    let layer = layers.get(write.layerName);
    if (!layer) {
      layer = room.layer(write.layerName);
      layers.set(write.layerName, layer);
    }
    layer.set(write.x, write.y, write.gid);
  }
}
