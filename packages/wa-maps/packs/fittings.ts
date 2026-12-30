/**
 * What hangs on the wall of a building and stands on its roof: awnings, sign boards, pipes, vents,
 * ladders and tanks. One sheet, drawn by tools/build_fittings_art.py. For whole maps, as the
 * ironwork of city-fronts.ts is.
 */
import { join } from "node:path";
import type { Prefab } from "../src/builder.ts";
import { REPO_ROOT } from "../src/env.ts";
import { FITTINGS_PIECES, FITTINGS_SHEET } from "./fittings-art.generated.ts";
import type { ProcessedPack } from "./types.ts";

const NAME = "building-fittings";
const { columns, rows } = FITTINGS_SHEET;

export const PACK_FITTINGS: ProcessedPack = {
  // Not retoned: it is drawn in the colors that sheets have on a map.
  source: {
    image: join(REPO_ROOT, `assets/${NAME}/${NAME}.png`),
    tileSize: 32,
    columns,
    rows,
    margin: 0,
    spacing: 0,
  },
  pack: {
    name: NAME,
    image: `tilesets/${NAME}.png`,
    imageWidth: columns * 32,
    imageHeight: rows * 32,
    tileWidth: 32,
    tileHeight: 32,
    columns,
    tileCount: columns * rows,
    margin: 0,
    spacing: 0,
    collides: [],
    wangSets: [],
    copyright: "Drawn for Manytowns by a program that Claude wrote (CC-BY-SA 4.0)",
  },
};

type Name = keyof typeof FITTINGS_PIECES;
const ACROSS = /^(?:AWNING|SIGN_BOARD)_|_(?:PIPES|DUCT|PANELS|BILLBOARD)$/u;
const DOWN = /^WALL_(?:DOWNPIPE|LADDER)_/u;

const pieces = (isIn: (name: string) => boolean, kind: "wall-mount" | "drape") =>
  Object.fromEntries(
    (Object.keys(FITTINGS_PIECES) as Name[]).filter(isIn).map((name): [Name, Prefab] => [
      name,
      {
        pack: NAME,
        ...FITTINGS_PIECES[name],
        footprintRows: 1,
        class: kind,
        ...(ACROSS.test(name) ? { stretch: { across: { min: 2 } } } : {}),
        ...(DOWN.test(name) ? { stretch: { down: { min: 2 } } } : {}),
      },
    ]),
  );

const isForRoofs = (name: string): boolean => name.startsWith("ROOFTOP_");
/** To hang on a wall. */
export const WALL_FITTINGS: Readonly<Record<string, Prefab>> = pieces(
  (name) => !isForRoofs(name),
  "wall-mount",
);
/** To stand on a flat roof. */
export const ROOF_FITTINGS: Readonly<Record<string, Prefab>> = pieces(isForRoofs, "drape");
