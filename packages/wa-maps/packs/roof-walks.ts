/**
 * Flat roofs people can walk on, and how they get up there. A map is drawn from the south and from
 * above, so the roof over a tile of ground is drawn as many rows further up as its wall is high. A
 * place in the picture and a height together say where somebody is.
 */
import { blockFronts, blockGroup, type BlockGroup } from "./building-assembly.ts";
import { blockWallRows, type BuildingRecord } from "./building-bands.ts";
import { brokenRoof } from "./broken-walls.ts";

export interface Spot {
  x: number;
  y: number;
}

/** The tiles of the picture that are floor at one height, counted in rows over the ground. */
export interface RoofWalk {
  height: number;
  /** One with `wall` has a wall right behind it, and not the raised edge of the roof. */
  cells: RoofSpot[];
}
export interface RoofSpot extends Spot {
  wall?: true;
}

/** A ladder up a wall. Its rows are those of the picture. */
export interface RoofLadder {
  x: number;
  /** Where people stand before they go up, and how high that is. */
  foot: number;
  low: number;
  /** Where they come out, on the roof. */
  top: number;
  height: number;
}

/** A door on an upper floor. People stand before it, on the roof one tile further down. */
export interface RoofDoor extends Spot {
  w: number;
  height: number;
}

export interface RoofWalks {
  roofs: RoofWalk[];
  ladders: RoofLadder[];
}

const key = (x: number, y: number) => `${x},${y}`;

/** The floor of each block's roof, or nothing for one that is only to look at. */
export function roofFloors(
  blocks: readonly BuildingRecord[],
  { ground, cells }: BlockGroup = blockGroup(blocks),
): RoofSpot[][] {
  // The roof at a corner that is cut off doesn't fill its tile.
  const bent = new Set(
    cells.flatMap(({ x, y, kind, bent: piece }) =>
      kind === "roof" && piece !== undefined ? [key(x, y)] : [],
    ),
  );
  const walls = new Set(cells.flatMap(({ x, y, kind }) => (kind === "wall" ? [key(x, y)] : [])));
  return blocks.map((block, of) => {
    if (!block.terrace) return [];
    const height = blockWallRows(block);
    // Where it has come down or has a hole. What another part holds up is still there.
    const broken = new Set(brokenRoof(block).map(({ x, y }) => key(x, y - height)));
    for (const cell of cells) {
      if (cell.of === of && cell.kind === "roof" && !cell.broken) broken.delete(key(cell.x, cell.y));
    }
    return ground[of]!.map(({ x, y }) => ({ x, y: y - height }))
      .filter(({ x, y }) => !bent.has(key(x, y)) && !broken.has(key(x, y)))
      .map((cell) => (walls.has(key(cell.x, cell.y - 1)) ? { ...cell, wall: true as const } : cell));
  });
}

/** How high over the ground people stand before these columns of a block's front, or undefined where
 * its wall isn't seen, or stands on a roof that nobody walks on. */
export function standingBefore(
  blocks: readonly BuildingRecord[],
  of: number,
  { col, w }: { col: number; w: number },
  group: BlockGroup = blockGroup(blocks),
): number | undefined {
  const block = blocks[of]!;
  const front = blockFronts(block, of, group.cells).find(
    (one) => col >= one.col && col + w <= one.col + one.w,
  );
  if (!front?.low) return front?.low;
  const { low } = front;
  const floors = roofFloors(blocks, group);
  const isFloor = (x: number, y: number) =>
    blocks.some(
      (one, i) =>
        blockWallRows(one) === low && floors[i]!.some((cell) => cell.x === x && cell.y === y),
    );
  const row = block.y + block.depth - low;
  return Array.from({ length: w }, (_, i) => block.x + col + i).every((x) => isFloor(x, row))
    ? low
    : undefined;
}

/** The ladder up a block's front, or undefined when it has none, or it would end nowhere. */
export function roofLadder(
  blocks: readonly BuildingRecord[],
  of: number,
  group: BlockGroup = blockGroup(blocks),
): RoofLadder | undefined {
  const block = blocks[of]!;
  const col = block.terrace?.ladder;
  if (col === undefined) return undefined;
  const low = standingBefore(blocks, of, { col, w: 1 }, group);
  if (low === undefined) return undefined;
  const height = blockWallRows(block);
  const front = block.y + block.depth - 1;
  const [x, top] = [block.x + col, front - height];
  const comesOut = roofFloors(blocks, group)[of]!.some((cell) => cell.x === x && cell.y === top);
  return comesOut ? { x, foot: front + 1 - low, low, top, height } : undefined;
}

/** The wall tiles a ladder hangs on, from the top down. */
export const ladderRows = ({ top, foot }: RoofLadder): number[] =>
  Array.from({ length: foot - top - 1 }, (_, i) => top + 1 + i);

/** All of these together. Floors of one height that touch are one roof. */
export function joinWalks(walks: readonly RoofWalks[]): RoofWalks {
  const byHeight = new Map<number, Map<string, RoofSpot>>();
  for (const { height, cells } of walks.flatMap(({ roofs }) => roofs)) {
    const all = byHeight.get(height) ?? new Map<string, RoofSpot>();
    byHeight.set(height, all);
    for (const cell of cells) all.set(key(cell.x, cell.y), cell);
  }
  return {
    roofs: [...byHeight]
      .sort(([a], [b]) => a - b)
      .map(([height, cells]) => ({ height, cells: [...cells.values()] })),
    ladders: walks.flatMap(({ ladders }) => ladders),
  };
}

/** How high people stand who are seen on this tile: on the highest roof there, or on the ground. */
export function heightAt({ roofs }: Pick<RoofWalks, "roofs">, x: number, y: number): number {
  return roofs
    .filter(({ cells }) => cells.some((cell) => cell.x === x && cell.y === y))
    .reduce((most, { height }) => Math.max(most, height), 0);
}
