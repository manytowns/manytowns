/**
 * Props that are dragged out to a size, such as a rug or a counter. The tiles at their ends stay as
 * they are, and what is between those repeats, always whole: a couch never gets half a cushion.
 */
import type { Prefab } from "./builder/kits.ts";

/** How a prop stretches one way, in tiles. */
export interface StretchWay {
  /** How many stay as they are at the left and the right, or the top and the bottom. One each
   * without it. */
  ends?: readonly [number, number];
  /** The smallest it can be, ends included. Without it, its ends alone. */
  min?: number;
  /** The largest. Without it, as large as a room. */
  max?: number;
}

/** The ways a prop stretches. It keeps its size the way that isn't here. */
export interface Stretch {
  across?: StretchWay;
  down?: StretchWay;
}

/** How large one was dragged out, in tiles. The way that is left out, it is as it was drawn. */
export interface Size {
  w?: number | undefined;
  h?: number | undefined;
}

const LARGEST = 60;
const WAYS = { across: "w", down: "h" } as const;
type Way = keyof typeof WAYS;

const endsOf = ({ ends = [1, 1] }: StretchWay): readonly [number, number] => ends;

/** Every size a prop `drawn` tiles long can have that way, the smallest first. */
function sizesOf(way: StretchWay, drawn: number): number[] {
  const [first, last] = endsOf(way);
  const middle = drawn - first - last;
  const { min = 1, max = LARGEST } = way;
  const sizes: number[] = [];
  for (let size = first + last; size <= max; size += middle) {
    if (size >= Math.max(1, min)) sizes.push(size);
  }
  return sizes;
}

/** The sizes this prop can have that way: only its own, if it doesn't stretch. */
export function stretchSizes(prefab: Prefab, way: Way): number[] {
  const drawn = prefab[WAYS[way]];
  const how = prefab.stretch?.[way];
  return how ? sizesOf(how, drawn) : [drawn];
}

/** The largest of its sizes that fits in this many tiles, or its smallest if none does. */
export function sizeWithin(prefab: Prefab, way: Way, tiles: number): number {
  const sizes = stretchSizes(prefab, way);
  return sizes.findLast((size) => size <= tiles) ?? sizes[0]!;
}

/** Which of the drawn tiles is at each place, from the first to the last. */
function tilesOf(way: StretchWay | undefined, drawn: number, size: number): number[] {
  const [first, last] = way ? endsOf(way) : [drawn, 0];
  const middle = drawn - first - last;
  return Array.from({ length: size }, (_, at) => {
    if (at < first) return at;
    return at >= size - last ? drawn - (size - at) : first + ((at - first) % middle);
  });
}

/**
 * The prop at this size, or at the nearest it can have: what it is may have changed since the map was
 * saved. As it was drawn without a size.
 */
export function stretched(prefab: Prefab, { w, h }: Size): Prefab {
  const { stretch, footprintRows, overheadRows, footprint, solid } = prefab;
  if (!stretch) return prefab;
  const size = {
    w: w === undefined ? prefab.w : sizeWithin(prefab, "across", w),
    h: h === undefined ? prefab.h : sizeWithin(prefab, "down", h),
  };
  if (size.w === prefab.w && size.h === prefab.h) return prefab;
  const columns = tilesOf(stretch.across, prefab.w, size.w);
  const rows = tilesOf(stretch.down, prefab.h, size.h);
  const top = prefab.h - footprintRows;
  const foot = rows.filter((row) => row >= top);
  const isUnder = (column: number) =>
    !footprint || (column >= footprint.x && column < footprint.x + footprint.w);
  return {
    ...prefab,
    ...size,
    drawnFrom: { columns, rows },
    footprintRows: foot.length,
    ...(overheadRows === undefined
      ? {}
      : { overheadRows: rows.filter((row) => row < overheadRows).length }),
    ...(footprint
      ? { footprint: { x: columns.findIndex(isUnder), w: columns.filter(isUnder).length } }
      : {}),
    ...(solid
      ? { solid: foot.map((row) => columns.map((column) => solid[row - top]![column]).join("")) }
      : {}),
  };
}

/** What is wrong with the way a prop is said to stretch, in words for whoever wrote it. */
export function stretchFault(prefab: Prefab): string | undefined {
  const { stretch, w, h, footprintRows, footprint } = prefab;
  if (stretch === undefined) return undefined;
  const isWhole = (value: unknown, least: number) =>
    Number.isInteger(value) && (value as number) >= least;
  const known = (value: unknown, names: readonly string[]) =>
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((name) => names.includes(name));
  if (!known(stretch, Object.keys(WAYS)) || !Object.keys(stretch).length) {
    return '"stretch" has "across", "down" or both.';
  }
  for (const [name, drawn] of [
    ["across", w],
    ["down", h],
  ] as const) {
    const way = stretch[name];
    if (way === undefined) continue;
    if (!known(way, ["ends", "min", "max"])) {
      return `"${name}" can have "ends", "min" and "max".`;
    }
    const ends: unknown = endsOf(way);
    if (!Array.isArray(ends) || ends.length !== 2 || !ends.every((end) => isWhole(end, 0))) {
      return `the "ends" of "${name}" are two numbers of tiles, such as [1, 1].`;
    }
    const [first, last] = ends as [number, number];
    if (first + last >= drawn) {
      return `it is ${drawn} tiles ${name}, so nothing is left between its ends to repeat.`;
    }
    const { min = 1, max = LARGEST } = way;
    if (!isWhole(min, 1) || !isWhole(max, 1) || max > LARGEST || min > drawn || max < drawn) {
      return `"min" and "max" of "${name}" are tiles from 1 to ${LARGEST}, and the ${drawn} it is drawn at is between them.`;
    }
    // What repeats is all of it under the thing or none of it, or it would be solid in stripes.
    const [from, to] =
      name === "down"
        ? [h - footprintRows, h]
        : [footprint?.x ?? 0, (footprint?.x ?? 0) + (footprint?.w ?? w)];
    const inside = Array.from({ length: drawn - first - last }, (_, i) => first + i).filter(
      (at) => at >= from && at < to,
    ).length;
    if (inside !== 0 && inside !== drawn - first - last) {
      return name === "down"
        ? "the rows that repeat are all rows it stands on, or none of them."
        : "the columns that repeat are all over what it stands on, or none of them.";
    }
  }
  return undefined;
}
