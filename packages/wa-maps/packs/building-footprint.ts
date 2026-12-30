/**
 * The ground and the air a building record takes up, worked out from the same
 * tables the stamps draw with, so a tool can refuse a placement the map build
 * would stop on. Mirrors what stampBandedBuilding, stampMansardBuilding and
 * stampTimberBuilding hand to RoomBuilderCore.placeExtent;
 * test/building-footprint.test.ts holds the two together.
 */
import { buildingIronwork, type Ironwork } from "./balconies.ts";
import {
  MANSARD_SCAFFOLD,
  recipeOf,
  STOREFRONT_ROWS,
  WALL_VICTORIAN,
  blockWallRows,
  roofBodyRows,
  type BuildingRecord,
} from "./building-bands.ts";
import {
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
  TIMBER_WING_STEP,
  timberDeck,
  timberDoorMiddle,
  timberGable,
  timberHall,
  timberRecipe,
  timberWing,
  type TimberArt,
} from "./timber-buildings.ts";

export interface FootprintCell {
  x: number;
  y: number;
}

/** One separately anchored piece of a building. */
export interface BuildingPart {
  /** The row the piece sorts by: its southernmost wall row. */
  row: number;
  /** Cells drawn behind a walker who stands south of the piece. */
  below: FootprintCell[];
  /** Cells drawn over a walker: the roof, and the posts of a porch. */
  above: FootprintCell[];
  /** Cells nobody can walk through. */
  solid: FootprintCell[];
  /** The rail and posts of a porch or an open pavilion, or ironwork on a brick front. */
  deck?: true;
}

function block(x: number, y: number, w: number, h: number): FootprintCell[] {
  return Array.from({ length: w * h }, (_, i) => ({ x: x + (i % w), y: y + Math.floor(i / w) }));
}

/** Rows of brick wall: shopfront, floors with a string course between, and
 * the cornice a mansard does without. */
function brickRows(record: BuildingRecord): number {
  const floors = record.floors.length;
  return (
    (record.storefront ? STOREFRONT_ROWS : 0) +
    floors * WALL_VICTORIAN.rowsPerFloor +
    (floors - 1) +
    (record.kind === "mansard" ? 0 : 1)
  );
}

/** A flat block. Its roof shows as deep as it is, so whoever walks behind it is hidden by no more
 * than its height. */
function blockPart(record: BuildingRecord, row: number): BuildingPart {
  const { x, width, depth } = record;
  const wallRows = blockWallRows(record);
  const wallTop = row - wallRows + 1;
  const solidRows = Math.max(wallRows, depth);
  return {
    row,
    below: block(x, wallTop, width, wallRows),
    above: block(x, wallTop - depth, width, depth),
    solid: block(x, row - solidRows + 1, width, solidRows),
  };
}

function brickPart(record: BuildingRecord, row: number): BuildingPart {
  const { x, width } = record;
  const wallRows = brickRows(record);
  const wallTop = row - wallRows + 1;
  const walls = block(x, wallTop, width, wallRows);
  if (record.kind === "mansard") {
    const roofW = width + 2;
    const roofTop = wallTop - MANSARD_SCAFFOLD.filter((r) => !r.overlapsWall).length;
    const above = block(x - 1, roofTop, roofW, wallTop - roofTop);
    MANSARD_SCAFFOLD.forEach((r, i) => {
      if (!r.overlapsWall) return;
      const right = roofW - r.right.length;
      for (let col = 0; col < roofW; col++) {
        const drawn =
          col < r.left.length ? r.left[col] : col >= right ? r.right[col - right] : r.rep;
        if (drawn) above.push({ x: x - 1 + col, y: roofTop + i });
      }
    });
    return { row, below: walls, above, solid: walls };
  }
  const recipe = recipeOf(record.roofRecipe, record.roofFamily);
  const roofRows = recipe ? roofBodyRows(recipe, width).length : 0;
  const lip = recipe?.rows.some((r) => r.role === "lip") ? 1 : 0;
  const above = block(x, wallTop - roofRows, width, roofRows + lip);
  return { row, below: walls, above, solid: walls };
}

function timberPart(
  art: TimberArt,
  x: number,
  row: number,
  covered: ReadonlySet<string> = new Set(),
): BuildingPart {
  const top = row - art.rows + 1;
  const walls = new Map<string, FootprintCell>();
  const roofs = new Map<string, FootprintCell>();
  for (const cell of art.cells) {
    const at = { x: x + cell.x, y: top + cell.y };
    const key = `${at.x},${at.y}`;
    if (covered.has(key)) continue;
    (cell.part === "wall" ? walls : roofs).set(key, at);
  }
  const wallCells = [...walls.values()];
  return { row, below: wallCells, above: [...roofs.values()], solid: wallCells };
}

/** A deck's front row. A porch counts as railed all along: where the rail
 * opens follows the door, and nothing belongs in front of the steps. */
function deckPart(
  x: number,
  row: number,
  width: number,
  deckRows: number,
  postRows: number,
  porch: boolean,
): BuildingPart {
  const { posts } = timberDeck(width, deckRows, porch ? { col: 0, w: width } : undefined);
  const front = porch ? block(x, row, width, 1) : posts.map((col) => ({ x: x + col, y: row }));
  return {
    row,
    below: front,
    above: posts.flatMap((col) => block(x + col, row - postRows + 1, 1, postRows - 1)),
    solid: front,
    deck: true,
  };
}

function timberParts(record: BuildingRecord, row: number): BuildingPart[] {
  const recipe = timberRecipe(record.roofRecipe);
  if (!recipe) return [];
  const { x, width } = record;
  const { wallRows, roofDepth, pitch, hallRows, deckRows = 0 } = recipe;
  // Every material has the same shape, so any will do.
  const wall = TIMBER_WALL_FAMILIES[0]!;
  const roof = TIMBER_ROOF_FAMILIES[0]!;
  if (!hallRows) {
    const art = timberGable({ width, wallRows, pitch: pitch!, roofDepth, wall, roof });
    const parts = [timberPart(art, x, row - deckRows)];
    if (deckRows) {
      parts.push(deckPart(x, row, width, deckRows, wallRows + deckRows, wallRows > 0));
    }
    return parts;
  }
  const hall = timberHall({ width, wallRows, hallRows, wall, roof });
  if (!pitch) return [timberPart(hall, x, row)];
  const wing = timberWing(width);
  const gable = timberPart(
    timberGable({ width: wing.width, wallRows, pitch, roofDepth, wall, roof }),
    x + wing.col,
    row,
  );
  const covered = new Set(gable.below.map((c) => `${c.x},${c.y}`));
  const parts = [timberPart(hall, x, row - TIMBER_WING_STEP, covered), gable];
  if (deckRows) {
    parts.push(deckPart(x, row, wing.col, TIMBER_WING_STEP, wallRows + TIMBER_WING_STEP, true));
  }
  return parts;
}

/** Every piece of a valid record, in map tiles. */
export function buildingParts(record: BuildingRecord): BuildingPart[] {
  const row = record.y + record.depth - 1;
  if (record.kind === "timber") return timberParts(record, row);
  if (record.kind === "block") return [blockPart(record, row)];
  return [brickPart(record, row), ...buildingIronwork(record).map(ironPart)];
}

/** Balconies are over whoever walks by; only the feet of their posts are in the way. */
function ironPart({ row, cells }: Ironwork): BuildingPart {
  const at = (feet: boolean) => [
    ...new Map(
      cells
        .filter(({ layer }) => (layer === "foot") === feet)
        .map(({ x, y }) => [`${x},${y}`, { x, y }]),
    ).values(),
  ];
  return { row, below: at(true), above: at(false), solid: at(true), deck: true };
}

/**
 * The tiles its doors stand on, its own door first. A hall with a wing has two:
 * the hall's, a step back on the porch, and the wing's in the middle of its
 * front. `door.w` is the door picture's width, and `door.centres` says that it
 * has a twin that hangs across the two middle tiles of an even timber front.
 */
export function buildingDoorways(
  record: BuildingRecord,
  { w: doorWidth, centres = false }: { w: number; centres?: boolean },
): { x: number; y: number; w: number }[] {
  if (!record.door) return [];
  const row = record.y + record.depth - 1;
  const hung = (x: number, y: number, width: number, col: number) => {
    const middle = centres && record.kind === "timber" ? timberDoorMiddle(width, col) : undefined;
    return middle === undefined ? { x: x + col, y, w: doorWidth } : { x: x + middle, y, w: 2 };
  };
  const own = (y: number) => hung(record.x, y, record.width, record.door!.col);
  const recipe = record.kind === "timber" ? timberRecipe(record.roofRecipe) : undefined;
  if (!recipe?.hallRows) return [own(row - (recipe?.deckRows ?? 0))];
  if (!recipe.pitch) return [own(row)];
  const wing = timberWing(record.width);
  const middle = Math.floor((wing.width - doorWidth) / 2);
  const front = hung(record.x + wing.col, row, wing.width, middle);
  // The hall's door is not hung where the wing's walls would cover it.
  const hall = own(row - TIMBER_WING_STEP);
  const covered =
    hall.x + hall.w > record.x + wing.col && hall.x < record.x + wing.col + wing.width;
  return covered ? [front] : [hall, front];
}

/** A building as flat areas of map tiles, for tools that draw its outline. */
export interface BuildingShape {
  walls: [number, number][];
  roof: [number, number][];
  /** The rails and posts of a porch or an open pavilion, and ironwork on a brick front. */
  deck: [number, number][];
}

export function buildingShape(record: BuildingRecord): BuildingShape {
  const shape: BuildingShape = { walls: [], roof: [], deck: [] };
  const xy = (cells: FootprintCell[]) => cells.map(({ x, y }): [number, number] => [x, y]);
  for (const part of buildingParts(record)) {
    if (part.deck) shape.deck.push(...xy(part.below), ...xy(part.above));
    else {
      shape.walls.push(...xy(part.below));
      shape.roof.push(...xy(part.above));
    }
  }
  return shape;
}

/** Rows a building rises, from its front row up to the top of its roof. */
export function buildingRiseRows(record: BuildingRecord): number {
  const base = record.y + record.depth;
  const tops = buildingParts(record).flatMap((p) => [...p.above, ...p.below].map((c) => c.y));
  return base - tops.reduce((a, b) => Math.min(a, b), base);
}

export type BuildingClash =
  /** The two stand on the same ground. */
  | "ground"
  /** The one to the south stands so close, or so tall, that it would have to
   * be drawn both over and under the other's roof. */
  | "roof";

/** Why two buildings cannot stand where they are, or null if they can. */
export function buildingClash(a: BuildingRecord, b: BuildingRecord): BuildingClash | null {
  const key = (c: FootprintCell) => `${c.x},${c.y}`;
  const partsB = buildingParts(b).map((part) => ({
    row: part.row,
    below: new Set(part.below.map(key)),
    above: new Set(part.above.map(key)),
    solid: new Set(part.solid.map(key)),
  }));
  let roof = false;
  for (const p of buildingParts(a)) {
    for (const q of partsB) {
      if (p.solid.some((c) => q.solid.has(key(c)))) return "ground";
      const hit =
        (p.row < q.row && p.above.some((c) => q.below.has(key(c)))) ||
        (p.row > q.row && p.below.some((c) => q.above.has(key(c)))) ||
        (p.row === q.row &&
          (p.above.some((c) => q.above.has(key(c))) || p.below.some((c) => q.below.has(key(c)))));
      if (hit) roof = true;
    }
  }
  return roof ? "roof" : null;
}

/**
 * Whether a door or window of this size can hang on the record's walls: the
 * check validateBuildingRecord leaves to whoever knows the sizes. Returns a
 * reason, or null when both fit.
 */
export function facadeFitError(
  record: BuildingRecord,
  door?: { w: number; h: number },
  window?: { w: number; h: number },
): string | null {
  if (door && record.door && record.door.col + door.w > record.width) {
    return `a door ${door.w} tiles wide does not fit at column ${record.door.col}`;
  }
  if (door && door.w > 1 && record.door?.sign) return "a sign hangs over a single door only";
  if (record.kind === "block") {
    const rows = blockWallRows(record);
    if (door && door.h > rows) return `that door is ${door.h} tiles tall, and the wall is ${rows}`;
    if (window && window.h > rows) {
      return `those windows are ${window.h} tiles tall, and the wall is ${rows}`;
    }
    return null;
  }
  if (record.kind !== "timber") return null;
  const rows = (timberRecipe(record.roofRecipe)?.wallRows ?? 0) + 1;
  if (door && door.h > rows) return `that door is ${door.h} tiles tall, too tall for a cabin wall`;
  if (window && window.h > rows) {
    return `those windows are ${window.h} tiles tall, too tall for a cabin wall`;
  }
  return null;
}
