/**
 * What takes people from one square to another over whatever is between: the ladders on buildings,
 * and the ladders, ziplines, ropes and rubble that somebody put on the map
 * (packages/wa-maps/src/crossings.ts). The way from one WORLD to another is in server/crossing.ts.
 */
import type { Facing } from "./facing.ts";
import type { Cell } from "./paths.ts";
import { heightOf, onSquare, roofsOf } from "./roofs.ts";
import { feetOf, type Point, property, TILE, type TiledMap } from "./room.ts";

export type CrossingKind = "ladder" | "zipline" | "rope" | "rubble";
/** What one is called that nobody gave a name. */
const NO_NAMES: Record<CrossingKind, string> = {
  ladder: "Ladder",
  zipline: "Zipline",
  rope: "Rope",
  rubble: "Rubble",
};
export interface End {
  cell: Cell;
  /** That of the roof it is on, 0 for the ground. */
  height: number;
}
export interface Crossing {
  id: string;
  kind: CrossingKind;
  name: string;
  from: End;
  to: End;
  /** Only from `from` to `to`. */
  oneWay: boolean;
  /** It is drawn on a building, and belongs to it. */
  isOfBuilding: boolean;
}
/** A crossing, taken from one of its ends. */
export interface Way {
  crossing: Crossing;
  near: End;
  far: End;
}
interface Written {
  id: string;
  kind: CrossingKind;
  name: string;
  from: Cell;
  to: Cell;
  oneWay?: true;
}

const read = new WeakMap<TiledMap, Crossing[]>();
export function crossingsOf(map: TiledMap): Crossing[] {
  const known = read.get(map);
  if (known) return known;
  const text = property(map, "crossings");
  const roofs = roofsOf(map);
  const endAt = (cell: Cell): End => ({ cell, height: roofs.at(...cell) });
  const all = [
    ...roofs.ladders.map(({ x, foot, low, top, height }): Crossing => ({
      ...{ id: `ladder-at-${x}-${foot}`, kind: "ladder", name: NO_NAMES.ladder },
      from: { cell: [x, foot], height: low },
      to: { cell: [x, top], height },
      ...{ oneWay: false, isOfBuilding: true },
    })),
    ...(typeof text === "string" ? (JSON.parse(text) as Written[]) : []).map(
      ({ from, to, oneWay = false, ...one }): Crossing => ({
        ...one,
        ...{ from: endAt(from), to: endAt(to), oneWay, isOfBuilding: false },
      }),
    ),
  ];
  read.set(map, all);
  return all;
}
/** Each crossing from each end it can be taken from. */
export const waysOver = (map: TiledMap): Way[] =>
  crossingsOf(map).flatMap((crossing) => {
    const { from, to, oneWay } = crossing;
    const there = { crossing, near: from, far: to };
    return oneWay ? [there] : [there, { crossing, near: to, far: from }];
  });

/** Further to the side than this they aren't at it. */
const BESIDE_PX = 12;
/** A browser is a step or two ahead of what our server knows, or behind it. */
export const STEPS_PX = 24;
/**
 * The crossing they stand at, and which way it takes them. `at` is a place as RPG-JS counts it, and
 * may be `off` by this much. With an `id`, only that one counts.
 */
export function wayAt(map: TiledMap, at: Point, off = 0, id?: string): Way | undefined {
  const [height, feet] = [heightOf(at), feetOf(at)];
  return waysOver(map).find(({ crossing, near: { cell, height: high } }) => {
    if (high !== height || (id !== undefined && crossing.id !== id)) return false;
    const [left, top] = [cell[0] * TILE, cell[1] * TILE];
    const isBeside = Math.abs(feet.x - (left + TILE / 2)) <= BESIDE_PX + off;
    return isBeside && feet.y >= top - off && feet.y < top + TILE + off;
  });
}
/** Where they come out. */
export const outOf = (map: TiledMap, { cell, height }: End): Point & { z: number } =>
  onSquare(map, cell, height);

/** For each tile, or each row a ladder goes up. */
const TILE_MS: Record<CrossingKind, number> = { ladder: 190, zipline: 75, rope: 260, rubble: 230 };
const SHORTEST_MS = 400;
export function wayTakes({ crossing: { kind, isOfBuilding }, near, far }: Way): number {
  if (isOfBuilding) return Math.abs(far.height - near.height) * TILE_MS.ladder;
  const [across, down] = [far.cell[0] - near.cell[0], far.cell[1] - near.cell[1]];
  return Math.max(SHORTEST_MS, Math.hypot(across, down) * TILE_MS[kind]);
}

/** In front of every building they pass. */
export const OVER_ALL = 40 * TILE;
const HOP_PX = 7;
const LEAP_PX = 18;
const isLeap = ({ crossing: { kind }, near, far }: Way) =>
  kind === "rubble" && (near.height > 0 || far.height > 0);
/** Straight up or down, like a ladder. */
export const isUpright = ({ from, to }: Pick<Crossing, "from" | "to">): boolean =>
  from.cell[0] === to.cell[0];
/** What our server tells the browser of whoever crosses: all it needs to show the same. */
export interface Crossed {
  from: Point;
  to: Point;
  ms: number;
  /** How they get along it. */
  how: "climbs" | "hangs" | "hops" | "leaps";
  /** How far a rope hangs down in the middle, in pixels. */
  sag: number;
}
/** For its length. The map maker has the same (packages/wa-maps/studio/page.ts, paintCrossings). */
const SAG: Partial<Record<CrossingKind, number>> = { zipline: 0.04, rope: 0.08 };
export function sagOf({ kind, from, to }: Crossing): number {
  if (from.cell[0] === to.cell[0]) return 0;
  const [across, down] = [to.cell[0] - from.cell[0], to.cell[1] - from.cell[1]];
  return (SAG[kind] ?? 0) * Math.hypot(across, down) * TILE;
}
export function howOver(way: Way): Crossed["how"] {
  const { kind } = way.crossing;
  if (kind === "rubble") return isLeap(way) ? "leaps" : "hops";
  return kind === "ladder" || (kind === "rope" && isUpright(way.crossing)) ? "climbs" : "hangs";
}
/** Where they are on the way, from 0 to 1. */
export function onWay(
  { from, to, how, sag }: Omit<Crossed, "ms">,
  part: number,
): Point & { z: number } {
  const between = (a = 0, b = 0) => a + (b - a) * part;
  const at = { x: between(from.x, to.x), y: between(from.y, to.y), z: between(from.z, to.z) };
  if (part <= 0 || part >= 1 || how === "climbs") return at;
  if (how === "hops") return { ...at, y: at.y - HOP_PX * Math.abs(Math.sin(part * 3 * Math.PI)) };
  const up = how === "leaps" ? LEAP_PX * Math.sin(part * Math.PI) : -sag * 4 * part * (1 - part);
  return { ...at, y: at.y - up, z: at.z + OVER_ALL };
}
/** Which way they look, and whether their legs go. */
export function lookOver({ crossing, near, far }: Way): { faces: Facing; isWalking: boolean } {
  const { kind } = crossing;
  const isWalking = kind !== "zipline";
  if (kind === "ladder" || (kind === "rope" && isUpright(crossing))) {
    return { faces: "up", isWalking };
  }
  const [across, down] = [far.cell[0] - near.cell[0], far.cell[1] - near.cell[1]];
  if (Math.abs(across) >= Math.abs(down))
    return { faces: across < 0 ? "left" : "right", isWalking };
  return { faces: down < 0 ? "up" : "down", isWalking };
}

/** "climb up", "ride the zipline: Old Bess": what they would do there. */
export function wordsFor({ crossing, near, far }: Way): string {
  const { kind, name } = crossing;
  const way = far.cell[1] < near.cell[1] ? "up" : "down";
  const isOver = near.height > 0 || far.height > 0;
  const words = {
    ladder: `climb ${way}`,
    zipline: "ride the zipline",
    rope: isUpright(crossing) ? `climb ${way} the rope` : "cross on the rope",
    rubble: isOver ? "jump across" : "climb over the rubble",
  }[kind];
  return name === NO_NAMES[kind] ? words : `${words}: ${name}`;
}

/**
 * The crossings from one place to another, one after the other: as few as it takes, and none where
 * people can walk. Undefined when nothing leads there. `isReached` says whether they can walk from
 * one square to the other at that height.
 */
export function waysThere(
  map: TiledMap,
  from: End,
  to: End,
  isReached: (height: number, from: Cell, to: Cell) => boolean,
): Way[] | undefined {
  const next: { at: End; ways: Way[] }[] = [{ at: from, ways: [] }];
  const used = new Set<string>();
  // It grows as it is walked.
  for (const { at, ways } of next) {
    if (at.height === to.height && isReached(at.height, at.cell, to.cell)) return ways;
    for (const way of waysOver(map)) {
      const key = `${way.far.cell},${way.far.height}`;
      if (way.near.height !== at.height || used.has(key)) continue;
      if (!isReached(at.height, at.cell, way.near.cell)) continue;
      used.add(key);
      next.push({ at: way.far, ways: [...ways, way] });
    }
  }
  return undefined;
}
