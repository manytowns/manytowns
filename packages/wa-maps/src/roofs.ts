/**
 * What a built map says of the roofs people can walk on: a property of the map, as text. The game
 * reads it (rpgjs/src/world/roofs.ts), and so does the map maker, to see who gets where.
 */
import {
  heightAt,
  type RoofDoor,
  type RoofLadder,
  type RoofWalks,
  type Spot,
} from "../packs/roof-walks.ts";
import type { TmjMap } from "./tmj.ts";

export const ROOFS_PROPERTY = "roofs";

/** Tiles next to each other in a row: where they start, their row, and how many. */
type Run = [x: number, y: number, w: number];

export interface WrittenRoofs {
  roofs: { height: number; floor: Run[]; walls: Run[]; solid: Run[] }[];
  ladders: RoofLadder[];
  doors: RoofDoor[];
}

export const NO_ROOFS: WrittenRoofs = { roofs: [], ladders: [], doors: [] };

function runsOf(cells: readonly Spot[]): Run[] {
  const runs: Run[] = [];
  for (const { x, y } of [...cells].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = runs.at(-1);
    if (last?.[1] === y && x < last[0] + last[2]) continue;
    if (last?.[1] === y && last[0] + last[2] === x) last[2]++;
    else runs.push([x, y, 1]);
  }
  return runs;
}

/** `solid` are the tiles that what stands on the roofs keeps people off. */
export function writeRoofs(
  { roofs, ladders }: RoofWalks,
  solid: readonly Spot[],
  doors: RoofDoor[],
): string {
  // Two roofs can be seen on one tile. A thing stands on the higher one.
  const taken = new Map(solid.map(({ x, y }) => [`${x},${y}`, heightAt({ roofs }, x, y)]));
  const written: WrittenRoofs = {
    roofs: roofs.map(({ height, cells }) => ({
      height,
      floor: runsOf(cells),
      // Floor right before a wall, where people get up close.
      walls: runsOf(cells.filter(({ wall }) => wall)),
      solid: runsOf(cells.filter(({ x, y }) => taken.get(`${x},${y}`) === height)),
    })),
    ladders,
    doors,
  };
  return JSON.stringify(written);
}

export function readRoofs({ properties = [] }: Pick<TmjMap, "properties">): WrittenRoofs {
  const text = properties.find(({ name }) => name === ROOFS_PROPERTY)?.value;
  return typeof text === "string" ? JSON.parse(text) : NO_ROOFS;
}
