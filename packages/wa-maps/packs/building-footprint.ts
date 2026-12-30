/**
 * The ground and the air a building record takes up, worked out from the same
 * tables the stamps draw with, so a tool can refuse a placement the map build
 * would stop on. Mirrors what stampBandedBuilding, stampMansardBuilding and
 * stampTimberBuilding hand to RoomBuilderCore.placeExtent;
 * test/building-footprint.test.ts holds the two together.
 */
import { assembly, blockGroup, brokenFloor } from "./building-assembly.ts";
import { cornerColumns } from "./bent-walls.ts";
import { standsAt } from "./broken-walls.ts";
import { isSlope } from "./sloped-roofs.ts";
import {
  joinWalks,
  ladderRows,
  roofFloors,
  roofLadder,
  type RoofDoor,
  standingBefore,
  type RoofWalks,
} from "./roof-walks.ts";
import { blockIronwork, buildingIronwork, type Ironwork } from "./balconies.ts";
import {
  MANSARD_SCAFFOLD,
  recipeOf,
  STOREFRONT_ROWS,
  WALL_VICTORIAN,
  blockWallRows,
  roofBodyRows,
  type BuildingRecord,
} from "./building-bands.ts";
import type { NearerParts } from "../src/builder/core.ts";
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
  /** Those of them that are a wall, standing on a lower roof. */
  raised?: FootprintCell[];
  /** Its roof is flat: things can stand on it. */
  flat?: true;
  /** Where its walls and its roof have come down, or have a hole: they hold nothing. */
  broken?: FootprintCell[];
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

/** Flat blocks that make up a building, or the only one. Its roof shows as deep as it is, so whoever
 * walks behind it is hidden by no more than its height. */
export function blockParts(blocks: readonly BuildingRecord[]): BuildingPart[] {
  const { cells, ground, open } = blockGroup(blocks);
  const isOpen = new Set(open.map(({ x, y }) => `${x},${y}`));
  return blocks.map((block, i) => {
    // What lies over another part's piece takes up no more than that does already.
    const own = cells
      .filter(({ of, over }) => of === i && over === undefined)
      .map((cell) => ({ ...cell, foot: isFoot(cell) }));
    const at = ({ x, y }: FootprintCell): FootprintCell => ({ x, y });
    const gaps = brokenFloor(block, i, cells);
    const walls = own.filter(({ foot }) => foot);
    const below = walls.map(at);
    const taken = new Set(ground.flat().map(({ x, y }) => `${x},${y}`));
    return {
      row: block.y + block.depth - 1,
      below,
      above: own.filter(({ foot }) => !foot).map(at),
      raised: own.filter(({ kind, foot }) => kind === "wall" && !foot).map(at),
      ...(isSlope(block.roofRecipe) ? {} : { flat: true as const }),
      ...(block.damage
        ? {
            broken: own
              .filter(({ x, y, gone }) => gone || gaps.has(`${x},${y}`))
              .map(at),
          }
        : {}),
      // Whoever stood behind a wall higher than its block is deep would be drawn over it.
      solid: [
        ...ground[i]!,
        ...walls
          .filter(({ x, y }) => !taken.has(`${x},${y}`))
          .filter(({ x, y, bent }) => bent === undefined || !isOpen.has(`${x},${y}`))
          .map(at),
      ],
    };
  });
}

/** Whether people can stand before this tile of a block, which goes behind them then. */
const isFoot = ({ kind, raised }: { kind: "roof" | "wall"; raised?: true }): boolean =>
  kind === "wall" && !raised;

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
  return { row, below: walls, above, solid: walls, ...(recipe?.flat ? { flat: true } : {}) };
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

const cellKey = ({ x, y }: FootprintCell): string => `${x},${y}`;

/** What is drawn together of a building of several parts: its flat blocks, or one other house. */
export interface BuildingMember {
  /** Each at its own place on the map. */
  records: BuildingRecord[];
  /** As it would stand alone. */
  pieces: BuildingPart[];
}

/** The parts of a building, by what is drawn together. */
export function buildingMembers(record: BuildingRecord): BuildingMember[] {
  const all = assembly(record);
  const blocks = all.filter(({ kind }) => kind === "block");
  return [
    ...(blocks.length
      ? [
          {
            records: blocks,
            pieces: [...blockParts(blocks), ...blockIronwork(blocks).ironwork.map(ironPart)],
          },
        ]
      : []),
    ...all
      .filter(({ kind }) => kind !== "block")
      .map((one) => {
        const row = one.y + one.depth - 1;
        const pieces =
          one.kind === "timber"
            ? timberParts(one, row)
            : [brickPart(one, row), ...buildingIronwork(one).map(ironPart)];
        return { records: [one], pieces };
      }),
  ];
}

/** How many balconies and fire escapes of its flat blocks are left out, because another part hides
 * the wall they would hang on. */
export const unseenIronwork = (record: BuildingRecord): number =>
  blockIronwork(assembly(record).filter(({ kind }) => kind === "block")).unseen;

/** What the other members have in front of a row of this one. */
export function nearerParts(
  members: readonly BuildingMember[],
  member: BuildingMember,
): (row: number) => NearerParts {
  const found = new Map<number, NearerParts>();
  return (row) => {
    const known = found.get(row);
    if (known) return known;
    const nearer = members
      .filter((other) => other !== member)
      .flatMap(({ pieces }) => pieces.filter((piece) => piece.row > row));
    const cells = (of: (piece: BuildingPart) => FootprintCell[]) =>
      new Set(nearer.flatMap(of).map(cellKey));
    const made = {
      drawn: cells(({ below, above }) => [...below, ...above]),
      walls: cells(({ below }) => below),
      solid: cells(({ solid }) => solid),
    };
    found.set(row, made);
    return made;
  };
}

/** Every piece of a valid record, in map tiles, without what nearer ones hide of it. */
export function buildingParts(record: BuildingRecord): BuildingPart[] {
  const members = buildingMembers(record);
  return members.flatMap((member) => seenPieces(members, member));
}

function seenPieces(members: readonly BuildingMember[], member: BuildingMember): BuildingPart[] {
  if (members.length === 1) return member.pieces;
  const nearer = nearerParts(members, member);
  return member.pieces.map((piece) => {
    const { walls, solid } = nearer(piece.row);
    const without = (cells: FootprintCell[], hidden: ReadonlySet<string>) =>
      cells.filter((cell) => !hidden.has(cellKey(cell)));
    return {
      ...piece,
      below: without(piece.below, walls),
      above: without(piece.above, walls),
      ...(piece.raised ? { raised: without(piece.raised, walls) } : {}),
      solid: without(piece.solid, solid),
    };
  });
}

/** The tiles that are seen of one part of a building, in the order of `assembly`. */
export function seenOfPart(record: BuildingRecord, at: number): FootprintCell[] {
  const all = assembly(record);
  const isBlock = all[at]!.kind === "block";
  // Its place among those that are drawn as it is.
  const nth = all.slice(0, at).filter(({ kind }) => (kind === "block") === isBlock).length;
  const members = buildingMembers(record);
  const blocks = members.find(({ records }) => records[0]!.kind === "block");
  const pieces = isBlock
    ? [seenPieces(members, blocks!)[nth]!]
    : seenPieces(members, members.filter((member) => member !== blocks)[nth]!);
  return pieces.flatMap(({ below, above }) => [...below, ...above]);
}

/** Why the parts of a building can't stand together, or null. Two that are as far forward as each
 * other can't lie over each other, unless both are flat blocks: neither is in front. */
export function assemblyFault(record: BuildingRecord): string | null {
  const members = buildingMembers(record);
  for (const [i, { pieces }] of members.entries()) {
    for (const one of pieces) {
      const [below, above] = [one.below, one.above].map((cells) => new Set(cells.map(cellKey)));
      const meets = members
        .slice(i + 1)
        .flatMap((other) => other.pieces)
        .some(
          ({ row, below: walls, above: roof }) =>
            row === one.row &&
            (walls.some((cell) => below!.has(cellKey(cell))) ||
              roof.some((cell) => above!.has(cellKey(cell)))),
        );
      if (meets) return "two parts lie over each other: move one forward or back";
    }
  }
  return null;
}

/** The parts of a building, each without its door if a nearer part or its own roof hides it, or if
 * it is up on a wall with no roof to walk on before it.
 * `sizeOf` knows how large the pictures of doors are. */
export function openParts(
  record: BuildingRecord,
  sizeOf: (door: string) => { w: number; h: number } | undefined,
): BuildingRecord[] {
  if (!record.parts?.length) return [record];
  const members = buildingMembers(record);
  return members.flatMap((member) => {
    const nearer = nearerParts(members, member);
    return member.records.map((one, i) => {
      const { door, ...shut } = one;
      if (!door) return one;
      const { w, h } = sizeOf(door.prefab) ?? { w: 1, h: 2 };
      const rise = doorRise(member.records, i, w);
      if (rise === undefined) return shut;
      const { x, y: row } = buildingDoorways(one, { w })[0]!;
      const tiles = block(x, row - rise - h + 1, w, h);
      const { drawn } = nearer(row);
      const { below, above } = member.pieces[i]!;
      const wall = one.kind === "block" && new Set((rise ? above : below).map(cellKey));
      const isSeen = tiles.every(
        (tile) => !drawn.has(cellKey(tile)) && (!wall || wall.has(cellKey(tile))),
      );
      return isSeen ? one : shut;
    });
  });
}

/** How many rows up a part's door is. Zero is the street, and undefined says that nobody can stand
 * before it. `records` are drawn together. */
export function doorRise(
  records: readonly BuildingRecord[],
  at: number,
  w: number,
): number | undefined {
  const { kind, door } = records[at]!;
  return kind === "block" && door ? standingBefore(records, at, { col: door.col, w }) : 0;
}

/** The doors that open onto a roof: their tiles, and how high whoever goes through them stands. */
export function roofDoors(
  record: BuildingRecord,
  sizeOf: (door: string) => { w: number; h: number } | undefined,
): RoofDoor[] {
  const blocks = openParts(record, sizeOf).filter(({ kind }) => kind === "block");
  return blocks.flatMap((block, i) => {
    if (!block.door) return [];
    const { w } = sizeOf(block.door.prefab) ?? { w: 1 };
    const height = doorRise(blocks, i, w);
    if (!height) return [];
    return buildingDoorways(block, { w }).map(({ x, y }) => ({ x, y: y - height, w, height }));
  });
}

/** Where people walk on a building's roofs, and the ladders up. */
export function buildingWalks(record: BuildingRecord): RoofWalks {
  const members = buildingMembers(record);
  const member = members.find(({ records }) => records.some(({ terrace }) => terrace));
  if (!member) return { roofs: [], ladders: [] };
  const { records } = member;
  const others = members.filter((other) => other !== member).flatMap(({ pieces }) => pieces);
  const group = blockGroup(records);
  const nearer = nearerParts(members, member);
  return joinWalks(
    roofFloors(records, group).map((floor, i) => {
      const { y, depth } = records[i]!;
      const front = y + depth - 1;
      // A house that stands further back than the front of this roof stands in the way.
      const taken = new Set(
        others
          .filter(({ row }) => row >= y && row < front)
          .flatMap(({ below }) => below.map(cellKey)),
      );
      const cells = floor.filter((cell) => !taken.has(cellKey(cell)));
      const ladder = roofLadder(records, i, group);
      const { drawn } = nearer(front);
      const isSeen =
        ladder && ladderRows(ladder).every((row) => !drawn.has(cellKey({ x: ladder.x, y: row })));
      return {
        roofs: cells.length ? [{ height: blockWallRows(records[i]!), cells }] : [],
        ladders: isSeen ? [ladder] : [],
      };
    }),
  );
}

/** What is seen of a part, and the row it is anchored on: things hang on that. */
export interface PartShape extends BuildingShape {
  row: number;
  /** Those tiles of its `roof` that are a wall, standing on a lower roof. */
  raised: [number, number][];
  /** Those that have come down, or have a hole: they hold nothing. */
  broken: [number, number][];
  /** Its roof is flat: things can stand on it. */
  flat: boolean;
}

export function partShapes(record: BuildingRecord): PartShape[] {
  const pieces = buildingParts(record);
  const xy = (cells: FootprintCell[]) => cells.map(({ x, y }): [number, number] => [x, y]);
  if (!record.parts?.length) {
    const flat = pieces.some((piece) => piece.flat);
    const broken = xy(pieces.flatMap((piece) => piece.broken ?? []));
    const row = record.y + record.depth - 1;
    return [{ ...buildingShape(record), row, raised: [], broken, flat }];
  }
  return pieces.map((piece) => {
    const { row, below, above, deck, flat = false } = piece;
    const [raised, broken] = [xy(piece.raised ?? []), xy(piece.broken ?? [])];
    return deck
      ? { row, walls: [], roof: [], deck: [...xy(below), ...xy(above)], raised, broken, flat }
      : { row, walls: xy(below), roof: xy(above), deck: [], raised, broken, flat };
  });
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
    const aside = record.corners ? cornerColumns(record.corners) : 0;
    const col = record.door?.col ?? 0;
    if (door && record.door && (col < aside || col + door.w > record.width - aside)) {
      return "a door goes in the straight part of the front, between the corners";
    }
    if (door && record.door && !standsAt(record, col, door.w, door.h)) {
      return "a door goes where the front still stands";
    }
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
