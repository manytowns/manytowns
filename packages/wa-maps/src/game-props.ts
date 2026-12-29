/**
 * The props a game brings itself, beside the engine's, and under them those of its setting. They are
 * put in once, where the game is (useGameRooms), and from then on everything that looks up a prop,
 * its sheet or its credits finds them. The engine's own lists stay as they are, and a map gets a game's sheet only when something
 * on it is drawn from that sheet, after the engine's: so no map of the engine's changes.
 */
import { join } from "node:path";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import type {
  PromotedPrefab,
  PromotedPrefabSheet,
} from "../packs/prop-prefabs.promoted.generated.ts";
import type { ProcessedPack } from "../packs/types.ts";
import type { Prefab } from "./builder.ts";
import { REPO_ROOT } from "./env.ts";
import type { GamePieces } from "./game-pieces.ts";
import { type Stretch, stretchFault } from "./stretch.ts";

/** One prop on a sheet, in tiles of 32 pixels from the sheet's top left corner. */
export interface GameProp extends PromotedPrefab {
  /** The rows it stands on, from the top one down, each as wide as its picture: "#" where it stands
   * and "." where people can walk. Without it, all of `footprint` is solid. */
  solid?: readonly string[];
  /** Which ways it can be dragged out to a size. */
  stretch?: Stretch;
}

/** One sheet of props. `image` is a path in the game's own `assets` folder. */
export interface PropSheet extends Omit<PromotedPrefabSheet, "prefabs" | "retone"> {
  retone: Retone;
  prefabs: Readonly<Record<string, GameProp>>;
  /** Its darkest and lightest, held still so that changing one prop leaves the others' colors
   * alone. Without it they are measured from the sheet. */
  toneRange?: readonly [number, number];
}

/** How a sheet's colors are fitted to the engine's: "lut" for art in the colors of LPC Revised, "oklab"
 * for other art, and "none" to show it as it was drawn. */
export type Retone = PromotedPrefabSheet["retone"] | "none";

/** A picture of ground, in tiles of 32 pixels from its sheet's top left corner. */
export interface GroundPicture {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One sheet of ground pictures. `image` is a path in the game's own `assets` folder. */
export interface GroundSheet extends Omit<PropSheet, "prefabs"> {
  /** By the names plans have for them. */
  grounds: Readonly<Record<string, GroundPicture>>;
}

/** The largest a sheet can be, in tiles each way: phones show no picture over 4096 pixels, and each
 * tile gets a border of a pixel all round. */
export const MOST_SHEET_TILES = 120;

/** The engine's packs of props that a game may turn on, each in a folder of its own in `themes`. */
export const THEMES = ["castles", "coast", "farms", "holidays", "modern-kitchens", "offices", "shops"] as const;
export type Theme = (typeof THEMES)[number];
export const isTheme = (name: string): name is Theme => (THEMES as readonly string[]).includes(name);

/** Plain data: the server hands it to the thread that builds a map, and to the Maps page. */
export interface GameProps {
  /** The folder in `games` that these are in: the game's, or its setting's. For one of the engine's
   * packs it is that pack's folder, such as "themes/offices". */
  game: string;
  /** The engine's packs that the game has turned on, which come before everything else here. */
  themes?: readonly GameProps[];
  /** Those of the setting it is played in, which come before its own. */
  setting?: GameProps;
  sheets: readonly PropSheet[];
  /** Pictures of ground, for under the props. */
  grounds?: readonly GroundSheet[];
  /** Where the art comes from and who made it: one entry for each folder in its `assets`. */
  catalog: readonly PackCatalogEntry[];
  /** What some of them do. A game may also say it in GameRooms.pieces. */
  pieces?: Partial<GamePieces>;
}

/** Each set by itself: the engine's packs, the setting's and then the game's. */
export const propLayers = (props?: GameProps): readonly GameProps[] =>
  props ? [...(props.themes ?? []), ...propLayers(props.setting), props] : [];

const THEME = /^themes\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const GAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

let current: GameProps | undefined;
let packs: ProcessedPack[] = [];
let prefabs: Readonly<Record<string, Prefab>> = {};
let grounds: Readonly<Record<string, GroundPicture & { pack: string }>> = {};
/** The records that hold a game's props beside others. */
const joined: { own: ReadonlySet<string>; all: Record<string, Prefab> }[] = [];

export const gameProps = (): GameProps | undefined => current;

/** The sets that are in: the engine's packs, the setting's and then the game's. */
export const gamePropLayers = (): readonly GameProps[] => propLayers(current);

/** The game's sheets, as the build takes them. */
export const gamePropPacks = (): readonly ProcessedPack[] => packs;

export const gamePrefabs = (): Readonly<Record<string, Prefab>> => prefabs;

/** The game's pictures of ground, by name. The engine has none. */
export const gameGrounds = (): typeof grounds => grounds;

/** Where a game, its setting or one of the engine's packs keeps things, from the top of the repository. */
export const gameFolder = (game: string): string => {
  if (THEME.test(game)) return game;
  if (!GAME.test(game)) throw new Error(`"${game}" cannot be the folder of a game.`);
  return `games/${game}`;
};

export function propSheetPack(sheet: Omit<PropSheet, "prefabs">, assets = "assets"): ProcessedPack {
  return {
    ...(sheet.toneRange ? { toneRange: sheet.toneRange } : {}),
    ...(sheet.retone === "lut" ? { retoneLut: true } : {}),
    ...(sheet.retone === "oklab" ? { retone: true } : {}),
    source: {
      image: join(REPO_ROOT, assets, sheet.image),
      tileSize: 32,
      columns: sheet.columns,
      rows: sheet.rows,
      margin: 0,
      spacing: 0,
    },
    pack: {
      name: sheet.packName,
      image: `tilesets/${sheet.packName}.png`,
      imageWidth: sheet.columns * 32,
      imageHeight: sheet.rows * 32,
      tileWidth: 32,
      tileHeight: 32,
      columns: sheet.columns,
      tileCount: sheet.columns * sheet.rows,
      margin: 0,
      spacing: 0,
      collides: [],
      wangSets: [],
      copyright: sheet.copyright,
    },
  };
}

export function propPrefab(sheet: Pick<PropSheet, "packName">, prefab: GameProp): Prefab {
  return {
    pack: sheet.packName,
    x: prefab.x,
    y: prefab.y,
    w: prefab.w,
    h: prefab.h,
    footprintRows: prefab.footprintRows,
    ...(prefab.footprint ? { footprint: prefab.footprint } : {}),
    ...(prefab.solid ? { solid: prefab.solid } : {}),
    ...(prefab.stretch ? { stretch: prefab.stretch } : {}),
    class: prefab.class,
  };
}

function assertNew(own: ReadonlySet<string>, more: typeof prefabs): void {
  const twice = Object.keys(more).filter((name) => own.has(name));
  if (twice.length > 0) {
    throw new Error(
      `The engine already has props called ${twice.join(", ")}. Rename those of the game or its setting.`,
    );
  }
}

function assertDrawn(name: string, prop: GameProp, { columns, rows }: PropSheet): void {
  const { x, y, w, h, footprintRows, footprint, solid } = prop;
  if (Math.min(x, y, w - 1, h - 1, footprintRows, h - footprintRows) < 0) {
    throw new Error(`${name} has no size, or stands on more rows than it has.`);
  }
  if (x + w > columns || y + h > rows) throw new Error(`${name} is not all on its sheet.`);
  if (!solid) return;
  if (
    footprint ||
    solid.length !== footprintRows ||
    solid.some((row) => row.length !== w || /[^#.]/u.test(row))
  ) {
    throw new Error(
      `${name}: "solid" has a row of ${w} "#" or "." for each of its ${footprintRows} rows, and no "footprint" beside it.`,
    );
  }
}

/** Sizes are whole tiles, or tiles would be cut in the wrong places. */
function assertOnSheet(
  name: string,
  { x, y, w, h }: GroundPicture,
  { columns, rows }: Pick<PropSheet, "columns" | "rows">,
): void {
  if (![x, y, w, h].every(Number.isInteger) || Math.min(x, y, w - 1, h - 1) < 0) {
    throw new Error(`${name} has no size in whole tiles.`);
  }
  if (x + w > columns || y + h > rows) throw new Error(`${name} is not all on its sheet.`);
}

function assertSheetSize({ packName, columns, rows }: Omit<PropSheet, "prefabs">): void {
  if (Math.max(columns, rows) <= MOST_SHEET_TILES) return;
  throw new Error(
    `${packName} is ${columns} by ${rows} tiles, and a sheet has at most ${MOST_SHEET_TILES} each way. Cut it in two.`,
  );
}

/** These props, and whichever a game brings, now or later. */
export function withGameProps(own: Readonly<Record<string, Prefab>>): Record<string, Prefab> {
  const all = { ...own };
  const names = new Set(Object.keys(own).filter((name) => !Object.hasOwn(prefabs, name)));
  assertNew(names, prefabs);
  Object.assign(all, prefabs);
  joined.push({ own: names, all });
  return all;
}

/** Takes each name once, and says who has it already. */
function onlyOnce(what: string): (name: string, layer: GameProps) => void {
  const taken = new Map<string, GameProps>();
  return (name, layer) => {
    const other = taken.get(name);
    if (other === layer) {
      throw new Error(`${gameFolder(layer.game)} has two ${what} called ${name}.`);
    }
    if (other && THEME.test(other.game)) {
      throw new Error(
        `The engine's pack in ${other.game} and ${gameFolder(layer.game)} both have ${what} called ${name}. Rename the second, or turn the pack off.`,
      );
    }
    if (other) {
      throw new Error(
        `The setting (games/${other.game}) and the game (games/${layer.game}) both have ${what} called ${name}. Rename the game's, or take it out if it is the same.`,
      );
    }
    taken.set(name, layer);
  };
}

/** Everything these sets bring, or an error that says what is wrong with them. */
export function readyProps(next?: GameProps): {
  packs: ProcessedPack[];
  prefabs: Record<string, Prefab>;
  grounds: Record<string, GroundPicture & { pack: string }>;
} {
  const packs: ProcessedPack[] = [];
  const prefabs: Record<string, Prefab> = {};
  const grounds: Record<string, GroundPicture & { pack: string }> = {};
  const newSheet = onlyOnce("sheets");
  const newProp = onlyOnce("props");
  const newGround = onlyOnce("pictures of ground");
  for (const layer of propLayers(next)) {
    const assets = `${gameFolder(layer.game)}/assets`;
    const addSheet = (sheet: Omit<PropSheet, "prefabs">) => {
      newSheet(sheet.packName, layer);
      assertSheetSize(sheet);
      packs.push(propSheetPack(sheet, assets));
    };
    for (const sheet of layer.sheets) {
      addSheet(sheet);
      for (const [name, prefab] of Object.entries(sheet.prefabs)) {
        newProp(name, layer);
        assertDrawn(name, prefab, sheet);
        const ready = propPrefab(sheet, prefab);
        const fault = stretchFault(ready);
        if (fault) throw new Error(`${name}: ${fault}`);
        prefabs[name] = ready;
      }
    }
    for (const sheet of layer.grounds ?? []) {
      addSheet(sheet);
      for (const [name, { x, y, w, h }] of Object.entries(sheet.grounds)) {
        newGround(name, layer);
        assertOnSheet(name, { x, y, w, h }, sheet);
        grounds[name] = { pack: sheet.packName, x, y, w, h };
      }
    }
  }
  return { packs, prefabs, grounds };
}

/** Puts a game's props in, instead of those of the game before. */
export function setGameProps(next?: GameProps): void {
  if (next === current) return;
  const ready = readyProps(next);
  // Nothing changes unless all of it can.
  for (const { own } of joined) assertNew(own, ready.prefabs);
  for (const { all } of joined) {
    for (const name of Object.keys(prefabs)) delete all[name];
    Object.assign(all, ready.prefabs);
  }
  [current, packs, prefabs, grounds] = [next, ready.packs, ready.prefabs, ready.grounds];
}
