import type { BuildingRecord } from "../../packs/building-bands.ts";
import type { CrossingKind } from "../crossings.ts";
import type { PlanSound } from "./sounds.ts";

/**
 * A whole map as saved data, outdoors and in: what the map-building page edits and the
 * compiler (compile.ts) turns into a room.
 *
 * It holds results, never the rules behind them. A road is the ground it was
 * brushed onto, a wood is the trees it was scattered into, so what the page
 * shows is what gets built and any single tree can be moved afterwards.
 * Everything is in tiles, x to the right and y down.
 */
export interface MapPlan {
  version: 1;
  name: string;
  /** What a player is told about the place. */
  description: string;
  /** A shorter line for lists of rooms; the description when absent. */
  summary?: string;
  width: number;
  height: number;
  ground: GroundPlan;
  /** Ground of the game's own that joins up at its edges, over the painted ground and the pictures
   * of ground, and under the two after this. A corner without it is a ".". */
  joining?: GroundPlan;
  /** Trodden earth over the ground, and paving over that (overlays.ts). A corner
   * with neither is a ".". */
  tracks?: GroundPlan;
  paving?: GroundPlan;
  /** Lines and crosswalks painted on the road. Lines of one kind that meet join up; elsewhere a
   * later one lies over an earlier one. */
  markings?: readonly MarkingPlan[];
  /** Pictures of ground the game brings, over the painted ground and under everything else. Later
   * ones lie over earlier ones. */
  pictures?: readonly PicturePlan[];
  /** Plank decks over the water. */
  decks: readonly PlanRect[];
  /** Rock outcrops, shut on every side. */
  rocks: readonly RockPlan[];
  /** Ground nobody walks on, though nothing shows it: behind a row of buildings. */
  closed?: readonly PlanRect[];
  wall: WallPlan;
  /** Low fences, a straight line each. Lines of one kind that meet join up. */
  fences?: readonly FencePlan[];
  /** What takes people from one square to another, over whatever is between. */
  crossings?: readonly PlanCrossing[];
  buildings: readonly BuildingRecord[];
  /** Drawn in this order, which only shows where two stand on one row. */
  pieces: readonly PlanPiece[];
  /** Where arrivals stand. */
  spawn: readonly PlanPoint[];
  areas: readonly PlanArea[];
  /** Reviewed recording IDs and placements, resolved privately from the published plan. */
  sounds?: readonly PlanSound[];
  /** The rooms behind its doors, each a place of its own in the game. */
  rooms: readonly RoomPlan[];
}

/**
 * A room inside, in its own tiles. The back wall is three rows deep
 * (BACK_WALL_ROWS), so the first floor row a room can have is the fourth.
 */
export interface RoomPlan {
  /** Its short name in addresses. It never changes: staff's own changes to
   * the room, and who may go in, are kept under it. */
  key: string;
  /** Its address in the game instead of the key, which could be guessed: a room
   * behind a lock has one nobody can (doors.ts). */
  address?: string;
  name: string;
  description: string;
  width: number;
  height: number;
  /** A wall material's id (interiors/lpc-wall-materials.ts). */
  walls: string;
  /** "Boards", or a paving's name on the brick sheet. */
  floor: string;
  /** A letter a tile: "." is floor, "#" is not. The walls are drawn round the floor. */
  tiles: readonly string[];
  /** Other floors, by their letter in `tiles`. */
  floors?: Readonly<Record<string, string>>;
  /** What a spot players can claim here is to them: somewhere to live, or to trade. */
  plot?: "home" | "shop";
  /** The doorway in the bottom wall. It leads out to the map, to the spot
   * named from-<key>, unless `exit` says otherwise. `stairs`: steps up, not a
   * door with a mat before it, always two tiles wide. */
  door: { x: number; w: number; exit?: PlanWay; stairs?: boolean };
  rugs: readonly RugPlan[];
  tables: readonly TablePlan[];
  pieces: readonly PlanPiece[];
  areas: readonly PlanArea[];
  /** Room beds and local sources; never a public recording URL or story rule. */
  sounds?: readonly PlanSound[];
}

export interface RugPlan extends PlanRect {
  /** Which rug, by its place on the floors sheet's list. */
  color: number;
}

export interface TablePlan extends PlanRect {
  cloth?: boolean;
}

export interface PlanPoint {
  x: number;
  y: number;
}

export interface PlanRect extends PlanPoint {
  w: number;
  h: number;
}

/**
 * The ground is painted on the corners of tiles, so there is one more row and
 * column of it than of tiles. `rows` holds a letter a corner; `legend` says
 * which ground each letter is, by its name on the Summer Terrain sheet.
 */
export interface GroundPlan {
  legend: Readonly<Record<string, string>>;
  rows: readonly string[];
}

/** A ladder, zipline, rope or heap of rubble. An end where a roof is seen that people walk on is up
 * there (crossings.ts). */
export interface PlanCrossing {
  /** It never changes: a game may keep something under it. */
  id: string;
  kind: CrossingKind;
  /** What players see it called. */
  name: string;
  from: PlanPoint;
  to: PlanPoint;
  /** Only from `from` to `to`. */
  oneWay?: true;
}

export interface RockPlan extends PlanRect {
  /** A cave mouth on the face, by its left column. */
  mouth?: number;
}

/** A picture of ground, repeated from its top left corner until this is full. It only shows: what is
 * painted under it says where the water is, and `closed` where nobody walks. */
export interface PicturePlan extends PlanRect {
  /** Its name in the game's GameProps.grounds. */
  picture: string;
}

/** A log stockade. */
export interface WallPlan {
  /** East-west runs, by the row the logs stand on. */
  runs: readonly { x: number; y: number; w: number }[];
  /** North-south runs. */
  sides: readonly { x: number; y: number; h: number }[];
  /** Gaps in the runs. A shut gate is always four tiles, two leaves. */
  gates: readonly GatePlan[];
  /** Gates in the sides, SIDE_GATE_HEIGHT tall from `y`. One is seen end on, so it
   * has a porch: the wall steps two tiles out round the gap, east (1) or west (-1). */
  sideGates?: readonly { x: number; y: number; out: 1 | -1; open: boolean }[];
}

export interface GatePlan extends PlanPoint {
  w: number;
  open: boolean;
  /** Tall posts at its jambs, so that it stands above the wall. */
  posts?: boolean;
}

export const SIDE_GATE_HEIGHT = 4;

export interface FencePlan extends PlanRect {
  /** One of FENCES (overlays.ts). */
  kind: string;
}

/** A line is one tile wide or high, a crosswalk any size (MARKINGS in overlays.ts). */
export interface MarkingPlan extends PlanRect {
  kind: string;
}

export interface PlanPiece extends PlanPoint {
  prefab: string;
  /** How large it was dragged out, in tiles, for one that stretches (stretch.ts). Without them it
   * is as it was drawn. */
  w?: number;
  h?: number;
  /** Walked through, not round. */
  walk?: boolean;
  /** Hung on a building's wall: the wall's base row. */
  anchor?: number;
  /** With an anchor: a mark laid over the whole building, its roof too. */
  over?: boolean;
  /** A wall piece stood on the ground, such as a notice board. */
  standing?: boolean;
  /** A small thing standing on a table or another piece. Outdoors `anchor` is the
   * row of what it stands on, or hangs from. An explicit surfaceHeight aligns the drawing
   * in pixels and leaves ground collision to the carrier; otherwise more than a tile tall blocks. */
  on?: boolean;
}

export interface PlanWay {
  /** Another map's file as seen from this map's, or a place in this map
   * (`placeUrl`). Empty while nobody has said yet. */
  url: string;
  /** The named spot to arrive at. */
  to?: string;
}

export interface PlanArea extends PlanRect {
  name: string;
  exit?: PlanWay;
  /** A named spot to arrive at. */
  arrive?: boolean;
  /** Inside: a player can claim it as their own, and furnish it. */
  claim?: boolean;
  /** For one to claim, with a door of its own: who may come in until its owner says. Anybody,
   * unless this says otherwise. */
  letsIn?: PlanLetsIn;
  /** A locked door: on a way out it guards the way, else it fills a doorway here. */
  lock?: PlanLock;
  /** For the hidden door of this place: a panel to read, or a light by this spot
   * that must be left burning ("lit") or put out ("out"). */
  touch?: "panel" | "lit" | "out";
  /** Heard by whoever stands here: an id from AREA_SOUNDS (zones.ts). */
  sound?: string;
}

/** Whoever has a key, or the owner alone. */
export type PlanLetsIn = "keys" | "owner";

/**
 * Something about a character that opens a door by itself. Which kinds there are
 * is the game's own; the engine keeps every one, also those it knows nothing of.
 */
export interface PlanOpener {
  kind: string;
  value: string;
  /** Lowest skill level that will do. Skills only. */
  level?: number;
}

/** The same list as packages/db/src/schema/engine/doors.ts. */
export type DoorSound = "wood" | "creaky" | "metal" | "silent";

/**
 * A door that opens only for some. None of this is ever in the map's files, which
 * anyone can read: the server keeps it (doors.ts). Its keys, guests and log are
 * the server's own, kept under `key` whatever else changes.
 */
export interface PlanLock {
  key: string;
  /** What players see it called, on a key and when somebody knocks. */
  name: string;
  opensFor: readonly PlanOpener[];
  /** For a door in a doorway here: people inside can't open it either. */
  locksInside?: boolean;
  /** Seconds until it shuts by itself. */
  shutsAfter?: number;
  /** What it sounds like, when that is not wood. */
  sound?: DoorSound;
  /** Nothing tells a player that it is there. */
  hidden?: HiddenWay;
}

export interface HiddenWay {
  /** What every panel in the place says to whoever reads it. */
  panelText: string;
  /** How often in a row the door's own panel is touched. */
  touches: number;
  /** The wall that goes dark while the way is open. */
  opening?: PlanRect;
}

/** The longest a map's short name can be. */
const SLUG_LENGTH = 60;
/** A short name in addresses: small letters, digits and dashes. */
export const MAP_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

let town = "town";

/** The town every release has, which a release builds from its saved map (compile-map.ts). */
export const townSlug = (): string => town;

/** Which town that is, once for the whole program (game-rooms.ts, `useGameRooms`). */
export function setTownSlug(slug: string): void {
  town = slug;
}

/** An address from a name: "Miller's Rest" is millers-rest. */
export function slugFor(name: string, otherwise = "map"): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f'\u2019]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .slice(0, SLUG_LENGTH)
    .replace(/^-+|-+$/gu, "");
  return MAP_SLUG.test(slug) ? slug : otherwise;
}

/** How a plan names a place of its own: the outdoors, or a room by its key. */
const OWN = "here:";
export const OUTDOORS = "";
export const placeUrl = (place: string): string => `${OWN}${place}`;

/** The place of this map a way leads to, or undefined for another map. */
export const placeOf = (url: string): string | undefined =>
  url.startsWith(OWN) ? url.slice(OWN.length) : undefined;

/** Whether a way leads to another world, on a site of its own. It has a whole address. */
export const isElsewhere = (url: string): boolean => /^https?:\/\//u.test(url);

/** Where a map keeps its rooms, from its own folder and without an ending. */
export const roomPath = (slug: string, key: string): string => `interiors/${slug}/${key}`;

/** A way to another map is written from the folder of a built map, and the town's
 * rooms are not in one: they are among the released ones, in `maps/`. */
const fromTown = (url: string): string =>
  url.startsWith("../../maps/") ? `./${url.slice("../../maps/".length)}` : url.replace("../", "");

/** The address the game follows for a way out, from outdoors or from a room. */
export function wayAddress(url: string, slug: string, from: "outdoors" | "room"): string {
  if (isElsewhere(url)) return url;
  const place = placeOf(url);
  const file =
    place === undefined
      ? slug === townSlug()
        ? fromTown(url)
        : url
      : `./${place === OUTDOORS ? slug : roomPath(slug, place)}.wam`;
  if (from === "outdoors" || !file) return file;
  // A room's file is two folders further in than the map's.
  return file.startsWith("./") ? `../../${file.slice(2)}` : `../../${file}`;
}

export function rectTiles(rect: PlanRect): PlanPoint[] {
  return Array.from({ length: rect.w * rect.h }, (_, i) => ({
    x: rect.x + (i % rect.w),
    y: rect.y + Math.floor(i / rect.w),
  }));
}

/** Water of either depth: nobody walks on it. */
export const WATER_GROUNDS: ReadonlySet<string> = new Set(["Shallow Water", "Deep Water"]);

/** The ground's name at every corner. */
export function groundNames(ground: GroundPlan): string[][] {
  return ground.rows.map((row) => [...row].map((letter) => ground.legend[letter] ?? ""));
}

/** The tiles a walker is kept off: at least two of their corners are water. */
export function waterTiles(ground: GroundPlan): PlanPoint[] {
  const names = groundNames(ground);
  const wet = names.map((row) => row.map((name) => WATER_GROUNDS.has(name)));
  const tiles: PlanPoint[] = [];
  for (let y = 0; y + 1 < wet.length; y++) {
    for (let x = 0; x + 1 < wet[y]!.length; x++) {
      const corners = [wet[y]![x], wet[y]![x + 1], wet[y + 1]![x], wet[y + 1]![x + 1]];
      if (corners.filter(Boolean).length >= 2) tiles.push({ x, y });
    }
  }
  return tiles;
}
