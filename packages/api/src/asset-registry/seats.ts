/**
 * What people can sit on, for the town's own server (seat-list.ts). A map has most of
 * its furniture painted in as tiles, so a seat is known by its place on its sheet as well as by its
 * name. No map has to be made again.
 */
import { LPCU_PROP_PREFABS } from "@manytowns/wa-maps/packs/lpc-imported.ts";
import { ENGINE_PROPS } from "@manytowns/wa-maps/packs/prop-prefabs.ts";
import type { Prefab } from "@manytowns/wa-maps/src/builder.ts";
import { type GameProps, propLayers, propPrefab } from "@manytowns/wa-maps/src/game-props.ts";
import type { Faces, SeatList } from "../seat-list.ts";
import type { WorldPropManifest } from "./prop-manifest.ts";

const WAYS = { N: "up", E: "right", S: "down", W: "left" } as const;
/** Chairs and sofas are named after the way they look. */
const TURNED = /^(?:ARM|PLANK_|FOLDING_)?CHAIR_(?:[A-Z]+_)*([NESW])$|^SOFA_(?:[A-Z]+_)*([NESW])$/u;
const OTHERS: Readonly<Record<string, Faces>> = {
  // Drawn from the side, whatever its name says.
  CHAIR_N: "right",
  SOFA_TAN: "down",
  WOOD_BENCH: "up",
  WOOD_BENCH_DOWN: "down",
  WOOD_BENCH_LEFT: "left",
  WOOD_BENCH_RIGHT: "right",
  WOOD_SINGLE_BENCH_A: "any",
  WOOD_STOOL_A: "any",
  PLANK_STOOL: "any",
  STOOL_DARK_BROWN: "any",
  STOOL_RED_BROWN: "any",
};

/** Round ones, that people sit on from every side. */
const ROUND = /^BAR_STOOL_/u;

/** The way somebody looks who sits on this prop of the engine's, or nothing if nobody can. */
export function facesOf(name: string): Faces | undefined {
  if (Object.hasOwn(OTHERS, name)) return OTHERS[name];
  if (ROUND.test(name)) return "any";
  const [, chair, sofa] = TURNED.exec(name) ?? [];
  return WAYS[(chair ?? sofa) as keyof typeof WAYS];
}

const FACES: readonly unknown[] = ["up", "right", "down", "left", "any"] satisfies Faces[];

/** Building a map has no use for `seat`, so only we read it from the sheets of the setting and the game. */
function gameSeats(props: GameProps): [string, Prefab, Faces][] {
  const sheets = propLayers(props).flatMap((layer) => layer.sheets);
  return sheets.flatMap((sheet) =>
    Object.entries(sheet.prefabs).flatMap(([name, prefab]): [string, Prefab, Faces][] => {
      const { seat } = prefab as { seat?: unknown };
      if (seat === undefined) return [];
      if (!FACES.includes(seat)) {
        throw new Error(`${name}: "seat" is one of ${FACES.join(", ")}.`);
      }
      return [[name, propPrefab(sheet, prefab), seat as Faces]];
    }),
  );
}

/** The tiles of a prop that are solid, from the top left of its picture: a seat each. */
function placesOn({ w, h, footprintRows, footprint, solid }: Prefab): [number, number][] {
  const top = h - footprintRows;
  const from = footprint?.x ?? 0;
  const to = from + (footprint?.w ?? w);
  return Array.from({ length: footprintRows * w }, (_, i): [number, number] => [
    i % w,
    Math.floor(i / w),
  ])
    .filter(([x, row]) => (solid ? solid[row]?.[x] === "#" : x >= from && x < to))
    .map(([x, row]) => [x, top + row]);
}

/** Every seat of the engine's and of the game's. */
export function seatList(manifest: WorldPropManifest, props?: GameProps): SeatList {
  const list: SeatList = { props: {}, tiles: {} };
  const facts = new Map(manifest.items.map((item) => [item.prefabName, item]));
  const add = (prefab: Prefab, faces: Faces, columns: number, id?: string) => {
    const places = placesOn(prefab);
    if (id) list.props[id] = { faces, places };
    const tiles = (list.tiles[prefab.pack] ??= {});
    for (const [x, y] of places) tiles[(prefab.y + y) * columns + prefab.x + x] = faces;
  };
  const engine = Object.entries(ENGINE_PROPS).flatMap(([name, prefab]) => {
    const faces = facesOf(name);
    return faces ? [[name, prefab, faces] as const] : [];
  });
  for (const [name, prefab, faces] of [...engine, ...(props ? gameSeats(props) : [])]) {
    const known = facts.get(name);
    if (known) add(prefab, faces, known.sourceAtlas.columns, known.manifestKey);
  }
  // Older rooms have these two from a sheet that nobody can place props from.
  const { CHAIR_S, CHAIR_N } = LPCU_PROP_PREFABS;
  add(CHAIR_S, "down", 8);
  add(CHAIR_N, "right", 8);
  return list;
}
