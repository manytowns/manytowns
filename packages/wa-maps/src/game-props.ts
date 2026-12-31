/**
 * The props a game brings itself, beside the engine's, and under them those of its setting. They are
 * put in once, where the game is (useGameRooms), and from then on everything that looks up a prop,
 * its sheet or its credits finds them. The engine's own lists stay as they are, and a map gets a game's sheet only when something
 * on it is drawn from that sheet, after the engine's: so no map of the engine's changes.
 */
import { join } from "node:path";
import type { BentArt } from "../packs/bent-walls.ts";
import type { PackCatalogEntry } from "../packs/catalog/schema.ts";
import type {
  PromotedPrefab,
  PromotedPrefabSheet,
} from "../packs/prop-prefabs.promoted.generated.ts";
import type { ProcessedPack } from "../packs/types.ts";
import type { Prefab } from "./builder.ts";
import { REPO_ROOT } from "./env.ts";
import type { GamePieces } from "./game-pieces.ts";
import type { TilesetPack, WangSetDef } from "./pack.ts";
import { groupFault, type PropGroup } from "./prop-groups.ts";
import { type Stretch, stretchFault } from "./stretch.ts";
import { LPC_WALL_MATERIALS } from "./interiors/lpc-wall-materials.ts";
import {
  readRoomMaterialDefinitions,
  ROOM_FLOORS,
  type RoomFloorDefinition,
  type RoomMaterialDefinitions,
  type RoomWallDefinition,
} from "./plan/room-materials.ts";

export type {
  RoomFloorDefinition,
  RoomMaterialDefinitions,
  RoomWallDefinition,
} from "./plan/room-materials.ts";

/** One prop on a sheet, in tiles of 32 pixels from the sheet's top left corner. */
export interface GameProp extends PromotedPrefab {
  /** What people call it. Without it, its name is spelled out. */
  label?: string;
  /** The rows it stands on, from the top one down, each as wide as its picture: "#" where it stands
   * and "." where people can walk. Without it, all of `footprint` is solid. */
  solid?: readonly string[];
  /** Supporting surface in whole world pixels above the image's bottom edge. */
  surfaceHeight?: number;
  /** Which ways it can be dragged out to a size. */
  stretch?: Stretch;
  /** The thing it is one look or one facing of. */
  group?: PropGroup;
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
  /** What people call it. Without it, its name is spelled out. */
  label?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Ground that joins up at its edges by itself. Each tile says which of its `corners` have the
 * ground, clockwise from the top left: "0010" has it in the bottom right only. There is a tile for
 * all fifteen but "0000", and of several for one, a map takes turns.
 *
 * Ground that fills whole tiles, up to the last pixel, has `around` instead: which of a tile's
 * eight neighbors have it too, clockwise from the top left. A neighbor at a corner counts only
 * where the two between are there, so "11100000" is written "01000000". That makes 47 tiles.
 */
export interface JoiningGround {
  label?: string;
  /** It is a wall seen from the front, and buildings can be made of it. Only for ground that has
   * `around`. */
  builds?: boolean;
  /** It is a floor or the top of a wall with nothing clear in it, and flat blocks can have it for a
   * roof. Only for ground that has `around`. */
  covers?: boolean;
  tiles:
    | readonly { x: number; y: number; corners: string }[]
    | readonly { x: number; y: number; around: string }[];
}

/**
 * The front slope of a roof whose ridge runs along the front, for buildings: its left end, the
 * tiles of its middle, which take turns, and its right end, each a tile wide. Its lowest row goes
 * over the top of the wall, for what hangs there.
 */
export type RoofPicture = GroundPicture;

/** What a building's walls are made of. Tiles are [column, row] on the sheet `pack`: rows from the
 * top one down, and in each the left end, the middle and the right end. */
export interface GameWall {
  pack: string;
  tiles: readonly (readonly (readonly [number, number])[])[];
  /** Every tile by what is around it, as in ALL_AROUND. */
  around: Readonly<Record<string, readonly [number, number]>>;
  /** Its pieces for corners that are cut off or round, when it has them. */
  bent?: BentArt;
  /** Its pieces for where it is damaged (packs/broken-walls.ts), when it has them. */
  broken?: BentArt;
}

type GroundTile = { x: number; y: number; corners?: string; around?: string };

/** What the tiles of such ground can have around them. */
export const ALL_AROUND: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(2).padStart(8, "0"),
).filter((around) =>
  [0, 2, 4, 6].every(
    (at) => around[at] === "0" || (around[(at + 7) % 8] === "1" && around[at + 1] === "1"),
  ),
);

/** One sheet of ground pictures. `image` is a path in the game's own `assets` folder. */
export interface GroundSheet extends Omit<PropSheet, "prefabs"> {
  /** What the map maker lists its ground under. */
  shelf?: string;
  /** By the names plans have for them. */
  grounds: Readonly<Record<string, GroundPicture>>;
  /** Ground that joins up, by the names plans have for it. */
  joining?: Readonly<Record<string, JoiningGround>>;
  /** Roofs for buildings, by the names plans have for them. */
  roofs?: Readonly<Record<string, RoofPicture>>;
  /** The pieces for corners that are cut off or round, for walls and roofs of flat blocks by their
   * names: the row of this sheet they begin on (packs/bent-walls.ts). */
  bent?: Readonly<Partial<Record<"walls" | "roofs", Readonly<Record<string, number>>>>>;
  /** The pieces of damaged walls, by the walls' names: the row they begin on (packs/broken-walls.ts). */
  broken?: Readonly<Record<string, number>>;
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
  /** Those made of the pictures its host dropped in the engine's dropped-art folder. */
  dropped?: GameProps;
  /** Those of the setting it is played in, which come before its own. */
  setting?: GameProps;
  sheets: readonly PropSheet[];
  /** Pictures of ground, for under the props. */
  grounds?: readonly GroundSheet[];
  /** Which grounds are offered as room floors and paired wall/ceiling finishes. */
  roomMaterials?: RoomMaterialDefinitions;
  /** Where the art comes from and who made it: one entry for each folder in its `assets`. */
  catalog: readonly PackCatalogEntry[];
  /** What some of them do. A game may also say it in GameRooms.pieces. */
  pieces?: Partial<GamePieces>;
  /** Sheets, the engine's too, by name, and the finished picture each has instead of its own: a path
   * in the game's `assets` folder. */
  finished?: Readonly<Record<string, string>>;
}

/** Each set by itself: the engine's packs, the setting's, the host's and then the game's. */
export const propLayers = (props?: GameProps): readonly GameProps[] =>
  props
    ? [
        ...(props.themes ?? []),
        ...propLayers(props.setting),
        ...(props.dropped ? [props.dropped] : []),
        props,
      ]
    : [];

/** The folder in `games` with what was made of dropped-art. */
export const DROPPED_ART = "dropped-art";

const THEME = /^themes\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const GAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

let current: GameProps | undefined;
let packs: ProcessedPack[] = [];
let prefabs: Readonly<Record<string, Prefab>> = {};
let grounds: Readonly<Record<string, GroundPicture & { pack: string }>> = {};
let joining: Readonly<Record<string, TilesetPack>> = {};
let walls: Readonly<Record<string, GameWall>> = {};
let tops: Readonly<Record<string, GameWall>> = {};
let roofs: Readonly<Record<string, RoofPicture & { pack: string }>> = {};
let labels: Readonly<Record<string, string>> = {};
let groups: Readonly<Record<string, PropGroup>> = {};
let groundShelves: Readonly<Record<string, string>> = {};
let roomMaterials: RoomMaterialDefinitions = { floors: [], walls: [] };
/** The records that hold a game's props beside others. */
const joined: { own: ReadonlySet<string>; all: Record<string, Prefab> }[] = [];

export const gameProps = (): GameProps | undefined => current;

/** The sets that are in: the engine's packs, the setting's and then the game's. */
export const gamePropLayers = (): readonly GameProps[] => propLayers(current);

/** The game's sheets, as the build takes them. */
export const gamePropPacks = (): readonly ProcessedPack[] => packs;

export const gamePrefabs = (): Readonly<Record<string, Prefab>> => prefabs;

/**
 * These sheets with the finished pictures that the game has for them, which stay as they are. A
 * sheet that is only another one with its things moved is cut from that one's finished picture,
 * unless it has its own.
 */
export function finishedPacks(packs: readonly ProcessedPack[]): ProcessedPack[] {
  const all = [...packs];
  const own = new Map(
    gamePropLayers().flatMap(({ game, finished = {} }) =>
      Object.entries(finished).map(([name, image]) => [
        name,
        join(REPO_ROOT, gameFolder(game), "assets", image),
      ]),
    ),
  );
  for (const [name, image] of own) {
    const it = packs.find(({ pack }) => pack.name === name);
    if (!it) continue;
    for (const [at, { pack, source, postProcess }] of packs.entries()) {
      const isMoved = pack.name !== name && postProcess && !it.postProcess && source.image === it.source.image;
      const isIt = pack.name === name;
      if (!isIt && (!isMoved || own.has(pack.name))) continue;
      const { camera } = packs[at]!;
      all[at] = {
        pack,
        source: { ...source, image },
        ...(camera ? { camera } : {}),
        ...(isMoved ? { postProcess } : {}),
      };
    }
  }
  return all;
}

/** The game's pictures of ground, by name. The engine has none. */
export const gameGrounds = (): typeof grounds => grounds;

/** Only finishes explicitly included by the active game's configured art layers. */
export const gameRoomMaterials = (): RoomMaterialDefinitions => roomMaterials;

/** The sheet each ground that joins up is on. Its set there has the same name. */
export const gameJoining = (): typeof joining => joining;

/** The walls and the roofs a game has for buildings, by name. */
export const gameWalls = (): typeof walls => walls;
/** What the flat roof of a block can be laid with, beside the engine's own. */
export const gameTops = (): typeof tops => tops;
export const gameRoofs = (): typeof roofs => roofs;

/** What people call one of the game's props or grounds, when its maker said. */
export const gameLabel = (name: string): string | undefined =>
  Object.hasOwn(labels, name) ? labels[name] : undefined;

/** The thing one of the game's props is a look or a facing of, when its maker said. */
export const gameGroup = (name: string): PropGroup | undefined =>
  Object.hasOwn(groups, name) ? groups[name] : undefined;

/** What the map maker lists this ground under, when its maker said. */
export const groundShelf = (name: string): string | undefined =>
  Object.hasOwn(groundShelves, name) ? groundShelves[name] : undefined;

/** Where a game, its setting or one of the engine's packs keeps things, from the top of the repository. */
export const gameFolder = (game: string): string => {
  if (THEME.test(game)) return game;
  if (!GAME.test(game)) throw new Error(`"${game}" cannot be the folder of a game.`);
  return `games/${game}`;
};

const isWhole = (tiles: readonly GroundTile[]): boolean => tiles.some(({ around }) => around);

/** The nine tiles that a wall or a flat roof of any size is made of. */
const wallTiles = ({ tiles }: JoiningGround): GameWall["tiles"] => {
  const at = (around: string): readonly [number, number] => {
    const { x, y } = tiles.find((tile: GroundTile) => tile.around === around)!;
    return [x, y];
  };
  return [
    ["00011100", "00011111", "00000111"],
    ["01111100", "11111111", "11000111"],
    ["01110000", "11110001", "11000001"],
  ].map((row) => row.map(at));
};

/** The way Tiled has it: clockwise from the top, and the corners alone where only they count. */
const wangSet = (name: string, { tiles }: JoiningGround, columns: number): WangSetDef => ({
  name,
  type: isWhole(tiles) ? "mixed" : "corner",
  colors: [name],
  tiles: tiles.map(({ x, y, corners = "", around }: GroundTile) => {
    const tileId = y * columns + x;
    if (around) return { tileId, wangId: [...around.slice(1), around[0]].map(Number) };
    const [nw, ne, se, sw] = [...corners].map(Number) as [number, number, number, number];
    return { tileId, wangId: [0, ne, 0, se, 0, sw, 0, nw] };
  }),
});

export function propSheetPack(
  sheet: Omit<PropSheet, "prefabs"> & Pick<GroundSheet, "joining">,
  assets = "assets",
): ProcessedPack {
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
      wangSets: Object.entries(sheet.joining ?? {}).map(([name, ground]) =>
        wangSet(name, ground, sheet.columns),
      ),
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
    ...(prefab.surfaceHeight !== undefined ? { surfaceHeight: prefab.surfaceHeight } : {}),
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
  if (
    prop.surfaceHeight !== undefined &&
    (!Number.isInteger(prop.surfaceHeight) ||
      prop.surfaceHeight <= 0 ||
      prop.surfaceHeight > h * 32 ||
      (prop.class !== "prop" && prop.class !== "structure"))
  ) {
    throw new Error(
      `${name}: surfaceHeight is a positive whole world-pixel height within a prop or structure frame.`,
    );
  }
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

function assertJoins(
  name: string,
  { tiles }: JoiningGround,
  sheet: Pick<PropSheet, "columns" | "rows">,
): void {
  for (const { x, y } of tiles) assertOnSheet(name, { x, y, w: 1, h: 1 }, sheet);
  if (isWhole(tiles)) {
    const has = new Set(tiles.map(({ around }: GroundTile) => around));
    for (const around of has) {
      if (around === undefined || !ALL_AROUND.includes(around)) {
        throw new Error(`${name} has a tile with "${around}" around it, which no tile can have.`);
      }
    }
    const missing = ALL_AROUND.filter((around) => !has.has(around));
    if (missing.length > 0) {
      throw new Error(`${name} has no tile with ${missing.join(", ")} around it.`);
    }
    return;
  }
  for (const { corners = "" } of tiles as readonly GroundTile[]) {
    if (!/^(?!0000)[01]{4}$/u.test(corners)) {
      throw new Error(`${name} has a tile with corners "${corners}", and not four of 0 and 1.`);
    }
  }
  const missing = Array.from({ length: 15 }, (_, i) => (i + 1).toString(2).padStart(4, "0")).filter(
    (corners) => !tiles.some((tile: GroundTile) => tile.corners === corners),
  );
  if (missing.length > 0) {
    throw new Error(`${name} has no tile for the corners ${missing.join(", ")}.`);
  }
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
    if (other?.game === DROPPED_ART || (other && layer.game === DROPPED_ART)) {
      throw new Error(
        `${gameFolder(other.game)} and ${gameFolder(layer.game)} both have ${what} called ${name}. Rename the one made from dropped-art.`,
      );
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
  joining: Record<string, TilesetPack>;
  walls: Record<string, GameWall>;
  tops: Record<string, GameWall>;
  roofs: Record<string, RoofPicture & { pack: string }>;
  labels: Record<string, string>;
  groups: Record<string, PropGroup>;
  groundShelves: Record<string, string>;
  roomMaterials: RoomMaterialDefinitions;
} {
  const packs: ProcessedPack[] = [];
  const prefabs: Record<string, Prefab> = {};
  const grounds: Record<string, GroundPicture & { pack: string }> = {};
  const joining: Record<string, TilesetPack> = {};
  const walls: Record<string, GameWall> = {};
  const tops: Record<string, GameWall> = {};
  const roofs: Record<string, RoofPicture & { pack: string }> = {};
  const labels: Record<string, string> = {};
  const groups: Record<string, PropGroup> = {};
  const groundShelves: Record<string, string> = {};
  const roomFloors: RoomFloorDefinition[] = [];
  const roomWalls: RoomWallDefinition[] = [];
  const call = (name: string, { label }: { label?: string }) => {
    if (label) labels[name] = label;
  };
  const newSheet = onlyOnce("sheets");
  const newProp = onlyOnce("props");
  const newGround = onlyOnce("pictures of ground");
  for (const layer of propLayers(next)) {
    const assets = `${gameFolder(layer.game)}/assets`;
    const addSheet = (sheet: Omit<PropSheet, "prefabs">): TilesetPack => {
      newSheet(sheet.packName, layer);
      assertSheetSize(sheet);
      const processed = propSheetPack(sheet, assets);
      packs.push(processed);
      return processed.pack;
    };
    for (const sheet of layer.sheets) {
      addSheet(sheet);
      for (const [name, prefab] of Object.entries(sheet.prefabs)) {
        newProp(name, layer);
        assertDrawn(name, prefab, sheet);
        const ready = propPrefab(sheet, prefab);
        const fault = stretchFault(ready) ?? groupFault(prefab.group);
        if (fault) throw new Error(`${name}: ${fault}`);
        prefabs[name] = ready;
        if (prefab.group) {
          groups[name] = THEME.test(layer.game) ? { ...prefab.group, engine: true } : prefab.group;
        }
        call(name, prefab);
      }
    }
    for (const sheet of layer.grounds ?? []) {
      const pack = addSheet(sheet);
      if (sheet.shelf) {
        for (const name of Object.keys({ ...sheet.grounds, ...sheet.joining, ...sheet.roofs })) {
          groundShelves[name] = sheet.shelf;
        }
      }
      for (const [name, ground] of Object.entries(sheet.grounds)) {
        const { x, y, w, h } = ground;
        newGround(name, layer);
        assertOnSheet(name, { x, y, w, h }, sheet);
        grounds[name] = { pack: sheet.packName, x, y, w, h };
        call(name, ground);
      }
      for (const [name, ground] of Object.entries(sheet.joining ?? {})) {
        newGround(name, layer);
        assertJoins(name, ground, sheet);
        joining[name] = pack;
        call(name, ground);
        if (!ground.builds && !ground.covers) continue;
        if (!isWhole(ground.tiles)) {
          throw new Error(
            `${name} can't be the wall or the roof of a building: its tiles have no "around".`,
          );
        }
        const nine = {
          pack: sheet.packName,
          tiles: wallTiles(ground),
          around: Object.fromEntries(
            ground.tiles.map(({ x, y, around = "" }: GroundTile) => [around, [x, y] as const]),
          ),
        };
        if (ground.builds) walls[name] = nine;
        if (ground.covers) tops[name] = { ...nine };
      }
      for (const [name, roof] of Object.entries(sheet.roofs ?? {})) {
        const { x, y, w, h } = roof;
        newGround(name, layer);
        assertOnSheet(name, { x, y, w, h }, sheet);
        if (w < 3 || h < 2) {
          throw new Error(`${name} needs two ends and a middle, and a row above the wall.`);
        }
        roofs[name] = { pack: sheet.packName, x, y, w, h };
        call(name, roof);
      }
    }
  }
  // Their own sheets may come later.
  for (const { grounds: sheets = [] } of propLayers(next)) {
    for (const { packName: pack, bent = {}, broken = {} } of sheets) {
      for (const [name, row] of Object.entries(broken)) {
        if (!walls[name]) throw new Error(`${pack} has damage for ${name}, which isn't there.`);
        walls[name].broken = { pack, row };
      }
      for (const [ready, rows] of [[walls, bent.walls], [tops, bent.roofs]] as const) {
        for (const [name, row] of Object.entries(rows ?? {})) {
          if (!ready[name]) throw new Error(`${pack} has corners for ${name}, which isn't there.`);
          ready[name].bent = { pack, row };
        }
      }
    }
  }
  const builtinRoomIds = new Set([...ROOM_FLOORS, ...LPC_WALL_MATERIALS.map(({ id }) => id)]);
  const newRoomFinish = onlyOnce("room finishes");
  const wholeGround = (name: string): boolean =>
    Object.hasOwn(joining, name) &&
    joining[name]!.wangSets.some((set) => set.name === name && set.type === "mixed");
  for (const layer of propLayers(next)) {
    if (layer.roomMaterials === undefined) continue;
    const definitions = readRoomMaterialDefinitions(layer.roomMaterials, gameFolder(layer.game));
    for (const finish of [...definitions.floors, ...definitions.walls]) {
      if (builtinRoomIds.has(finish.id)) {
        throw new Error(`The engine already has a room finish called ${finish.id}.`);
      }
      newRoomFinish(finish.id, layer);
    }
    for (const floor of definitions.floors) {
      if (!Object.hasOwn(grounds, floor.ground) && !wholeGround(floor.ground)) {
        throw new Error(
          `${floor.id}: the room floor needs a plain picture or whole-tile joining ground called ${floor.ground}.`,
        );
      }
      roomFloors.push(Object.freeze(floor));
    }
    for (const wall of definitions.walls) {
      for (const part of ["ceiling", "face"] as const) {
        if (!wholeGround(wall[part])) {
          throw new Error(
            `${wall.id}: the room ${part} needs a whole-tile joining ground called ${wall[part]}.`,
          );
        }
      }
      roomWalls.push(Object.freeze(wall));
    }
  }
  return {
    packs,
    prefabs,
    grounds,
    joining,
    walls,
    tops,
    roofs,
    labels,
    groups,
    groundShelves,
    roomMaterials: Object.freeze({
      floors: Object.freeze(roomFloors),
      walls: Object.freeze(roomWalls),
    }),
  };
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
  current = next;
  ({
    packs,
    prefabs,
    grounds,
    joining,
    walls,
    tops,
    roofs,
    labels,
    groups,
    groundShelves,
    roomMaterials,
  } = ready);
}
