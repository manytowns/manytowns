/**
 * Deterministic interior FURNISHER.
 *
 * A planner, not a painter: planFurnishings() turns a furnish INTENT (room
 * function, density, seed identity, explicit overrides) plus a materialized
 * CONTEXT (interior, wall cells, doors, starts, port approaches) into an
 * ordered placement list; applyFurnishings() lowers that list through the
 * existing stampPrefab — no atlas math, no new collision rules.
 *
 * Contracts it holds:
 *  - Selection is EXACT-KEY against the reviewed curation overlay
 *    (packs/interior-curation.ts); no runtime substring guessing.
 *  - The review-excluded keys (the overlay's low-confidence set; currently
 *    the 8 confirmed horse-head mounts) never auto-select; an explicit
 *    overrides.include re-admits one deliberately.
 *  - The reviewed ANCHOR lowers to the runtime class (floor-decal →
 *    ground-decal, wall-mount → wall-mount, on-surface → drape), and the
 *    planner's occupancy accounting matches the resulting runtime collision
 *    EXACTLY — a placement blocks cells iff its stamp will collide.
 *  - Support rules validate before placement: wall-behind (a wall cell north
 *    of every backing column), wall-face (mounted fully on free wall cells),
 *    floor (footprint on free interior floor), host-surface (art on a free
 *    span of an explicitly host-affording placed surface), none (decal).
 *  - Circulation is preserved: after every colliding placement, every door
 *    passage, start, and port-approach cell must stay mutually reachable,
 *    or the position is rejected.
 *  - Determinism: all choice flows through the compiler PRNG, seeded by the
 *    intent's room identity and forked per slot over the sorted candidate
 *    keys — same intent + context, same plan, byte for byte.
 */
import type { RoomBuilder } from "../builder.ts";
import type { Prefab } from "../builder/kits.ts";
import { PROPS } from "../../packs/prop-prefabs.ts";
import {
  INTERIOR_CURATION,
  interiorCurationFor,
  REVIEW_EXCLUDED_KEYS,
  type CurationAnchor,
  type InteriorCurationRow,
} from "../../packs/interior-curation.ts";
import { deriveMasterKey, forkPrng } from "../spec/prng.ts";
import type { StableIdV1 } from "../spec/schema-types.ts";
import { cellKey } from "../interiors/lpc-wall-plan.ts";
import type { LpcRoomShell } from "../interiors/lpc-wall-paint.ts";

export type FurnishFunction =
  | "bedroom"
  | "kitchen"
  | "study"
  | "workshop"
  | "parlor"
  | "social";

export type FurnishDensity = "sparse" | "normal" | "dense";

export type FurnishPlacementMode = "augment" | "exact";

export interface FurnishExplicitPlacement {
  /** Stable authored identity, required and unique in exact mode. */
  id?: StableIdV1;
  key: string;
  x: number;
  yBase: number;
  /**
   * Exact mode requires null for ordinary art and the stable ID of an earlier
   * explicit placement for a reviewed host relation.
   */
  hostPlacementId?: StableIdV1 | null;
}

export interface FurnishIntent {
  function: FurnishFunction;
  density: FurnishDensity;
  /** Stable room identity (e.g. "dev/interior-proof:bedroom") — the PRNG seed. */
  seed: string;
  overrides?: {
    /**
     * Augment preserves the seeded recipe and appends explicit placements.
     * Exact skips the recipe and plans only the ordered explicit placements.
     */
    mode?: FurnishPlacementMode;
    /** Exact keys admitted into their slots' pools (may re-admit review keys). */
    include?: readonly string[];
    /** Exact keys removed from every pool. */
    exclude?: readonly string[];
    /** Explicit placements, validated fail-closed (a violation throws). */
    place?: readonly FurnishExplicitPlacement[];
  };
}

export interface FurnishContext {
  /** Placement domain for this furnishing pass (inside the walls). */
  interior: { x: number; y: number; w: number; h: number };
  /**
   * Whole-room walkable domain used by circulation checks. Defaults to
   * `interior` for the original single-pass room contract. A zoned pass keeps
   * its placement domain in `interior` while proving navigation across the
   * complete room here.
   */
  navigationDomain?: { x: number; y: number; w: number; h: number };
  /** Collided wall cells ("x,y") — the support authority for wall anchors. */
  wallCells: ReadonlySet<string>;
  /** Southernmost wall row of the north band (mount row; backing row - 1). */
  northWallRow: number;
  /** Door PASSAGE rects; their cells must stay clear and reachable. */
  doors: readonly { x: number; y: number; width: number; height: number }[];
  /** Cells that must stay clear and reachable (spawn markers). */
  starts: readonly { x: number; y: number }[];
  /** Additional must-stay-reachable cells (exit approaches). */
  portApproaches?: readonly { x: number; y: number }[];
  /**
   * Pre-existing collision/occupancy ("x,y") from the room — placements never
   * land on these and circulation routes around them.
   */
  blockedCells?: ReadonlySet<string>;
  /**
   * Walkable cells that furnishing footprints must leave clear (for example,
   * authored circulation spines). Unlike `blockedCells`, these never obstruct
   * the circulation flood.
   */
  reservedCells?: ReadonlySet<string>;
  /**
   * Art claims from earlier furnishing passes. Every new sprite must avoid
   * these cells, irrespective of anchor or runtime collision.
   */
  blockedVisualCells?: ReadonlySet<string>;
  /**
   * Opt-in reviewed projection for north-wall furniture. Omission preserves
   * the legacy art-edge placement contract byte-for-byte.
   */
  wallProjectionMode?: "curated-overlap-v1";
}

export interface FurnishPlacement {
  /** Stable authored identity when this placement came from an explicit intent. */
  id?: StableIdV1;
  key: string;
  x: number;
  yBase: number;
  anchor: CurationAnchor;
  /** Authored host relation when one was supplied explicitly. */
  hostPlacementId?: StableIdV1 | null;
  /** Key of the earlier placement participating in the authored relation. */
  hostKey?: string;
  /** Index of the earlier placement participating in the authored relation. */
  hostIndex?: number;
}

/**
 * Runtime class lowered from the REVIEWED ANCHOR (the overlay outranks the
 * catalog class): floor-decal stamps as ground-decal (decals layer, exempt,
 * no collision — this is what makes the catalog-misclassed floorboards a real
 * decal), wall-mount stamps as wall-mount (props layer, exempt — covers the
 * prop-classed paintings), on-surface stamps as drape (the engine's
 * host-seeking overlay), and floor-standing anchors keep their catalog class.
 */
export function effectiveFurnishClass(
  anchor: CurationAnchor,
  prefab: Prefab,
): NonNullable<Prefab["class"]> {
  if (anchor === "floor-decal") return "ground-decal";
  if (anchor === "wall-mount") return "wall-mount";
  if (anchor === "on-surface") return "drape";
  return prefab.class ?? "prop";
}

/** True iff the placement's stamp will emit collision at runtime. */
export function placementCollides(anchor: CurationAnchor, prefab: Prefab): boolean {
  const effective = effectiveFurnishClass(anchor, prefab);
  return (
    effective !== "drape" &&
    effective !== "ground-decal" &&
    effective !== "wall-mount" &&
    prefab.footprintRows > 0
  );
}

/**
 * Explicit host-surface AFFORDANCES: only these reviewed keys offer a
 * tabletop; capacity is the host's width in columns and occupied spans are
 * tracked per host INSTANCE, so tabletop art never overlaps and fixtures
 * like chimneys, stoves, or pipe runs never host.
 */
export const SURFACE_HOST_KEYS: ReadonlySet<string> = new Set([
  "WOOD_OLD_TABLE",
  "TABLE_SMALL_ROUND",
  "HOME_FURNISHING_END_TABLE",
  "HOME_FURNISHING_HOME_ENDTABLE_2",
  "WOODEN_COUNTER",
  "WOODEN_SINK",
  "WOOD_MISC_COUNTER_SHELF",
  "BOOK_COUNTERTOP",
  "HOME_FURNISHING_WRITINGDESK",
  "HOME_FURNISHING_DRESSER",
]);

/**
 * Reviewed alternate relation for modular fixtures. This stays separate from
 * generic tabletop affordances: a firebox may attach in front of its matching
 * range without making either piece a host for arbitrary clutter.
 */
export function frontAttachmentHostAffords(childKey: string, hostKey: string): boolean {
  return (
    INTERIOR_CURATION.get(childKey)?.front_attachment_host_keys?.includes(hostKey) === true
  );
}

export interface FurnishPlan {
  /**
   * Rendering behavior selected by the semantic zone. Omission preserves the
   * legacy art-edge and child-depth layer contract.
   */
  wallProjectionMode?: FurnishContext["wallProjectionMode"];
  placements: FurnishPlacement[];
  /** Recipe picks that found no valid position (diagnostic, deterministic). */
  skipped: { key: string; reason: string }[];
  /** Canonical, sorted runtime-collision claims contributed by this plan. */
  collisionCells: string[];
  /** Canonical, sorted full-sprite art claims contributed by this plan. */
  visualCells: string[];
}

export class FurnishPlanError extends Error {}

const STABLE_PLACEMENT_ID_RE = /^[a-z][a-z0-9]*(?:[._/-][a-z0-9]+)*$/;
const UTF8_ENCODER = new TextEncoder();

function assertStablePlacementId(value: unknown, label: string): asserts value is StableIdV1 {
  const byteLength = typeof value === "string" ? UTF8_ENCODER.encode(value).byteLength : 0;
  if (
    typeof value !== "string" ||
    byteLength < 1 ||
    byteLength > 160 ||
    !STABLE_PLACEMENT_ID_RE.test(value) ||
    value.includes("//") ||
    value.split("/").includes("..")
  ) {
    throw new FurnishPlanError(
      `${label} must be a canonical 1..160 byte stable ID ` +
        "(lowercase letters/digits with . _ / - separators)",
    );
  }
}

// Fail closed at module init: every host must be reviewed floor furniture.
for (const key of SURFACE_HOST_KEYS) {
  const row = INTERIOR_CURATION.get(key);
  if (!row || (row.anchor !== "against-wall" && row.anchor !== "freestanding")) {
    throw new FurnishPlanError(
      `surface host ${key} must be a reviewed against-wall/freestanding furnishing`,
    );
  }
}

interface RecipeSlot {
  id: string;
  /** Candidate rows must carry AT LEAST ONE of these functional groups… */
  groups: readonly string[];
  /** …or ALL of them when requireAll is set. */
  requireAll?: boolean;
  /** Candidate rows must carry NONE of these groups. */
  notGroups?: readonly string[];
  anchor: CurationAnchor;
  counts: Record<FurnishDensity, number>;
  /** Horizontal gap when packing along the wall (default 0). */
  gap?: number;
}

const RECIPES: Record<FurnishFunction, readonly RecipeSlot[]> = {
  bedroom: [
    { id: "bed", groups: ["sleeping"], notGroups: ["storage"], anchor: "against-wall", counts: { sparse: 1, normal: 1, dense: 1 }, gap: 1 },
    { id: "wardrobe", groups: ["sleeping", "storage"], requireAll: true, anchor: "against-wall", counts: { sparse: 1, normal: 1, dense: 2 }, gap: 1 },
    { id: "window", groups: ["window"], anchor: "wall-mount", counts: { sparse: 0, normal: 1, dense: 2 } },
    { id: "wall-decor", groups: ["decor"], anchor: "wall-mount", counts: { sparse: 0, normal: 1, dense: 1 } },
    { id: "end-table", groups: ["social", "storage"], requireAll: true, anchor: "freestanding", counts: { sparse: 0, normal: 1, dense: 1 } },
    { id: "accent", groups: ["decor"], anchor: "corner", counts: { sparse: 0, normal: 0, dense: 1 } },
  ],
  kitchen: [
    { id: "hearth", groups: ["cooking", "heating"], requireAll: true, anchor: "against-wall", counts: { sparse: 1, normal: 2, dense: 2 } },
    { id: "counters", groups: ["cooking"], notGroups: ["heating"], anchor: "against-wall", counts: { sparse: 1, normal: 2, dense: 2 } },
    { id: "storage", groups: ["storage"], anchor: "against-wall", counts: { sparse: 0, normal: 1, dense: 2 } },
    { id: "hangings", groups: ["cooking"], anchor: "wall-mount", counts: { sparse: 1, normal: 1, dense: 2 } },
    { id: "table", groups: ["social"], anchor: "freestanding", counts: { sparse: 1, normal: 1, dense: 1 } },
    { id: "clutter", groups: ["cooking"], anchor: "on-surface", counts: { sparse: 0, normal: 2, dense: 3 } },
  ],
  study: [
    { id: "desk", groups: ["workshop"], anchor: "against-wall", counts: { sparse: 1, normal: 1, dense: 1 } },
    { id: "books", groups: ["storage"], anchor: "against-wall", counts: { sparse: 1, normal: 2, dense: 3 } },
    { id: "clock", groups: ["decor"], anchor: "against-wall", counts: { sparse: 0, normal: 1, dense: 1 } },
    { id: "painting", groups: ["decor"], anchor: "wall-mount", counts: { sparse: 0, normal: 1, dense: 2 } },
    { id: "table", groups: ["social"], anchor: "freestanding", counts: { sparse: 0, normal: 1, dense: 1 } },
  ],
  workshop: [
    { id: "bench", groups: ["workshop"], anchor: "against-wall", counts: { sparse: 1, normal: 2, dense: 2 } },
    { id: "crates", groups: ["storage"], anchor: "against-wall", counts: { sparse: 1, normal: 2, dense: 3 } },
    { id: "wall-gear", groups: ["decor"], anchor: "wall-mount", counts: { sparse: 1, normal: 2, dense: 2 } },
    { id: "table", groups: ["social"], anchor: "freestanding", counts: { sparse: 0, normal: 1, dense: 1 } },
  ],
  parlor: [
    { id: "rug", groups: ["floor"], anchor: "floor-decal", counts: { sparse: 0, normal: 1, dense: 1 } },
    { id: "piano", groups: ["social"], anchor: "against-wall", counts: { sparse: 0, normal: 1, dense: 1 } },
    { id: "statue", groups: ["decor"], anchor: "freestanding", counts: { sparse: 1, normal: 1, dense: 1 } },
    { id: "greens", groups: ["decor", "lighting"], anchor: "corner", counts: { sparse: 1, normal: 2, dense: 2 } },
    { id: "art", groups: ["decor"], anchor: "wall-mount", counts: { sparse: 1, normal: 2, dense: 3 } },
    { id: "table", groups: ["social"], anchor: "freestanding", counts: { sparse: 1, normal: 1, dense: 1 } },
  ],
  social: [
    { id: "rug", groups: ["floor"], anchor: "floor-decal", counts: { sparse: 0, normal: 1, dense: 1 } },
    { id: "tables", groups: ["social"], anchor: "freestanding", counts: { sparse: 1, normal: 2, dense: 2 } },
    { id: "sideboard", groups: ["storage"], anchor: "against-wall", counts: { sparse: 0, normal: 1, dense: 2 } },
    { id: "lighting", groups: ["lighting"], anchor: "corner", counts: { sparse: 1, normal: 1, dense: 2 } },
    { id: "art", groups: ["decor"], anchor: "wall-mount", counts: { sparse: 0, normal: 1, dense: 2 } },
    { id: "clutter", groups: ["decor", "cooking"], anchor: "on-surface", counts: { sparse: 0, normal: 1, dense: 2 } },
  ],
};

interface PlannerState {
  context: FurnishContext;
  placements: FurnishPlacement[];
  skipped: { key: string; reason: string }[];
  /**
   * Cells that will COLLIDE at runtime: the context's pre-existing collision
   * plus the footprints of committed placements whose stamp collides. This
   * set and the built room's furnishing collision are the same by contract.
   */
  blocked: Set<string>;
  /** North-band cells consumed by wall mounts. */
  mountUsed: Set<string>;
  /** Actual wall-mount art cells (excluding auto-layout breathing space). */
  mountArtCells: Set<string>;
  /** Wall cells visually occupied by projected against-wall furniture art. */
  projectedWallArtCells: Set<string>;
  /** Per host-placement index: occupied tabletop column spans [x0, x1). */
  surfaceUse: Map<number, { x0: number; x1: number }[]>;
  /**
   * Art extents of committed floor decals / floor furniture. Decals and
   * furniture may never overlap each other's art: with decals no longer
   * blocking collision cells, this is what keeps placeExtent's
   * identical-depth rule satisfiable at stamp time.
   */
  decalCells: Set<string>;
  furnitureArtCells: Set<string>;
  /** Shared against-wall packing cursor (columns consumed on the north wall). */
  wallCursor: number;
  /** Cells that must stay clear of footprints. They remain walkable. */
  hardClear: Set<string>;
  /** Art claims supplied by earlier furnishing passes. */
  blockedVisual: ReadonlySet<string>;
}

function footprintCells(prefab: Prefab, x: number, yBase: number): { x: number; y: number }[] {
  if (prefab.footprintRows <= 0) return [];
  const fx0 = x + (prefab.footprint?.x ?? 0);
  const fw = prefab.footprint?.w ?? prefab.w;
  const cells: { x: number; y: number }[] = [];
  for (let fy = yBase - prefab.footprintRows + 1; fy <= yBase; fy += 1) {
    for (let fx = fx0; fx < fx0 + fw; fx += 1) cells.push({ x: fx, y: fy });
  }
  return cells;
}

/** Every cell the sprite's full art rect covers. */
function artExtentKeys(prefab: Prefab, x: number, yBase: number): string[] {
  const keys: string[] = [];
  for (let fy = yBase - prefab.h + 1; fy <= yBase; fy += 1) {
    for (let fx = x; fx < x + prefab.w; fx += 1) keys.push(cellKey(fx, fy));
  }
  return keys;
}

function wallProjectionRows(
  context: FurnishContext,
  row: InteriorCurationRow,
  key: string,
): number {
  if (context.wallProjectionMode === undefined) return 0;
  if (context.wallProjectionMode !== "curated-overlap-v1") {
    throw new FurnishPlanError(
      `unknown furnishing wall projection mode ${JSON.stringify(context.wallProjectionMode)}`,
    );
  }
  const rows = row.wall_projection_rows;
  if (!Number.isSafeInteger(rows) || rows === undefined || rows < 0) {
    throw new FurnishPlanError(
      `reviewed against-wall prop ${key} requires a non-negative integer ` +
        "wall_projection_rows in curated-overlap-v1 mode",
    );
  }
  return rows;
}

function againstWallYBase(
  context: FurnishContext,
  row: InteriorCurationRow,
  prefab: Prefab,
  key: string,
): number {
  return context.interior.y + prefab.h - 1 - wallProjectionRows(context, row, key);
}

function projectedWallArtKeys(
  context: FurnishContext,
  row: InteriorCurationRow,
  prefab: Prefab,
  key: string,
  x: number,
  yBase: number,
): string[] {
  const projectionRows = wallProjectionRows(context, row, key);
  if (projectionRows === 0) return [];
  return artExtentKeys(prefab, x, yBase).filter((cell) => {
    const comma = cell.indexOf(",");
    return Number(cell.slice(comma + 1)) < context.interior.y;
  });
}

function canonicalCellKeys(keys: Iterable<string>): string[] {
  return [...new Set(keys)].sort();
}

function prefabForPlacement(placement: FurnishPlacement): Prefab {
  const prefab = PROPS[placement.key];
  if (!prefab) {
    throw new FurnishPlanError(`plan references unknown prop ${JSON.stringify(placement.key)}`);
  }
  return prefab;
}

/** Deterministically derive this plan's exact runtime collision contribution. */
export function deriveFurnishPlanCollisionCells(
  plan: Pick<FurnishPlan, "placements">,
): string[] {
  const cells: string[] = [];
  for (const placement of plan.placements) {
    const prefab = prefabForPlacement(placement);
    if (!placementCollides(placement.anchor, prefab)) continue;
    for (const cell of footprintCells(prefab, placement.x, placement.yBase)) {
      cells.push(cellKey(cell.x, cell.y));
    }
  }
  return canonicalCellKeys(cells);
}

/** Deterministically derive every full-sprite art cell claimed by this plan. */
export function deriveFurnishPlanVisualCells(plan: Pick<FurnishPlan, "placements">): string[] {
  const cells: string[] = [];
  for (const placement of plan.placements) {
    const prefab = prefabForPlacement(placement);
    cells.push(...artExtentKeys(prefab, placement.x, placement.yBase));
  }
  return canonicalCellKeys(cells);
}

/**
 * Flood-fill proof that every walkable cell remains in the same component as
 * every door, start, and approach. This rejects furniture-created pockets,
 * not just broken terminal-to-terminal routes.
 */
function circulationIntact(state: PlannerState, extraBlocked: { x: number; y: number }[]): boolean {
  const {
    interior,
    navigationDomain = interior,
    doors,
    starts,
    portApproaches = [],
  } = state.context;
  const blocked = new Set(state.blocked);
  for (const cell of extraBlocked) blocked.add(cellKey(cell.x, cell.y));

  const walkable = new Set<string>();
  for (let y = navigationDomain.y; y < navigationDomain.y + navigationDomain.h; y += 1) {
    for (let x = navigationDomain.x; x < navigationDomain.x + navigationDomain.w; x += 1) {
      const key = cellKey(x, y);
      if (!blocked.has(key)) walkable.add(key);
    }
  }

  const targets: string[] = [];
  for (const door of doors) {
    for (let dy = 0; dy < door.height; dy += 1) {
      for (let dx = 0; dx < door.width; dx += 1) {
        const key = cellKey(door.x + dx, door.y + dy);
        if (!blocked.has(key)) walkable.add(key);
        targets.push(key);
      }
    }
  }
  for (const start of starts) targets.push(cellKey(start.x, start.y));
  for (const approach of portApproaches) targets.push(cellKey(approach.x, approach.y));
  for (const target of targets) {
    if (!blocked.has(target)) walkable.add(target);
  }
  const uniqueTargets = canonicalCellKeys(targets);
  if (uniqueTargets.length === 0) return true;
  if (uniqueTargets.some((target) => !walkable.has(target))) return false;

  const seen = new Set<string>([uniqueTargets[0]!]);
  const queue = [uniqueTargets[0]!];
  while (queue.length > 0) {
    const current = queue.pop()!;
    const comma = current.indexOf(",");
    const cx = Number(current.slice(0, comma));
    const cy = Number(current.slice(comma + 1));
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next = cellKey(cx + dx, cy + dy);
      if (walkable.has(next) && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return (
    uniqueTargets.every((target) => seen.has(target)) &&
    seen.size === walkable.size
  );
}

function commit(state: PlannerState, placement: FurnishPlacement, prefab: Prefab): void {
  state.placements.push(placement);
  if (placement.anchor === "floor-decal") {
    for (const key of artExtentKeys(prefab, placement.x, placement.yBase)) {
      state.decalCells.add(key);
    }
  } else if (
    placement.anchor === "against-wall" ||
    placement.anchor === "freestanding" ||
    placement.anchor === "corner"
  ) {
    for (const key of artExtentKeys(prefab, placement.x, placement.yBase)) {
      state.furnitureArtCells.add(key);
    }
  }
  if (placement.anchor === "against-wall") {
    const row = interiorCurationFor(placement.key);
    for (const key of projectedWallArtKeys(
      state.context,
      row,
      prefab,
      placement.key,
      placement.x,
      placement.yBase,
    )) {
      state.projectedWallArtCells.add(key);
    }
  }
  // Occupancy mirrors runtime collision exactly: anchors that lower to
  // exempt classes (decal/mount/drape) block nothing, whatever their
  // catalog footprint says.
  if (!placementCollides(placement.anchor, prefab)) return;
  for (const cell of footprintCells(prefab, placement.x, placement.yBase)) {
    state.blocked.add(cellKey(cell.x, cell.y));
  }
}

/** Would floor art overlap an incompatible committed claim on its layer or footprint? */
function artClashes(state: PlannerState, prefab: Prefab, x: number, yBase: number, decal: boolean) {
  return artExtentKeys(prefab, x, yBase).some((key) =>
    decal
      ? state.furnitureArtCells.has(key) || state.decalCells.has(key)
      : state.decalCells.has(key),
  );
}

/** Would this sprite overlap an art claim from an earlier furnishing pass? */
function overlapsBlockedVisual(
  state: PlannerState,
  prefab: Prefab,
  x: number,
  yBase: number,
): boolean {
  return artExtentKeys(prefab, x, yBase).some((key) => state.blockedVisual.has(key));
}

function violatesHardClear(state: PlannerState, cells: { x: number; y: number }[]): boolean {
  return cells.some((cell) => state.hardClear.has(cellKey(cell.x, cell.y)));
}

/** Support rule: every backing column has a wall cell directly north. */
function wallBehindValid(state: PlannerState, prefab: Prefab, x: number): boolean {
  const backingRow = state.context.interior.y - 1;
  for (let col = 0; col < prefab.w; col += 1) {
    if (!state.context.wallCells.has(cellKey(x + col, backingRow))) return false;
  }
  return true;
}

function projectedWallSupportValid(
  state: PlannerState,
  row: InteriorCurationRow,
  prefab: Prefab,
  key: string,
  x: number,
  yBase: number,
): boolean {
  return projectedWallArtKeys(state.context, row, prefab, key, x, yBase).every((cell) =>
    state.context.wallCells.has(cell),
  );
}

function projectedWallArtHitsMount(
  state: PlannerState,
  row: InteriorCurationRow,
  prefab: Prefab,
  key: string,
  x: number,
  yBase: number,
): boolean {
  return projectedWallArtKeys(state.context, row, prefab, key, x, yBase).some((cell) =>
    state.mountArtCells.has(cell),
  );
}

function tryAgainstWall(
  state: PlannerState,
  key: string,
  row: InteriorCurationRow,
  prefab: Prefab,
  gap: number,
): FurnishPlacement | null {
  const { interior } = state.context;
  const projectionRows = wallProjectionRows(state.context, row, key);
  if (prefab.h - projectionRows > interior.h) return null;
  const yBase = againstWallYBase(state.context, row, prefab, key);
  for (let x = interior.x + state.wallCursor; x + prefab.w <= interior.x + interior.w; x += 1) {
    if (!wallBehindValid(state, prefab, x)) continue;
    if (!projectedWallSupportValid(state, row, prefab, key, x, yBase)) continue;
    if (projectedWallArtHitsMount(state, row, prefab, key, x, yBase)) continue;
    if (overlapsBlockedVisual(state, prefab, x, yBase)) continue;
    if (artClashes(state, prefab, x, yBase, false)) continue;
    const cells = footprintCells(prefab, x, yBase);
    if (violatesHardClear(state, cells)) continue;
    if (cells.some((cell) => state.blocked.has(cellKey(cell.x, cell.y)))) continue;
    if (!circulationIntact(state, cells)) continue;
    state.wallCursor = x + prefab.w + gap - interior.x;
    return { key, x, yBase, anchor: "against-wall" };
  }
  return null;
}

function tryWallMount(state: PlannerState, key: string, prefab: Prefab): FurnishPlacement | null {
  const { interior, northWallRow, wallCells } = state.context;
  const yBase = northWallRow;
  for (let x = interior.x; x + prefab.w <= interior.x + interior.w; x += 1) {
    if (overlapsBlockedVisual(state, prefab, x, yBase)) continue;
    let fits = true;
    for (let row = 0; row < prefab.h && fits; row += 1) {
      for (let col = 0; col < prefab.w && fits; col += 1) {
        const cell = cellKey(x + col, yBase - row);
        if (
          !wallCells.has(cell) ||
          state.mountUsed.has(cell) ||
          state.projectedWallArtCells.has(cell)
        ) {
          fits = false;
        }
      }
    }
    if (!fits) continue;
    for (let row = 0; row < prefab.h; row += 1) {
      for (let col = 0; col < prefab.w; col += 1) {
        state.mountUsed.add(cellKey(x + col, yBase - row));
        state.mountArtCells.add(cellKey(x + col, yBase - row));
      }
    }
    // Leave a mount-width breathing space so hangings spread along the band.
    for (let col = 0; col < prefab.w; col += 1) {
      state.mountUsed.add(cellKey(x + prefab.w + col, yBase));
    }
    return { key, x, yBase, anchor: "wall-mount" };
  }
  return null;
}

function tryCorner(state: PlannerState, key: string, prefab: Prefab): FurnishPlacement | null {
  const { interior } = state.context;
  const corners = [
    { x: interior.x, yBase: interior.y + prefab.h - 1 },
    { x: interior.x + interior.w - prefab.w, yBase: interior.y + prefab.h - 1 },
    { x: interior.x, yBase: interior.y + interior.h - 1 },
    { x: interior.x + interior.w - prefab.w, yBase: interior.y + interior.h - 1 },
  ];
  for (const corner of corners) {
    if (corner.x < interior.x || prefab.h > interior.h) continue;
    if (overlapsBlockedVisual(state, prefab, corner.x, corner.yBase)) continue;
    if (artClashes(state, prefab, corner.x, corner.yBase, false)) continue;
    const cells = footprintCells(prefab, corner.x, corner.yBase);
    if (violatesHardClear(state, cells)) continue;
    if (cells.some((cell) => state.blocked.has(cellKey(cell.x, cell.y)))) continue;
    if (!circulationIntact(state, cells)) continue;
    return { key, x: corner.x, yBase: corner.yBase, anchor: "corner" };
  }
  return null;
}

function tryFreestanding(
  state: PlannerState,
  key: string,
  prefab: Prefab,
): FurnishPlacement | null {
  const { interior } = state.context;
  const centerX = interior.x + (interior.w - prefab.w) / 2;
  const centerY = interior.y + interior.h / 2;
  const positions: { x: number; yBase: number; d: number }[] = [];
  for (let yBase = interior.y + prefab.h - 1; yBase < interior.y + interior.h; yBase += 1) {
    for (let x = interior.x; x + prefab.w <= interior.x + interior.w; x += 1) {
      positions.push({ x, yBase, d: Math.abs(x - centerX) + Math.abs(yBase - centerY) });
    }
  }
  positions.sort((a, b) => a.d - b.d || a.yBase - b.yBase || a.x - b.x);
  for (const position of positions) {
    if (overlapsBlockedVisual(state, prefab, position.x, position.yBase)) continue;
    if (artClashes(state, prefab, position.x, position.yBase, false)) continue;
    const cells = footprintCells(prefab, position.x, position.yBase);
    if (violatesHardClear(state, cells)) continue;
    if (cells.some((cell) => state.blocked.has(cellKey(cell.x, cell.y)))) continue;
    if (!circulationIntact(state, cells)) continue;
    return { key, x: position.x, yBase: position.yBase, anchor: "freestanding" };
  }
  return null;
}

function freeSurfaceSpan(
  state: PlannerState,
  hostIndex: number,
  hostWidth: number,
  width: number,
): number | null {
  if (width > hostWidth) return null;
  const used = state.surfaceUse.get(hostIndex) ?? [];
  for (let offset = 0; offset + width <= hostWidth; offset += 1) {
    const clash = used.some((span) => offset < span.x1 && span.x0 < offset + width);
    if (!clash) return offset;
  }
  return null;
}

function claimSurfaceSpan(
  state: PlannerState,
  hostIndex: number,
  offset: number,
  width: number,
): void {
  const used = state.surfaceUse.get(hostIndex) ?? [];
  used.push({ x0: offset, x1: offset + width });
  state.surfaceUse.set(hostIndex, used);
}

/**
 * Deterministic first-fit over host INSTANCES: only explicitly host-affording
 * placed furniture qualifies, capacity is its width, and occupied spans never
 * overlap — a second plate lands beside the first or on the next host.
 */
function tryOnSurface(state: PlannerState, key: string, prefab: Prefab): FurnishPlacement | null {
  for (let index = 0; index < state.placements.length; index += 1) {
    const host = state.placements[index]!;
    if (host.anchor !== "against-wall" && host.anchor !== "freestanding") continue;
    if (!SURFACE_HOST_KEYS.has(host.key)) continue;
    const hostPrefab = PROPS[host.key]!;
    const offset = freeSurfaceSpan(state, index, hostPrefab.w, prefab.w);
    if (offset === null) continue;
    const x = host.x + offset;
    const yBase = host.yBase - hostPrefab.h + 1;
    if (overlapsBlockedVisual(state, prefab, x, yBase)) continue;
    claimSurfaceSpan(state, index, offset, prefab.w);
    return {
      key,
      x,
      yBase,
      anchor: "on-surface",
      hostKey: host.key,
      hostIndex: index,
    };
  }
  return null;
}

function tryFloorDecal(state: PlannerState, key: string, prefab: Prefab): FurnishPlacement | null {
  const { interior } = state.context;
  if (prefab.w > interior.w || prefab.h > interior.h) return null;
  const x = interior.x + Math.floor((interior.w - prefab.w) / 2);
  const yBase = interior.y + Math.floor(interior.h / 2) + prefab.h - 1;
  if (yBase >= interior.y + interior.h) return null;
  if (overlapsBlockedVisual(state, prefab, x, yBase)) return null;
  if (artClashes(state, prefab, x, yBase, true)) return null;
  return { key, x, yBase, anchor: "floor-decal" };
}

function candidateKeys(
  slot: RecipeSlot,
  overrides: FurnishIntent["overrides"],
): string[] {
  const excluded = new Set([...REVIEW_EXCLUDED_KEYS, ...(overrides?.exclude ?? [])]);
  for (const key of overrides?.include ?? []) excluded.delete(key);
  const matches: string[] = [];
  for (const [key, row] of INTERIOR_CURATION) {
    if (excluded.has(key)) continue;
    if (row.anchor !== slot.anchor) continue;
    const has = (group: string) => row.functional_groups.includes(group);
    const groupsOk = slot.requireAll ? slot.groups.every(has) : slot.groups.some(has);
    if (!groupsOk) continue;
    if (slot.notGroups?.some(has)) continue;
    matches.push(key);
  }
  return matches.sort();
}

/** Plan the furnishing for one room. Pure; call applyFurnishings to stamp. */
export function planFurnishings(intent: FurnishIntent, context: FurnishContext): FurnishPlan {
  if (
    context.wallProjectionMode !== undefined &&
    context.wallProjectionMode !== "curated-overlap-v1"
  ) {
    throw new FurnishPlanError(
      `unknown furnishing wall projection mode ${JSON.stringify(context.wallProjectionMode)}`,
    );
  }
  const recipe = RECIPES[intent.function];
  if (!recipe) {
    throw new FurnishPlanError(`unknown furnish function ${JSON.stringify(intent.function)}`);
  }
  const mode = intent.overrides?.mode ?? "augment";
  if (mode !== "augment" && mode !== "exact") {
    throw new FurnishPlanError(`unknown furnishing placement mode ${JSON.stringify(mode)}`);
  }
  const included = new Set(intent.overrides?.include ?? []);
  const excluded = new Set(intent.overrides?.exclude ?? []);
  const explicitPlacements = intent.overrides?.place ?? [];
  if (mode === "exact" && (included.size > 0 || excluded.size > 0)) {
    throw new FurnishPlanError(
      "exact furnishing mode requires empty include and exclude overrides",
    );
  }
  for (const key of [
    ...included,
    ...excluded,
    ...explicitPlacements.map((placement) => placement.key),
  ]) {
    if (!INTERIOR_CURATION.has(key) || PROPS[key] === undefined) {
      throw new FurnishPlanError(
        `furnishing override references unknown reviewed prop ${JSON.stringify(key)}`,
      );
    }
  }
  const authoredIds = new Set<string>();
  for (const [index, explicit] of explicitPlacements.entries()) {
    const label = `explicit placement override at index ${index}`;
    if (mode === "exact" && explicit.id === undefined) {
      throw new FurnishPlanError(`${label} requires a stable id in exact mode`);
    }
    if (explicit.id !== undefined) {
      assertStablePlacementId(explicit.id, `${label} id`);
      if (authoredIds.has(explicit.id)) {
        throw new FurnishPlanError(
          `${label} duplicates authored placement id ${JSON.stringify(explicit.id)}`,
        );
      }
      authoredIds.add(explicit.id);
    }
    const row = interiorCurationFor(explicit.key);
    if (
      mode !== "exact" &&
      typeof explicit.hostPlacementId === "string" &&
      row.front_attachment_host_keys !== undefined
    ) {
      throw new FurnishPlanError(`${label} front attachment requires exact furnishing mode`);
    }
    if (mode === "exact") {
      if (row.anchor === "on-surface") {
        if (typeof explicit.hostPlacementId !== "string") {
          throw new FurnishPlanError(
            `${label} on-surface art requires an earlier named hostPlacementId in exact mode`,
          );
        }
      } else if (
        typeof explicit.hostPlacementId === "string" &&
        row.front_attachment_host_keys !== undefined
      ) {
        // The resolved host key and exact geometry are validated below.
      } else if (explicit.hostPlacementId !== null) {
        throw new FurnishPlanError(
          `${label} non-hosted art requires hostPlacementId: null in exact mode`,
        );
      }
    }
    if (typeof explicit.hostPlacementId === "string") {
      assertStablePlacementId(explicit.hostPlacementId, `${label} hostPlacementId`);
      if (row.anchor !== "on-surface" && row.front_attachment_host_keys === undefined) {
        throw new FurnishPlanError(
          `${label} may name a hostPlacementId only for reviewed hosted art`,
        );
      }
    }
  }
  const masterKey = deriveMasterKey(intent.seed, "interior-furnisher");
  const state: PlannerState = {
    context,
    placements: [],
    skipped: [],
    blocked: new Set(context.blockedCells ?? []),
    mountUsed: new Set(),
    mountArtCells: new Set(),
    projectedWallArtCells: new Set(),
    surfaceUse: new Map(),
    decalCells: new Set(),
    furnitureArtCells: new Set(),
    wallCursor: 0,
    hardClear: new Set(context.reservedCells ?? []),
    blockedVisual: context.blockedVisualCells ?? new Set(),
  };
  for (const door of context.doors) {
    for (let dy = 0; dy < door.height; dy += 1) {
      for (let dx = 0; dx < door.width; dx += 1) {
        const key = cellKey(door.x + dx, door.y + dy);
        if (state.blocked.has(key)) {
          throw new FurnishPlanError(`furnish context door passage cell ${key} is pre-blocked`);
        }
      }
    }
    for (let dy = -1; dy <= door.height; dy += 1) {
      for (let dx = 0; dx < door.width; dx += 1) {
        state.hardClear.add(cellKey(door.x + dx, door.y + dy));
      }
    }
  }
  for (const start of context.starts) state.hardClear.add(cellKey(start.x, start.y));
  for (const approach of context.portApproaches ?? []) {
    state.hardClear.add(cellKey(approach.x, approach.y));
  }
  if (!circulationIntact(state, [])) {
    throw new FurnishPlanError(
      "furnish context doors, starts, and port approaches are not mutually reachable",
    );
  }

  if (mode === "augment") {
    for (const slot of recipe) {
      const want = slot.counts[intent.density];
      if (want <= 0) continue;
      const pool = candidateKeys(slot, intent.overrides);
      if (pool.length === 0) {
        state.skipped.push({ key: `(${slot.id})`, reason: "no candidates in the reviewed pool" });
        continue;
      }
      const random = forkPrng(masterKey, ["slot", slot.id, ...pool]);
      const remaining = [...pool];
      for (let picked = 0; picked < want && remaining.length > 0; picked += 1) {
        const index = Number(random.uniformBelow(BigInt(remaining.length)));
        const key = remaining.splice(index, 1)[0]!;
        const prefab = PROPS[key]!;
        const row = interiorCurationFor(key);
        const placement =
          slot.anchor === "against-wall"
            ? tryAgainstWall(state, key, row, prefab, slot.gap ?? 0)
            : slot.anchor === "wall-mount"
              ? tryWallMount(state, key, prefab)
              : slot.anchor === "corner"
                ? tryCorner(state, key, prefab)
                : slot.anchor === "freestanding"
                  ? tryFreestanding(state, key, prefab)
                  : slot.anchor === "on-surface"
                    ? tryOnSurface(state, key, prefab)
                    : tryFloorDecal(state, key, prefab);
        if (placement) {
          commit(state, placement, prefab);
        } else {
          state.skipped.push({ key, reason: `no valid ${slot.anchor} position` });
        }
      }
    }
  }

  const placementIndexByAuthoredId = new Map<string, number>();
  for (const explicit of explicitPlacements) {
    const row = interiorCurationFor(explicit.key);
    const prefab = PROPS[explicit.key]!;
    const placement: FurnishPlacement = {
      ...(explicit.id === undefined ? {} : { id: explicit.id }),
      key: explicit.key,
      x: explicit.x,
      yBase: explicit.yBase,
      anchor:
        mode === "exact" &&
        typeof explicit.hostPlacementId === "string" &&
        row.front_attachment_host_keys !== undefined
          ? "freestanding"
          : row.anchor,
      ...(explicit.hostPlacementId === undefined
        ? {}
        : { hostPlacementId: explicit.hostPlacementId }),
    };
    let namedHostIndex: number | undefined;
    if (typeof explicit.hostPlacementId === "string") {
      namedHostIndex = placementIndexByAuthoredId.get(explicit.hostPlacementId);
      if (namedHostIndex === undefined) {
        throw new FurnishPlanError(
          `explicit placement ${JSON.stringify(explicit.id ?? explicit.key)} hostPlacementId ` +
            `${JSON.stringify(explicit.hostPlacementId)} must reference an earlier authored placement`,
        );
      }
    }
    assertExplicitPlacement(state, row, prefab, placement, namedHostIndex);
    commit(state, placement, prefab);
    if (explicit.id !== undefined) {
      placementIndexByAuthoredId.set(explicit.id, state.placements.length - 1);
    }
  }

  const plan = { placements: state.placements, skipped: state.skipped };
  return {
    ...(context.wallProjectionMode === undefined
      ? {}
      : { wallProjectionMode: context.wallProjectionMode }),
    ...plan,
    collisionCells: deriveFurnishPlanCollisionCells(plan),
    visualCells: deriveFurnishPlanVisualCells(plan),
  };
}

/**
 * Full fail-closed validation of an explicit placement: complete art and
 * footprint bounds, floor support (no wall or pre-blocked cell under a
 * footprint), true corner positions, mount occupancy, host-surface
 * affordance/capacity, hard-clear cells, and circulation.
 */
function assertExplicitPlacement(
  state: PlannerState,
  row: InteriorCurationRow,
  prefab: Prefab,
  placement: FurnishPlacement,
  namedHostIndex?: number,
): void {
  const label = `explicit placement ${placement.key}@(${placement.x},${placement.yBase})`;
  if (!Number.isSafeInteger(placement.x) || !Number.isSafeInteger(placement.yBase)) {
    throw new FurnishPlanError(`${label}: x and yBase must be safe integer map cells`);
  }
  if (overlapsBlockedVisual(state, prefab, placement.x, placement.yBase)) {
    throw new FurnishPlanError(`${label}: art overlaps a prior furnishing visual claim`);
  }
  const { interior, wallCells } = state.context;
  const yTop = placement.yBase - prefab.h + 1;
  const inInterior = (cx: number, cy: number) =>
    cx >= interior.x &&
    cx < interior.x + interior.w &&
    cy >= interior.y &&
    cy < interior.y + interior.h;

  if (namedHostIndex !== undefined && placement.anchor !== "on-surface") {
    const host = state.placements[namedHostIndex];
    if (host === undefined) {
      throw new FurnishPlanError(`${label}: named front-attachment host is not earlier`);
    }
    if (!frontAttachmentHostAffords(placement.key, host.key)) {
      throw new FurnishPlanError(
        `${label}: ${host.key} is not a reviewed front-attachment host`,
      );
    }
    if (placement.x !== host.x || placement.yBase !== host.yBase + 1) {
      throw new FurnishPlanError(
        `${label}: front attachment must align immediately south of ${host.key}`,
      );
    }
    placement.hostKey = host.key;
    placement.hostIndex = namedHostIndex;
  }

  if (placement.anchor === "against-wall") {
    const expectedYBase = againstWallYBase(state.context, row, prefab, placement.key);
    if (placement.yBase !== expectedYBase) {
      const projectionRows = wallProjectionRows(state.context, row, placement.key);
      throw new FurnishPlanError(
        `${label}: an against-wall prop must back against the north wall ` +
          `(yBase ${placement.yBase}, expected ${expectedYBase} from ` +
          `${projectionRows} projected wall row${projectionRows === 1 ? "" : "s"})`,
      );
    }
    const projectedCells = projectedWallArtKeys(
      state.context,
      row,
      prefab,
      placement.key,
      placement.x,
      placement.yBase,
    );
    const unsupported = projectedCells.find((cell) => !wallCells.has(cell));
    if (unsupported !== undefined) {
      throw new FurnishPlanError(
        `${label}: projected wall art cell ${unsupported} has no wall backing`,
      );
    }
    if (!wallBehindValid(state, prefab, placement.x)) {
      throw new FurnishPlanError(`${label}: no wall behind every backing column (wall-behind)`);
    }
    const mounted = projectedCells.find((cell) => state.mountArtCells.has(cell));
    if (mounted !== undefined) {
      throw new FurnishPlanError(
        `${label}: projected wall art overlaps a wall mount at ${mounted}`,
      );
    }
    if (placement.x < interior.x || placement.x + prefab.w > interior.x + interior.w) {
      throw new FurnishPlanError(`${label}: art columns run outside the interior`);
    }
    if (placement.yBase >= interior.y + interior.h) {
      throw new FurnishPlanError(`${label}: art rows run outside the interior`);
    }
  } else if (placement.anchor === "wall-mount") {
    const artCells: string[] = [];
    for (let dy = 0; dy < prefab.h; dy += 1) {
      for (let col = 0; col < prefab.w; col += 1) {
        const cell = cellKey(placement.x + col, placement.yBase - dy);
        if (!wallCells.has(cell)) {
          throw new FurnishPlanError(`${label}: not fully on wall cells (wall-face)`);
        }
        if (state.projectedWallArtCells.has(cell)) {
          throw new FurnishPlanError(
            `${label}: wall mount overlaps projected furniture art at ${cell}`,
          );
        }
        if (state.mountUsed.has(cell)) {
          throw new FurnishPlanError(`${label}: wall cell ${cell} already carries a mount`);
        }
        artCells.push(cell);
      }
    }
    for (const cell of artCells) {
      state.mountUsed.add(cell);
      state.mountArtCells.add(cell);
    }
  } else if (placement.anchor === "on-surface") {
    if (namedHostIndex !== undefined) {
      const host = state.placements[namedHostIndex];
      if (host === undefined) {
        throw new FurnishPlanError(`${label}: named host is not an earlier placement`);
      }
      const hostPrefab = PROPS[host.key]!;
      if (
        (host.anchor !== "against-wall" && host.anchor !== "freestanding") ||
        !SURFACE_HOST_KEYS.has(host.key)
      ) {
        throw new FurnishPlanError(`${label}: named host ${host.key} does not afford a surface`);
      }
      const hostTop = host.yBase - hostPrefab.h + 1;
      const covers =
        placement.yBase === hostTop &&
        placement.x >= host.x &&
        placement.x + prefab.w <= host.x + hostPrefab.w;
      if (!covers) {
        throw new FurnishPlanError(
          `${label}: art does not fit the named host ${host.key} surface geometry`,
        );
      }
      const offset = placement.x - host.x;
      const used = state.surfaceUse.get(namedHostIndex) ?? [];
      if (used.some((span) => offset < span.x1 && span.x0 < offset + prefab.w)) {
        throw new FurnishPlanError(
          `${label}: the surface span on named host ${host.key} is already occupied`,
        );
      }
      claimSurfaceSpan(state, namedHostIndex, offset, prefab.w);
      placement.hostKey = host.key;
      placement.hostIndex = namedHostIndex;
    } else {
      let verdict = `${label}: no placed furniture host under it (host-surface)`;
      let resolved = false;
      for (let index = 0; index < state.placements.length && !resolved; index += 1) {
        const host = state.placements[index]!;
        if (host.anchor !== "against-wall" && host.anchor !== "freestanding") continue;
        const hostPrefab = PROPS[host.key]!;
        const hostTop = host.yBase - hostPrefab.h + 1;
        const covers =
          placement.yBase === hostTop &&
          placement.x >= host.x &&
          placement.x + prefab.w <= host.x + hostPrefab.w;
        if (!covers) continue;
        if (!SURFACE_HOST_KEYS.has(host.key)) {
          verdict = `${label}: ${host.key} does not afford a surface`;
          continue;
        }
        const offset = placement.x - host.x;
        const used = state.surfaceUse.get(index) ?? [];
        if (used.some((span) => offset < span.x1 && span.x0 < offset + prefab.w)) {
          verdict = `${label}: the surface span on ${host.key} is already occupied`;
          continue;
        }
        claimSurfaceSpan(state, index, offset, prefab.w);
        placement.hostKey = host.key;
        placement.hostIndex = index;
        resolved = true;
      }
      if (!resolved) throw new FurnishPlanError(verdict);
    }
  } else {
    // Floor-standing anchors (freestanding, corner, floor-decal): the whole
    // art rect must lie inside the interior.
    if (
      placement.x < interior.x ||
      placement.x + prefab.w > interior.x + interior.w ||
      yTop < interior.y ||
      placement.yBase >= interior.y + interior.h
    ) {
      throw new FurnishPlanError(`${label}: art rect runs outside the interior`);
    }
    if (placement.anchor === "corner") {
      const snug =
        (placement.x === interior.x || placement.x === interior.x + interior.w - prefab.w) &&
        (placement.yBase === interior.y + prefab.h - 1 ||
          placement.yBase === interior.y + interior.h - 1);
      if (!snug) {
        throw new FurnishPlanError(`${label}: a corner prop must sit in a true interior corner`);
      }
    }
    if (placement.anchor === "floor-decal") {
      if (artClashes(state, prefab, placement.x, placement.yBase, true)) {
        throw new FurnishPlanError(
          `${label}: decal art overlaps placed floor furniture or another floor decal`,
        );
      }
    } else if (artClashes(state, prefab, placement.x, placement.yBase, false)) {
      throw new FurnishPlanError(`${label}: art overlaps a placed floor decal`);
    }
  }

  // Floor support + collision occupancy for anchors that actually collide.
  const cells = placementCollides(placement.anchor, prefab)
    ? footprintCells(prefab, placement.x, placement.yBase)
    : [];
  for (const cell of cells) {
    if (!inInterior(cell.x, cell.y)) {
      throw new FurnishPlanError(`${label}: footprint runs outside the interior floor`);
    }
    if (wallCells.has(cellKey(cell.x, cell.y))) {
      throw new FurnishPlanError(`${label}: footprint stands on a wall cell (floor support)`);
    }
  }
  if (violatesHardClear(state, cells)) {
    throw new FurnishPlanError(
      `${label}: footprint covers a door, start, or approach cell, or a reserved cell`,
    );
  }
  if (cells.some((cell) => state.blocked.has(cellKey(cell.x, cell.y)))) {
    throw new FurnishPlanError(`${label}: footprint overlaps existing collision`);
  }
  if (cells.length > 0 && !circulationIntact(state, cells)) {
    throw new FurnishPlanError(`${label}: placement severs circulation`);
  }
}

/**
 * Lower a plan through stampPrefab, stamping each placement with its
 * ANCHOR-LOWERED class (effectiveFurnishClass): decals to the decals layer,
 * mounts and on-surface art exempt and collision-free, floor furniture with
 * its catalog class. This is the runtime half of the occupancy contract —
 * exactly the placements placementCollides() said would collide, do.
 */
export function applyFurnishings(
  room: RoomBuilder,
  plan: FurnishPlan,
  options: { collide?: boolean } = {},
): void {
  if (
    plan.wallProjectionMode !== undefined &&
    plan.wallProjectionMode !== "curated-overlap-v1"
  ) {
    throw new FurnishPlanError(
      `unknown furnishing wall projection mode ${JSON.stringify(plan.wallProjectionMode)}`,
    );
  }
  const useHostDepthDetail = plan.wallProjectionMode === "curated-overlap-v1";
  for (const [index, placement] of plan.placements.entries()) {
    const prefab = PROPS[placement.key];
    if (!prefab) {
      throw new FurnishPlanError(`plan references unknown prop ${JSON.stringify(placement.key)}`);
    }
    const effective = effectiveFurnishClass(placement.anchor, prefab);
    const stamped = effective === (prefab.class ?? "prop") ? prefab : { ...prefab, class: effective };
    let hostedDrapeOptions:
      | { anchorRow: number; drapeDetail: true }
      | Record<string, never> = {};
    if (placement.anchor === "on-surface") {
      if (useHostDepthDetail) {
        if (
          placement.hostIndex === undefined ||
          !Number.isSafeInteger(placement.hostIndex) ||
          placement.hostIndex < 0 ||
          placement.hostIndex >= index
        ) {
          throw new FurnishPlanError(
            `on-surface placement ${placement.key} requires an earlier hostIndex at apply time`,
          );
        }
        const host = plan.placements[placement.hostIndex]!;
        if (placement.hostKey !== undefined && placement.hostKey !== host.key) {
          throw new FurnishPlanError(
            `on-surface placement ${placement.key} hostKey ${JSON.stringify(placement.hostKey)} ` +
              `does not match hostIndex key ${JSON.stringify(host.key)}`,
          );
        }
        hostedDrapeOptions = { anchorRow: host.yBase, drapeDetail: true };
      }
    } else if (placement.hostIndex !== undefined) {
      if (
        !Number.isSafeInteger(placement.hostIndex) ||
        placement.hostIndex < 0 ||
        placement.hostIndex >= index
      ) {
        throw new FurnishPlanError(
          `front attachment ${placement.key} requires an earlier hostIndex at apply time`,
        );
      }
      const host = plan.placements[placement.hostIndex]!;
      if (
        (placement.hostKey !== undefined && placement.hostKey !== host.key) ||
        !frontAttachmentHostAffords(placement.key, host.key) ||
        placement.x !== host.x ||
        placement.yBase !== host.yBase + 1
      ) {
        throw new FurnishPlanError(
          `front attachment ${placement.key} does not match its reviewed host geometry`,
        );
      }
    }
    room.stampPrefab(stamped, placement.x, placement.yBase, {
      ...(options.collide === undefined ? {} : { collide: options.collide }),
      ...hostedDrapeOptions,
    });
  }
}

/** Adapt a stamped LPC room shell into a furnish context. */
export function furnishContextFromShell(
  shell: LpcRoomShell,
  extras: { starts: readonly { x: number; y: number }[]; portApproaches?: readonly { x: number; y: number }[] },
): FurnishContext {
  return {
    interior: shell.interior,
    wallCells: shell.wallCells,
    northWallRow: shell.northWallRow,
    // Clearance and circulation guard the full PASSAGE, not just the one-tile
    // threshold an exit area binds to.
    doors: shell.doors.map((door) => door.passage),
    starts: extras.starts,
    ...(extras.portApproaches ? { portApproaches: extras.portApproaches } : {}),
  };
}
