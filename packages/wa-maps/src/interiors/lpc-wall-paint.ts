/**
 * LPC composite-wall PAINTERS: plan + bank -> tiles on the room.
 *
 * Four surfaces, one invariant — art never owns collision:
 *  - paintLpcCompositeWalls: lowest-level painter (any plan, any cells).
 *  - stampLpcFloorPlan: builder-level stamp for any rectilinear plan (several
 *    rooms, corridors and doorways in one pass); walls derive from floor.
 *  - stampLpcRoom: builder-level room stamp (galleries/dev rooms). Collision
 *    derives from the SAME wall-cell set that drives the art (exact decode
 *    never bleeds, unlike the corner-wang stampRoom path that must rescan
 *    painted art), and doors are inputs so the plan resolves jamb trims in
 *    one deterministic pass.
 *  - paintMaterializedLpcRectShell: the semantic MapIR path. Masks are the
 *    sole authority for which cells render; collision stays entirely with
 *    MapIR (applied by the lowerer), exactly like the wall-kit painter it
 *    sits beside.
 */
import type { RoomBuilder } from "../builder.ts";
import type { TilesetPack } from "../pack.ts";
import { resolveCornerTerrain } from "../autotile.ts";
import {
  paintCornerWangFloorRect,
  type DoorRect,
  type DoorSide,
  type WangMaterial,
} from "../rooms/interior.ts";
import {
  assertCellMaskFrameEqual,
  assertCellMaskV1,
  cellMaskFromPoints,
  cellMaskEquals,
  createCellMask,
  type CellMaskV1,
} from "../spec/cell-mask.ts";
import type { TileRectV1 } from "../spec/schema-types.ts";
import { resolveLpcWallBank, type LpcCompositeWallBinding } from "./lpc-wall-bank.ts";
import { cellKey, planLpcWalls, type LpcWallPlan } from "./lpc-wall-plan.ts";
import type { LpcWallMaterial } from "./lpc-wall-materials.ts";
import { lpcCompositeBindingFor } from "./lpc-wall-materials.ts";

/**
 * Paint a resolved plan. The pack must already be registered on the room.
 *
 * PREFLIGHTS the entire plan before mutating anything: every ceiling
 * signature and face role must resolve in the bank and every tile to a GID,
 * or the call throws naming the unsupported pick — a forged or stale plan
 * (e.g. one carrying the retired "1111" signature) leaves the RoomBuilder
 * byte-identical, with no layer created and no tile written.
 */
export function paintLpcCompositeWalls(
  room: RoomBuilder,
  options: { pack: TilesetPack; binding: LpcCompositeWallBinding; plan: LpcWallPlan },
): void {
  const writes = preflightLpcCompositeWallWrites(room, options);
  paintLpcCompositeWallWrites(room, writes);
}

interface TileWrite {
  x: number;
  y: number;
  gid: number;
}

interface LpcCompositeWallWrites {
  ceiling: TileWrite[];
  faces: TileWrite[];
}

/**
 * Resolve a complete composite-wall plan to GIDs without touching the builder.
 * Keeping resolution separate from application lets higher-level painters
 * preflight every participating material before they create either layer.
 */
function preflightLpcCompositeWallWrites(
  room: RoomBuilder,
  options: { pack: TilesetPack; binding: LpcCompositeWallBinding; plan: LpcWallPlan },
): LpcCompositeWallWrites {
  const { pack, binding, plan } = options;
  const bank = resolveLpcWallBank(pack, binding);
  const ceiling: TileWrite[] = [];
  for (const pick of plan.ceiling) {
    const tileId = bank.ceiling.get(pick.signature);
    if (tileId === undefined) {
      throw new TypeError(
        `wall plan carries unsupported ceiling signature ${JSON.stringify(pick.signature)} ` +
          `at (${pick.x},${pick.y}) — not part of the resolved bank; nothing was painted`,
      );
    }
    ceiling.push({ x: pick.x, y: pick.y, gid: room.gid(binding.pack, tileId) });
  }
  const faces: TileWrite[] = [];
  for (const pick of plan.faces) {
    const tileId = bank.face.get(pick.role);
    if (tileId === undefined) {
      throw new TypeError(
        `wall plan carries unsupported face role ${JSON.stringify(pick.role)} ` +
          `at (${pick.x},${pick.y}) — not part of the resolved bank; nothing was painted`,
      );
    }
    faces.push({ x: pick.x, y: pick.y, gid: room.gid(binding.pack, tileId) });
  }
  return { ceiling, faces };
}

function paintLpcCompositeWallWrites(
  room: RoomBuilder,
  writes: LpcCompositeWallWrites,
): void {
  const structures = room.layer("structures");
  for (const write of writes.ceiling) structures.set(write.x, write.y, write.gid);
  for (const write of writes.faces) structures.set(write.x, write.y, write.gid);
}

export interface LpcDoorSpec {
  side: DoorSide;
  pos: number;
  width?: number;
}

/**
 * A cut doorway. `threshold` is always the OUTERMOST one-tile strip (what an
 * exit/entry area binds to); `passage` is the full cleared cut through the
 * wall's actual depth (what circulation and clearance must keep open). For
 * 1-tile walls they coincide; through the north band the passage is
 * `northRows` deep while the threshold stays one tile.
 */
export interface LpcDoorway {
  threshold: DoorRect;
  passage: DoorRect;
}

export interface LpcRoomShell {
  bounds: { x: number; y: number; w: number; h: number };
  /** Walkable interior (inside walls and faces) — spawn/furnish here. */
  interior: { x: number; y: number; w: number; h: number };
  /** Cut doorways, in input order. */
  doors: LpcDoorway[];
  /** Collided wall cells ("x,y" keys) — the furnisher's support authority. */
  wallCells: ReadonlySet<string>;
  /**
   * The southernmost wall row of the north band. Against-wall furniture backs
   * onto this row + 1; wall-mounts hang on the band itself.
   */
  northWallRow: number;
}

export interface StampLpcRoomOptions {
  x: number;
  y: number;
  w: number;
  h: number;
  floor: WangMaterial;
  /** Wall material from the frozen catalog (lpc-wall-materials.ts). */
  material: LpcWallMaterial;
  /** The registered pack that carries the two wangsets. */
  pack: TilesetPack;
  /**
   * North band thickness in tiles (default 2 = 1 ceiling row + 1 in-band face
   * row, the classic LPC interior look; stampRoom's northRows convention).
   * E/W/S walls stay a 1-tile ring.
   */
  northRows?: number;
  /** Doorways, cut before planning so jamb trims resolve deterministically. */
  doors?: LpcDoorSpec[];
}

interface PreflightedDoor {
  doorway: LpcDoorway;
  cells: { x: number; y: number }[];
}

/**
 * Validate every door against the shell BEFORE anything paints: integer
 * fields, positive width, span inside the wall run, corner exclusion on both
 * ends (a door through a ring corner would orphan a wall run), and no
 * overlapping cuts on a side. Returns each doorway's threshold, passage, and
 * the exact wall cells the cut removes.
 */
function preflightLpcDoors(
  bounds: { x: number; y: number; w: number; h: number },
  northRows: number,
  doors: readonly LpcDoorSpec[],
): PreflightedDoor[] {
  const { x, y, w, h } = bounds;
  const spansBySide = new Map<DoorSide, { pos: number; width: number }[]>();
  return doors.map((door, index) => {
    const label = `stampLpcRoom door[${index}] (${door.side})`;
    const width = door.width ?? 2;
    if (!Number.isSafeInteger(door.pos) || !Number.isSafeInteger(width)) {
      throw new RangeError(`${label}: pos and width must be safe integers`);
    }
    if (width < 1) throw new RangeError(`${label}: width must be at least 1, got ${width}`);
    if (door.side !== "n" && door.side !== "s" && door.side !== "w" && door.side !== "e") {
      throw new RangeError(`${label}: unknown side ${JSON.stringify(door.side)}`);
    }
    const horizontal = door.side === "n" || door.side === "s";
    // Corner exclusion: the first/last ring column (or the north band rows and
    // the south row on the side walls) must remain wall on both ends.
    const min = horizontal ? 1 : northRows;
    const max = horizontal ? w - 1 : h - 1;
    if (door.pos < min || door.pos + width > max) {
      throw new RangeError(
        `${label}: span [${door.pos}, ${door.pos + width}) must lie within [${min}, ${max}) — ` +
          `doors may not cut ring corners or the band ends`,
      );
    }
    const siblings = spansBySide.get(door.side) ?? [];
    for (const other of siblings) {
      if (door.pos < other.pos + other.width && other.pos < door.pos + width) {
        throw new RangeError(
          `${label}: span [${door.pos}, ${door.pos + width}) overlaps an earlier ` +
            `${door.side}-side door at [${other.pos}, ${other.pos + other.width})`,
        );
      }
    }
    siblings.push({ pos: door.pos, width });
    spansBySide.set(door.side, siblings);

    const cells: { x: number; y: number }[] = [];
    if (door.side === "n") {
      for (let d = 0; d < width; d += 1) {
        for (let row = 0; row < northRows; row += 1) cells.push({ x: x + door.pos + d, y: y + row });
      }
      return {
        doorway: {
          threshold: { x: x + door.pos, y, width, height: 1 },
          passage: { x: x + door.pos, y, width, height: northRows },
        },
        cells,
      };
    }
    if (door.side === "s") {
      for (let d = 0; d < width; d += 1) cells.push({ x: x + door.pos + d, y: y + h - 1 });
      const rect = { x: x + door.pos, y: y + h - 1, width, height: 1 };
      return { doorway: { threshold: rect, passage: rect }, cells };
    }
    const column = door.side === "w" ? x : x + w - 1;
    for (let d = 0; d < width; d += 1) cells.push({ x: column, y: y + door.pos + d });
    const rect = { x: column, y: y + door.pos, width: 1, height: width };
    return { doorway: { threshold: rect, passage: rect }, cells };
  });
}

/**
 * Stamp a rectangular LPC-composite interior: floor fill, exact-decode
 * ceiling ring with an `northRows`-tall north band, in-band faces on the
 * band, and collision on exactly the wall-cell set. All shell and door
 * geometry preflights before a single tile paints.
 */
export function stampLpcRoom(room: RoomBuilder, options: StampLpcRoomOptions): LpcRoomShell {
  const { x, y, w, h, floor, material, pack } = options;
  const northRows = options.northRows ?? 2;
  for (const [name, value] of Object.entries({ x, y, w, h, northRows })) {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`stampLpcRoom ${name} must be a safe integer, got ${value}`);
    }
  }
  if (northRows < 1 || h < northRows + 2 || w < 3) {
    throw new RangeError(
      `stampLpcRoom needs w>=3 and h>=northRows+2 (got ${w}x${h}, northRows=${northRows})`,
    );
  }
  if (x < 0 || y < 0 || x + w > room.width || y + h > room.height) {
    throw new RangeError(
      `stampLpcRoom bounds (${x},${y}) ${w}x${h} exceed room ${room.width}x${room.height}`,
    );
  }
  const preflighted = preflightLpcDoors({ x, y, w, h }, northRows, options.doors ?? []);

  const wallCells = new Set<string>();
  for (let ty = y; ty < y + h; ty += 1) {
    for (let tx = x; tx < x + w; tx += 1) {
      const ring = ty < y + northRows || tx === x || tx === x + w - 1 || ty === y + h - 1;
      if (ring) wallCells.add(cellKey(tx, ty));
    }
  }
  for (const door of preflighted) {
    for (const cell of door.cells) wallCells.delete(cellKey(cell.x, cell.y));
  }

  const floorCells = new Set<string>();
  for (let ty = y; ty < y + h; ty += 1) {
    for (let tx = x; tx < x + w; tx += 1) {
      const key = cellKey(tx, ty);
      if (!wallCells.has(key)) floorCells.add(key);
    }
  }

  // In-band faces spend northRows-1 rows of the north band; a 1-row band
  // paints ceilings only (faceRows 0 disables the face pass entirely).
  const binding = lpcCompositeBindingFor(material, {
    faceRows: northRows - 1,
    facePlacement: "in-band",
  });
  const plan = planLpcWalls({
    wallCells,
    floorCells,
    faceRows: binding.faceRows,
    facePlacement: binding.facePlacement,
  });
  const wallWrites = preflightLpcCompositeWallWrites(room, {
    pack,
    binding,
    plan,
  });

  // Planning and every composite-wall bank/GID lookup above complete before
  // the first builder write. Floor fills the WHOLE rect (under walls too) so
  // doorways reveal it, then the already-resolved wall writes apply.
  paintCornerWangFloorRect(room, { x, y, width: w, height: h }, floor);
  paintLpcCompositeWallWrites(room, wallWrites);

  for (const key of wallCells) {
    const comma = key.indexOf(",");
    room.collide(Number(key.slice(0, comma)), Number(key.slice(comma + 1)));
  }

  return {
    bounds: { x, y, w, h },
    interior: { x: x + 1, y: y + northRows, w: w - 2, h: h - northRows - 1 },
    doors: preflighted.map((door) => door.doorway),
    wallCells,
    northWallRow: y + northRows - 1,
  };
}

export interface LpcFloorPlanArea {
  /** Walkable floor cells of this area (walls are derived, never listed). */
  rect: TileRectV1;
  floor: WangMaterial;
}

export interface LpcFloorPlanOptions {
  /**
   * Floor rectangles: rooms, corridors, and the passages that join them.
   * Where rectangles overlap, the later area's floor shows.
   */
  areas: readonly LpcFloorPlanArea[];
  material: LpcWallMaterial;
  /** The lpct-walls pack (already registered on the room). */
  pack: TilesetPack;
  /** Rows of wall standing north of every floor run. Default 2. */
  northRows?: number;
}

export interface LpcFloorPlanShell {
  floorCells: ReadonlySet<string>;
  /** Collided wall cells ("x,y"): the single collision authority. */
  wallCells: ReadonlySet<string>;
}

/** Derive the shared physical shell before choosing how its art is painted. */
export function floorPlanCells(
  room: Pick<RoomBuilder, "width" | "height">,
  areas: readonly { rect: TileRectV1 }[],
  northRows: number,
): LpcFloorPlanShell {
  if (!Number.isSafeInteger(northRows) || northRows < 1) {
    throw new RangeError(
      `stampLpcFloorPlan northRows must be a positive integer, got ${northRows}`,
    );
  }
  if (areas.length === 0) throw new RangeError("stampLpcFloorPlan needs at least one area");

  const floorCells = new Set<string>();
  for (const [index, area] of areas.entries()) {
    const { x, y, width, height } = area.rect;
    for (const [name, value] of Object.entries({ x, y, width, height })) {
      if (!Number.isSafeInteger(value)) {
        throw new RangeError(`stampLpcFloorPlan area[${index}] ${name} must be a safe integer`);
      }
    }
    if (width < 1 || height < 1) {
      throw new RangeError(`stampLpcFloorPlan area[${index}] must be at least 1x1`);
    }
    if (x < 0 || y < 0 || x + width > room.width || y + height > room.height) {
      throw new RangeError(
        `stampLpcFloorPlan area[${index}] (${x},${y}) ${width}x${height} exceeds the ` +
          `${room.width}x${room.height} map`,
      );
    }
    for (let ty = y; ty < y + height; ty += 1) {
      for (let tx = x; tx < x + width; tx += 1) floorCells.add(cellKey(tx, ty));
    }
  }

  const wallCells = new Set<string>();
  for (const key of floorCells) {
    const comma = key.indexOf(",");
    const fx = Number(key.slice(0, comma));
    const fy = Number(key.slice(comma + 1));
    for (let dy = -northRows; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const wx = fx + dx;
        const wy = fy + dy;
        // Floor on the map edge is an exit: beyond it there is nothing to wall.
        if (wx < 0 || wy < 0 || wx >= room.width || wy >= room.height) continue;
        const cell = cellKey(wx, wy);
        if (!floorCells.has(cell)) wallCells.add(cell);
      }
    }
  }

  return { floorCells, wallCells };
}

/**
 * Stamp a walled interior of ANY rectilinear shape from its floor plan:
 * several rooms, corridors and doorways in one composite-wall pass. Walls
 * are derived from the floor, one cell around every floor cell and
 * `northRows` deep on its north side, so a doorway is simply a floor
 * rectangle joining two rooms and its jambs, lintel face and trims resolve
 * with the rest. Floor on the map edge is an exit and gets no wall beyond
 * it. Cells that are neither floor nor wall stay void.
 *
 * The wall sheet's limits apply (lpc-wall-plan.ts): a wall between two
 * floors must be at least two cells thick side to side, and three rows deep
 * where a room lies north of another (its south wall plus the lower room's
 * two-row band). Geometry the sheet cannot draw throws before anything
 * paints.
 */
export function stampLpcFloorPlan(
  room: RoomBuilder,
  options: LpcFloorPlanOptions,
): LpcFloorPlanShell {
  const northRows = options.northRows ?? 2;
  const { floorCells, wallCells } = floorPlanCells(room, options.areas, northRows);

  const binding = lpcCompositeBindingFor(options.material, {
    faceRows: northRows - 1,
    facePlacement: "in-band",
  });
  const plan = planLpcWalls({
    wallCells,
    floorCells,
    faceRows: binding.faceRows,
    facePlacement: binding.facePlacement,
  });
  const wallWrites = preflightLpcCompositeWallWrites(room, { pack: options.pack, binding, plan });

  // Wall trims are drawn over floor, so each area first paints out to its
  // own walls; the exact floors then go on top in area order.
  for (const area of options.areas) {
    const { x, y, width, height } = area.rect;
    const x0 = Math.max(0, x - 1);
    const y0 = Math.max(0, y - northRows);
    const x1 = Math.min(room.width, x + width + 1);
    const y1 = Math.min(room.height, y + height + 1);
    paintCornerWangFloorRect(room, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, area.floor);
  }
  for (const area of options.areas) paintCornerWangFloorRect(room, area.rect, area.floor);
  paintLpcCompositeWallWrites(room, wallWrites);

  for (const key of wallCells) {
    const comma = key.indexOf(",");
    room.collide(Number(key.slice(0, comma)), Number(key.slice(comma + 1)));
  }
  return { floorCells, wallCells };
}

export interface MaterializedLpcRectShellPaint {
  bounds: TileRectV1;
  floorVisualMask: CellMaskV1;
  /**
   * Authoritative ceiling/primary-wall cells. In-band faces are deliberately
   * excluded: the two masks together reconstruct the physical wall band.
   */
  primaryWallVisualMask: CellMaskV1;
  /**
   * Sibling physical wall cells that are solid for topology but are neither
   * planned nor painted by this contribution.
   */
  solidWallMask?: CellMaskV1;
  /**
   * Renderer-neutral projected face geometry materialized by MapIR. `null`
   * keeps the existing ceiling-only path.
   */
  projectedFace: MaterializedLpcProjectedFaceV1 | null;
  floor: WangMaterial;
  /** Registered pack carrying `floor`; supplied explicitly for pure preflight. */
  floorPack: TilesetPack;
  composite: LpcCompositeWallBinding;
  pack: TilesetPack;
}

export interface MaterializedLpcProjectedFaceV1 {
  kind: "south-facing-wall-v1";
  placement: "overhang" | "in-band";
  rowCount: number;
  mask: CellMaskV1;
}

function maskCellKeys(mask: CellMaskV1): Set<string> {
  const keys = new Set<string>();
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    for (
      let x = mask.frame.x + span.startOffset;
      x < mask.frame.x + span.endOffset;
      x += 1
    ) {
      keys.add(cellKey(x, y));
    }
  }
  return keys;
}

function assertMaskInsideBounds(
  label: string,
  mask: CellMaskV1,
  bounds: TileRectV1,
): void {
  for (const span of mask.spans) {
    const y = mask.frame.y + span.rowOffset;
    const startX = mask.frame.x + span.startOffset;
    const endX = mask.frame.x + span.endOffset;
    if (
      y < bounds.y ||
      y >= bounds.y + bounds.height ||
      startX < bounds.x ||
      endX > bounds.x + bounds.width
    ) {
      throw new RangeError(`${label} must stay inside the materialized shell bounds`);
    }
  }
}

/**
 * Resolve the exact rectangular floor fill to GIDs without creating `ground`.
 * This mirrors paintCornerWangFloorRect's rect-limited constant corner grid,
 * but returns an immutable write plan so a later wall failure cannot leave a
 * partially painted room (and a floor failure cannot leave an empty layer).
 */
function preflightCornerWangFloorWrites(
  room: RoomBuilder,
  bounds: TileRectV1,
  floor: WangMaterial,
  pack: TilesetPack,
): TileWrite[] {
  if (pack.name !== floor.pack) {
    throw new TypeError(
      `floor material names pack ${JSON.stringify(floor.pack)}, ` +
        `but preflight received ${JSON.stringify(pack.name)}`,
    );
  }
  const wangSet = pack.wangSets.find((candidate) => candidate.name === floor.wangSet);
  if (!wangSet) {
    throw new TypeError(
      `floor pack ${JSON.stringify(pack.name)} has no wangset ${JSON.stringify(floor.wangSet)}`,
    );
  }
  if (wangSet.type !== "corner") {
    throw new TypeError(
      `floor wangset ${JSON.stringify(floor.wangSet)} must be a corner set, got ` +
        `${JSON.stringify(wangSet.type)}`,
    );
  }
  if (
    !Number.isSafeInteger(floor.color) ||
    floor.color < 1 ||
    floor.color > wangSet.colors.length
  ) {
    throw new RangeError(
      `floor color ${floor.color} outside wangset ${JSON.stringify(floor.wangSet)} ` +
        `(1..${wangSet.colors.length})`,
    );
  }

  const cornerGrid = Array.from({ length: bounds.height + 1 }, () =>
    new Array<number>(bounds.width + 1).fill(floor.color),
  );
  const localIds = resolveCornerTerrain(
    cornerGrid,
    wangSet,
    bounds.width,
    bounds.height,
  );
  return localIds.map((localId, index) => {
    if (localId < 0) {
      throw new TypeError(
        `floor wangset ${JSON.stringify(floor.wangSet)} resolved an empty tile inside the fill`,
      );
    }
    return {
      x: bounds.x + (index % bounds.width),
      y: bounds.y + Math.floor(index / bounds.width),
      gid: room.gid(floor.pack, localId),
    };
  });
}

/**
 * Paint the renderer-specific visual half of a materialized rectangular shell
 * with LPC composite walls — the optional sibling of the wall-kit painter in
 * rooms/interior.ts, with the same mask discipline: the supplied masks are
 * the sole authority for which cells render; this function never derives or
 * mutates collision, discovers an interior, or cuts an opening.
 *
 * The supplied masks are the SOLE authority for which cells render. The pure
 * LPC planner independently reconstructs the expected ceiling and face sets,
 * and both must equal the declared masks before the RoomBuilder is touched.
 * Builder-level rooms (stampLpcRoom) remain unchanged and own their geometry
 * outright.
 */
export function paintMaterializedLpcRectShell(
  room: RoomBuilder,
  paint: MaterializedLpcRectShellPaint,
): void {
  const {
    bounds,
    floorVisualMask,
    primaryWallVisualMask,
    solidWallMask,
    projectedFace,
    floor,
    floorPack,
    composite,
    pack,
  } = paint;
  const faceRows = projectedFace?.rowCount ?? 0;
  const facePlacement = projectedFace?.placement ?? composite.facePlacement;
  if (projectedFace === null && composite.faceRows !== 0) {
    throw new TypeError(
      "materialized LPC shell requires composite faceRows: 0 when projectedFace is null",
    );
  }
  if (projectedFace !== null) {
    if (projectedFace.kind !== "south-facing-wall-v1") {
      throw new TypeError(
        `materialized LPC shell projectedFace kind must be "south-facing-wall-v1"`,
      );
    }
    if (
      projectedFace.placement !== "overhang" &&
      projectedFace.placement !== "in-band"
    ) {
      throw new TypeError("materialized LPC shell projectedFace placement is unsupported");
    }
    if (!Number.isSafeInteger(projectedFace.rowCount) || projectedFace.rowCount < 1) {
      throw new RangeError(
        "materialized LPC shell projectedFace rowCount must be a positive safe integer",
      );
    }
    if (
      composite.faceRows !== projectedFace.rowCount ||
      composite.facePlacement !== projectedFace.placement
    ) {
      throw new TypeError(
        "materialized LPC shell composite face geometry must agree with projectedFace",
      );
    }
  }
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
  assertCellMaskV1(floorVisualMask);
  assertCellMaskV1(primaryWallVisualMask);
  assertCellMaskFrameEqual(floorVisualMask.frame, primaryWallVisualMask.frame);
  if (solidWallMask !== undefined) {
    assertCellMaskV1(solidWallMask);
    assertCellMaskFrameEqual(floorVisualMask.frame, solidWallMask.frame);
  }
  if (projectedFace !== null) {
    assertCellMaskV1(projectedFace.mask);
    assertCellMaskFrameEqual(floorVisualMask.frame, projectedFace.mask.frame);
  }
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
    throw new Error("the materialized LPC shell painter requires a full rectangular floor mask");
  }
  assertMaskInsideBounds("primaryWallVisualMask", primaryWallVisualMask, bounds);
  if (solidWallMask !== undefined) {
    assertMaskInsideBounds("solidWallMask", solidWallMask, bounds);
  }
  if (projectedFace !== null) {
    assertMaskInsideBounds("projectedFace.mask", projectedFace.mask, bounds);
  }

  const primaryWallCells = maskCellKeys(primaryWallVisualMask);
  const projectedFaceCells =
    projectedFace === null ? new Set<string>() : maskCellKeys(projectedFace.mask);
  const solidWallCells =
    solidWallMask === undefined ? new Set<string>() : maskCellKeys(solidWallMask);
  for (const key of projectedFaceCells) {
    if (primaryWallCells.has(key)) {
      throw new Error(
        "materialized LPC shell primaryWallVisualMask and projectedFace.mask must be disjoint",
      );
    }
  }
  for (const key of solidWallCells) {
    if (primaryWallCells.has(key) || projectedFaceCells.has(key)) {
      throw new Error(
        "materialized LPC shell owned wall masks and solidWallMask must be disjoint",
      );
    }
  }

  // In-band faces occupy physical wall cells; overhang faces occupy walkable
  // floor and therefore must not become wall/collision authority.
  const wallCells = new Set(primaryWallCells);
  if (projectedFace?.placement === "in-band") {
    for (const key of projectedFaceCells) wallCells.add(key);
  }
  const floorCells = new Set<string>();
  for (let yy = bounds.y; yy < bounds.y + bounds.height; yy += 1) {
    for (let xx = bounds.x; xx < bounds.x + bounds.width; xx += 1) {
      const key = cellKey(xx, yy);
      if (!wallCells.has(key) && !solidWallCells.has(key)) floorCells.add(key);
    }
  }

  const plan = planLpcWalls({
    wallCells,
    floorCells,
    faceRows,
    facePlacement,
  });
  const plannedCeilingMask = cellMaskFromPoints(
    frame,
    plan.ceiling.map(({ x, y }) => ({ x, y })),
  );
  if (!cellMaskEquals(plannedCeilingMask, primaryWallVisualMask)) {
    throw new Error(
      "materialized LPC shell planned ceiling cells must exactly equal primaryWallVisualMask",
    );
  }
  const plannedFaceMask = cellMaskFromPoints(
    frame,
    plan.faces.map(({ x, y }) => ({ x, y })),
  );
  const declaredFaceMask =
    projectedFace?.mask ?? cellMaskFromPoints(frame, []);
  if (!cellMaskEquals(plannedFaceMask, declaredFaceMask)) {
    throw new Error(
      "materialized LPC shell planned face cells must exactly equal projectedFace.mask",
    );
  }

  // Resolve every floor and wall pick, including its registered-pack GID,
  // before asking RoomBuilder for either layer. A malformed binding therefore
  // cannot leave a painted floor (and a malformed floor cannot leave even an
  // empty ground layer) behind.
  const floorWrites = preflightCornerWangFloorWrites(room, bounds, floor, floorPack);
  const wallWrites = preflightLpcCompositeWallWrites(room, {
    pack,
    binding: composite,
    plan,
  });

  const ground = room.layer("ground");
  for (const write of floorWrites) ground.set(write.x, write.y, write.gid);
  paintLpcCompositeWallWrites(room, wallWrites);
}
