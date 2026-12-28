/**
 * LPC composite-wall PLANNER (pure geometry).
 *
 * The bluecarrot16 [LPC] Walls sheet carries two corner wangsets with two
 * DIFFERENT resolution semantics (proved from the imported pack data):
 *
 *  - "Ceilings" (32 named materials) is a true geometric corner-wang whose
 *    colors mark the FLOOR-facing corners: 4 single-corner pieces, 4
 *    straight edges, and 4 three-corner convex pieces are drawn for every
 *    material. Tile art is an opaque black ceiling body with the material
 *    trim facing the colored corners (validated against rendered art — the
 *    trims face the room, never the void). The two diagonal signatures are
 *    ABSENT from the sheet, there is NO interior fill, and the annotated
 *    all-side "1111" piece is BLANK art for all 32 materials (validation
 *    sweep) — so 1-tile partitions between floors are unbuildable too.
 *  - "Walls" (the face bank) is a NINE-SLICE in wang clothing: 9 tiles per
 *    material (corners + edges + fill, no inner corners) arranged as a 3x3
 *    block. Faces resolve by position in a face band, never by sampling.
 *
 * This module turns cell sets into a deterministic paint plan and REJECTS
 * geometry the tileset cannot express (fail closed, with cell coordinates):
 * wall cores 3+ cells thick (no interior fill ships — LPC wall bodies are
 * the opaque black baked into the edge tiles) and diagonal floor touches.
 * It knows nothing about packs, tiles, or GIDs — bindings resolve in
 * lpc-wall-bank.ts, keeping art identity out of plans.
 */

/**
 * Ceiling corner signature as "tl,tr,br,bl" bits where 1 marks a FLOOR-facing
 * corner (the wangset's color convention; trim art faces the 1s). "0011" is a
 * north wall's tile: floor south, trim along the bottom edge.
 */
export type CeilingSignature = string;

/** Nine-slice face roles; mapping to Walls-bank signatures lives in the bank. */
export type FaceRole =
  | "top-left"
  | "top"
  | "top-right"
  | "mid-left"
  | "mid"
  | "mid-right"
  | "bottom-left"
  | "bottom"
  | "bottom-right";

export interface LpcWallCellPick {
  x: number;
  y: number;
  signature: CeilingSignature;
}

export interface LpcFaceCellPick {
  x: number;
  y: number;
  role: FaceRole;
}

export interface LpcWallPlan {
  /** Ceiling tile per wall cell, sorted by (y, x) for deterministic paint. */
  ceiling: LpcWallCellPick[];
  /** Face tile per face cell, sorted by (y, x). */
  faces: LpcFaceCellPick[];
}

export interface LpcWallPlanInput {
  /** Cells the wall band occupies (collision authority stays with the caller). */
  wallCells: ReadonlySet<string>;
  /**
   * Exposed walkable floor. Cells in neither set are VOID and read as solid,
   * so a 1-tile ring against map exterior resolves; only floor opens a trim.
   */
  floorCells: ReadonlySet<string>;
  /** Face rows below south-facing runs. 0 disables faces entirely. */
  faceRows: number;
  /**
   * "overhang": faces paint onto the floor rows south of the wall (art-only
   * overhang; the rows stay walkable and the avatar renders in front).
   * "in-band": the southernmost `faceRows` rows of the band ARE face cells
   * (the classic 2+-row LPC north wall; the band must be thick enough).
   */
  facePlacement: "overhang" | "in-band";
}

export class LpcWallPlanError extends Error {}

export const cellKey = (x: number, y: number): string => `${x},${y}`;

/**
 * The 12 EMITTABLE ceiling signatures. The sheet also annotates "1111" (all
 * corners open — a 1-tile wall between floors), but the validation sweep
 * proved that slot's art is BLANK for all 32 materials (annotated, 0% drawn):
 * emitting it would paint an invisible collided wall. The planner therefore
 * rejects that geometry outright, alongside the diagonals and dead cores.
 */
export const CEILING_SIGNATURES: readonly CeilingSignature[] = [
  "1000",
  "0100",
  "0010",
  "0001",
  "1100",
  "0110",
  "0011",
  "1001",
  "1110",
  "1101",
  "1011",
  "0111",
];

export const FACE_ROLES: readonly FaceRole[] = [
  "top-left",
  "top",
  "top-right",
  "mid-left",
  "mid",
  "mid-right",
  "bottom-left",
  "bottom",
  "bottom-right",
];

function parseKey(key: string): { x: number; y: number } {
  const comma = key.indexOf(",");
  return { x: Number(key.slice(0, comma)), y: Number(key.slice(comma + 1)) };
}

/**
 * Plan ceilings + faces for one wall configuration.
 *
 * Ceiling rule (validated against the rendered art): the wangset annotates the FLOOR-facing corners — a
 * signature bit is 1 iff any of the four cells sharing that corner is open
 * (exposed floor, or an in-band face cell). Tile art draws an opaque black
 * ceiling body with the material trim facing the colored corners, so the
 * trim always faces the room. Void counts as solid: a 1-tile perimeter ring
 * against map exterior resolves with all trims inward, while BOTH degenerate
 * thicknesses fail closed — a 1-tile partition between two floors ("1111",
 * whose annotated art is blank on the sheet) and a wall interior with no
 * open corner (a band 3+ cells thick; no interior fill ships). One exception
 * keeps a two-row wall between rooms buildable: a ceiling row with a room to
 * its north and its own in-band face to its south trims toward the room only.
 *
 * Face rule: nine-slice per cell — vertical role from the row's position in
 * the face band, horizontal end pieces where the neighbouring cell in the run
 * is open (a door jamb or an exposed end); a cell open on BOTH sides takes the
 * trimless piece (no double-side-trim tile exists on the sheet).
 */
export function planLpcWalls(input: LpcWallPlanInput): LpcWallPlan {
  const { wallCells, floorCells, faceRows, facePlacement } = input;
  if (!Number.isSafeInteger(faceRows) || faceRows < 0) {
    throw new LpcWallPlanError(`faceRows must be a non-negative integer, got ${faceRows}`);
  }
  for (const key of wallCells) {
    if (floorCells.has(key)) {
      throw new LpcWallPlanError(`cell (${key}) is both wall and floor`);
    }
  }

  const isWall = (x: number, y: number) => wallCells.has(cellKey(x, y));
  const isFloor = (x: number, y: number) => floorCells.has(cellKey(x, y));

  // ── Face cells ─────────────────────────────────────────────────────────────
  // A face hangs below every wall cell whose south neighbour is exposed floor
  // (south-facing run). Rows count from the ceiling downward: row 0 is the
  // face's top, row faceRows-1 its bottom.
  const faceCells = new Map<string, { x: number; y: number; bandRow: number }>();
  if (faceRows > 0) {
    for (const key of wallCells) {
      const { x, y } = parseKey(key);
      if (facePlacement === "overhang") {
        if (!isFloor(x, y + 1)) continue;
        for (let row = 0; row < faceRows; row += 1) {
          const fy = y + 1 + row;
          if (isWall(x, fy)) {
            throw new LpcWallPlanError(
              `face overhang from wall cell (${x},${y}) collides with wall cell (${x},${fy}) — ` +
                `the passage is too narrow for faceRows=${faceRows}`,
            );
          }
          if (!isFloor(x, fy)) {
            throw new LpcWallPlanError(
              `face overhang from wall cell (${x},${y}) leaves floor at (${x},${fy}) — ` +
                `faces must land on exposed floor`,
            );
          }
          faceCells.set(cellKey(x, fy), { x, y: fy, bandRow: row });
        }
      } else {
        // in-band: the wall cell just north of exposed floor is the face
        // BOTTOM; the band continues upward through faceRows wall cells, and
        // at least one more wall cell above them must remain for the ceiling.
        if (!isFloor(x, y + 1)) continue;
        for (let row = 0; row < faceRows; row += 1) {
          const fy = y - row;
          if (!isWall(x, fy)) {
            throw new LpcWallPlanError(
              `in-band faces need ${faceRows} wall row(s) above floor at (${x},${y + 1}), ` +
                `but (${x},${fy}) is not a wall cell`,
            );
          }
          faceCells.set(cellKey(x, fy), { x, y: fy, bandRow: faceRows - 1 - row });
        }
        if (!isWall(x, y - faceRows)) {
          throw new LpcWallPlanError(
            `in-band faces at (${x},${y}) leave no wall row for the ceiling — ` +
              `the band must be at least ${faceRows + 1} cells thick`,
          );
        }
      }
    }
  }

  // ── Ceiling signatures ─────────────────────────────────────────────────────
  // Ceiling cells are the wall cells not spent on in-band faces. For sampling,
  // "open" means exposed floor OR an in-band face cell — the slab's trim faces
  // the face band exactly as it faces the floor.
  const isOpen = (x: number, y: number) =>
    isFloor(x, y) || (facePlacement === "in-band" && faceCells.has(cellKey(x, y)));
  const signatureOf = (x: number, y: number, open: (cx: number, cy: number) => boolean) => {
    const cornerOpen = (vx: number, vy: number): boolean =>
      open(vx - 1, vy - 1) || open(vx, vy - 1) || open(vx - 1, vy) || open(vx, vy);
    return (
      `${cornerOpen(x, y) ? 1 : 0}${cornerOpen(x + 1, y) ? 1 : 0}` +
      `${cornerOpen(x + 1, y + 1) ? 1 : 0}${cornerOpen(x, y + 1) ? 1 : 0}`
    );
  };
  const UNDRAWN = new Set(["1111", "1010", "0101"]);

  const ceiling: LpcWallCellPick[] = [];
  for (const key of wallCells) {
    if (faceCells.has(key)) continue;
    const { x, y } = parseKey(key);
    let signature = signatureOf(x, y, isOpen);
    // A single ceiling row between a room to its north and its own face to
    // its south (the thinnest wall between two rooms) would need the undrawn
    // all-side piece. There the face is the wall's own south side, so the
    // slab trims toward the room only and the face hangs straight below it.
    if (UNDRAWN.has(signature) && faceCells.has(cellKey(x, y + 1))) {
      const roomOnly = signatureOf(x, y, isFloor);
      if (roomOnly !== "0000" && !UNDRAWN.has(roomOnly)) signature = roomOnly;
    }
    if (signature === "0000") {
      throw new LpcWallPlanError(
        `wall cell (${x},${y}) has no floor-facing corner — the sheet ships no interior ` +
          `fill, so every ceiling cell must border floor (give a tall band in-band faces, ` +
          `or thin the wall)`,
      );
    }
    if (signature === "1010" || signature === "0101") {
      throw new LpcWallPlanError(
        `wall cell (${x},${y}) touches floor on diagonally opposite corners (${signature}) — ` +
          `the Ceilings bank ships no diagonal tiles; separate the floors or thicken the wall`,
      );
    }
    if (signature === "1111") {
      throw new LpcWallPlanError(
        `wall cell (${x},${y}) is a 1-tile wall between floors — the sheet annotates the ` +
          `all-side piece but ships NO art for it (blank for all 32 materials), so it would ` +
          `paint an invisible collided wall; make partitions at least 2 cells thick`,
      );
    }
    ceiling.push({ x, y, signature });
  }
  ceiling.sort((a, b) => a.y - b.y || a.x - b.x);

  // ── Face roles ─────────────────────────────────────────────────────────────
  const faces: LpcFaceCellPick[] = [];
  for (const { x, y, bandRow } of faceCells.values()) {
    const vertical =
      faceRows === 1 ? "mid" : bandRow === 0 ? "top" : bandRow === faceRows - 1 ? "bottom" : "mid";
    const inBand = (cx: number, cy: number) => faceCells.has(cellKey(cx, cy)) || isWall(cx, cy);
    const leftOpen = !inBand(x - 1, y);
    const rightOpen = !inBand(x + 1, y);
    const horizontal = leftOpen && rightOpen ? "" : leftOpen ? "-left" : rightOpen ? "-right" : "";
    const role = (
      horizontal === "" ? vertical : vertical === "mid" ? `mid${horizontal}` : `${vertical}${horizontal}`
    ) as FaceRole;
    faces.push({ x, y, role });
  }
  faces.sort((a, b) => a.y - b.y || a.x - b.x);

  return { ceiling, faces };
}
