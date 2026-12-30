/**
 * The tilesets this project drew itself or made from free art that it may keep in the repository, straight from their pictures in the repository. The same
 * sheets as tools/promote_prop_candidates.py and a release build make, but without the asset packs
 * by others, which aren't in the repository.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { PACK_BRICK_FRONTS } from "../packs/brick-fronts.ts";
import { PACK_STEP_DOORS } from "../packs/cabin-fronts.ts";
import { PROMOTED_PROP_PREFAB_SHEETS } from "../packs/prop-prefabs.promoted.generated.ts";
import { ENGINE_PROP_PACKS } from "../packs/prop-prefabs.ts";
import { PACK_RUINED_SHOPS } from "../packs/ruined-shops.ts";
import { PACK_CARS, WRECK_PACKS } from "../packs/wrecks.ts";
import { extrudeAtlas } from "./process-assets.ts";
import { processAtlases } from "./process-atlases.ts";
import { REPO_ROOT } from "./env.ts";
import { rewritePackGeometry } from "./pack-geometry.ts";
import { AUTHOR_TILE_PX, WORLD_TILE_PX } from "./tile-size.ts";

/** The folders of the repository that whole tilesets are made from. */
const OWN = [
  "assets/generated/drawn/",
  "assets/lpc-revised-everyday/",
  "assets/lpc-market-stalls/",
  "assets/lpc-everyday-garden/",
];
/** A finished tile has a rim of one pixel. */
const CELL = WORLD_TILE_PX + 2;

type Colors = [number, number, number][];
interface Region {
  rect: [number, number, number, number];
  sourceImage?: string;
  sourceX?: number;
  sourceY?: number;
}
interface Source {
  key: string;
  /** Its pictures count with the empty space round them. */
  keepFrame?: boolean;
  prefabs: Record<string, Region>;
}

/** The part of a picture that is drawn on, or all of it. */
function partOf(
  png: PNG,
  { rect: [, , w, h], sourceX = 0, sourceY = 0 }: Region,
  isWhole = false,
) {
  if (isWhole) return { x: sourceX, y: sourceY, w, h };
  let [left, top, right, bottom] = [w, h, -1, -1];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!png.data[((sourceY + y) * png.width + sourceX + x) * 4 + 3]) continue;
      [left, right] = [Math.min(left, x), Math.max(right, x)];
      [top, bottom] = [Math.min(top, y), Math.max(bottom, y)];
    }
  }
  return { x: sourceX + left, y: sourceY + top, w: right - left + 1, h: bottom - top + 1 };
}

const json = async <T>(path: string): Promise<T> =>
  JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")) as T;

/** By tileset, the finished picture. */
export async function drawnSheets(): Promise<Map<string, Buffer>> {
  const { sources } = await json<{ sources: Source[] }>("../markup/authored-prop-regions.json");
  const own = sources.filter(({ prefabs }) =>
    Object.values(prefabs).every(({ sourceImage }) => OWN.some((own) => sourceImage?.startsWith(own))),
  );
  const packs = [];
  const bytes = new Map<string, Uint8Array>();
  for (const { key, keepFrame, prefabs } of own) {
    const sheet = PROMOTED_PROP_PREFAB_SHEETS[key];
    const pack = ENGINE_PROP_PACKS.find((one) => one.pack.name === sheet?.packName);
    if (!sheet || !pack) continue;
    const whole = new PNG({ width: sheet.columns * AUTHOR_TILE_PX, height: sheet.rows * AUTHOR_TILE_PX });
    for (const [name, at] of Object.entries(sheet.prefabs)) {
      const region = prefabs[name];
      if (!region) throw new Error(`Nothing says where ${name} is drawn.`);
      const picture = PNG.sync.read(await readFile(join(REPO_ROOT, region.sourceImage!)));
      const { x, y, w, h } = partOf(picture, region, keepFrame);
      // In the middle of its squares, and down on the ground.
      const left = at.x * AUTHOR_TILE_PX + Math.floor((at.w * AUTHOR_TILE_PX - w) / 2);
      PNG.bitblt(picture, whole, x, y, w, h, left, (at.y + at.h) * AUTHOR_TILE_PX - h);
    }
    packs.push(pack);
    bytes.set(pack.source.image, PNG.sync.write(whole));
  }
  for (const pack of [PACK_CARS, ...WRECK_PACKS, PACK_RUINED_SHOPS, PACK_BRICK_FRONTS]) {
    packs.push(pack);
    bytes.set(pack.source.image, await readFile(pack.source.image));
  }
  const { colors } = await json<{ colors: Colors }>("../palette/master-palette.json");
  const liberatedLut = await json<{ source: Colors; target: Colors }>(
    "../palette/liberated-lut.json",
  );
  rewritePackGeometry(packs);
  const sheets = processAtlases(packs, { masterPalette: colors, liberatedLut }, bytes);
  return new Map(sheets.map(({ name, png }) => [name, PNG.sync.write(png)]));
}

/** The tileset of doors, and the one of the same doors raised for a brick building's step. */
export const DOORS = "props-doors";
export const RAISED_DOORS = PACK_STEP_DOORS.pack.name;

/** The raised doors, out of the finished sheet of doors: its own source isn't in the repository. */
export function raisedDoors(doors: Buffer): Buffer {
  const finished = PNG.sync.read(doors);
  const [columns, rows] = [finished.width / CELL, finished.height / CELL];
  const plain = new PNG({ width: columns * WORLD_TILE_PX, height: rows * WORLD_TILE_PX });
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < columns; x += 1) {
      PNG.bitblt(
        finished,
        plain,
        x * CELL + 1,
        y * CELL + 1,
        WORLD_TILE_PX,
        WORLD_TILE_PX,
        x * WORLD_TILE_PX,
        y * WORLD_TILE_PX,
      );
    }
  }
  PACK_STEP_DOORS.postProcess!(plain);
  return PNG.sync.write(extrudeAtlas(plain, WORLD_TILE_PX, WORLD_TILE_PX, columns, rows));
}

/** Whether two sheets have the same things in the same places, though some may look different. */
export function hasSameLayout(before: Buffer, after: Buffer): boolean {
  const [old, now] = [PNG.sync.read(before), PNG.sync.read(after)];
  if (old.width !== now.width || old.height !== now.height) return false;
  let [cells, changed] = [0, 0];
  for (let top = 0; top < now.height; top += CELL) {
    for (let left = 0; left < now.width; left += CELL) {
      cells += 1;
      const rows = Array.from({ length: CELL }, (_, y) => ((top + y) * now.width + left) * 4);
      const isSame = rows.every((at) =>
        old.data.subarray(at, at + CELL * 4).equals(now.data.subarray(at, at + CELL * 4)),
      );
      if (!isSame) changed += 1;
    }
  }
  return changed <= cells / 4;
}
