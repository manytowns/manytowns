/// <reference lib="dom" />
/**
 * The map-building page. The map shown is the map that would be built: every
 * edit is compiled here with the compiler the server uses, and one it refuses
 * is taken back with the reason. What each edit does to the plan is in
 * src/plan/edit.ts.
 */
import {
  BLOCK_DEPTH,
  BLOCK_WALL_ROWS,
  blockRoofFamilies,
  blockWallRows,
  FIRE_ESCAPE_WIDTH,
  ironColumns,
  MANSARD_FAMILIES,
  MOST_PARTS,
  minBuildingWidth,
  ROOF_FAMILIES,
  roofRecipes,
  roofFamiliesOf,
  STOREFRONT_FAMILIES,
  upperFloors,
  validateBuildingRecord,
  WALL_VICTORIAN,
  wallFamilies,
  ROOF_OWN,
  type BuildingRecord,
} from "../packs/building-bands.ts";
import {
  blockFloors,
  fittedFloors,
  LEAST_FLOOR_ROWS,
  withoutWallAbove,
  withWallAbove,
} from "../packs/block-floors.ts";
import { cornerColumns, MOST_CORNER, type BlockCorners } from "../packs/bent-walls.ts";
import { MARKING_TILES, markingLineTile, PACK_CITY_STREETS } from "../packs/city-streets.ts";
import { PACK_LPCT_BRICKS, PACK_LPCT_FLOORS, PACK_LPCT_WALLS } from "../packs/lpc-imported.ts";
import type { TilesetPack } from "../src/pack.ts";
import { CROSSING_KINDS, crossingFault, type CrossingKind } from "../src/crossings.ts";
import {
  assembled,
  assembly,
  canBend,
  changePart,
  movePart,
  removePart,
  withLookOf,
  withFloorOnTop,
  withPartBeside,
} from "../packs/building-assembly.ts";
import { standsAt } from "../packs/broken-walls.ts";
import { SLOPES } from "../packs/sloped-roofs.ts";
import {
  assemblyFault,
  buildingClash,
  buildingShape,
  unseenIronwork,
  facadeFitError,
  openParts,
  seenOfPart,
} from "../packs/building-footprint.ts";
import {
  buildingDoorPrefabs,
  buildingSignPrefabs,
  buildingWindowPrefabs,
  type FacadePiece,
} from "../packs/prop-prefabs.ts";
import {
  TIMBER_RECIPES,
  TIMBER_ROOF_FAMILIES,
  TIMBER_WALL_FAMILIES,
} from "../packs/timber-buildings.ts";
import { BACK_WALL_ROWS, floorMaterial } from "../src/interiors/dressing.ts";
import { LpcWallPlanError } from "../src/interiors/lpc-wall-plan.ts";
import { BOARDS, compileRoomPlan, ROOM_RUGS } from "../src/plan/compile-room.ts";
import {
  roomFloorChoices,
  roomWallChoices,
  type RoomFloorChoice,
} from "../src/plan/room-materials.ts";
import { compileMapPlan } from "../src/plan/compile.ts";
import {
  planOfShape,
  SHAPE_NAME_LENGTH,
  shapeAt,
  shapeOf,
  type BuildingShape,
  type SavedShape,
} from "../src/plan/building-shapes.ts";
import { READY_SHAPES, readyBuilding, type BuildingLook } from "../src/plan/ready-shapes.ts";
import {
  doorFaults,
  hasHiddenWay,
  hideAddresses,
  hideWay,
  lampBy,
  homeBehind,
  lockConcerns,
  newLock,
  openerOf,
  openerValue,
  DOOR_SOUNDS,
  doorSoundOf,
  SHUTS_AFTER,
  TOUCHES,
} from "../src/plan/doors.ts";
import {
  addArea,
  addRoom,
  blankRoom,
  boxInRoom,
  canStandOn,
  changeRoom,
  doorTiles,
  freeDoor,
  freeRoomKey,
  joinConcerns,
  layFloor,
  MAX_ROOMS,
  moveInRoom,
  pickInRoom,
  removeInRoom,
  removeRoom,
  resizeRoom,
  ROOM_SIZE,
  roomConcerns,
  type RoomPicked,
} from "../src/plan/edit-room.ts";
import {
  blankPlan,
  boxAround,
  boxOf,
  brushCorners,
  changeBuilding,
  addCrossing,
  clearTrees,
  doorsOfBuilding,
  dragOut,
  freeAreaName,
  GROUNDS,
  hangGate,
  houseAt,
  layOverlay,
  MAP_SIZE,
  movePicked,
  movePiece,
  openFence,
  overlap,
  paintGround,
  paintMarking,
  pickAt,
  pieceBox,
  placeAgain,
  planConcerns,
  shutToStand,
  plantTrees,
  raiseFence,
  raiseWall,
  rectCorners,
  removePicked,
  resizePiece,
  turnSideGate,
  WOODS,
  type Concern,
  type Ground,
  type House,
  type Picked,
  type Wood,
  walkConcerns,
} from "../src/plan/edit.ts";
import {
  type Facing,
  FACINGS,
  facingLike,
  liesOnly,
  wayOf,
  type Look,
  looksOf,
  looksTogether,
  oneOfEach,
  type PropGroup,
  shelvesByKind,
  thingKey,
} from "../src/prop-groups.ts";
import { allPieces, gamePieces, setGamePieces, type GamePieces } from "../src/game-pieces.ts";
import {
  gameGrounds,
  gameJoining,
  gamePrefabs,
  gameRoomMaterials,
  gameRoofs,
  gameTops,
  gameWalls,
  gameLabel,
  groundShelf,
  setGameProps,
  type GameProps,
} from "../src/game-props.ts";
import { PROP_DISPLAY_NAMES } from "../packs/prop-display-names.ts";
import { placePiece, standWith } from "../src/plan/fronts.ts";
import {
  isElsewhere,
  OUTDOORS,
  groundNames,
  placeOf,
  placeUrl,
  rectTiles,
  waterTiles,
  type MapPlan,
  type HiddenWay,
  type PlanArea,
  type PlanLetsIn,
  type PlanLock,
  type PlanPiece,
  type PlanPoint,
  type PlanRect,
  type PlanWay,
  type RoomPlan,
} from "../src/plan/map-plan.ts";
import { gameOffset, npcConcerns, onPlan, type MapNpc, type MapNpcs } from "../src/plan/npcs.ts";
import {
  FENCES,
  MARKINGS,
  fillsTiles,
  overlayArt,
  laidNames,
  OVERLAYS,
  SIDEWALK,
  type Laid,
} from "../src/plan/overlays.ts";
import { withoutLostArt } from "../src/plan/lost-art.ts";
import { artOf, PIECES } from "../src/plan/pieces.ts";
import type { Prefab } from "../src/builder.ts";
import { stretchSizes } from "../src/stretch.ts";
import { thingGroup } from "../src/plan/thing-group.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import {
  areaTitle,
  AREA_SOUNDS,
  drawZone,
  isUnnamed,
  isWide,
  soundOf,
  zoneNotes,
  zoneOf,
  allZones,
  setGameZones,
  type AreaSound,
  type Zone,
} from "../src/plan/zones.ts";
import type { TmjMap } from "../src/tmj.ts";
import { STAGE_AREA, STAGE_CROWD_AREA } from "../src/stage.ts";
import { clearPlants } from "./clear-plants.ts";
import {
  hidesAnother,
  pasteInRoom,
  pasteOutdoors,
  placesFor,
  whyNotCopied,
  type Copied,
} from "./copy.ts";
import {
  aroundOf,
  canFall,
  FALLEN,
  fallenPlace,
  fallSize,
  HOLE_NAMES,
  holeSize,
  holeSizes,
  isPropped,
  leastFallen,
  mostFallen,
  mostHoles,
  refitted,
  withCracks,
  withFallen,
  withHoles,
  type Around,
  type FallenPlace,
  type FallSize,
} from "./damage.ts";
import { MapView, TILE } from "./map-view.ts";
import { findThings } from "../src/plan/find-things.ts";
import { shutTiles } from "./shut-tiles.ts";
import {
  MAX_PLAN_SOUNDS,
  parsePlanSounds,
  type PlanSound,
  type SoundBinding,
  type SoundMode,
  type SoundRecording,
} from "../src/plan/sounds.ts";
import { placeLibrarySound, soundPreview } from "./sound-library.ts";
import { gameMaterialSwatch, type RoomMaterialSwatch } from "./room-material-swatches.ts";

export interface StudioConfig {
  plan: MapPlan;
  /** Where a tileset's picture is: "{name}" stands for its name. */
  sheets: string;
  /** Pixels round each tile in those pictures: 1 as the game serves them, 0 as drawn. */
  gutter?: number;
  /** Rooms a way out can lead to. */
  rooms: readonly { url: string; name: string }[];
  /** What on a character's sheet can open a door, in groups. */
  openers?: readonly { label: string; options: readonly { value: string; label: string }[] }[];
  /** Zones of the game's own. */
  zones?: readonly Zone[];
  /** Reviewed game recordings, resolved separately from saved stable recording IDs. */
  soundRecordings?: readonly SoundRecording[];
  /** Read-only server event choices; no story state is edited here. */
  soundBindings?: readonly SoundBinding[];
  /** What some of the game's own props do. */
  pieces?: GamePieces;
  /** The props it brings itself. */
  props?: GameProps;
  /** Rooms of this map that are in the game, by key: their addresses stay. */
  roomsInGame?: readonly string[];
  /** Where keys and guest lists are kept. */
  doorsPage?: string;
  /** Where to ask who lives on this map: answers with {@link MapNpcs}. */
  npcs?: string;
  /** Things to place, by the shelf they are on. */
  shelves: readonly { name: string; pieces: readonly string[] }[];
  /** Keeps the map. The page calls it by itself after a change. Rejects with a {@link SaveError}. */
  save?: (plan: MapPlan) => Promise<void>;
  /** Puts the map as last saved in the game. Answers with what to tell the person, and
   * with the new `toOpen`. */
  publish?: () => Promise<{ message: string; toOpen: string | null }>;
  /** What to ask before players are let into the map as it is in the game. Null when
   * they already are. */
  toOpen?: string | null;
  /** Lets players in. Answers with what to tell the person. */
  open?: () => Promise<string>;
  /** Whether the plan this page opened with is what players see now. */
  inGame?: boolean;
  /** The page this one was opened from. */
  back?: { url: string; name: string };
  /** Somebody only trying it out, on a copy of their own. */
  trial?: Trial;
  /** What staff call some of the things, by the name maps give them. */
  names?: Readonly<Record<string, string>>;
  /** Roofs, walls and shop fronts not to offer: "roof:slate-mauve". */
  offMaterials?: readonly string[];
  /** Buildings that staff kept, for every map. */
  shapes?: readonly SavedShape[];
  /** Keeps another. Rejects with the reason when it can't. */
  saveShape?: (name: string, shape: BuildingShape) => Promise<SavedShape>;
  removeShape?: (id: string) => Promise<unknown>;
  /** Shows the first steps of a new map. This browser remembers under this name what was done. */
  firstSteps?: string;
  /** Whether any plan of this map is in the game already. */
  wasBuilt?: boolean;
  /** Where to walk around in it once it is in the game. */
  walk?: string;
  /** Other maps a way to this one can start from. */
  fromMaps?: readonly WayFromMap[];
  /** Another map, which the next way out drawn here is to lead to. */
  leadTo?: { url: string; name: string };
}

/** Why a map was not saved, and what then. */
export interface SaveError extends Error {
  /** "again": trying later can help. "stop": it never will, for this page. Without it, only another
   * change to the map can. */
  next?: "again" | "stop";
  /** Nobody can tell whether it was saved, so the same map is sent again before a newer one. */
  isUnsure?: boolean;
}

/** Whether another map leads to this one, and how to get to where that is drawn: a page to open, or
 * a map of the game's that nobody has opened yet. */
export type WayFromMap = { name: string; leads: boolean } & (
  { open: string } | { start: string; leadTo: string }
);

/** A few tools, nothing to save or name, and a walk through the map at the end. */
export interface Trial {
  /** The map as everybody finds it. `plan` is what this visitor made of it. */
  start: MapPlan;
  /** Whether they have walked around in theirs. */
  hasWalked: boolean;
  /** Called with the map after every change. */
  keep: (plan: MapPlan) => void;
  /** Builds the map and goes there. Throws what to tell them when it can't. */
  walk: (plan: MapPlan) => Promise<void>;
}

type ToolId =
  | "pick"
  | "erase"
  | "ground"
  | "trees"
  | "building"
  | "things"
  | "wall"
  | "deck"
  | "cross"
  | "ways"
  | "zones"
  | "start"
  | "npcs"
  | "floor"
  | "rugs"
  | "tables";

interface Tool {
  id: ToolId;
  name: string;
  key: string;
  hint: string;
}

const TOOLS: readonly Tool[] = [
  {
    id: "pick",
    name: "Select",
    key: "v",
    hint: "Click something to change it. Drag it or press the arrow keys to move it. Ctrl+C copies it, and Ctrl+V puts the copy where you point.",
  },
  {
    id: "erase",
    name: "Eraser",
    key: "x",
    hint: "Click something to take it away, or drag over small things. Undo brings them back.",
  },
  {
    id: "ground",
    name: "Ground",
    key: "g",
    hint: "Drag to paint fields, water, roads and paving.",
  },
  {
    id: "trees",
    name: "Trees",
    key: "t",
    hint: "Drag to plant. They keep off roads, water and buildings.",
  },
  {
    id: "building",
    name: "Buildings",
    key: "b",
    hint: "Set it up on the right, then click the map. You can drag it on right after.",
  },
  {
    id: "things",
    name: "Things",
    key: "h",
    hint: "Pick one on the right, then click the map. You can drag it on right after.",
  },
  {
    id: "wall",
    name: "Walls and fences",
    key: "w",
    hint: "Drag a straight line of wall or fence. Click it for a gate or a gap.",
  },
  { id: "deck", name: "Decks and rocks", key: "d", hint: "Drag out a rectangle." },
  {
    id: "cross",
    name: "Ladders and ropes",
    key: "l",
    hint: "Drag from one end to the other, or click both. Drag an end that is there to move it, or click it to change it.",
  },
  {
    id: "ways",
    name: "Ways and doors",
    key: "e",
    hint: "Drag over the tiles that lead somewhere else, or over a doorway to hang a door in it.",
  },
  {
    id: "zones",
    name: "Zones and sound",
    key: "p",
    hint: "Pick a zone, a sound or both, then drag over the ground. Click one that is there to change it.",
  },
  { id: "start", name: "Arrival", key: "a", hint: "Click the tiles where players arrive." },
];

const TRIAL_TOOLS: readonly ToolId[] = ["pick", "ground", "trees", "building", "things", "wall"];

/** Only where the page can ask the game who lives there. */
const NPC_TOOL: Tool = {
  id: "npcs",
  name: "NPCs",
  key: "n",
  hint: "Click somebody to see what they do, or a spot to add somebody there.",
};

/** Either crosswalk: which one it is depends on how it is dragged out. */
const CROSSWALK = "crosswalk";

/** Tiles of wall a hidden door can take out of the picture. */
const MOST_OPENING = 100;

/** The line and the fill of a spot on the map, by what it does. */
function areaColors(area: PlanArea): [line: string, fill: string] {
  const { lock, exit, touch } = area;
  if (isUnnamed(area) || soundOf(area)) {
    return ["#5fd3c0", isWide(area) ? "rgba(95,211,192,.09)" : "rgba(95,211,192,.28)"];
  }
  if (lock) return ["#ef8a6b", "rgba(239,138,107,.30)"];
  if (touch) return ["#c9a2f2", "rgba(201,162,242,.28)"];
  return exit ? ["#f2b13c", "rgba(242,177,60,.28)"] : ["#7cc6e8", "rgba(124,198,232,.25)"];
}

/** The tools inside a room. */
const ROOM_TOOLS: readonly Tool[] = [
  TOOLS.find(({ id }) => id === "pick")!,
  TOOLS.find(({ id }) => id === "erase")!,
  {
    id: "floor",
    name: "Floor and walls",
    key: "f",
    hint: "Drag out floor. The walls draw themselves round it.",
  },
  { id: "rugs", name: "Rugs", key: "r", hint: "Pick one, then drag it out on the floor." },
  { id: "tables", name: "Tables", key: "t", hint: "Drag out a table or a counter." },
  {
    id: "things",
    name: "Things",
    key: "h",
    hint: "Pick one on the right, then click the room. Small things stand on tables.",
  },
  {
    id: "ways",
    name: "Ways and doors",
    key: "e",
    hint: "Drag over an outer wall to cut another doorway, or over the floor for a door or a spot to arrive at.",
  },
  TOOLS.find(({ id }) => id === "zones")!,
];

const NPC_COLOR = "#f29ac0";
const CROSSING_COLOR = "#8fd0ff";
const CROSSING_CHOICES = Object.entries(CROSSING_KINDS).map(([value, name]) => ({
  value: value as CrossingKind,
  name,
}));

/** What the eraser takes. Spots, pictures of ground and closed ground can lie under half the map. */
const ERASED: ReadonlySet<string> = new Set([
  "piece",
  "building",
  "deck",
  "rock",
  "run",
  "side",
  "gate",
  "sideGate",
  "fence",
  "marking",
  "crossing",
  "rug",
  "table",
]);

/** How long a change waits to be saved, and how long after it failed, a little longer each time. */
const SAVES_AFTER = 2000;
const TRIES_AGAIN_AFTER = [5000, 15_000, 60_000] as const;
/** Presses of an arrow key closer together than this are one change. */
const ONE_NUDGE = 1000;
/** Places where a copy is tried before giving up. */
const MOST_TRIES = 20;

/** What a new room starts as. */
const LOOKS = [
  { value: "hall", name: "Cabin, with boards", walls: "wall.lpc.cabin", floor: BOARDS },
  {
    value: "house",
    name: "White walls, with boards",
    walls: "wall.lpc.panel-white",
    floor: BOARDS,
  },
  { value: "brick", name: "Brick", walls: "wall.lpc.brick", floor: "Square_Brick_Brown" },
  { value: "cellar", name: "Stone cellar", walls: "wall.lpc.gray", floor: "Cobble_1_Slate" },
] as const;

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], "style">> & { style?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { style, ...rest } = props;
  if (style) el.setAttribute("style", style);
  Object.assign(el, rest);
  el.append(...children.filter((c): c is Node | string => Boolean(c)));
  return el;
}

const NO_ZONE = "M5 9V5h4M15 5h4v4M19 15v4h-4M9 19H5v-4";
function icon(d: string): SVGSVGElement {
  const make = <K extends "svg" | "path">(tag: K) =>
    document.createElementNS("http://www.w3.org/2000/svg", tag);
  const svg = make("svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = make("path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}
const zoneIcon = (zone: Zone | undefined): SVGSVGElement =>
  icon(zone ? (zone.icon ?? "") : NO_ZONE);

/** The ways a thing can face on the map, as they lie around it: up is away from you. */
const AROUND: readonly (readonly (Facing | undefined)[])[] = [
  ["back-left", "back", "back-right"],
  ["left", undefined, "right"],
  ["front-left", "front", "front-right"],
];
const ARROW_UP = "M12 20V5M5.5 11.5 12 5l6.5 6.5";
/** How far the arrow is turned, by its column and row from the middle. */
const turnOf = (x: number, y: number): number => (Math.atan2(x, -y) * 180) / Math.PI;

/** 32 letters and digits that nobody can guess. */
const randomName = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/** "DOOR_BOARD_BROWN" as "Door board brown". */
const spelled = (name: string): string => {
  const words = name.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};
let given: Readonly<Record<string, string>> = {};
/** What a thing is called: a name of its own, where the one its maps go by says little. */
const plain = (name: string): string => {
  const said = Object.hasOwn(given, name) ? given[name] : gameLabel(name);
  if (said) return said;
  const own = PROP_DISPLAY_NAMES[name];
  return own ? own[0]! + own.slice(1).toLowerCase() : spelled(name);
};
/** The thing it is a look or a facing of. One that staff gave a name of its own stands alone. */
const groupOf = (name: string): PropGroup | undefined =>
  Object.hasOwn(given, name) ? undefined : thingGroup(name);

export async function startStudio(root: HTMLElement, config: StudioConfig): Promise<void> {
  setGameZones(config.zones ?? []);
  setGamePieces(allPieces(config.props, config.pieces));
  setGameProps(config.props);
  given = config.names ?? {};
  const view = new MapView(
    (name) => config.sheets.replace("{name}", encodeURIComponent(name)),
    config.gutter,
  );
  const { trial } = config;
  // Art its host took away since is off the map, or it could never be saved again.
  const { plan: opened, lost } = withoutLostArt(config.plan);
  let plan = opened;
  let saved = config.plan;
  let shown = config.inGame ? plan : null;
  let busy = false;
  let wasBuilt = config.wasBuilt ?? false;
  let leadTo = config.leadTo;
  /** What opening the map to players asks, while there is something of it to open. */
  let toOpen = config.toOpen ?? null;
  const past: MapPlan[] = [];
  let future: MapPlan[] = [];
  let tool: ToolId = "pick";
  /** The room shown, by its key. Empty is outdoors. */
  let inside = OUTDOORS;
  let picked: Picked | RoomPicked | null = null;
  let concerns: Concern[] = [];
  /** What the next drag puts down: a zone, a sound or both. */
  let zone: Zone | undefined = allZones()[0];
  let sound: AreaSound | undefined;
  let libraryOpen = false;
  let pickedSound: string | undefined;
  let recordingId = config.soundRecordings?.[0]?.id ?? "";
  const preview = soundPreview();
  /** The one the next drag draws again. */
  let redrawing: number | undefined;
  /** Worth knowing, but no reason to keep the map out of the game. */
  let notes: Concern[] = [];
  let town: MapNpcs = { npcs: [], places: {} };
  /** The NPC whose panel is open, by key, or the spot picked for somebody new. */
  let pickedNpc: string | null = null;
  let npcSpot: PlanPoint | null = null;
  let hover: PlanPoint | null = null;
  let drag: Drag | null = null;
  let message: { text: string; bad: boolean } | null = null;

  const off = new Set(config.offMaterials);
  type Material = "roof" | "wall" | "storefront";
  /** Those staff left on, and the one in use. A building needs a roof and walls, so when they
   * turned off every one that fits, all are there. */
  const offered = <T extends { id: string }>(kind: Material, list: readonly T[], used?: string) => {
    const isOn = ({ id }: T) => !off.has(`${kind}:${id}`);
    if (kind !== "storefront" && !list.some(isOn)) return list;
    return list.filter((one) => isOn(one) || one.id === used);
  };
  const first = (kind: Material, list: readonly { id: string }[]) => offered(kind, list)[0]!.id;

  const camera = { x: 0, y: 0, zoom: 1 };
  const brush = {
    /** What is painted: the ground itself, or what lies over it. */
    layer: (trial ? "paving" : "ground") as "ground" | "markings" | "picture" | Laid,
    ground: "Dirt" as Ground,
    tracks: "Gravel_1",
    paving: "Cobble_1_Grey",
    /** A line of MARKINGS, or a crosswalk either way. */
    marking: "dashes-yellow",
    /** One of the game's own pictures of ground. */
    picture: Object.keys(gameGrounds())[0] ?? "",
    joining: laidNames("joining")[0] ?? "",
    /** Which of its shelves of ground is open. */
    shelf: "",
    /** Take the path or the paving up again. */
    lift: false,
    size: 3,
    shape: "brush" as "brush" | "rect",
    wood: "evergreens" as Wood,
    treeSize: 10,
    thick: 3,
    clear: false,
  };
  const wall = {
    mode: "wall" as "wall" | "open" | "shut" | "fence" | "gap",
    fence: FENCES[0]!.id,
  };
  const slab = { kind: "deck" as "deck" | "rock" | "closed" };
  const crossing = {
    kind: "ladder" as CrossingKind,
    /** The end they clicked, while the other one is still to come. */
    first: null as PlanPoint | null,
    /** The one whose end they drag. */
    moves: null as { index: number; end: "from" | "to" } | null,
  };
  const things = { shelf: 0, prefab: "", find: "" };
  const { shelves: otherShelves, kinds } = shelvesByKind(config.shelves, groupOf);
  const thingShelves = [...otherShelves, ...kinds];
  /** What is on the shelves of each thing that has looks or facings. */
  const ofThing = new Map<string, string[]>();
  for (const prop of thingShelves.flatMap(({ pieces }) => pieces)) {
    const group = groupOf(prop);
    if (!group) continue;
    const key = thingKey(group);
    ofThing.set(key, [...(ofThing.get(key) ?? []), prop]);
  }
  const sameThing = (prop: string): string[] => {
    const group = groupOf(prop);
    return (group && ofThing.get(thingKey(group))) ?? [];
  };
  /** For a search, where a thing may stand on two shelves. */
  const everything = looksTogether(
    thingShelves.flatMap(({ pieces }) => pieces),
    groupOf,
  );
  /** A thing without its look, which is picked after it. */
  const called = (name: string): string => groupOf(name)?.name ?? plain(name);
  const floor = { lay: true, name: "" };
  const rug = { color: 1 };
  const table = { cloth: false };
  /** The next drag shows which wall opens for the hidden door that is picked. */
  let showingWall = false;
  /** Which part of the building in the panel its fields are about, and a drag moves. */
  let part = 0;
  const partOf = (record: BuildingRecord): number => Math.min(part, record.parts?.length ?? 0);
  let draft: BuildingRecord = {
    kind: "timber",
    x: 0,
    y: 0,
    width: 6,
    depth: 1,
    roofRecipe: "steep-porch",
    roofFamily: first("roof", TIMBER_ROOF_FAMILIES),
    floors: [{ family: first("wall", TIMBER_WALL_FAMILIES) }],
    door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
    windows: { prefab: "WINDOW_LIT_A" },
  };

  /** What hangs on its walls and stands on its roof, where the draft is. */
  let draftHas: readonly PlanPiece[] = [];
  function setDraft({ building, pieces }: BuildingShape): void {
    draft = building;
    draftHas = pieces;
    part = 0;
  }

  type Drag =
    | { kind: "pan"; x: number; y: number; cameraX: number; cameraY: number }
    | { kind: "stroke"; before: MapPlan; last: PlanPoint; seed: number }
    | { kind: "rect"; from: PlanPoint; to: PlanPoint }
    | {
        kind: "move";
        before: MapPlan;
        from: PlanPoint;
        dx: number;
        dy: number;
        /** What a press that moved nothing does. */
        click?: () => void;
      }
    | { kind: "erase"; before: MapPlan; last: PlanPoint };
  /** The drag has hold of the chosen part of a building, not of all of it. */
  let isPartDragged = false;

  // ---- the page ----
  const stage = h("canvas", { className: "ms-stage", tabIndex: 0 });
  stage.setAttribute("aria-label", "The map");
  const panel = h("div", { className: "ms-panel" });
  const rail = h("nav", { className: "ms-rail" });
  const bar = h("header", { className: "ms-bar" });
  const status = h("div", { className: "ms-status" });
  status.setAttribute("role", "status");
  root.append(
    bar,
    h(
      "div",
      { className: "ms-body" },
      rail,
      h("div", { className: "ms-field" }, stage, status),
      panel,
    ),
  );

  // ---- building the map ----
  const FOR = { slug: "map", entityCollections: [] };
  const compileRoom = (room: RoomPlan): TmjMap =>
    compileRoomPlan(room, { ...FOR, unpadded: true }).tmj;
  const roomIn = (from: MapPlan): RoomPlan | undefined =>
    from.rooms.find((room) => room.key === inside);
  /** What is on screen, as it is in this plan: the room shown, or the map. */
  const compile = (next: MapPlan): TmjMap => {
    const room = roomIn(next);
    return room ? compileRoom(room) : compileMapPlan(next, FOR).tmj;
  };
  /** The place on screen: a room and the map share their size, things and areas. */
  const here = (): MapPlan | RoomPlan => roomIn(plan) ?? plan;
  const amend = (change: {
    pieces?: PlanPiece[];
    areas?: PlanArea[];
    sounds?: PlanSound[];
    plot?: "home";
  }): MapPlan => (inside ? inRoom((room) => ({ ...room, ...change })) : { ...plan, ...change });
  const inRoom = (change: (room: RoomPlan) => RoomPlan): MapPlan =>
    changeRoom(plan, inside, change);

  // What is picked is of the place on screen: a room picks from its own kinds.
  const pick = (at: PlanPoint): (Picked | RoomPicked)[] => {
    const room = roomIn(plan);
    if (room) return pickInRoom(room, at);
    const under = pickAt(plan, at);
    return trial ? under.filter(({ kind }) => kind !== "area" && kind !== "spawn") : under;
  };
  const boxed = (what: Picked | RoomPicked): PlanRect | null => {
    const room = roomIn(plan);
    return room ? boxInRoom(room, what as RoomPicked) : boxOf(plan, what as Picked);
  };
  const moved = (from: MapPlan, what: Picked | RoomPicked, dx: number, dy: number): MapPlan => {
    if (inside) {
      return changeRoom(from, inside, (room) => moveInRoom(room, what as RoomPicked, dx, dy));
    }
    const house = what.kind === "building" && isPartDragged && from.buildings[what.index];
    const next = house
      ? changeBuilding(from, what.index, movePart(house, partOf(house), dx, dy))
      : what.kind === "piece"
        ? movePiece(from, what.index, dx, dy)
        : movePicked(from, what as Picked, dx, dy);
    return what.kind === "building" ? clearPlants(next, what.index) : next;
  };
  /** The plan with these as the things of the place on screen. */
  const withPieces = (from: MapPlan, pieces: PlanPiece[]): MapPlan =>
    inside ? changeRoom(from, inside, (room) => ({ ...room, pieces })) : { ...from, pieces };
  /** Put down again somewhere else, so it stands on or hangs from what is there. */
  function placedAgain(from: MapPlan, index: number, dx: number, dy: number): MapPlan {
    const all = (roomIn(from) ?? from).pieces;
    const { prefab, x, y, w, h, walk } = all[index]!;
    const others = withPieces(
      from,
      all.filter((_, i) => i !== index),
    );
    const put: PlanPiece = {
      prefab,
      x: x + dx,
      y: y + dy,
      ...(w === undefined ? {} : { w }),
      ...(h === undefined ? {} : { h }),
    };
    const piece = { ...newPiece(put, others), ...(walk ? { walk } : {}) };
    return withPieces(
      from,
      all.map((one, i) => (i === index ? piece : one)),
    );
  }
  /** As `moved`, also for what was put down a moment ago with the tool still in use. */
  const shifted = (from: MapPlan, what: Picked | RoomPicked, dx: number, dy: number): MapPlan =>
    what.kind === "piece" && tool === "things"
      ? placedAgain(from, what.index, dx, dy)
      : moved(from, what, dx, dy);
  const removed = (what: Picked | RoomPicked): MapPlan =>
    inside
      ? inRoom((room) => removeInRoom(room, what as RoomPicked))
      : removePicked(plan, what as Picked);

  /** Show this plan, or say why it cannot be built and keep the one before. */
  function show(next: MapPlan): boolean {
    try {
      view.draw(compile(next));
    } catch (error) {
      say(refusal(error), true);
      return false;
    }
    plan = next;
    return true;
  }

  function refusal(error: unknown): string {
    if (error instanceof LpcWallPlanError) {
      return "The walls cannot be drawn like that. Leave two tiles of wall between rooms side by side, and three between a room and the one below it.";
    }
    const text = error instanceof Error ? error.message : String(error);
    if (/depth|overlap|conflict/iu.test(text)) {
      return "Something is already drawn there. Move it a tile or two.";
    }
    if (/outside|out of range|bounds/iu.test(text))
      return "That would go over the edge of the map.";
    return `The map cannot be built like that: ${text}`;
  }

  /** One finished change, that Undo takes back. */
  function edit(next: MapPlan, before = plan): boolean {
    if (next === before) return false;
    if (!show(next)) {
      show(before);
      return false;
    }
    past.push(before);
    if (past.length > 200) past.shift();
    future = [];
    settle();
    saveSoon();
    return true;
  }

  /** Worked out once for a room as it stands: every edit makes a new one. */
  type Shut = (x: number, y: number) => boolean;
  const checked = new WeakMap<RoomPlan, { concerns: Concern[]; shut: Shut }>();
  function check(room: RoomPlan): { concerns: Concern[]; shut: Shut } {
    let found = checked.get(room);
    if (!found) {
      try {
        const shut = shutTiles(compileRoom(room));
        found = { concerns: roomConcerns(room, shut), shut };
      } catch (error) {
        const text = `"${room.name}": ${refusal(error)}`;
        found = { concerns: [{ text, room: room.key }], shut: () => false };
      }
      checked.set(room, found);
    }
    return found;
  }

  function shutIn(place: string): Shut {
    const room = plan.rooms.find(({ key }) => key === place);
    return room ? check(room).shut : shutToStand(outdoorsShut, view.roofs);
  }

  let outdoors: Concern[] = [];
  let outdoorsShut: Shut = () => false;
  function settle(): void {
    // Nothing done in a room changes what can be walked to outdoors.
    if (!inside) {
      outdoorsShut = view.shut;
      outdoors = planConcerns(plan, outdoorsShut, view.roofs);
    }
    concerns = [
      ...outdoors,
      ...plan.rooms.flatMap((room) => check(room).concerns),
      ...joinConcerns(plan),
      ...doorFaults(plan),
      ...lockConcerns(plan),
    ];
    notes = [
      ...zoneNotes(plan),
      ...npcConcerns(plan, town.npcs, (place, { x, y }) => shutIn(place)(x, y)),
    ];
    if (picked && !boxed(picked)) picked = null;
    if (trial) {
      trial.keep(plan);
      drawSteps(trial);
    }
    drawBar();
    paint();
  }

  function travel(from: MapPlan[], to: MapPlan[]): void {
    preview.stop();
    pickedSound = undefined;
    redrawing = undefined;
    const next = from.pop();
    if (!next) return;
    to.push(plan);
    const was = here();
    // Go to where the change is, so nothing changes out of sight.
    const rooms = [...plan.rooms, ...next.rooms];
    const changed = rooms.find((room) => !plan.rooms.includes(room) || !next.rooms.includes(room));
    const outside = (Object.keys(next) as (keyof MapPlan)[]).some(
      (part) => part !== "rooms" && next[part] !== plan[part],
    );
    inside = outside ? OUTDOORS : (changed?.key ?? inside);
    if (!roomIn(next)) inside = OUTDOORS;
    show(next);
    const now = here();
    const resized = now.width !== was.width || now.height !== was.height;
    pickToolFor();
    picked = null;
    settle();
    drawPanel();
    if (resized) fit();
    saveSoon();
  }

  /** Show another place of the map: a room by its key, or the outdoors. */
  function goTo(place: string, at?: PlanPoint): void {
    if (place !== inside) {
      preview.stop();
      pickedSound = undefined;
      inside = place;
      picked = null;
      pickedNpc = null;
      npcSpot = null;
      show(plan);
      pickToolFor();
      drawPanel();
      fit();
    }
    if (at) centreOn(at);
    drawBar();
    paint();
  }

  const toolsHere = (): readonly Tool[] =>
    trial
      ? TOOLS.filter(({ id }) => TRIAL_TOOLS.includes(id))
      : [...(inside ? ROOM_TOOLS : TOOLS), ...(config.npcs ? [NPC_TOOL] : [])];
  /** Not every tool is for every place. */
  function pickToolFor(): void {
    if (!toolsHere().some(({ id }) => id === tool)) tool = "pick";
    drawRail();
  }

  function say(text: string, bad = false): void {
    message = { text, bad };
    drawStatus();
  }

  view.onSheet = () => {
    view.draw(compile(plan));
    paint();
  };

  // ---- drawing ----
  let queued = false;
  function paint(): void {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      paintNow();
    });
  }

  function paintNow(): void {
    const ratio = window.devicePixelRatio || 1;
    const [w, hgt] = [stage.clientWidth, stage.clientHeight];
    if (stage.width !== Math.round(w * ratio) || stage.height !== Math.round(hgt * ratio)) {
      stage.width = Math.round(w * ratio);
      stage.height = Math.round(hgt * ratio);
    }
    const c = stage.getContext("2d")!;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.fillStyle = "#15110d";
    c.fillRect(0, 0, w, hgt);
    c.translate(-camera.x * camera.zoom, -camera.y * camera.zoom);
    c.scale(camera.zoom * TILE, camera.zoom * TILE);
    c.imageSmoothingEnabled = camera.zoom < 1;
    c.drawImage(view.canvas, 0, 0, here().width, here().height);

    const line = 1 / (camera.zoom * TILE);
    const box = (r: PlanRect, color: string, fill?: string, dash = false) => {
      c.strokeStyle = color;
      c.lineWidth = 2 * line;
      c.setLineDash(dash ? [6 * line, 4 * line] : []);
      if (fill) {
        c.fillStyle = fill;
        c.fillRect(r.x, r.y, r.w, r.h);
      }
      c.strokeRect(r.x, r.y, r.w, r.h);
      c.setLineDash([]);
    };
    const label = (text: string, x: number, y: number, color: string) => {
      c.font = `600 ${12 * line}px system-ui, sans-serif`;
      const width = c.measureText(text).width + 8 * line;
      c.fillStyle = "rgba(20,15,10,.82)";
      c.fillRect(x, y - 17 * line, width, 16 * line);
      c.fillStyle = color;
      c.fillText(text, x + 4 * line, y - 5 * line);
    };

    /** How far a sound is heard past its own ground, fainter all the way. */
    const fading = ({ x, y, w, h }: PlanRect, carries: number) => {
      for (const part of [1 / 3, 2 / 3, 1]) {
        const by = carries * part;
        c.beginPath();
        c.roundRect(x - by, y - by, w + 2 * by, h + 2 * by, by);
        c.fillStyle = "rgba(95,211,192,.07)";
        c.fill();
      }
      c.strokeStyle = "rgba(95,211,192,.55)";
      c.lineWidth = line;
      c.stroke();
    };

    // Ways out and arrival spots have no picture of their own in the game.
    if (!trial && (tool === "ways" || tool === "zones" || tool === "pick" || tool === "start")) {
      for (const source of here().sounds ?? []) {
        if (source.placement === "room") continue;
        const rect = { x: source.x!, y: source.y!, w: source.w ?? 1, h: source.h ?? 1 };
        const color = source.enabled ? "#bce5ff" : "#bbb4ac";
        box(rect, color, "rgba(84,151,196,.18)", source.id === pickedSound);
        if (tool === "zones" && source.enabled) fading(rect, source.farRadius ?? 12);
        if (camera.zoom > 0.45 || tool === "zones") {
          const recording = config.soundRecordings?.find(({ id }) => id === source.recordingId);
          label(recording?.label ?? source.recordingId, rect.x, rect.y, color);
        }
      }
      for (const area of here().areas) {
        if (tool === "zones" && !zoneOf(area) && !soundOf(area)) continue;
        const [color, fill] = areaColors(area);
        box(area, color, fill, isWide(area));
        const carries = tool === "zones" ? soundOf(area)?.carries : undefined;
        if (carries) fading(area, carries);
        const opening = area.lock?.hidden?.opening;
        if (opening) box(opening, color, fill, true);
        const name = area.lock ? `${area.name} (locked)` : areaTitle(area);
        if (camera.zoom > 0.45 || tool === "zones") label(name, area.x, area.y, color);
      }
      const room = roomIn(plan);
      if (room && tool !== "zones") {
        const door = doorTiles(room);
        box(door, "#f2b13c", "rgba(242,177,60,.28)");
        if (camera.zoom > 0.45) label("The door", door.x, door.y, "#f2b13c");
      }
      const spawn = room || tool === "zones" ? [] : plan.spawn;
      for (const spot of spawn) {
        box({ ...spot, w: 1, h: 1 }, "#9be08a", "rgba(155,224,138,.4)");
      }
      if (spawn[0] && camera.zoom > 0.45) {
        const top = spawn.reduce((a, b) => (b.y < a.y ? b : a));
        label("Players arrive here", top.x, top.y, "#9be08a");
      }
    }
    if (!inside && (tool === "deck" || tool === "pick")) {
      for (const rect of plan.closed ?? []) box(rect, "#d8b4a0", "rgba(120,60,40,.22)", true);
    }
    if (!inside) paintCrossings(c, line, label);
    if (tool === "npcs" || tool === "pick") paintNpcs(c, line, box, label);
    if (picked) {
      const chosen = pickedPart();
      const r = chosen.length ? boxAround(chosen) : boxed(picked);
      if (r) box(r, "#ffffff", "rgba(255,255,255,.10)", true);
    }
    for (const concern of [...concerns, ...notes]) {
      if (!concern.at || (concern.room ?? OUTDOORS) !== inside) continue;
      c.fillStyle = "#e4572e";
      c.beginPath();
      c.arc(concern.at.x, concern.at.y, 7 * line, 0, Math.PI * 2);
      c.fill();
    }
    paintCursor(c, line, box);
  }

  /** Ropes, as the game draws them (rpgjs/src/client/crossings.ts), and where each crossing goes. */
  function paintCrossings(
    c: CanvasRenderingContext2D,
    line: number,
    label: (text: string, x: number, y: number, color: string) => void,
  ): void {
    for (const { kind, name, from, to, oneWay } of plan.crossings ?? []) {
      if (kind === "zipline" || kind === "rope") {
        const [up, sag] = from.x === to.x ? [0.2, 0] : [1.7, kind === "rope" ? 0.08 : 0.04];
        const [a, b] = [from, to].map(({ x, y }) => ({ x: x + 0.5, y: y + 0.8 - up })) as [
          PlanPoint,
          PlanPoint,
        ];
        if (up > 1) {
          c.fillStyle = "#5b4630";
          for (const { x, y } of [a, b]) c.fillRect(x - 0.08, y - 0.1, 0.16, up);
        }
        c.strokeStyle = kind === "rope" ? "#b08d57" : "#4a4e55";
        c.lineWidth = kind === "rope" ? 0.12 : 0.07;
        c.beginPath();
        c.moveTo(a.x, a.y);
        const low = 2 * sag * Math.hypot(b.x - a.x, b.y - a.y);
        c.quadraticCurveTo((a.x + b.x) / 2, (a.y + b.y) / 2 + low, b.x, b.y);
        c.stroke();
      }
      if (trial || (tool !== "cross" && tool !== "pick")) continue;
      paintCrossingLine(c, line, from, to, Boolean(oneWay));
      const top = from.y < to.y ? from : to;
      if (camera.zoom > 0.45) label(name, top.x, top.y, CROSSING_COLOR);
    }
  }

  function paintCrossingLine(
    c: CanvasRenderingContext2D,
    line: number,
    from: PlanPoint,
    to: PlanPoint,
    oneWay: boolean,
    color = CROSSING_COLOR,
  ): void {
    const [a, b] = [from, to].map(({ x, y }) => ({ x: x + 0.5, y: y + 0.5 })) as [
      PlanPoint,
      PlanPoint,
    ];
    c.strokeStyle = c.fillStyle = color;
    c.lineWidth = 2 * line;
    c.setLineDash([5 * line, 5 * line]);
    c.beginPath();
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, b.y);
    c.stroke();
    c.setLineDash([]);
    const way = Math.atan2(b.y - a.y, b.x - a.x);
    for (const [end, turned, isArrow] of [
      [a, way + Math.PI, !oneWay],
      [b, way, true],
    ] as const) {
      c.save();
      c.translate(end.x, end.y);
      c.rotate(turned);
      c.beginPath();
      if (isArrow) {
        c.moveTo(0.4, 0);
        c.lineTo(-0.25, 0.32);
        c.lineTo(-0.25, -0.32);
      } else c.arc(0, 0, 0.22, 0, 2 * Math.PI);
      c.fill();
      c.restore();
    }
  }

  /** The NPCs of the place on screen, by the plan's own tiles. */
  const npcsHere = (): MapNpc[] =>
    town.npcs.filter(({ place }) => place === inside).map((npc) => onPlan(plan, npc));

  function paintNpcs(
    c: CanvasRenderingContext2D,
    line: number,
    box: (r: PlanRect, color: string, fill?: string, dash?: boolean) => void,
    label: (text: string, x: number, y: number, color: string) => void,
  ): void {
    for (const npc of npcsHere()) {
      const [home, ...others] = npc.spots;
      if (!home) continue;
      const chosen = npc.key === pickedNpc;
      const color = chosen ? "#ffffff" : NPC_COLOR;
      c.globalAlpha = npc.onDuty || chosen ? 1 : 0.55;
      if (chosen) {
        for (const watch of npc.watches) box(watch, "#96c8f0", "rgba(120,180,230,.2)");
        c.strokeStyle = NPC_COLOR;
        c.lineWidth = 2 * line;
        c.setLineDash([5 * line, 5 * line]);
        c.beginPath();
        for (const { x, y } of [...npc.spots, home]) c.lineTo(x + 0.5, y + 0.5);
        c.stroke();
        c.setLineDash([]);
        for (const { x, y } of others) {
          c.fillStyle = NPC_COLOR;
          c.beginPath();
          c.arc(x + 0.5, y + 0.5, 5 * line, 0, Math.PI * 2);
          c.fill();
        }
      }
      // A head on a pair of shoulders, big enough to find on a whole map.
      const size = Math.max(1, 14 * line);
      const [x, y] = [home.x + 0.5, home.y + 1];
      c.fillStyle = color;
      c.strokeStyle = "#1a1208";
      c.lineWidth = 1.5 * line;
      c.beginPath();
      c.roundRect(x - size * 0.4, y - size * 0.75, size * 0.8, size * 0.75, size * 0.25);
      c.fill();
      c.stroke();
      c.beginPath();
      c.arc(x, y - size, size * 0.32, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      if (camera.zoom > 0.45 || chosen) {
        label(npc.onDuty ? npc.name : `${npc.name} (off duty)`, home.x, y - size * 1.4, color);
      }
      c.globalAlpha = 1;
    }
    if (npcSpot) box({ ...npcSpot, w: 1, h: 1 }, "#ffffff", "rgba(242,154,192,.5)");
  }

  const isAt = (a: PlanPoint, b: PlanPoint): boolean => a.x === b.x && a.y === b.y;
  /** Who stands on this tile, or just below it: their head is a tile up. */
  const npcAt = ({ x, y }: PlanPoint): MapNpc | undefined => {
    const standing = (dy: number) =>
      npcsHere().find(({ spots: [home] }) => home && isAt(home, { x, y: y + dy }));
    return standing(0) ?? standing(1);
  };

  /** The thing that would be put down, as it would stand there. */
  function ghost(
    c: CanvasRenderingContext2D,
    piece: PlanPiece,
    box: (r: PlanRect, color: string, fill?: string, dash?: boolean) => void,
  ): void {
    const at = pieceBox(piece);
    box(at, "#ffffff", undefined, true);
    const art = artOf(piece)!;
    const sheet = thumbs.get(art.pack);
    if (!sheet) return;
    c.globalAlpha = 0.75;
    drawArt(c, sheet, art, at, 1);
    c.globalAlpha = 1;
  }

  function paintCursor(
    c: CanvasRenderingContext2D,
    line: number,
    box: (r: PlanRect, color: string, fill?: string, dash?: boolean) => void,
  ): void {
    if (drag?.kind === "rect" && tool === "things") {
      ghost(c, dragOut(things.prefab, drag.from, drag.to, here()), box);
      return;
    }
    const start = drag?.kind === "rect" ? drag.from : crossing.first;
    if (tool === "cross" && start && (drag?.kind === "rect" || hover)) {
      const end = drag?.kind === "rect" ? drag.to : hover!;
      box({ ...start, w: 1, h: 1 }, "#ffffff", undefined, true);
      box({ ...end, w: 1, h: 1 }, "#ffffff", undefined, true);
      const cannot =
        !crossing.moves && crossingFault({ kind: crossing.kind, from: start, to: end });
      paintCrossingLine(c, line, start, end, true, cannot ? "#e4572e" : undefined);
      return;
    }
    if (drag?.kind === "rect") {
      box(
        tool === "ground" && brush.layer === "markings" ? markedRect(drag) : dragRect(drag),
        "#ffffff",
        "rgba(255,255,255,.18)",
      );
      return;
    }
    if (!hover || drag?.kind === "pan") return;
    const moves = drag?.kind === "move" || isOnLast(hover);
    stage.classList.toggle("ms-moves", moves);
    if (moves) return;
    const round = (size: number, x: number, y: number, color: string) => {
      c.strokeStyle = color;
      c.lineWidth = 2 * line;
      c.beginPath();
      c.arc(x, y, Math.max(0.5, size / 2), 0, Math.PI * 2);
      c.stroke();
    };
    if (tool === "ground" && brush.layer === "picture") {
      const { w, h } = gameGrounds()[brush.picture]!;
      box({ ...hover, w, h }, "#ffffff", undefined, true);
    } else if (tool === "ground" && brush.shape === "brush" && !isLaidOut()) {
      const at = onTiles() ? { x: hover.x + 0.5, y: hover.y + 0.5 } : corner(hoverAt);
      round(brush.size, at.x, at.y, "#ffffff");
    } else if (tool === "trees") {
      round(brush.treeSize, hoverAt.x, hoverAt.y, brush.clear ? "#e4572e" : "#9be08a");
    } else if (tool === "erase") {
      const top = erasable(hover, !drag);
      const at = top && boxed(top);
      box(at || { ...hover, w: 1, h: 1 }, "#ff8a66", at ? "rgba(228,87,46,.35)" : undefined);
    } else if (tool === "things" && things.prefab) {
      ghost(c, { prefab: things.prefab, ...hover }, box);
    } else if (tool === "building") {
      const at = placeDraft(hover);
      const reason = buildingRefusal(at);
      const shape = buildingShape(at);
      const fill = (cells: [number, number][], color: string) => {
        c.fillStyle = color;
        for (const [x, y] of cells) c.fillRect(x, y, 1, 1);
      };
      fill(shape.roof, reason ? "rgba(228,87,46,.45)" : "rgba(255,225,160,.40)");
      fill(shape.walls, reason ? "rgba(228,87,46,.65)" : "rgba(255,225,160,.65)");
      fill(shape.deck, reason ? "rgba(228,87,46,.55)" : "rgba(200,160,110,.6)");
    } else {
      box({ ...hover, w: 1, h: 1 }, "rgba(255,255,255,.7)");
    }
  }

  // ---- where the pointer is ----
  let hoverAt: PlanPoint = { x: 0, y: 0 };
  const corner = (p: PlanPoint): PlanPoint => ({ x: Math.round(p.x), y: Math.round(p.y) });
  const onMap = (p: PlanPoint): boolean =>
    p.x >= 0 && p.y >= 0 && p.x < here().width && p.y < here().height;
  function locate(event: { offsetX: number; offsetY: number }): PlanPoint {
    return {
      x: (event.offsetX / camera.zoom + camera.x) / TILE,
      y: (event.offsetY / camera.zoom + camera.y) / TILE,
    };
  }
  const dragRect = (d: { from: PlanPoint; to: PlanPoint }): PlanRect => ({
    x: Math.min(d.from.x, d.to.x),
    y: Math.min(d.from.y, d.to.y),
    w: Math.abs(d.from.x - d.to.x) + 1,
    h: Math.abs(d.from.y - d.to.y) + 1,
  });
  /** What the drag would paint: a line runs one way only. */
  const markedRect = (d: { from: PlanPoint; to: PlanPoint }): PlanRect => {
    const rect = dragRect(d);
    if (brush.marking === CROSSWALK) return rect;
    return rect.w >= rect.h ? { ...rect, y: d.from.y, h: 1 } : { ...rect, x: d.from.x, w: 1 };
  };
  const clampTile = (p: PlanPoint): PlanPoint => ({
    x: Math.max(0, Math.min(here().width - 1, Math.floor(p.x))),
    y: Math.max(0, Math.min(here().height - 1, Math.floor(p.y))),
  });

  function fit(): void {
    const [w, hgt] = [stage.clientWidth, stage.clientHeight];
    const { width, height } = here();
    // A small room does not need blowing up to fill the screen.
    camera.zoom = Math.min(1.5, Math.min(w / (width * TILE), hgt / (height * TILE)) * 0.97);
    camera.x = (width * TILE - w / camera.zoom) / 2;
    camera.y = (height * TILE - hgt / camera.zoom) / 2;
    paint();
  }

  function zoomAt(x: number, y: number, by: number): void {
    const zoom = Math.max(0.08, Math.min(3, camera.zoom * by));
    camera.x += x / camera.zoom - x / zoom;
    camera.y += y / camera.zoom - y / zoom;
    camera.zoom = zoom;
    paint();
    drawBar();
  }

  function centreOn(at: PlanPoint): void {
    camera.zoom = Math.max(camera.zoom, 0.8);
    camera.x = at.x * TILE - stage.clientWidth / camera.zoom / 2;
    camera.y = at.y * TILE - stage.clientHeight / camera.zoom / 2;
    paint();
  }

  // ---- the pointer at work ----
  let spaceHeld = false;
  stage.addEventListener("pointerdown", (event) => {
    stage.focus();
    stage.setPointerCapture(event.pointerId);
    hoverAt = locate(event);
    hover = clampTile(hoverAt);
    message = null;
    if (event.button !== 0 || spaceHeld) {
      drag = {
        kind: "pan",
        x: event.offsetX,
        y: event.offsetY,
        cameraX: camera.x,
        cameraY: camera.y,
      };
      return;
    }
    if (!onMap(hoverAt)) return;
    if (showingWall) drag = { kind: "rect", from: hover, to: hover };
    else press(hover, hoverAt);
    drawStatus();
    paint();
  });

  /** What is seen of the part of the picked building that was chosen beside its main one. */
  function pickedPart(): PlanPoint[] {
    const house =
      !inside && tool === "pick" && picked?.kind === "building" && plan.buildings[picked.index];
    return house && partOf(house) > 0 ? seenOfPart(house, partOf(house)) : [];
  }

  function press(tile: PlanPoint, exact: PlanPoint): void {
    const seed = Math.floor(Math.random() * 1e9);
    const before = pickedNpc;
    pickedNpc = null;
    npcSpot = null;
    if (isOnLast(tile)) {
      isPartDragged = false;
      const click = () => place(tile);
      drag = { kind: "move", before: plan, from: tile, dx: 0, dy: 0, click };
      return;
    }
    switch (tool) {
      case "erase":
        drag = { kind: "erase", before: plan, last: tile };
        erase(tile, true);
        return;
      case "npcs":
        pickedNpc = npcAt(tile)?.key ?? null;
        if (!pickedNpc) npcSpot = tile;
        drawPanel();
        return;
      case "pick": {
        // Clicking somebody again reaches what they stand on.
        const npc = npcAt(tile);
        if (npc && npc.key !== before) {
          pickedNpc = npc.key;
          picked = null;
          drawPanel();
          return;
        }
        const under = pick(tile);
        // Clicking the same spot again reaches what is behind.
        const was = picked;
        const at = picked
          ? under.findIndex((p) => p.kind === picked!.kind && p.index === picked!.index)
          : -1;
        picked = under[at === -1 ? 0 : at] ?? null;
        if (at === -1) part = 0;
        isPartDragged = pickedPart().some((one) => isAt(one, tile));
        behind = at === -1 ? null : (under[(at + 1) % under.length] ?? null);
        // A picture of ground can lie under the whole map, so it only moves once it was picked.
        const isMoved = picked?.kind !== "picture" || was?.kind === "picture";
        if (picked && isMoved) drag = { kind: "move", before: plan, from: tile, dx: 0, dy: 0 };
        drawPanel();
        return;
      }
      case "ground":
        if (brush.shape === "rect" || isLaidOut()) drag = { kind: "rect", from: tile, to: tile };
        else {
          drag = { kind: "stroke", before: plan, last: exact, seed };
          stroke(exact);
        }
        return;
      case "trees":
        drag = { kind: "stroke", before: plan, last: exact, seed };
        stroke(exact);
        return;
      case "wall":
        if (wall.mode === "wall" || wall.mode === "fence") {
          drag = { kind: "rect", from: tile, to: tile };
        } else if (wall.mode === "gap") {
          const next = openFence(plan, tile);
          if (next) edit(next);
          else say("Click a fence to leave a gap in it.", true);
        } else {
          const next = hangGate(plan, tile, wall.mode === "open");
          if (next) edit(next);
          else say("Gates hang in a wall, with room for a few tiles of wall either side.", true);
        }
        return;
      case "cross": {
        const { crossings = [] } = plan;
        const index = crossing.first
          ? -1
          : crossings.findLastIndex(({ from, to }) => isAt(from, tile) || isAt(to, tile));
        const one = crossings[index];
        const end = one && isAt(one.to, tile) ? "to" : "from";
        crossing.moves = one ? { index, end } : null;
        drag = { kind: "rect", from: one ? one[end === "to" ? "from" : "to"] : tile, to: tile };
        return;
      }
      case "deck":
      case "ways":
      case "zones":
      case "floor":
      case "rugs":
      case "tables":
        drag = { kind: "rect", from: tile, to: tile };
        return;
      case "building":
        place(tile);
        return;
      case "things":
        if (PIECES[things.prefab]?.stretch) drag = { kind: "rect", from: tile, to: tile };
        else place(tile);
        return;
      case "start": {
        const there = plan.spawn.findIndex((s) => s.x === tile.x && s.y === tile.y);
        edit({
          ...plan,
          spawn: there === -1 ? [...plan.spawn, tile] : plan.spawn.filter((_, i) => i !== there),
        });
      }
    }
  }
  let behind: Picked | RoomPicked | null = null;

  /** What a click with the Things or the Buildings tool does. */
  function place(tile: PlanPoint): void {
    if (tool === "building") placeBuilding(tile);
    else if (!things.prefab) say("Pick something from the list first.", true);
    else putDown({ prefab: things.prefab, ...tile });
  }

  /** What the eraser takes from this tile. A whole house only goes with a click. */
  function erasable(tile: PlanPoint, isClick: boolean): Picked | RoomPicked | undefined {
    const top = pick(tile).find(({ kind }) => ERASED.has(kind));
    const isHouse = top && !inside && houseAt(plan, top as Picked) !== undefined;
    return isHouse && !isClick ? undefined : top;
  }

  function erase(tile: PlanPoint, isClick: boolean): void {
    const top = erasable(tile, isClick);
    if (top) {
      message = null;
      show(removed(top));
    } else if (isClick) say("There is nothing here to take away.");
  }

  /** Put it down and leave it picked: it can be dragged on, nudged or deleted right away. */
  function putDown(piece: PlanPiece): void {
    if (!edit(amend({ pieces: [...here().pieces, newPiece(piece)] }))) return;
    picked = { kind: "piece", index: here().pieces.length - 1 };
    paint();
  }

  /** Whether this tile is on what was put down last, with that tool still in use. */
  const isOnLast = (tile: PlanPoint): boolean => {
    const last = picked;
    if (!last || (tool !== "things" && tool !== "building")) return false;
    return pick(tile).some(({ kind, index }) => kind === last.kind && index === last.index);
  };

  /** This thing with what it stands on or hangs from, where it is put down. */
  function newPiece(piece: PlanPiece, among = plan): PlanPiece {
    const { prefab, x, y, ...size } = piece;
    const tile = { x, y };
    const { class: kind, w, h: tall } = artOf(piece)!;
    const room = roomIn(among);
    if (room) {
      const wall = room.tiles[tile.y]?.[tile.x] === "#";
      if (kind === "wall-mount" || kind === "drape") {
        return wall ? piece : { ...piece, standing: true };
      }
      return w === 1 && tall === 1 && canStandOn(room, tile) ? { ...piece, on: true } : piece;
    }
    return placePiece(among, prefab, tile, size);
  }

  /** Markings and pictures are dragged out, never brushed on. */
  const isLaidOut = (): boolean => brush.layer === "markings" || brush.layer === "picture";

  /** The brush lays ground that fills whole tiles. */
  const onTiles = (): boolean =>
    brush.layer === "joining" && !brush.lift && fillsTiles(brush.joining);

  function painted(corners: readonly PlanPoint[], tiles?: readonly PlanPoint[]): MapPlan {
    const { layer } = brush;
    if (layer === "picture" || layer === "markings") return plan;
    return layer === "ground"
      ? paintGround(plan, corners, brush.ground)
      : layOverlay(plan, layer, corners, brush.lift ? "" : brush[layer], tiles);
  }

  function stroke(to: PlanPoint): void {
    if (drag?.kind !== "stroke") return;
    const from = drag.last;
    drag.last = to;
    let next: MapPlan;
    if (tool === "ground") {
      const tile = ({ x, y }: PlanPoint) => ({ x: Math.floor(x), y: Math.floor(y) });
      next = painted(
        brushCorners(corner(from), corner(to), brush.size),
        brushCorners(tile(from), tile(to), brush.size),
      );
    } else if (brush.clear) next = clearTrees(plan, from, to, brush.treeSize);
    else {
      next = plantTrees(
        plan,
        { from, to, size: brush.treeSize },
        { wood: brush.wood, apart: 1.9 + (5 - brush.thick) * 0.6, seed: drag.seed++ },
      );
    }
    if (next !== plan && show(next)) paint();
  }

  let pending: PlanPoint | null = null;
  stage.addEventListener("pointermove", (event) => {
    const at = locate(event);
    if (drag?.kind === "pan") {
      camera.x = drag.cameraX - (event.offsetX - drag.x) / camera.zoom;
      camera.y = drag.cameraY - (event.offsetY - drag.y) / camera.zoom;
      paint();
      return;
    }
    hoverAt = at;
    hover = drag || onMap(at) ? clampTile(at) : null;
    if (drag?.kind === "rect") drag.to = clampTile(at);
    // One edit a frame is all the eye can use.
    if (drag?.kind === "stroke" || drag?.kind === "move" || drag?.kind === "erase") {
      if (!pending) requestAnimationFrame(follow);
      pending = at;
    }
    drawStatus();
    paint();
  });

  function follow(): void {
    const at = pending;
    pending = null;
    if (!at || !drag) return;
    if (drag.kind === "stroke") {
      const to = tool === "ground" ? corner(at) : at;
      const gone = Math.hypot(to.x - drag.last.x, to.y - drag.last.y);
      if (gone >= (tool === "ground" ? 1 : 1.5)) stroke(to);
    } else if (drag.kind === "erase") {
      const [from, to] = [drag.last, clampTile(at)];
      const steps = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
      const along = (a: number, b: number, i: number) => Math.round(a + ((b - a) * i) / steps);
      for (let i = 1; i <= steps; i++) {
        erase({ x: along(from.x, to.x, i), y: along(from.y, to.y, i) }, false);
      }
      drag.last = to;
      paint();
    } else if (drag.kind === "move" && picked) {
      const tile = clampTile(at);
      const [dx, dy] = [tile.x - drag.from.x, tile.y - drag.from.y];
      if (dx === drag.dx && dy === drag.dy) return;
      drag.dx = dx;
      drag.dy = dy;
      const next = shifted(drag.before, picked, dx, dy);
      // Passing over something is not a mistake; only where it is put down counts.
      try {
        view.draw(compile(next));
        plan = next;
        message = null;
      } catch (error) {
        say(refusal(error), true);
      }
      paint();
    }
  }

  stage.addEventListener("pointerup", () => {
    if (pending) follow();
    const done = drag;
    drag = null;
    if (!done) return;
    if (done.kind === "stroke" || done.kind === "erase") edit(plan, done.before);
    else if (done.kind === "move") {
      if (done.dx || done.dy) {
        edit(plan, done.before);
        drawPicked();
      } else if (plan !== done.before) {
        // Dragged about and brought back.
        show(done.before);
      } else if (done.click) {
        done.click();
      } else if (behind) {
        picked = behind;
        part = 0;
        drawPanel();
      }
      behind = null;
    } else if (done.kind === "rect") finishRect(done);
    paint();
  });
  stage.addEventListener("pointerleave", () => {
    if (drag) return;
    hover = null;
    paint();
  });
  stage.addEventListener("contextmenu", (event) => event.preventDefault());
  stage.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      zoomAt(event.offsetX, event.offsetY, Math.exp(-event.deltaY * 0.0015));
    },
    { passive: false },
  );

  function finishCrossing({ from, to }: { from: PlanPoint; to: PlanPoint }): void {
    const { kind, first, moves } = crossing;
    const { crossings = [] } = plan;
    const change = (index: number) => {
      picked = { kind: "crossing", index };
      tool = "pick";
      drawRail();
      drawPanel();
      drawStatus();
    };
    crossing.moves = crossing.first = null;
    if (moves) {
      const one = crossings[moves.index]!;
      if (isAt(one[moves.end], to)) return change(moves.index);
      const next = { ...one, [moves.end]: to };
      const fault = crossingFault(next);
      if (fault) return say(fault, true);
      edit({ ...plan, crossings: crossings.map((was) => (was === one ? next : was)) });
      return;
    }
    if (!first && isAt(from, to)) {
      crossing.first = to;
      return say("Now click where it ends.");
    }
    const start = first ?? from;
    const fault = crossingFault({ kind, from: start, to });
    if (fault) return say(fault, true);
    edit(addCrossing(plan, kind, start, to));
  }

  function finishRect(done: { from: PlanPoint; to: PlanPoint }): void {
    const rect = dragRect(done);
    if (showingWall) {
      openWall(rect);
    } else if (tool === "things") {
      putDown(dragOut(things.prefab, done.from, done.to, here()));
    } else if (tool === "ground" && brush.layer === "picture") {
      const { w, h } = gameGrounds()[brush.picture]!;
      // A click puts it down as it is, as far as the map goes.
      const isClick = rect.w === 1 && rect.h === 1;
      const size = isClick
        ? { w: Math.min(w, plan.width - rect.x), h: Math.min(h, plan.height - rect.y) }
        : {};
      const laid = { picture: brush.picture, ...rect, ...size };
      edit({ ...plan, pictures: [...(plan.pictures ?? []), laid] });
    } else if (tool === "ground" && brush.layer === "markings") {
      // People walk along a crosswalk's longer side.
      const way = rect.h >= rect.w ? "north-south" : "east-west";
      const kind = brush.marking === CROSSWALK ? `${CROSSWALK}-${way}` : brush.marking;
      edit(paintMarking(plan, done.from, done.to, kind));
    } else if (tool === "ground") {
      edit(painted(rectCorners(rect)));
    } else if (tool === "wall" && wall.mode === "fence") {
      if (rect.w < 2 && rect.h < 2) say("Drag a longer line.", true);
      else edit(raiseFence(plan, done.from, done.to, wall.fence));
    } else if (tool === "wall") {
      if (rect.w < 3 && rect.h < 3) say("Drag a longer line.", true);
      else edit(raiseWall(plan, done.from, done.to));
    } else if (tool === "cross") {
      finishCrossing(done);
    } else if (tool === "deck") {
      if (slab.kind === "deck") {
        if (rect.w < 2 || rect.h < 2) say("A deck is at least two tiles each way.", true);
        else edit({ ...plan, decks: [...plan.decks, rect] });
      } else if (slab.kind === "closed") {
        edit({ ...plan, closed: [...(plan.closed ?? []), rect] });
      } else if (rect.w < 3 || rect.h < 4) {
        say("A rock is at least three tiles across and four deep.", true);
      } else edit({ ...plan, rocks: [...plan.rocks, rect] });
    } else if (tool === "floor") {
      edit(inRoom((room) => layFloor(room, rect, floor.lay, floor.name || room.floor)));
      drawPanel();
    } else if (tool === "rugs") {
      edit(inRoom((room) => ({ ...room, rugs: [...room.rugs, { color: rug.color, ...rect }] })));
    } else if (tool === "tables") {
      if (rect.w < 2 || rect.h < 2) say("A table is at least two tiles each way.", true);
      else {
        const top = { ...rect, ...(table.cloth ? { cloth: true } : {}) };
        edit(inRoom((room) => ({ ...room, tables: [...room.tables, top] })));
      }
    } else if (tool === "zones") {
      if (libraryOpen) placeRecording(rect);
      else placeZone(rect);
    } else if (tool === "ways" && inside) {
      const room = roomIn(plan)!;
      const doorway =
        rect.x === 0 ||
        rect.x + rect.w === room.width ||
        rect.y < BACK_WALL_ROWS ||
        rect.y + rect.h === room.height;
      const next = addArea(room, {
        ...rect,
        name: freeAreaName(room, doorway ? "way-out" : "arrival"),
        ...(doorway ? { exit: { url: "" } } : { arrive: true }),
      });
      if (!next) say("The room's own door is there.", true);
      else if (edit(inRoom(() => next))) {
        picked = { kind: "area", index: next.areas.length - 1 };
        drawPanel();
      }
    } else if (tool === "ways") {
      const area = {
        ...offTheEdge(rect),
        name: freeAreaName(plan, "way-out"),
        exit: { url: leadTo?.url ?? "" },
      };
      if (edit({ ...plan, areas: [...plan.areas, area] })) {
        picked = { kind: "area", index: plan.areas.length - 1 };
        if (leadTo)
          say(`It leads to ${leadTo.name}. Put this map in the game again for players to use it.`);
        leadTo = undefined;
        drawPanel();
      }
    }
  }

  /** Put what is picked on the panel over this ground, or open what a click lands on. */
  function placeZone(rect: PlanRect): void {
    const room = roomIn(plan);
    const { areas } = here();
    // A sound of its own can come from one spot, also inside a zone.
    const isPoint = !zone && Boolean(sound?.carries);
    const isClick = rect.w * rect.h === 1;
    if (isClick) {
      // A click opens one that is there: it never moves one by accident.
      const [under] = areas
        .map((area, index) => ({ area, index }))
        .filter(({ area }) =>
          isPoint ? soundOf(area) && !zoneOf(area) : zoneOf(area) || soundOf(area),
        )
        .filter(({ area }) => overlap(area, rect))
        .sort((a, b) => a.area.w * a.area.h - b.area.w * b.area.h);
      if (under) {
        picked = { kind: "area", index: under.index };
        message = null;
        drawPanel();
        return drawStatus();
      }
      if (!isPoint) return say("Hold the button and drag over the ground it should cover.", true);
    }
    picked = null;
    const at = room ? onFloor(room, rect) : offTheEdge(rect);
    if (!at) return say("Drag it out on the floor.", true);
    if (!zone && !sound) return say("Pick a zone or a sound first.", true);
    const drawn = drawZone(areas, zone, sound, at, redrawing);
    if (!drawn) return say(tooMany(zone!), true);
    if (!edit(amend({ areas: drawn.areas }))) return;
    redrawing = undefined;
    // A stage is no use without its crowd, so go straight on to the other half.
    const other = halfMissing(drawn.areas);
    if (other) {
      zone = other;
      sound = undefined;
      say(
        other.wide
          ? "Now drag over everywhere the stage should be heard."
          : "Now drag out the stage they listen to.",
      );
    } else {
      const instead = drawn.gone ? `, in place of ${drawn.gone}` : "";
      say(
        `${areaTitle(drawn.areas[drawn.index]!)} ${drawn.moved ? "moved here" : "is in"}${instead}.`,
      );
    }
    drawPanel();
  }

  const tooMany = ({ names }: Zone): string =>
    `${names.length} is the most one place can have. Click one to change or remove it.`;

  /** The stage or the crowd just drawn without the other. */
  function halfMissing(areas: readonly PlanArea[]): Zone | undefined {
    const halves = [STAGE_AREA, STAGE_CROWD_AREA];
    if (!zone || !halves.includes(zone.names[0]!)) return undefined;
    const lacking = halves.find((name) => !areas.some((area) => area.name === name));
    return allZones().find(({ names }) => names[0] === lacking);
  }

  /** The part of it that is inside the walls. */
  function onFloor(room: RoomPlan, rect: PlanRect): PlanRect | null {
    const x = Math.max(rect.x, 1);
    const y = Math.max(rect.y, BACK_WALL_ROWS);
    const w = Math.min(rect.x + rect.w, room.width - 1) - x;
    const h = Math.min(rect.y + rect.h, room.height - 1) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  }

  /** One tile for each zone, and one for ground that is heard and nothing more. */
  function zoneTiles(value: Zone | undefined, change: (zone: Zone | undefined) => void) {
    const tile = (one: Zone | undefined) => {
      const el = button(one?.label ?? "No zone", () => change(one), "");
      el.setAttribute("aria-pressed", String(one === value));
      el.prepend(zoneIcon(one));
      return el;
    };
    const shelf = (...tiles: HTMLElement[]) =>
      h("div", { className: "ms-shelf ms-zones" }, ...tiles);
    const of = (group: Zone["group"]) =>
      allZones()
        .filter((one) => one.group === group)
        .map((one) => tile(one));
    const rules = of("rules");
    if (rules.length === 0) return [h("h3", {}, "Zone"), shelf(...of("play"), tile(undefined))];
    return [
      h("h3", {}, "Zone"),
      shelf(...rules, tile(undefined)),
      h("h3", {}, "Something to do"),
      shelf(...of("play")),
    ];
  }

  function soundField(value: AreaSound | undefined, change: (sound?: AreaSound) => void) {
    const el = h("select", {});
    const option = ({ id, label }: { id: string; label: string }) =>
      h("option", { value: id, selected: id === (value?.id ?? "") }, label);
    const group = (label: string, isEcho: boolean) =>
      h(
        "optgroup",
        { label },
        ...AREA_SOUNDS.filter(({ echo }) => Boolean(echo) === isEcho).map(option),
      );
    el.append(option({ id: "", label: "None" }), group("Plays", false), group("Voices echo", true));
    el.addEventListener("change", () => change(AREA_SOUNDS.find(({ id }) => id === el.value)));
    return field("Sound", el);
  }

  // Game recordings stay separate from the built-in zones and voice echoes.
  const selectedSound = (): PlanSound | undefined =>
    here().sounds?.find(({ id }) => id === pickedSound);
  const recordingFor = (source?: PlanSound): SoundRecording | undefined =>
    config.soundRecordings?.find(({ id }) => id === (source?.recordingId ?? recordingId));

  function redrawLibrary(): void {
    const focus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.soundField
        : undefined;
    drawPanel();
    if (focus)
      panel.querySelector<HTMLElement>(`[data-sound-field="${CSS.escape(focus)}"]`)?.focus();
    paint();
  }

  /** Keep only the settings used by this placement and playback mode. */
  function soundSettings(source: PlanSound): PlanSound {
    const { x, y, w, h, nearRadius, farRadius, interval, event, ...base } = source;
    return {
      ...base,
      ...(source.placement === "room"
        ? {}
        : {
            x: x ?? Math.floor(here().width / 2),
            y: y ?? Math.floor(here().height / 2),
            ...(source.placement === "area" ? { w: w ?? 1, h: h ?? 1 } : {}),
            nearRadius: nearRadius ?? 1,
            farRadius: farRadius ?? 12,
          }),
      ...(source.mode === "occasional" ? { interval: interval ?? { min: 30, max: 90 } } : {}),
      ...(source.mode === "event" ? { event: event ?? config.soundBindings?.[0]?.id ?? "" } : {}),
    };
  }

  function changeSound(source: PlanSound, change: Partial<PlanSound>): void {
    const candidate = soundSettings({ ...source, ...change });
    const checked = parsePlanSounds([candidate], here().width, here().height)?.[0];
    if (!checked) {
      say("Keep the source inside the map, with a hearing range and interval that fit.", true);
      return redrawLibrary();
    }
    preview.stop();
    edit(
      amend({ sounds: (here().sounds ?? []).map((one) => (one.id === source.id ? checked : one)) }),
    );
    redrawLibrary();
  }

  function addRecording(rect?: PlanRect): void {
    const recording = recordingFor();
    if (!recording) return say("Choose a recording first.", true);
    const sources = here().sounds ?? [];
    if (sources.length >= MAX_PLAN_SOUNDS)
      return say(`A room can have up to ${MAX_PLAN_SOUNDS} sounds.`, true);
    const mode = recording.modes.find((mode) => mode !== "event" || config.soundBindings?.length);
    if (!mode) return say("This recording needs a game event before it can be placed.", true);
    let number = 1;
    while (sources.some(({ id }) => id === `source-${number}`)) number++;
    let source = soundSettings({
      id: `source-${number}`,
      recordingId: recording.id,
      enabled: true,
      mode,
      trim: 1,
      placement: "room",
    });
    if (rect) source = placeLibrarySound(source, rect);
    if (!parsePlanSounds([source], here().width, here().height))
      return say("Place the sound inside the map.", true);
    preview.stop();
    if (!edit(amend({ sounds: [...sources, source] }))) return;
    pickedSound = source.id;
    picked = null;
    drawPanel();
    panel.querySelector<HTMLElement>('[data-sound-field="recording"]')?.focus();
    paint();
  }

  function placeRecording(rect: PlanRect): void {
    const point = rect.w === 1 && rect.h === 1;
    const under =
      point &&
      (here().sounds ?? []).find(
        (source) =>
          source.placement !== "room" &&
          overlap({ x: source.x!, y: source.y!, w: source.w ?? 1, h: source.h ?? 1 }, rect),
      );
    if (under) {
      preview.stop();
      pickedSound = under.id;
      drawPanel();
      return paint();
    }
    const source = selectedSound();
    if (source) changeSound(source, placeLibrarySound(source, rect));
    else addRecording(rect);
  }

  function libraryPanel(): HTMLElement[] {
    const sources = here().sounds ?? [];
    const source = selectedSound();
    const recording = recordingFor(source);
    const named = (key: string, input: HTMLElement): HTMLElement => {
      input.dataset.soundField = key;
      return input;
    };
    const modes: Record<SoundMode, string> = {
      loop: "Loop",
      occasional: "Occasional",
      event: "Game event",
    };
    const picker = select(
      [
        ...(source && !recording
          ? [{ value: source.recordingId, name: `${source.recordingId} (unavailable)` }]
          : []),
        ...(config.soundRecordings ?? []).map(({ id, label }) => ({ value: id, name: label })),
      ],
      source?.recordingId ?? recordingId,
      (id) => {
        preview.stop();
        recordingId = id;
        const next = config.soundRecordings?.find((one) => one.id === id);
        if (source && next) {
          const available = next.modes.filter(
            (mode) => mode !== "event" || config.soundBindings?.length,
          );
          const mode = available.includes(source.mode) ? source.mode : available[0];
          if (!mode) return say("This recording needs a game event before it can be placed.", true);
          changeSound(source, { recordingId: id, mode });
        } else redrawLibrary();
      },
    );
    const numberField = (
      name: string,
      key: string,
      value: number,
      min: number,
      max: number,
      change: (next: number) => void,
      step = 1,
    ): HTMLElement => {
      const input = h("input", {
        type: "number",
        value: String(value),
        min: String(min),
        max: String(max),
        step: String(step),
      });
      named(key, input);
      input.addEventListener("change", () => {
        if (!input.checkValidity() || !Number.isFinite(input.valueAsNumber))
          return input.reportValidity();
        change(input.valueAsNumber);
      });
      return field(name, input);
    };
    const chooseSource = select(
      [
        { value: "", name: "New sound" },
        ...sources.map((one) => ({
          value: one.id,
          name: `${config.soundRecordings?.find(({ id }) => id === one.recordingId)?.label ?? one.recordingId} · ${one.id}${one.enabled ? "" : " (off)"}`,
        })),
      ],
      source?.id ?? "",
      (id) => {
        preview.stop();
        pickedSound = id || undefined;
        redrawLibrary();
      },
    );
    const nodes = [
      button(
        "Built-in zones and sounds",
        () => {
          preview.stop();
          libraryOpen = false;
          pickedSound = undefined;
          drawPanel();
          paint();
        },
        "ms-link",
      ),
      h("h3", {}, "Sound library"),
      field("Sound in this room", named("source", chooseSource)),
      field("Recording", named("recording", picker)),
      ...(recording
        ? [
            hint(recording.description),
            hint(
              `${recording.channel === "music" ? "Music" : "Ambience"} · Default level ${Math.round(recording.volume * 100)}%`,
            ),
            h("p", { className: "ms-sound-credits" }, recording.credits),
            h(
              "div",
              { className: "ms-sound-actions" },
              button("Preview", () => {
                const failed = () => {
                  say("This recording could not be played. Try Preview again.", true);
                };
                void preview
                  .play(recording, source?.trim ?? 1, source?.mode === "loop", failed)
                  .catch(failed);
              }),
              button("Stop", () => preview.stop()),
            ),
          ]
        : [hint("This recording is no longer in the sound library. Choose another or remove it.")]),
    ];
    if (!source)
      return [
        ...nodes,
        hint(
          "Add a sound for the whole room, click to place a source, or drag a sound area. You can also set its position in the fields.",
        ),
        button("Add sound for this room", () => addRecording()),
      ];
    const modePicker = select(
      (recording?.modes ?? [source.mode])
        .filter(
          (mode) => mode !== "event" || source.mode === "event" || config.soundBindings?.length,
        )
        .map((mode) => ({ value: mode, name: modes[mode] })),
      source.mode,
      (mode) => changeSound(source, { mode: mode as SoundMode }),
    );
    const enabled = tick("Sound is on", source.enabled, (enabled) =>
      changeSound(source, { enabled }),
    );
    named("enabled", enabled.querySelector("input")!);
    nodes.push(
      enabled,
      field("Playback", named("mode", modePicker)),
      field(
        "Heard from",
        named(
          "placement",
          select(
            [
              { value: "room", name: "Whole room" },
              { value: "point", name: "One spot" },
              { value: "area", name: "Sound area" },
            ],
            source.placement,
            (placement) => changeSound(source, { placement: placement as PlanSound["placement"] }),
          ),
        ),
      ),
      numberField("Volume trim (%)", "trim", source.trim * 100, 0, 200, (trim) =>
        changeSound(source, { trim: trim / 100 }),
      ),
      hint(
        "100% keeps the recording's default level. Your Music and Ambience levels apply separately in the game.",
      ),
    );
    if (source.placement !== "room")
      nodes.push(
        numberField(
          "Across (tiles)",
          "x",
          source.x!,
          0,
          here().width - (source.w ?? 0.01),
          (x) => changeSound(source, { x }),
          0.25,
        ),
        numberField(
          "Down (tiles)",
          "y",
          source.y!,
          0,
          here().height - (source.h ?? 0.01),
          (y) => changeSound(source, { y }),
          0.25,
        ),
        ...(source.placement === "area"
          ? [
              numberField(
                "Width (tiles)",
                "w",
                source.w!,
                0.25,
                here().width - source.x!,
                (w) => changeSound(source, { w }),
                0.25,
              ),
              numberField(
                "Height (tiles)",
                "h",
                source.h!,
                0.25,
                here().height - source.y!,
                (h) => changeSound(source, { h }),
                0.25,
              ),
            ]
          : []),
        numberField(
          "Full level within (tiles)",
          "near",
          source.nearRadius!,
          0,
          127.75,
          (nearRadius) => changeSound(source, { nearRadius }),
          0.25,
        ),
        numberField(
          "Fades out by (tiles)",
          "far",
          source.farRadius!,
          0.25,
          128,
          (farRadius) => changeSound(source, { farRadius }),
          0.25,
        ),
        hint("Click or drag on the map to move this source or change its area."),
      );
    if (source.mode === "occasional")
      nodes.push(
        numberField("Shortest gap (seconds)", "min", source.interval!.min, 8, 599, (min) =>
          changeSound(source, { interval: { min, max: source.interval!.max } }),
        ),
        numberField("Longest gap (seconds)", "max", source.interval!.max, 9, 600, (max) =>
          changeSound(source, { interval: { min: source.interval!.min, max } }),
        ),
        hint("A fresh gap is chosen each time. Sounds do not play as soon as someone arrives."),
      );
    if (source.mode === "event")
      nodes.push(
        field(
          "Game event",
          named(
            "event",
            select(
              [
                { value: "", name: "Choose an event" },
                ...(config.soundBindings ?? []).map(({ id, label }) => ({
                  value: id,
                  name: label,
                })),
              ],
              source.event ?? "",
              (event) => changeSound(source, { event }),
            ),
          ),
        ),
        hint(
          config.soundBindings?.find(({ id }) => id === source.event)?.description ??
            "Plays only when the game sends this event.",
        ),
      );
    nodes.push(
      button("Remove sound", () => {
        preview.stop();
        edit(amend({ sounds: sources.filter(({ id }) => id !== source.id) }));
        pickedSound = undefined;
        drawPanel();
        panel.querySelector<HTMLElement>('[data-sound-field="source"]')?.focus();
        paint();
      }),
    );
    return nodes;
  }

  function zonePanel(): HTMLElement[] {
    if (libraryOpen) return libraryPanel();
    const room = roomIn(plan);
    const library =
      config.soundRecordings?.length || here().sounds?.length
        ? [
            button("Sound library", () => {
              preview.stop();
              picked = null;
              libraryOpen = true;
              drawPanel();
            }),
          ]
        : [];
    if (picked) {
      return [
        ...library,
        ...areaForm(picked.index),
        removeButton(picked),
        button(
          "Draw another",
          () => {
            picked = null;
            drawPanel();
            paint();
          },
          "ms-link",
        ),
      ];
    }
    const choose = (next: { zone?: Zone | undefined; sound?: AreaSound | undefined }) => {
      zone = next.zone;
      sound = next.sound;
      redrawing = undefined;
      message = null;
      drawPanel();
      drawStatus();
    };
    const isWide = zone ? zone.wide : sound?.echo;
    return [
      ...library,
      ...zoneTiles(zone, (next) => choose({ zone: next, sound })),
      ...(zone ? [h("p", { className: "ms-about" }, zone.about)] : []),
      soundField(sound, (next) => choose({ zone, sound: next })),
      ...(sound?.carries
        ? [
            hint(
              zone
                ? "Heard all over the zone, and fades past its edge."
                : "Click for a sound from one spot, or drag for one all over. It fades with distance.",
            ),
          ]
        : []),
      ...(room && isWide
        ? [
            button("Cover the whole room", () =>
              placeZone({ x: 0, y: 0, w: room.width, h: room.height }),
            ),
          ]
        : []),
    ];
  }

  /** The wall just dragged over is what opens for the hidden door that is picked. */
  function openWall(opening: PlanRect): void {
    showingWall = false;
    message = null;
    const index = picked!.index;
    const { areas } = here();
    const { hidden, ...lock } = areas[index]!.lock!;
    if (opening.w * opening.h > MOST_OPENING) say("That is a lot of wall. Drag over less.", true);
    else {
      const next = { ...lock, hidden: { ...hidden!, opening } };
      edit(amend({ areas: areas.map((a, i) => (i === index ? { ...a, lock: next } : a)) }));
    }
    drawPanel();
    drawStatus();
  }

  /** The outermost tiles are closed, so a way out drawn on them moves in by one. */
  function offTheEdge(rect: PlanRect): PlanRect {
    const inward = (from: number, length: number, end: number): [number, number] => {
      const start = Math.min(Math.max(from, 1), end - 2);
      return [start, Math.max(1, Math.min(from + length, end - 1) - start)];
    };
    const [x, w] = inward(rect.x, rect.w, plan.width);
    const [y, h] = inward(rect.y, rect.h, plan.height);
    return { x, y, w, h };
  }

  // ---- buildings ----
  function placeDraft(tile: PlanPoint): BuildingRecord {
    return {
      ...draft,
      x: tile.x - Math.floor(draft.width / 2),
      y: tile.y - draft.depth + 1,
    };
  }

  /** Why it can't stand anywhere. */
  function buildingFault(record: BuildingRecord): string | null {
    const reason = validateBuildingRecord(record);
    if (reason) return reason;
    for (const { door, windows, ...one } of assembly(record)) {
      const sizes = [door, windows].map((hung) => (hung ? PIECES[hung.prefab] : undefined));
      const fitError = facadeFitError({ ...one, door, windows }, ...sizes);
      if (fitError) return fitError;
    }
    return assemblyFault(record);
  }

  function buildingRefusal(record: BuildingRecord, except = -1): string | null {
    const fault = buildingFault(record);
    if (fault) return fault;
    const shape = buildingShape(record);
    if (
      [...shape.walls, ...shape.roof, ...shape.deck].some(
        ([x, y]) => x < 0 || y < 0 || x >= plan.width || y >= plan.height,
      )
    ) {
      return "that would go over the edge of the map";
    }
    const wet = new Set(waterTiles(plan.ground).map((t) => `${t.x},${t.y}`));
    if (shape.walls.some(([x, y]) => wet.has(`${x},${y}`))) return "that is in the water";
    for (const [i, other] of plan.buildings.entries()) {
      if (i === except) continue;
      const clash = buildingClash(record, other);
      if (clash === "ground") return "another building stands there";
      if (clash === "roof") return "it would cut into the roof of the building beside it";
    }
    return null;
  }

  const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

  function placeBuilding(tile: PlanPoint): void {
    const record = placeDraft(tile);
    const reason = buildingRefusal(record);
    if (reason) {
      say(sentence(reason), true);
      return;
    }
    // Trees in the way of a new building come down.
    const cells = buildingShape(record);
    const walls = [...cells.walls, ...cells.deck];
    const pieces = plan.pieces.filter(
      (piece) =>
        PIECES[piece.prefab]?.class !== "flora" ||
        !walls.some(([x, y]) => overlap({ x, y, w: 1, h: 1 }, pieceBox(piece))),
    );
    const its = shapeAt({ building: draft, pieces: draftHas }, record.x, record.y).pieces;
    const buildings = [...plan.buildings, record];
    if (!edit({ ...plan, pieces: [...pieces, ...its], buildings })) return;
    picked = { kind: "building", index: plan.buildings.length - 1 };
    paint();
  }

  // ---- copying ----
  let copied: Copied | null = null;

  function copy(what: Picked | RoomPicked): boolean {
    const reason = whyNotCopied(what);
    if (reason) {
      say(reason, true);
      return false;
    }
    const from = boxed(what)!;
    const room = roomIn(plan);
    copied = room ? { room, what: what as RoomPicked, from } : { plan, what: what as Picked, from };
    return true;
  }

  /** Put the copy down round this tile, or beside where it was copied from, and pick it. */
  function paste(middle: PlanPoint | null): void {
    if (!copied) return say("Select something and press Ctrl+C first.", true);
    const { what, from } = copied;
    const source = "room" in copied ? copied.room : copied.plan;
    const isFromRoom = "room" in copied;
    const room = roomIn(plan);
    if (isFromRoom !== Boolean(room) && what.kind !== "piece") {
      return say(isFromRoom ? "That only goes in a room." : "That only goes outdoors.", true);
    }
    const cameFrom = "room" in copied ? copied.room.key : OUTDOORS;
    const around = middle ?? (cameFrom === inside ? null : middleOfView());
    let refused = "There is no room for a copy here.";
    let tries = MOST_TRIES;
    for (const { x, y } of placesFor(from, around, here())) {
      const [dx, dy] = [x - from.x, y - from.y];
      if (what.kind === "building") {
        const record = (source as MapPlan).buildings[what.index]!;
        const reason = buildingRefusal({ ...record, x: record.x + dx, y: record.y + dy });
        if (reason) {
          refused = sentence(reason);
          continue;
        }
      } else if (hidesAnother({ ...from, x, y }, boxesLike(what, source))) continue;
      if (tries-- === 0) break;
      const next = withCopy(what, source, dx, dy);
      try {
        compile(next.plan);
      } catch (error) {
        refused = refusal(error);
        continue;
      }
      if (!edit(next.plan)) return;
      part = 0;
      message = null;
      picked = next.picked;
      tool = "pick";
      drawRail();
      drawPanel();
      drawStatus();
      if (!isInView(boxed(picked)!)) centreOn({ x, y });
      return paint();
    }
    say(refused, true);
  }

  const middleOfView = (): PlanPoint =>
    clampTile(locate({ offsetX: stage.clientWidth / 2, offsetY: stage.clientHeight / 2 }));

  /** Where things of its kind are in the place on screen. */
  function boxesLike({ kind, index }: Picked | RoomPicked, source: MapPlan | RoomPlan): PlanRect[] {
    if (kind === "piece") {
      const { prefab } = source.pieces[index]!;
      return here()
        .pieces.filter((one) => one.prefab === prefab)
        .map(pieceBox);
    }
    const boxes: PlanRect[] = [];
    for (let i = 0; ; i++) {
      const box = boxed({ kind, index: i } as Picked | RoomPicked);
      if (!box) return boxes;
      boxes.push(box);
    }
  }

  /** The plan with the copy in it, this far from where it stood, and the copy picked. */
  function withCopy(
    what: Picked | RoomPicked,
    source: MapPlan | RoomPlan,
    dx: number,
    dy: number,
  ): { plan: MapPlan; picked: Picked | RoomPicked } {
    const { kind, index } = what;
    const isRoom = "key" in source;
    const first = here().pieces.length;
    if (kind === "piece" && isRoom !== Boolean(inside)) {
      // From a room to outdoors or back, only the thing itself comes along.
      const put = withPieces(plan, [...here().pieces, source.pieces[index]!]);
      return { plan: placedAgain(put, first, dx, dy), picked: { kind, index: first } };
    }
    const next = isRoom
      ? inRoom((room) => pasteInRoom(room, { room: source, what: what as RoomPicked }, dx, dy))
      : pasteOutdoors(plan, { plan: source, what: what as Picked }, dx, dy);
    if (kind === "building") {
      const at = next.buildings.length - 1;
      return { plan: clearPlants(next, at), picked: { kind, index: at } };
    }
    if (kind !== "piece") {
      let last = 0;
      const isThere = (i: number) => {
        const room = roomIn(next);
        return room
          ? boxInRoom(room, { kind, index: i } as RoomPicked)
          : boxOf(next, { kind, index: i } as Picked);
      };
      while (isThere(last + 1)) last++;
      return { plan: next, picked: { kind, index: last } as Picked | RoomPicked };
    }
    const { pieces } = roomIn(next) ?? next;
    // On its own it stands on, or hangs from, whatever is where it was put.
    if (pieces.length === first + 1) {
      return { plan: placedAgain(next, first, 0, 0), picked: { kind, index: first } };
    }
    const { prefab, x, y } = source.pieces[index]!;
    const at = pieces.findIndex(
      (one, i) => i >= first && one.prefab === prefab && one.x === x + dx && one.y === y + dy,
    );
    return { plan: inside ? next : placeAgain(next, at, 0, 0), picked: { kind, index: at } };
  }

  function isInView({ x, y, w, h }: PlanRect): boolean {
    const from = locate({ offsetX: 0, offsetY: 0 });
    const to = locate({ offsetX: stage.clientWidth, offsetY: stage.clientHeight });
    return x + w > from.x && y + h > from.y && x < to.x && y < to.y;
  }

  // ---- the arrow keys ----
  let nudged: { what: Picked | RoomPicked; plan: MapPlan; at: number } | null = null;

  /** Move what is picked. A row of quick presses is one change to undo. */
  function nudge(what: Picked | RoomPicked, dx: number, dy: number): void {
    const now = performance.now();
    const goesOn = nudged?.what === what && nudged.plan === plan && now - nudged.at < ONE_NUDGE;
    message = null;
    drawStatus();
    isPartDragged = pickedPart().length > 0;
    if (!edit(shifted(plan, what, dx, dy))) return;
    if (goesOn) past.pop();
    nudged = { what, plan, at: now };
    drawPicked();
  }

  // ---- the panel on the right ----
  const field = (name: string, control: HTMLElement): HTMLElement =>
    h("label", { className: "ms-field-row" }, h("span", {}, name), control);

  function select(
    options: readonly { value: string; name: string }[],
    value: string,
    change: (value: string) => void,
  ): HTMLSelectElement {
    const el = h("select", {});
    for (const option of options) {
      el.append(
        h("option", { value: option.value, selected: option.value === value }, option.name),
      );
    }
    el.addEventListener("change", () => change(el.value));
    return el;
  }

  function choices<T extends string>(
    options: readonly { value: T; name: string; swatch?: string }[],
    value: T,
    change: (value: T) => void,
  ): HTMLElement {
    return h(
      "div",
      { className: "ms-choices" },
      ...options.map((option) => {
        const button = h("button", { type: "button" }, option.name);
        if (option.swatch) button.style.setProperty("--swatch", option.swatch);
        button.classList.toggle("ms-swatched", Boolean(option.swatch));
        button.setAttribute("aria-pressed", String(option.value === value));
        button.addEventListener("click", () => change(option.value));
        return button;
      }),
    );
  }

  function slider(
    name: string,
    range: { min: number; max: number; step?: number; value: number },
    change: (value: number) => void,
    words: (value: number) => string = String,
    /** Once it is let go. */
    done: (value: number) => void = () => {},
  ): HTMLElement {
    const input = h("input", {
      type: "range",
      name,
      min: String(range.min),
      max: String(range.max),
      step: String(range.step ?? 1),
      value: String(range.value),
    });
    const out = h("output", {}, words(range.value));
    input.addEventListener("input", () => {
      out.textContent = words(Number(input.value));
      change(Number(input.value));
    });
    input.addEventListener("change", () => {
      const focused = document.activeElement === input;
      done(Number(input.value));
      // The panel may have been drawn again. The arrow keys go on where they were.
      if (focused && !input.isConnected) {
        panel.querySelector<HTMLInputElement>(`input[name="${CSS.escape(name)}"]`)?.focus();
      }
    });
    return h("label", { className: "ms-field-row" }, h("span", {}, name, " ", out), input);
  }

  function button(name: string, press: () => void, className = "ms-button"): HTMLButtonElement {
    const el = h("button", { type: "button", className }, name);
    el.addEventListener("click", press);
    return el;
  }

  function tick(name: string, on: boolean, change: (on: boolean) => void): HTMLElement {
    const box = h("input", { type: "checkbox", checked: on });
    box.addEventListener("change", () => change(box.checked));
    return h("label", { className: "ms-tick" }, box, h("span", {}, name));
  }

  const hint = (text: string): HTMLElement => h("p", { className: "ms-hint" }, text);

  /** What it says of the map in the game has changed. Leaves anything being worked on alone. */
  function drawIdlePanel(): void {
    if (tool === "pick" && !picked) drawPanel();
  }

  /** What is picked has changed. A tool that puts things down has its own list open instead. */
  function drawPicked(): void {
    if (tool !== "things" && tool !== "building") drawPanel();
  }

  function drawPanel(): void {
    if (!picked) showingWall = false;
    const active = toolsHere().find((t) => t.id === tool)!;
    if (trial && tool === "pick" && !picked) {
      panel.replaceChildren(
        steps,
        hint("Only you can see this copy. It's cleared tomorrow."),
        hint("A chapter's own map maker also does doors, rooms, sounds and NPCs."),
      );
      return;
    }
    const isIdle = tool === "pick" && !picked && !inside;
    if (isIdle) drawFirstSteps();
    panel.replaceChildren(
      ...(trial || (isIdle && isGuided()) ? [steps] : []),
      ...(!isIdle && isGuided() ? [button("Back to the first steps", backToSteps, "ms-link")] : []),
      h("h2", {}, active.name),
      h("p", { className: "ms-hint" }, active.hint),
      ...toolPanel(),
    );
  }

  const steps = h("section", { className: "ms-steps" });
  const step = (text: string, isDone: boolean, go: () => void): HTMLElement => {
    const line = button(text, go, isDone ? "ms-done" : "");
    if (isDone) line.setAttribute("aria-label", `${text} (done)`);
    return h("li", {}, line);
  };

  // A browser can refuse to remember anything. Then the steps are there again next time.
  const recall = (what: string): boolean => {
    try {
      return localStorage.getItem(`${config.firstSteps}-${what}`) !== null;
    } catch {
      return false;
    }
  };
  const remember = (what: string): void => {
    try {
      localStorage.setItem(`${config.firstSteps}-${what}`, "1");
    } catch {
      // As above.
    }
  };
  const isOpen = (): boolean => wasBuilt && toOpen === null;
  let isUnguided = !config.firstSteps || isOpen() || recall("hidden");
  let hasWalked = recall("walked");
  const isGuided = (): boolean => !isUnguided;

  function backToSteps(): void {
    picked = null;
    goTo(OUTDOORS);
    setTool("pick");
  }

  function walkAround(): void {
    if (!wasBuilt) return say("Put it in the game first. Then you can walk around in it.");
    window.open(config.walk, "_blank", "noopener");
    if (config.firstSteps) remember("walked");
    hasWalked = true;
    drawPanel();
    say(
      plan === shown
        ? "It opens in a new tab. Without a character yet, you make one there first."
        : "It opens in a new tab, as it was last put in the game.",
    );
  }

  function chooseWayFrom(): void {
    const maps = config.fromMaps ?? [];
    if (!maps.length) return;
    const from = select(
      [
        { value: "", name: "Choose a map" },
        ...maps.map(({ name, leads }, index) => ({
          value: String(index),
          name: leads ? `${name} (already leads here)` : name,
        })),
      ],
      "",
      () => {},
    );
    from.required = true;
    ask(
      "Draw a way here",
      [
        field("From map", from),
        hint("Pick the map where the way should start. Then draw it there."),
      ],
      () => {
        const way = maps[Number(from.value)];
        if (way) void leadFromMap(way);
      },
      "Open map",
    );
  }

  async function leadFromMap(way: WayFromMap): Promise<void> {
    if ((isDue() || saving) && !(await keep())) return;
    if ("open" in way) return void window.location.assign(way.open);
    const form = h(
      "form",
      { method: "post", action: "/manager/maps", hidden: true },
      h("input", { name: "start", value: way.start }),
      h("input", { name: "leadTo", value: way.leadTo }),
    );
    document.body.append(form);
    form.submit();
    form.remove();
  }

  /** From an empty map to one players walk into. A tick says the map has it, whoever did it. */
  function drawFirstSteps(): void {
    if (!isGuided()) return;
    const { fromMaps = [] } = config;
    const isPainted =
      Boolean(plan.joining || plan.tracks || plan.paving) ||
      groundNames(plan.ground).some((row) => row.some((name) => name !== "Grass"));
    const leads = plan.areas.some(({ exit }) => exit?.url && placeOf(exit.url) === undefined);
    const hide = button(
      "Hide these steps",
      () => {
        remember("hidden");
        isUnguided = true;
        drawPanel();
      },
      "ms-hide",
    );
    steps.replaceChildren(
      h("h2", {}, "First steps"),
      h(
        "ol",
        {},
        step("Paint ground or a road", isPainted, () => setTool("ground")),
        step("Put up a building", plan.buildings.length > 0, () => setTool("building")),
        step("Draw a way out, and pick where it leads", leads, () => setTool("ways")),
        step("Put it in the game. Only staff can go in", wasBuilt, () => void toGame()),
        step("Walk around in it", hasWalked, walkAround),
        step("Open it to players", isOpen(), openUp),
        ...(fromMaps.length
          ? [
              step(
                "Draw a way there from another map",
                fromMaps.some(({ leads }) => leads),
                () => (isOpen() ? chooseWayFrom() : say("Open it to players first.")),
              ),
            ]
          : []),
      ),
      hide,
    );
  }

  /** What a visitor can try, each with a tick once it is done. */
  function drawSteps({ start, hasWalked }: Trial): void {
    const stands = ({ x, y }: BuildingRecord) =>
      plan.buildings.some((other) => other.x === x && other.y === y);
    const isPainted = (["ground", "joining", "tracks", "paving"] as const).some(
      (layer) => JSON.stringify(plan[layer]) !== JSON.stringify(start[layer]),
    );
    steps.replaceChildren(
      h("h2", {}, "Try this"),
      h(
        "ol",
        {},
        step("Drag a building to a new spot", !start.buildings.every(stands), () =>
          setTool("pick"),
        ),
        step("Paint a road to it", isPainted, () => setTool("ground")),
        step("Walk around in it", hasWalked, () => void walkIn(trial!)),
      ),
    );
  }

  function toolPanel(): HTMLElement[] {
    switch (tool) {
      case "ground":
        return [
          choices(
            [
              { value: "ground", name: "Ground" },
              { value: "tracks", name: "Road or path" },
              { value: "paving", name: "Paving" },
              { value: "markings", name: "Markings" },
              ...(laidNames("joining").length && !trial
                ? [{ value: "joining" as const, name: "Your own" }]
                : []),
              ...(Object.keys(gameGrounds()).length && !trial
                ? [{ value: "picture" as const, name: "Picture" }]
                : []),
            ],
            brush.layer,
            (layer) => {
              brush.layer = layer;
              drawPanel();
            },
          ),
          ...(brush.layer === "ground"
            ? [
                choices(
                  GROUNDS.map((g) => ({ value: g, name: g, swatch: GROUND_COLORS[g] })),
                  brush.ground,
                  (g) => {
                    brush.ground = g;
                    drawPanel();
                  },
                ),
              ]
            : brush.layer === "picture"
              ? groundPictures()
              : brush.layer === "markings"
                ? markingFields()
                : overlayFields(brush.layer)),
          ...(isLaidOut()
            ? []
            : [
                choices(
                  [
                    { value: "brush", name: "Brush" },
                    { value: "rect", name: "Rectangle" },
                  ],
                  brush.shape,
                  (shape) => {
                    brush.shape = shape;
                    drawPanel();
                  },
                ),
                brush.shape === "brush"
                  ? slider(
                      "Width",
                      { min: 1, max: 15, value: brush.size },
                      (v) => (brush.size = v),
                      tiles,
                    )
                  : h("p", { className: "ms-hint" }, "Drag out the area to fill."),
              ]),
        ];
      case "trees":
        return [
          choices(
            [
              { value: "plant", name: "Plant" },
              { value: "clear", name: "Clear" },
            ],
            brush.clear ? "clear" : "plant",
            (mode) => {
              brush.clear = mode === "clear";
              drawPanel();
            },
          ),
          ...(brush.clear
            ? []
            : [
                field(
                  "Kind",
                  select(
                    Object.entries(WOODS).map(([value, wood]) => ({ value, name: wood.label })),
                    brush.wood,
                    (wood) => (brush.wood = wood as Wood),
                  ),
                ),
                slider(
                  "How thick",
                  { min: 1, max: 5, value: brush.thick },
                  (v) => (brush.thick = v),
                  (v) => ["", "Sparse", "Thin", "Normal", "Thick", "Dense"][v]!,
                ),
              ]),
          slider(
            "Brush",
            { min: 3, max: 30, value: brush.treeSize },
            (v) => (brush.treeSize = v),
            tiles,
          ),
        ];
      case "erase":
        return [
          hint(
            inside
              ? "Wall floor up again with Floor and walls."
              : "Take up a path or paving with Ground.",
          ),
          hint("To remove a way, a door or a zone, select it and press Delete."),
        ];
      case "building":
        return [
          shapeShelf(),
          ...(draftHas.length
            ? [
                hint(`Comes with ${thingsOn(draftHas)} on it.`),
                button("Leave them out", () => {
                  draftHas = [];
                  drawPanel();
                }),
              ]
            : []),
          ...buildingForm(
            draft,
            (next) => {
              const alone = { ...plan, buildings: [draft], pieces: draftHas };
              // On another kind of building there is no telling where they go.
              draftHas = next.kind === draft.kind ? changeBuilding(alone, 0, next).pieces : [];
              draft = next;
              drawPanel();
              paint();
            },
            (next) => validateBuildingRecord(next) ?? assemblyFault(next),
          ),
        ];
      case "things":
        return [shelf()];
      case "wall":
        return [
          choices(
            [
              { value: "wall", name: "Wall" },
              { value: "open", name: "Open gate" },
              { value: "shut", name: "Shut gate" },
              { value: "fence", name: "Fence" },
              { value: "gap", name: "Gap in a fence" },
            ],
            wall.mode,
            (mode) => {
              wall.mode = mode;
              drawPanel();
            },
          ),
          ...(wall.mode === "fence"
            ? [
                field(
                  "Kind",
                  select(
                    FENCES.map(({ id, name }) => ({ value: id, name })),
                    wall.fence,
                    (id) => (wall.fence = id),
                  ),
                ),
              ]
            : []),
          hint(
            {
              wall: "A stretch drawn on from another joins it.",
              open: "Click a wall. In a side wall the gate gets a porch.",
              shut: "Click a wall. In a side wall the gate gets a porch.",
              fence: "Lines of the same kind that meet join up.",
              gap: "Click the tile of a fence to leave out.",
            }[wall.mode],
          ),
        ];
      case "deck":
        return [
          choices(
            [
              { value: "deck", name: "Plank deck" },
              { value: "rock", name: "Rock" },
              { value: "closed", name: "Closed ground" },
            ],
            slab.kind,
            (kind) => {
              slab.kind = kind;
              drawPanel();
            },
          ),
          h(
            "p",
            { className: "ms-hint" },
            {
              deck: "People can walk on a deck, also over water.",
              rock: "Nobody can walk over a rock. Select it afterwards to give it a cave mouth.",
              closed:
                "Nobody can walk here, and the game shows nothing: for the ground behind a row of buildings.",
            }[slab.kind],
          ),
        ];
      case "cross":
        return [
          choices(CROSSING_CHOICES, crossing.kind, (kind) => {
            Object.assign(crossing, { kind, first: null });
            drawPanel();
            paint();
          }),
          hint(
            {
              ladder: "It goes straight up a cliff or a wall, in one column of tiles.",
              zipline: "A quick ride along a cable, over whatever is below.",
              rope: "People go along it hand over hand. In one column of tiles it hangs straight down.",
              rubble:
                "Stones fill the tiles between, and people climb over them. From roof to roof they jump.",
            }[crossing.kind],
          ),
          hint("An end on a roof people can walk on is up on that roof."),
        ];
      case "npcs":
        return npcPanel();
      case "zones":
        return zonePanel();
      case "ways":
      case "pick": {
        if (pickedNpc) return npcPanel();
        const room = roomIn(plan);
        if (room) return picked ? pickedInRoom(room, picked as RoomPicked) : roomPanel(room);
        return picked ? pickedPanel(picked as Picked) : overview();
      }
      case "floor": {
        const room = roomIn(plan)!;
        return [
          choices(
            [
              { value: "lay", name: "Floor" },
              { value: "fill", name: "Wall up" },
            ],
            floor.lay ? "lay" : "fill",
            (mode) => {
              floor.lay = mode === "lay";
              drawPanel();
            },
          ),
          h(
            "p",
            { className: "ms-hint" },
            "Two rooms side by side need two tiles of wall between them, and one room above another needs three. Join them with a strip of floor.",
          ),
          ...(floor.lay
            ? [
                field(
                  "What to lay",
                  select(
                    [
                      { value: "", name: "The room's own floor" },
                      ...roomFloorChoices(gameRoomMaterials())
                        .filter(({ id }) => id !== room.floor)
                        .map((choice) => ({ value: choice.id, name: roomFloorName(choice) })),
                    ],
                    floor.name === room.floor ? "" : floor.name,
                    (name) => (floor.name = name),
                  ),
                ),
              ]
            : []),
          ...finishes(room),
        ];
      }
      case "rugs":
        return [
          rugSwatches(rug.color, (color) => (rug.color = color)),
          ...others("More to drag out", ({ class: kind }) => kind === "ground-decal"),
        ];
      case "tables":
        return [
          choices(
            [
              { value: "bare", name: "Bare wood" },
              { value: "cloth", name: "Tablecloth" },
            ],
            table.cloth ? "cloth" : "bare",
            (kind) => {
              table.cloth = kind === "cloth";
              drawPanel();
            },
          ),
          h("p", { className: "ms-hint" }, "Put things on it with Things: they stand on its top."),
          ...others("More to drag out", ({ class: kind }) => kind === "prop"),
        ];
      case "start":
        return [
          h("p", {}, `${plan.spawn.length} arrival ${plan.spawn.length === 1 ? "tile" : "tiles"}.`),
        ];
    }
  }

  // ---- the game's characters ----
  /** A page of its own in a new tab: this one may hold a map that is not saved. */
  const opens = (url: string, text: string, className = "ms-button"): HTMLElement =>
    h("a", { href: url, target: "_blank", rel: "noopener", className }, text);

  function npcPanel(): HTMLElement[] {
    const npc = town.npcs.find(({ key }) => key === pickedNpc);
    if (npc) {
      const { spots, change } = npc;
      return [
        h("h3", {}, npc.name),
        h(
          "p",
          { className: "ms-facts" },
          `${npc.onDuty ? "On duty" : "Off duty: players don't see them"}. ${
            spots.length ? count(spots.length, "spot", "spots") : "No spots to show"
          }.`,
        ),
        h(
          "p",
          { className: "ms-hint" },
          change
            ? "What they do opens in a new tab. Come back here to see it on the map."
            : "What they do can't be changed from here.",
        ),
        ...(change ? [opens(change, "Change what they do", "ms-button ms-main")] : []),
        opens(npc.page, "Their own page"),
        button(
          "Everybody here",
          () => {
            pickedNpc = null;
            setTool("npcs");
          },
          "ms-link",
        ),
      ];
    }
    const living = npcsHere();
    return [
      ...newNpc(),
      h("h3", {}, inside ? "In this room" : "Outdoors"),
      ...(living.length
        ? living.map((one) =>
            button(
              one.onDuty ? one.name : `${one.name} (off duty)`,
              () => {
                pickedNpc = one.key;
                npcSpot = null;
                if (one.spots[0]) centreOn(one.spots[0]);
                drawPanel();
                paint();
              },
              "ms-link",
            ),
          )
        : [h("p", { className: "ms-hint" }, "Nobody yet.")]),
    ];
  }

  function newNpc(): HTMLElement[] {
    const hint = (text: string) => [h("p", { className: "ms-hint" }, text)];
    if (!town.add) return hint("Only GMs can add NPCs.");
    const path = town.places[inside];
    // They are put on the ground the game has, so that has to be this ground.
    if (!path || plan !== shown) {
      return hint(
        "NPCs live on the map as it is in the game. Put this one in the game first, then add them.",
      );
    }
    if (!npcSpot) return hint("Click the spot where somebody new should stand.");
    if (shutIn(inside)(npcSpot.x, npcSpot.y)) return hint("Nobody can stand there. Pick another.");
    const by = gameOffset(plan, inside);
    const at = `${npcSpot.x + by.x},${npcSpot.y + by.y}`;
    return [
      opens(
        `${town.add}?${new URLSearchParams({ room: path, at })}`,
        "Add an NPC here",
        "ms-button ms-main",
      ),
      ...hint("Opens in a new tab, with this spot filled in."),
    ];
  }

  /** Ask the game who is about. What was known stays if it does not answer. */
  async function meet(): Promise<void> {
    if (!config.npcs) return;
    try {
      const response = await fetch(config.npcs);
      if (!response.ok) return;
      town = (await response.json()) as MapNpcs;
    } catch {
      return;
    }
    // Whoever was just added stands where they were put: show them.
    const added = npcSpot && npcsHere().find(({ spots: [home] }) => home && isAt(home, npcSpot!));
    if (added) {
      pickedNpc = added.key;
      npcSpot = null;
    }
    settle();
    if (tool === "npcs" || pickedNpc) drawPanel();
  }

  const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  const tiles = (n: number): string => count(n, "tile", "tiles");

  /** Nothing selected: the map itself. */
  function overview(): HTMLElement[] {
    const name = h("input", {
      type: "text",
      name: "map-name",
      value: plan.name,
      maxLength: 60,
    });
    name.addEventListener("change", () => edit({ ...plan, name: name.value.trim() }));
    const about = h("textarea", { value: plan.description, rows: 4, maxLength: 400 });
    about.addEventListener("change", () => edit({ ...plan, description: about.value.trim() }));
    return [
      ...(wasBuilt && !isGuided()
        ? [
            ...(config.walk ? [button("Walk around in it", walkAround)] : []),
            ...(config.fromMaps?.length
              ? [button("Draw a way there from another map", chooseWayFrom)]
              : []),
          ]
        : []),
      field("Name", name),
      field("What players are told about it", about),
      h("p", { className: "ms-facts" }, `${plan.width} by ${plan.height} tiles`),
      ...(autosaves && plan !== opened
        ? [
            button(
              "Go back to how it was when you opened it",
              () => {
                if (edit(opened)) say("It is as you opened it. Undo brings your changes back.");
                drawPanel();
              },
              "ms-link",
            ),
          ]
        : []),
      h(
        "p",
        { className: "ms-facts" },
        [
          count(plan.buildings.length, "building", "buildings"),
          count(plan.pieces.length, "tree or thing", "trees and things"),
          count(plan.areas.filter((area) => area.exit).length, "way out", "ways out"),
        ].join(", "),
      ),
      h("h3", {}, "Rooms inside"),
      ...(plan.rooms.length
        ? plan.rooms.map((room) => button(room.name, () => goTo(room.key), "ms-link"))
        : [h("p", { className: "ms-hint" }, "Select a building with a door to give it one.")]),
      button("New room", () => newRoom()),
    ];
  }

  // ---- rooms ----
  /** Where on its sheet the plain middle of a painted floor or rug is. */
  function wangArt(pack: TilesetPack, set: string, color: number): SwatchArt {
    const tile = pack.wangSets
      .find((candidate) => candidate.name === set)!
      .tiles.find(({ wangId }) => [1, 3, 5, 7].every((corner) => wangId[corner] === color))!;
    return {
      sheet: pack.name,
      x: tile.tileId % pack.columns,
      y: Math.floor(tile.tileId / pack.columns),
    };
  }
  /** One tile of ground with its edge all round: many a wall's top is as black as the next. */
  function patchArt(pack: TilesetPack, set: string): { art: SwatchArt; patch?: SwatchArt[] } {
    const { tiles } = pack.wangSets.find((candidate) => candidate.name === set)!;
    const at = (isIt: (wangId: number[]) => boolean): SwatchArt => {
      const { tileId } = tiles.find(({ wangId }) => isIt(wangId))!;
      return { sheet: pack.name, x: tileId % pack.columns, y: Math.floor(tileId / pack.columns) };
    };
    if (fillsTiles(set)) return { art: at((wangId) => !wangId.includes(1)) };
    const patch = [3, 5, 1, 7].map((only) =>
      at((wangId) => [1, 3, 5, 7].every((corner) => (wangId[corner] === 1) === (corner === only))),
    );
    return { art: patch[0]!, patch };
  }
  const ownMaterialArt = (id: string): SwatchArt =>
    gameMaterialSwatch(id, { grounds: gameGrounds(), joining: gameJoining() });
  const roomFloorName = (choice: RoomFloorChoice): string =>
    choice.kind === "builtin"
      ? plain(choice.id)
      : Object.hasOwn(given, choice.id)
        ? given[choice.id]!
        : choice.name;
  const floorArt = (choice: RoomFloorChoice): SwatchArt => {
    if (choice.kind === "game") return ownMaterialArt(choice.ground);
    if (choice.id === BOARDS) return { sheet: PACK_LPCT_FLOORS.pack.name, x: 6, y: 38 };
    const { wangSet, color } = floorMaterial(choice.id);
    return wangArt(PACK_LPCT_BRICKS.pack, wangSet, color);
  };

  /** A grid of pictures to pick one from. */
  function swatches<T extends string | number>(
    options: readonly {
      value: T;
      name: string;
      art: SwatchArt;
      under?: SwatchArt;
      /** Instead of `art`: four tiles, of which the middle shows. */
      patch?: readonly SwatchArt[];
      /** The ceiling above its matching wall face, shown as one finish. */
      pair?: readonly [SwatchArt, SwatchArt];
    }[],
    value: T,
    change: (value: T) => void,
  ): HTMLElement {
    const grid = h("div", { className: "ms-shelf ms-swatches" });
    for (const option of options) {
      const el = h("button", { type: "button", title: option.name });
      el.setAttribute("aria-label", option.name);
      el.setAttribute("aria-pressed", String(option.value === value));
      el.dataset.value = String(option.value);
      const tile = h("canvas", { width: TILE, height: TILE });
      const { patch, pair } = option;
      const layers = patch ?? pair ?? [...(option.under ? [option.under] : []), option.art];
      void Promise.all(layers.map(({ sheet }) => view.sheet(sheet))).then((sheets) => {
        const pitch = TILE + 2 * (config.gutter ?? 0);
        const from = (at: number) => at * pitch + (config.gutter ?? 0);
        const c = tile.getContext("2d")!;
        c.imageSmoothingEnabled = false;
        layers.forEach(({ x, y }, i) => {
          if (pair) {
            c.drawImage(
              sheets[i]!,
              from(x),
              from(y),
              TILE,
              TILE,
              0,
              (i * TILE) / 2,
              TILE,
              TILE / 2,
            );
            return;
          }
          const at = (step: number) => (patch ? step * TILE - TILE / 2 : 0);
          if (patch) c.setTransform(0.8, 0, 0, 0.8, TILE * 0.1, TILE * 0.1);
          c.drawImage(
            ...([sheets[i]!, from(x), from(y), TILE, TILE] as const),
            ...([at(i % 2), at(i >> 1), TILE, TILE] as const),
          );
        });
      });
      el.append(tile);
      el.addEventListener("click", () => {
        grid
          .querySelectorAll("[aria-pressed=true]")
          .forEach((b) => b.setAttribute("aria-pressed", "false"));
        el.setAttribute("aria-pressed", "true");
        change(option.value);
      });
      grid.append(el);
    }
    return grid;
  }

  /** The game's own ground on one shelf, and the list of shelves when there are several. */
  function onShelf(names: readonly string[]): { names: readonly string[]; pick: HTMLElement[] } {
    const shelfOf = (name: string) => groundShelf(name) ?? "This game";
    const shelves = [...new Set(names.map(shelfOf))];
    if (shelves.length < 2) return { names, pick: [] };
    if (!shelves.includes(brush.shelf)) brush.shelf = shelves[0]!;
    const pick = select(
      shelves.map((name) => ({ value: name, name })),
      brush.shelf,
      (value) => {
        brush.shelf = value;
        drawPanel();
      },
    );
    pick.setAttribute("aria-label", "Shelf");
    return { names: names.filter((name) => shelfOf(name) === brush.shelf), pick: [pick] };
  }

  /** The game's own pictures of ground, to pick one from. */
  function groundPictures(): HTMLElement[] {
    const grid = h("div", { className: "ms-shelf" });
    const { names, pick } = onShelf(Object.keys(gameGrounds()));
    for (const name of names) {
      const art = gameGrounds()[name]!;
      const el = h("button", { type: "button", title: plain(name) }, artCanvas(art, 60));
      el.setAttribute("aria-label", plain(name));
      el.setAttribute("aria-pressed", String(name === brush.picture));
      el.addEventListener("click", () => {
        brush.picture = name;
        drawPanel();
      });
      grid.append(el);
    }
    return [
      hint("Click to put it down, or drag to fill an area with it."),
      ...pick,
      grid,
      hint(
        "It only shows. The ground painted under it says where the water is, and Closed ground where nobody walks.",
      ),
    ];
  }

  /** The path or the paving to lay over the ground, or to take up. */
  function overlayFields(layer: Laid): HTMLElement[] {
    const { names, pick } =
      layer === "joining" ? onShelf(laidNames(layer)) : { names: laidNames(layer), pick: [] };
    return [
      choices(
        [
          { value: "lay", name: "Lay" },
          { value: "lift", name: "Take up" },
        ],
        brush.lift ? "lift" : "lay",
        (mode) => {
          brush.lift = mode === "lift";
          drawPanel();
        },
      ),
      ...(brush.lift
        ? []
        : [
            ...pick,
            swatches(
              names.map((name) => {
                const { pack, set, color } = overlayArt(layer, name);
                return {
                  value: name,
                  name: plain(name),
                  ...(layer === "joining"
                    ? patchArt(pack, set)
                    : { art: wangArt(pack, set, color) }),
                };
              }),
              brush[layer],
              (name) => (brush[layer] = name),
            ),
            ...(layer === "paving"
              ? [hint("A sidewalk laid against asphalt gets its curb by itself.")]
              : []),
            ...(layer === "joining"
              ? [
                  hint(
                    "From your own sheets. It joins up at its edges, and lies under roads and paving.",
                  ),
                ]
              : []),
          ]),
    ];
  }

  /** What can be painted on a road. */
  function markingFields(): HTMLElement[] {
    const sheet = PACK_CITY_STREETS.pack;
    const at = (tile: number): SwatchArt => ({
      sheet: sheet.name,
      x: tile % sheet.columns,
      y: Math.floor(tile / sheet.columns),
    });
    const road = overlayArt("tracks", "Asphalt_Dark");
    const under = wangArt(road.pack, road.set, road.color);
    const tileOf: Record<string, number> = {
      "line-white": markingLineTile("white", 10),
      "line-yellow": markingLineTile("yellow", 10),
      "dashes-white": MARKING_TILES.whiteDashEastWest,
      "dashes-yellow": MARKING_TILES.yellowDashEastWest,
    };
    return [
      swatches(
        [
          ...MARKINGS.filter(({ line }) => line).map(({ id, name }) => ({
            value: id,
            name,
            art: at(tileOf[id]!),
            under,
          })),
          {
            value: CROSSWALK,
            name: "Crosswalk",
            art: at(MARKING_TILES.crossingNorthSouth),
            under,
          },
        ],
        brush.marking,
        (kind) => {
          brush.marking = kind;
          drawPanel();
        },
      ),
      hint(
        brush.marking === CROSSWALK
          ? "Drag it over the road, longest the way people walk."
          : "Drag a straight line. Lines of one color that meet join up.",
      ),
    ];
  }

  const rugSwatches = (value: number, change: (color: number) => void): HTMLElement =>
    swatches(
      Array.from({ length: ROOM_RUGS }, (_, i) => ({
        value: i + 1,
        name: `Rug ${i + 1}`,
        art: wangArt(PACK_LPCT_FLOORS.pack, "Rugs", i + 1),
      })),
      value,
      change,
    );

  /** Things that are dragged out too. They are with the other things. */
  function others(name: string, isKind: (art: Prefab) => boolean): HTMLElement[] {
    const names = oneOfEach(
      thingShelves
        .flatMap(({ pieces }) => pieces)
        .filter((one) => {
          const art = PIECES[one]!;
          return art.stretch && isKind(art) && !missing.has(art.pack);
        }),
      groupOf,
    );
    if (!names.length) return [];
    const list = h("div", { className: "ms-shelf" });
    for (const one of names) {
      const el = h("button", { type: "button", title: called(one) }, picture(one, 60));
      el.setAttribute("aria-label", called(one));
      el.addEventListener("click", () => {
        things.prefab = one;
        setTool("things");
      });
      list.append(el);
    }
    return [h("p", { className: "ms-facts" }, name), list];
  }

  /** What a room's walls and floor are made of. */
  function finishes(room: RoomPlan): HTMLElement[] {
    const floors = roomFloorChoices(gameRoomMaterials());
    const walls = roomWallChoices(gameRoomMaterials());
    const selectedFloor = floors.find(({ id }) => id === room.floor);
    const choose = (kind: "floor" | "walls", value: string) => {
      edit(inRoom((now) => ({ ...now, [kind]: value })));
      drawPanel();
      panel
        .querySelector<HTMLElement>(
          `[data-room-finish="${kind}"] [data-value="${CSS.escape(value)}"]`,
        )
        ?.focus({ preventScroll: true });
    };
    const wallSwatches = swatches(
      walls.map((choice) => ({
        value: choice.id,
        name: choice.name,
        ...(choice.kind === "game"
          ? {
              art: ownMaterialArt(choice.face),
              pair: [ownMaterialArt(choice.ceiling), ownMaterialArt(choice.face)] as const,
            }
          : { art: wangArt(PACK_LPCT_WALLS.pack, "Walls", choice.material.wallsColor) }),
      })),
      room.walls,
      (walls) => choose("walls", walls),
    );
    wallSwatches.dataset.roomFinish = "walls";
    const floorSwatches = swatches(
      floors.map((choice) => ({
        value: choice.id,
        name: roomFloorName(choice),
        art: floorArt(choice),
      })),
      room.floor,
      (floor) => choose("floor", floor),
    );
    floorSwatches.dataset.roomFinish = "floor";
    return [
      h(
        "p",
        { className: "ms-facts" },
        `Walls: ${walls.find(({ id }) => id === room.walls)?.name ?? room.walls}`,
      ),
      wallSwatches,
      h(
        "p",
        { className: "ms-facts" },
        `Floor: ${selectedFloor ? roomFloorName(selectedFloor) : room.floor}`,
      ),
      floorSwatches,
    ];
  }

  function sized(value: number, limit: { min: number; max: number }): HTMLInputElement {
    return h("input", {
      type: "number",
      min: String(limit.min),
      max: String(limit.max),
      value: String(value),
      required: true,
    });
  }

  /** Nothing selected in a room: the room itself. */
  function roomPanel(room: RoomPlan): HTMLElement[] {
    const name = h("input", { type: "text", value: room.name, maxLength: 80 });
    name.addEventListener("change", () => {
      const next = name.value.trim();
      if (next) edit(inRoom((now) => ({ ...now, name: next })));
      else name.value = room.name;
    });
    const about = h("textarea", { value: room.description, rows: 3, maxLength: 400 });
    about.addEventListener("change", () =>
      edit(inRoom((now) => ({ ...now, description: about.value.trim() }))),
    );
    const [across, down] = [sized(room.width, ROOM_SIZE), sized(room.height, ROOM_SIZE)];
    const resize = () => {
      if (!across.checkValidity() || !down.checkValidity()) {
        say(`A room is ${ROOM_SIZE.min} to ${ROOM_SIZE.max} tiles each way.`, true);
      } else {
        const next = resizeRoom(roomIn(plan)!, Number(across.value), Number(down.value));
        if (!next) say("Something stands where the room would end. Move it first.", true);
        else if (edit(inRoom(() => next))) fit();
      }
      drawPanel();
    };
    across.addEventListener("change", resize);
    down.addEventListener("change", resize);
    return [
      field("Name", name),
      field("What players are told about it", about),
      h("div", { className: "ms-pair" }, field("Tiles across", across), field("Tiles down", down)),
      ...finishes(room),
      ...(room.areas.some(({ claim }) => claim)
        ? [
            field(
              "What players can claim here",
              select(
                [
                  { value: "home", name: "A home" },
                  { value: "shop", name: "A shop" },
                ],
                room.plot ?? "home",
                (plot) => edit(inRoom((now) => ({ ...now, plot: plot as "home" | "shop" }))),
              ),
            ),
          ]
        : []),
      button(
        "Remove this room",
        () => {
          const next = removeRoom(plan, room.key);
          goTo(OUTDOORS);
          edit(next);
          drawPanel();
        },
        "ms-button ms-danger",
      ),
    ];
  }

  function pickedInRoom(room: RoomPlan, what: RoomPicked): HTMLElement[] {
    const remove = removeButton(what);
    switch (what.kind) {
      case "piece":
        return [...piecePanel(room.pieces[what.index]!), remove];
      case "area":
        return [...areaForm(what.index), remove];
      case "rug":
        return [
          rugSwatches(room.rugs[what.index]!.color, (color) =>
            edit(
              inRoom((now) => ({
                ...now,
                rugs: now.rugs.map((one, i) => (i === what.index ? { ...one, color } : one)),
              })),
            ),
          ),
          copyButton(what),
          remove,
        ];
      case "table":
        return [
          h("p", {}, "Table. What stands on it goes where it goes."),
          copyButton(what),
          remove,
        ];
      case "door": {
        const { door } = room;
        const change = (next: RoomPlan["door"]) => {
          edit(inRoom((now) => ({ ...now, door: next })));
          drawPanel();
        };
        const { exit, ...bare } = door;
        const { stairs, ...flat } = door;
        return [
          h("p", {}, "The room's own door. Drag it along the wall."),
          slider(
            "Width",
            { min: 1, max: 4, value: door.w },
            (w) => {
              const x = Math.min(door.x, room.width - 1 - w);
              edit(inRoom((now) => ({ ...now, door: { ...flat, x, w } })));
            },
            tiles,
            drawPanel,
          ),
          choices(
            [
              { value: "own", name: "Out by its building" },
              { value: "other", name: "Somewhere else" },
            ],
            exit ? "other" : "own",
            (kind) => change(kind === "own" ? bare : { ...bare, exit: { url: "" } }),
          ),
          ...(door.w === 2
            ? [
                tick("Stairs up, not a doormat", Boolean(stairs), (on) =>
                  change(on ? { ...flat, stairs: true } : flat),
                ),
              ]
            : []),
          ...(exit ? wayFields(exit, (next) => change({ ...bare, exit: next })) : []),
        ];
      }
    }
  }

  function newRoom(door?: PlanRect): void {
    if (plan.rooms.length >= MAX_ROOMS) {
      say(`A map has at most ${MAX_ROOMS} rooms.`, true);
      return;
    }
    const name = h("input", { type: "text", value: "", maxLength: 80, required: true });
    const [across, down] = [sized(18, ROOM_SIZE), sized(12, ROOM_SIZE)];
    const look = select(LOOKS, LOOKS[0].value, () => {});
    ask(
      "New room",
      [
        field("Name", name),
        field("Tiles across", across),
        field("Tiles down", down),
        field("Built of", look),
        h(
          "p",
          { className: "ms-hint" },
          door
            ? "Players walk in by the building's door, and come out in front of it."
            : "Draw a way out somewhere that leads here, or nobody can get in.",
        ),
      ],
      () => {
        const { walls, floor: floorName } = LOOKS.find(({ value }) => value === look.value)!;
        const room = blankRoom({
          key: freeRoomKey(plan, name.value),
          name: name.value.trim(),
          width: Number(across.value),
          height: Number(down.value),
          walls,
          floor: floorName,
          doorWidth: door?.w ?? 2,
        });
        if (edit(addRoom(plan, room, door))) goTo(room.key);
      },
    );
  }

  /** For what has no "Place another like it". */
  const copyButton = (what: Picked | RoomPicked): HTMLButtonElement =>
    button("Make a copy", () => {
      if (copy(what)) paste(null);
    });

  const removeButton = (what: Picked | RoomPicked): HTMLButtonElement =>
    button(
      "Remove",
      () => {
        edit(removed(what));
        picked = null;
        drawPanel();
        paint();
      },
      "ms-button ms-danger",
    );

  /** The gate hung last, with the tall posts it had. */
  const withPosts = (next: MapPlan): MapPlan => ({
    ...next,
    wall: {
      ...next.wall,
      gates: next.wall.gates.map((gate, i, all) =>
        i === all.length - 1 ? { ...gate, posts: true } : gate,
      ),
    },
  });

  function changePiece(piece: PlanPiece, next: PlanPiece): void {
    edit(amend({ pieces: here().pieces.map((one) => (one === piece ? next : one)) }));
    drawPanel();
  }

  /** What holds up a thing that is on a building. */
  function holderOf({ over, on, anchor }: PlanPiece): HTMLElement[] {
    if (inside || anchor === undefined || (on && !over)) return [];
    return [hint("It is on a building and moves with it.")];
  }

  /** Outdoors a thing can stand on, under or against another. */
  function standingOf(piece: PlanPiece): HTMLElement[] {
    if (inside || piece.over || (piece.anchor !== undefined && !piece.on)) return [];
    if (!piece.on && !standWith(plan, piece)) return [];
    return [
      tick("Stands on or under what is here", Boolean(piece.on), () =>
        changePiece(piece, standWith(plan, piece)!),
      ),
    ];
  }

  /** Small things on others, and what hangs on a wall, are never in the way. */
  function passable(piece: PlanPiece): HTMLElement[] {
    const { class: kind, h: tall } = PIECES[piece.prefab]!;
    const flat = kind === "ground-decal" || (piece.on ? inside || tall === 1 : false);
    if (flat || piece.over || (piece.anchor !== undefined && !piece.on)) return [];
    const { walk, ...solid } = piece;
    return [
      tick("People can walk through it", Boolean(walk), (on) =>
        changePiece(piece, on ? { ...solid, walk: true } : solid),
      ),
    ];
  }

  /** How large it is, for one that stretches: as far as there is room for on the map. */
  function sizing(piece: PlanPiece): HTMLElement[] {
    const { x, y, w, h: tall } = pieceBox(piece);
    const { width, height } = here();
    const { index } = picked!;
    const long = (name: string, way: "across" | "down", now: number, room: number) => {
      const sizes = stretchSizes(PIECES[piece.prefab]!, way).filter((size) => size <= room);
      if (sizes.length < 2) return [];
      const [min, next] = sizes as [number, number];
      const range = { min, max: sizes.at(-1)!, step: next - min, value: now };
      let from: MapPlan | undefined;
      const change = (size: number) => {
        // Every step of the slider makes another of it, and one undo takes back the whole drag.
        const { pieces } = here();
        const to = way === "across" ? { w: size } : { h: size };
        const resized = resizePiece(pieces, pieces[index]!, to);
        if (resized) {
          if (from && past.at(-1) === from) past.pop();
          from ??= plan;
          message = null;
          edit(amend({ pieces: resized }), from);
          drawStatus();
        } else say("Something stands on the part that would go. Move it first.", true);
      };
      return [slider(name, range, change, tiles, drawPanel)];
    };
    return [...long("Across", "across", w, width - x), ...long("Down", "down", tall, height - y)];
  }

  /** The same thing in another look, or facing another way, where it stands. */
  function turnedInto(piece: PlanPiece, prefab: string): PlanPiece {
    const { w, h: tall, ...rest } = piece;
    const { class: kind, stretch } = PIECES[prefab]!;
    const size = {
      ...(w !== undefined && stretch?.across ? { w } : {}),
      ...(tall !== undefined && stretch?.down ? { h: tall } : {}),
    };
    if (kind !== PIECES[piece.prefab]!.class) {
      return newPiece({ prefab, x: piece.x, y: piece.y, ...size });
    }
    return { ...rest, prefab, ...size };
  }

  const lookName = ({ name }: Look): string =>
    /^\d+$/u.test(name) ? `Number ${name}` : name || "Plain";

  /** All the ways round, gray where the look isn't drawn. One that lies across lights two of them. */
  function facings(
    { props }: Look,
    lies: boolean,
    prefab: string,
    change: (prefab: string) => void,
  ): HTMLElement[] {
    const now = props.find(({ prop }) => prop === prefab)!;
    const ways = props.map((one) => ({ ...one, ...wayOf(one.facing, props, lies) }));
    const grid = h("div", { className: "ms-facings", role: "group" });
    grid.setAttribute("aria-label", "Facing");
    AROUND.forEach((row, y) => {
      row.forEach((facing, x) => {
        if (!facing) return;
        const one = ways.find(({ arrows }) => arrows.includes(facing));
        const name = one ? one.name : `${FACINGS[facing]}: not drawn`;
        const arrow = icon(ARROW_UP);
        arrow.style.transform = `rotate(${turnOf(x - 1, y - 1)}deg)`;
        const el = h("button", { type: "button", title: name, disabled: !one }, arrow);
        el.style.gridArea = `${y + 1} / ${x + 1}`;
        el.setAttribute("aria-label", name);
        if (one) {
          el.setAttribute("aria-pressed", String(one.prop === prefab));
          el.addEventListener("click", () => change(one.prop));
        }
        grid.append(el);
      });
    });
    const words = ways.filter(({ arrows }) => !arrows.length);
    const said = ways.find(({ prop }) => prop === now.prop)!;
    return [
      h("p", { className: "ms-facts" }, `${said.lies ? "Lies" : "Facing"}: ${said.name}`),
      grid,
      ...(words.length
        ? [
            choices(
              words.map(({ prop, name }) => ({ value: prop, name })),
              prefab,
              change,
            ),
          ]
        : []),
    ];
  }

  /** The other looks of a thing, and the ways this look faces. */
  function variants(prefab: string, change: (prefab: string) => void): HTMLElement[] {
    const looks = looksOf(prefab, sameThing(prefab), groupOf).flatMap((look) => {
      const props = look.props.filter(({ prop }) => !missing.has(PIECES[prop]!.pack));
      return props.length ? [{ ...look, props }] : [];
    });
    const now = looks.find(({ props }) => props.some(({ prop }) => prop === prefab));
    if (!now) return [];
    const { facing } = now.props.find(({ prop }) => prop === prefab)!;
    const list = h("div", { className: "ms-shelf ms-looks", role: "group" });
    list.setAttribute("aria-label", "Looks");
    for (const look of looks) {
      const prop = facingLike(look, facing);
      const name = lookName(look);
      const el = h("button", { type: "button", title: name }, picture(prop, 46));
      el.setAttribute("aria-label", name);
      el.setAttribute("aria-pressed", String(look === now));
      el.addEventListener("click", () => change(prop));
      list.append(el);
    }
    requestAnimationFrame(() => {
      const el = list.querySelector<HTMLElement>("[aria-pressed=true]");
      if (!el || !list.isConnected) return;
      const end = el.offsetTop + el.offsetHeight;
      if (end > list.scrollTop + list.clientHeight) list.scrollTop = end - list.clientHeight;
    });
    return [
      ...(looks.length > 1
        ? [h("p", { className: "ms-facts" }, `Look: ${lookName(now)}`), list]
        : []),
      ...(looks.some(({ props }) => props.length > 1)
        ? facings(now, liesOnly(looks), prefab, change)
        : []),
    ];
  }

  /** Draws these again after a choice, with the keyboard and the list where they were. */
  function keepingPlace(place: HTMLElement, draw: () => void): void {
    const at = [...place.querySelectorAll("button")].indexOf(
      document.activeElement as HTMLButtonElement,
    );
    const down = place.querySelector(".ms-looks")?.scrollTop ?? 0;
    draw();
    const list = place.querySelector(".ms-looks");
    if (list) list.scrollTop = down;
    if (at >= 0) place.querySelectorAll("button")[at]?.focus({ preventScroll: true });
  }

  const piecePanel = (piece: PlanPiece): HTMLElement[] => [
    h("div", { className: "ms-picture" }, artCanvas(artOf(piece)!, 96)),
    h("p", {}, called(piece.prefab)),
    ...variants(piece.prefab, (prefab) =>
      keepingPlace(panel, () => changePiece(piece, turnedInto(piece, prefab))),
    ),
    ...sizing(piece),
    ...holderOf(piece),
    ...standingOf(piece),
    ...passable(piece),
    button("Place another like it", () => {
      things.prefab = piece.prefab;
      setTool("things");
    }),
  ];

  /** A house's doors: the rooms behind them, and a room for one without. */
  function insideOf(house: House): HTMLElement[] {
    const rooms = doorsOfBuilding(plan, house).flatMap(({ way }) => {
      const key = way?.exit && placeOf(way.exit.url);
      return plan.rooms.filter((room) => room.key === key);
    });
    const free = freeDoor(plan, house);
    return [
      ...rooms.map((room) => button(`Go inside: ${room.name}`, () => goTo(room.key))),
      ...(free ? [button("Make a room inside", () => newRoom(free))] : []),
    ];
  }

  function pickedPanel(what: Picked): HTMLElement[] {
    const remove = removeButton(what);
    switch (what.kind) {
      case "building": {
        const now = plan.buildings[what.index]!;
        return [
          ...(trial ? [] : insideOf(now)),
          ...buildingForm(
            now,
            (next) => {
              const reason = buildingRefusal(next, what.index);
              if (reason) say(sentence(reason), true);
              else {
                message = null;
                edit(changeBuilding(plan, what.index, next));
                drawStatus();
              }
              drawPanel();
              paint();
            },
            (next) => buildingRefusal(next, what.index),
          ),
          button("Place another like it", () => {
            setDraft(shapeOf(plan, what.index));
            setTool("building");
          }),
          ...(config.saveShape
            ? [button("Save as a shape", () => askShape(shapeOf(plan, what.index)))]
            : []),
          remove,
        ];
      }
      case "piece":
        return [
          ...(trial ? [] : insideOf(plan.pieces[what.index]!)),
          ...piecePanel(plan.pieces[what.index]!),
          remove,
        ];
      case "area":
        return [...areaForm(what.index), remove];
      case "gate": {
        const gate = plan.wall.gates[what.index]!;
        return [
          h("p", {}, gate.open ? "Open gate" : "Shut gate"),
          tick("Tall posts beside it", Boolean(gate.posts), (on) => {
            const { posts: _was, ...plainGate } = gate;
            const next = on ? { ...plainGate, posts: true } : plainGate;
            edit({ ...plan, wall: { ...plan.wall, gates: swapped(plan.wall.gates, what, next) } });
            drawPanel();
          }),
          button(gate.open ? "Shut it" : "Open it", () => {
            const bare = removePicked(plan, what);
            const turned = hangGate(bare, { x: gate.x + 2, y: gate.y }, !gate.open);
            const next = turned && gate.posts ? withPosts(turned) : turned;
            if (!next) say("There is no room for it to stand open here.", true);
            else {
              edit(next);
              picked = null;
              drawPanel();
            }
          }),
          remove,
        ];
      }
      case "sideGate": {
        const { sideGates = [] } = plan.wall;
        const gate = sideGates[what.index]!;
        const next = { ...gate, open: !gate.open };
        return [
          h("p", {}, gate.open ? "Open gate" : "Shut gate"),
          button(gate.open ? "Shut it" : "Open it", () => {
            edit({ ...plan, wall: { ...plan.wall, sideGates: swapped(sideGates, what, next) } });
            drawPanel();
          }),
          button("Turn its porch round", () => {
            const turned = turnSideGate(plan, what.index);
            if (turned) edit(turned);
            else say("There is no room for its porch on that side.", true);
          }),
          remove,
        ];
      }
      case "fence": {
        const { fences = [] } = plan;
        const fence = fences[what.index]!;
        return [
          field(
            "Kind",
            select(
              FENCES.map(({ id, name }) => ({ value: id, name })),
              fence.kind,
              (kind) => edit({ ...plan, fences: swapped(fences, what, { ...fence, kind }) }),
            ),
          ),
          copyButton(what),
          remove,
        ];
      }
      case "marking": {
        const { markings = [] } = plan;
        const marking = markings[what.index]!;
        const change = (kind: string) => {
          edit({ ...plan, markings: swapped(markings, what, { ...marking, kind }) });
          drawPanel();
        };
        const isLine = MARKINGS.find(({ id }) => id === marking.kind)!.line;
        return [
          isLine
            ? field(
                "Kind",
                select(
                  MARKINGS.filter(({ line }) => line).map(({ id, name }) => ({ value: id, name })),
                  marking.kind,
                  change,
                ),
              )
            : h("p", {}, "Crosswalk"),
          !isLine &&
            button("Turn its stripes", () => {
              const isUp = marking.kind.endsWith("north-south");
              change(`${CROSSWALK}-${isUp ? "east-west" : "north-south"}`);
            }),
          copyButton(what),
          remove,
        ].filter((part): part is HTMLElement => Boolean(part));
      }
      case "crossing": {
        const { crossings = [] } = plan;
        const one = crossings[what.index]!;
        const change = (next: typeof one) => {
          const fault = crossingFault(next);
          if (fault) say(fault, true);
          else edit({ ...plan, crossings: swapped(crossings, what, next) });
          drawPanel();
        };
        const name = h("input", { type: "text", value: one.name, maxLength: 80 });
        name.addEventListener("change", () => {
          const next = name.value.trim();
          if (next) change({ ...one, name: next });
        });
        return [
          field("Name", name),
          field(
            "Kind",
            select(CROSSING_CHOICES, one.kind, (value) => {
              const kind = value as CrossingKind;
              const isUnnamed = one.name === CROSSING_KINDS[one.kind];
              change({ ...one, kind, ...(isUnnamed ? { name: CROSSING_KINDS[kind] } : {}) });
            }),
          ),
          tick("Only one way", Boolean(one.oneWay), (on) => {
            const { oneWay: _was, ...both } = one;
            change(on ? { ...both, oneWay: true } : both);
          }),
          ...(one.oneWay
            ? [button("Turn it round", () => change({ ...one, from: one.to, to: one.from }))]
            : []),
          hint("To move one end, drag it with Ladders and ropes."),
          copyButton(what),
          remove,
        ];
      }
      case "rock": {
        const rock = plan.rocks[what.index]!;
        return [
          h("p", {}, "Rock"),
          button(rock.mouth === undefined ? "Give it a cave mouth" : "Close the cave mouth", () => {
            const { mouth, ...solid } = rock;
            const next =
              mouth === undefined ? { ...rock, mouth: rock.x + Math.floor(rock.w / 2) - 1 } : solid;
            edit({ ...plan, rocks: plan.rocks.map((r, i) => (i === what.index ? next : r)) });
            drawPanel();
          }),
          copyButton(what),
          remove,
        ];
      }
      default: {
        const names = {
          closed: "Ground nobody can walk on",
          deck: "Plank deck",
          picture: "Picture of ground",
          run: "Wall",
          side: "Wall",
          spawn: "Arrival tile",
        };
        return [
          h("p", {}, names[what.kind as keyof typeof names]),
          ...(whyNotCopied(what) ? [] : [copyButton(what)]),
          remove,
        ];
      }
    }
  }

  const swapped = <T>(list: readonly T[], { index }: Picked, next: T): T[] =>
    list.map((one, i) => (i === index ? next : one));

  function areaForm(index: number): HTMLElement[] {
    const { areas } = here();
    const area = areas[index]!;
    const change = (next: typeof area) => {
      const changed = amend({
        areas: areas.map((a, i) => (i === index ? next : a)),
        // A home, until its room says it is a shop.
        ...(next.claim && !roomIn(plan)?.plot ? { plot: "home" as const } : {}),
      });
      edit(hideAddresses(changed, new Set(config.roomsInGame), randomName));
      drawPanel();
    };
    const name = h("input", { type: "text", value: area.name, maxLength: 80 });
    name.addEventListener("change", () => {
      const next = name.value.trim();
      if (!next) return;
      if (areas.some((a, i) => i !== index && a.name === next)) {
        say("Another spot here has that name.", true);
      } else change({ ...area, name: next });
    });
    const heard = soundOf(area);
    if (isUnnamed(area)) {
      const known = zoneOf(area);
      const turnInto = (next: Zone | undefined, nextSound: AreaSound | undefined) => {
        if (!next && !nextSound) {
          say("Pick a sound first, or remove it.", true);
          return drawPanel();
        }
        const isTaken =
          next?.names.length === 1 &&
          next !== known &&
          areas.some(({ name }) => name === next.names[0]);
        const drawn = isTaken ? null : drawZone(areas, next, nextSound, area, index);
        if (!drawn) {
          say(
            isTaken ? `There is a ${next.label.toLowerCase()} here already.` : tooMany(next!),
            true,
          );
          return drawPanel();
        }
        message = null;
        edit(amend({ areas: drawn.areas }));
        picked = { kind: "area", index: drawn.index };
        drawPanel();
        drawStatus();
      };
      return [
        ...zoneTiles(known, (next) => turnInto(next, heard)),
        ...(known ? [h("p", { className: "ms-about" }, known.about)] : []),
        soundField(heard, (next) => turnInto(known, next)),
        button("Draw it again", () => {
          zone = known;
          sound = heard;
          setTool("zones");
          picked = null;
          redrawing = index;
          drawPanel();
          say(`Drag out where ${areaTitle(area)} should be.`);
        }),
      ];
    }
    const { exit, arrive, claim, letsIn, lock, touch, ...bare } = area;
    const { sound: _, ...silent } = bare;
    const kind = exit
      ? "exit"
      : lock
        ? "door"
        : touch
          ? "touch"
          : claim
            ? "claim"
            : arrive
              ? "arrive"
              : "name";
    const kinds: Record<typeof kind, () => typeof area> = {
      exit: () => ({ ...silent, exit: { url: "" } }),
      door: () => ({ ...silent, lock: newLock(randomName(), "Door") }),
      touch: () => ({ ...silent, touch: "panel" }),
      arrive: () => ({ ...silent, arrive: true }),
      claim: () => ({ ...silent, claim: true }),
      name: () => bare,
    };
    const kept = lock ? { lock } : {};
    return [
      choices(
        [
          { value: "exit", name: "Leads out" },
          { value: "door", name: "Door here" },
          { value: "arrive", name: "Arrival spot" },
          { value: "name", name: "Just a name" },
          ...(inside ? [{ value: "claim" as const, name: "Players can claim it" }] : []),
          // Only a hidden door has use for these.
          ...(touch || hasHiddenWay(here())
            ? [{ value: "touch" as const, name: "Can be touched" }]
            : []),
        ],
        kind,
        (next) => {
          if (next !== kind) change(kinds[next]());
        },
      ),
      // A locked door goes by the name players know it by, asked for below.
      ...(lock && !lock.hidden ? [] : [field("Its name", name)]),
      ...(exit
        ? [
            ...wayFields(exit, (to) => change({ ...bare, ...kept, exit: to })),
            ...(exit.url && (lock || !isElsewhere(exit.url)) ? lockFields(index, change) : []),
          ]
        : kind === "door"
          ? [
              hint("It stands in a doorway of this place. Draw it from wall to wall."),
              ...lockFields(index, change),
            ]
          : kind === "touch"
            ? touchFields(area, change)
            : [
                hint(
                  {
                    arrive: "Players coming back through a door that names this spot stand here.",
                    claim:
                      "Whoever claims it first can furnish it as their own. Draw it over the floor of one home or shop.",
                    name: "Players see its name when they step on it. NPCs can watch it.",
                  }[kind as "arrive" | "claim" | "name"],
                ),
                ...(kind === "claim" ? startsFields(area, change) : []),
                ...(kind === "name"
                  ? [
                      soundField(heard, (next) =>
                        change(next ? { ...silent, sound: next.id } : silent),
                      ),
                    ]
                  : []),
              ]),
    ];
  }

  /** Who a claimed place lets in at first, when a door of its own can keep anybody out. */
  function startsFields(area: PlanArea, change: (next: PlanArea) => void): HTMLElement[] {
    const { letsIn, ...rest } = area;
    const starts = select(
      [
        { value: "", name: "Anybody" },
        { value: "keys", name: "People with a key" },
        { value: "owner", name: "Only its owner" },
      ],
      letsIn ?? "",
      (value) => change(value ? { ...rest, letsIn: value as PlanLetsIn } : rest),
    );
    return [
      field("Who comes in, until its owner says", starts),
      hint("It needs a door that locks. For a room with one home, lock the way in from outside."),
    ];
  }

  /** What a spot is to the hidden door of this place. */
  function touchFields(area: PlanArea, change: (next: PlanArea) => void): HTMLElement[] {
    const lamp = lampBy(here(), area);
    return [
      choices(
        [
          { value: "panel", name: "A panel" },
          { value: "lit", name: "A light to leave burning" },
          { value: "out", name: "A light to put out" },
        ],
        area.touch!,
        (touch) => change({ ...area, touch }),
      ),
      hint(
        area.touch === "panel"
          ? "It reads the same as the hidden door's own panel, and nothing comes of it."
          : lamp
            ? `Its light: ${plain(lamp.prefab).toLowerCase()}. Players can put it out here and light it again.`
            : "Put this spot right by a lamp, a candle or a fire.",
      ),
    ];
  }

  /** The lock on a way out, or of a door in a doorway: who it opens for, and how it shuts. */
  function lockFields(index: number, change: (next: PlanArea) => void): HTMLElement[] {
    const area = here().areas[index]!;
    const { exit, lock, ...bare } = area;
    const target = exit && placeOf(exit.url);
    const room = plan.rooms.find(({ key }) => key === target);
    if (exit && target === OUTDOORS) return [];
    const setLocked = tick("Locked", Boolean(lock), (on) =>
      change({
        ...bare,
        ...(exit ? { exit } : {}),
        ...(on ? { lock: newLock(randomName(), room?.name ?? "Door") } : {}),
      }),
    );
    if (!lock) return [setLocked];
    const set = (next: Partial<PlanLock>) => change({ ...area, lock: { ...lock, ...next } });
    const without = (part: "shutsAfter" | "locksInside" | "sound" | "hidden") => {
      const { [part]: _gone, ...rest } = lock;
      change({ ...area, lock: rest });
    };
    const called = h("input", { type: "text", value: lock.name, maxLength: 80 });
    called.addEventListener("change", () => {
      if (called.value.trim()) set({ name: called.value.trim() });
    });
    const shuts = SHUTS_AFTER.map((seconds) => ({
      value: String(seconds),
      name:
        seconds < 60
          ? `After ${seconds} seconds`
          : `After ${count(seconds / 60, "minute", "minutes")}`,
    }));
    return [
      ...(exit ? [setLocked] : []),
      field(lock.hidden ? "What staff call it" : "What players see it called", called),
      ...openerFields(lock, set, homeBehind(plan, area) !== undefined),
      hint(
        config.doorsPage && !(lock.hidden && !lock.opensFor.length)
          ? "Staff always get through. Keys and guest lists are on the Doors page once the map is in the game."
          : "Staff always get through.",
      ),
      ...(config.doorsPage
        ? [h("a", { href: config.doorsPage, className: "ms-link" }, "Doors")]
        : []),
      ...(exit && !lock.hidden
        ? []
        : [
            field(
              "Shuts by itself",
              select(
                [...(lock.hidden ? [] : [{ value: "", name: "Never" }]), ...shuts],
                String(lock.shutsAfter ?? ""),
                (value) => (value ? set({ shutsAfter: Number(value) }) : without("shutsAfter")),
              ),
            ),
          ]),
      ...(lock.hidden
        ? []
        : [
            field(
              "Sounds like",
              select(DOOR_SOUNDS, lock.sound ?? "wood", (value) => {
                const sound = doorSoundOf(value);
                if (!sound || sound === "wood") without("sound");
                else set({ sound });
              }),
            ),
          ]),
      ...(exit
        ? [
            tick("Hidden: nothing tells players it is there", Boolean(lock.hidden), (on) => {
              if (!on) without("hidden");
              else if (edit(hideWay(plan, inside, index))) drawPanel();
            }),
            ...(lock.hidden ? hiddenFields(lock.hidden, (hidden) => set({ hidden })) : []),
          ]
        : [
            tick("Locked from the inside too, like a cell", Boolean(lock.locksInside), (on) =>
              on ? set({ locksInside: true }) : without("locksInside"),
            ),
          ]),
      ...(room && !room.address
        ? [
            hint(
              "This room was in the game before it was locked, so its address may be known. For a real secret, make a new room.",
            ),
          ]
        : []),
    ];
  }

  function openerFields(
    lock: PlanLock,
    set: (next: Partial<PlanLock>) => void,
    isHome: boolean,
  ): HTMLElement[] {
    const groups = config.openers ?? [];
    const names = new Map(groups.flatMap(({ options }) => options.map((o) => [o.value, o.label])));
    const chosen = lock.opensFor.map(openerValue);
    const add = h("select", {}, h("option", { value: "" }, "Add who it opens for"));
    for (const { label, options } of groups) {
      const group = h("optgroup", { label });
      for (const option of options) {
        if (!chosen.includes(option.value)) {
          group.append(h("option", { value: option.value }, option.label));
        }
      }
      add.append(group);
    }
    add.addEventListener("change", () => {
      if (add.value) set({ opensFor: [...lock.opensFor, openerOf(add.value)] });
    });
    return [
      h("h3", {}, "Opens for"),
      ...(chosen.length
        ? chosen.map((value, i) => {
            const name = names.get(value) ?? lock.opensFor[i]!.value;
            const off = button("Remove", () =>
              set({ opensFor: lock.opensFor.filter((_, at) => at !== i) }),
            );
            off.setAttribute("aria-label", `Remove ${name}`);
            return h("div", { className: "ms-row" }, h("span", {}, name), off);
          })
        : [
            hint(
              lock.hidden
                ? "Anybody who works it out. Add somebody below to keep it for them."
                : isHome
                  ? "Everybody, until somebody claims the room. Then its owner says who. If you add somebody below, the door stays yours instead."
                  : "Only those with a key or on its guest list.",
            ),
          ]),
      ...(groups.length ? [field("Anyone who has one of these", add)] : []),
    ];
  }

  function hiddenFields(hidden: HiddenWay, set: (next: HiddenWay) => void): HTMLElement[] {
    const reads = h("textarea", { value: hidden.panelText, rows: 2, maxLength: 200 });
    reads.addEventListener("change", () => set({ ...hidden, panelText: reads.value.trim() }));
    const { areas } = here();
    const marked = (touch: PlanArea["touch"]) =>
      areas.filter((area) => area.touch === touch).length;
    return [
      field("What every panel says", reads),
      slider(
        "Touches in a row",
        { min: TOUCHES.min, max: TOUCHES.max, value: hidden.touches },
        () => {},
        String,
        (touches) => set({ ...hidden, touches }),
      ),
      button(
        showingWall
          ? "Now drag over the wall"
          : hidden.opening
            ? "Show another wall that opens"
            : "Show the wall that opens",
        () => {
          showingWall = !showingWall;
          drawPanel();
        },
      ),
      h(
        "p",
        { className: "ms-facts" },
        [
          count(marked("lit"), "light to leave burning", "lights to leave burning"),
          count(marked("out"), "light to put out", "lights to put out"),
          count(marked("panel"), "other panel", "other panels"),
        ].join(", "),
      ),
      hint(
        "Players see the name of any spot they step on, so name this one like the other panels. Draw a spot by each light and panel and pick Can be touched.",
      ),
    ];
  }

  /** Where a way out leads, and the spot there it comes out at. */
  function wayFields(way: PlanWay, change: (next: PlanWay) => void): HTMLElement[] {
    const own = [
      ...(inside ? [{ value: placeUrl(OUTDOORS), name: `${plan.name}, outdoors` }] : []),
      ...plan.rooms
        .filter((room) => room.key !== inside)
        .map((room) => ({ value: placeUrl(room.key), name: room.name })),
    ];
    const maps = config.rooms.map((room) => ({ value: room.url, name: room.name }));
    const known = [...own, ...maps].some(({ value }) => value === way.url);
    const key = placeOf(way.url);
    const place = key === OUTDOORS ? plan : plan.rooms.find((room) => room.key === key);
    const usual = place === plan ? "Where everyone arrives" : "Its door";
    const spots = place?.areas.filter((spot) => spot.arrive).map((spot) => spot.name) ?? [];
    if (way.to && !spots.includes(way.to)) spots.push(way.to);
    const typed = h("input", {
      type: "text",
      value: way.to ?? "",
      maxLength: 80,
      placeholder: "Its usual one",
    });
    const land = (to: string) => change({ url: way.url, ...(to ? { to } : {}) });
    typed.addEventListener("change", () => land(typed.value.trim()));
    return [
      field(
        "Where it leads",
        select(
          [
            { value: "", name: "Pick a place" },
            ...(way.url && !known ? [{ value: way.url, name: way.url }] : []),
            ...own,
            ...maps,
          ],
          way.url,
          (url) => change({ url }),
        ),
      ),
      ...(way.url
        ? [
            field(
              "Arrival spot there",
              place
                ? select(
                    [
                      { value: "", name: usual },
                      ...spots.map((spot) => ({ value: spot, name: spot })),
                    ],
                    way.to ?? "",
                    land,
                  )
                : typed,
            ),
          ]
        : []),
    ];
  }

  /** Less of the iron on its front than it had, where a change left no room for it. */
  function withRoomForIron(record: BuildingRecord): BuildingRecord {
    const { balconies = [], fireEscape, ...rest } = record;
    const floors = record.kind === "timber" ? 0 : upperFloors(record);
    const { from, to } = ironColumns(record);
    const kept = balconies
      .map((one) => {
        const col = Math.max(from, one.col);
        return { ...one, col, w: Math.min(one.w, to - col) };
      })
      .filter(({ floor, w }) => floor <= floors && w >= 2);
    const hasRoom = floors > 0 && to - from >= FIRE_ESCAPE_WIDTH;
    const within = (col: number) => Math.max(from, Math.min(col, to - FIRE_ESCAPE_WIDTH));
    return {
      ...rest,
      ...(kept.length ? { balconies: kept } : {}),
      ...(fireEscape && hasRoom ? { fireEscape: { col: within(fireEscape.col) } } : {}),
    };
  }

  /** The balconies and the fire escape of a building with a floor over the street. `unseen` counts
   * those of this part that another one hides, once it is built like that. */
  function ironFields(
    record: BuildingRecord,
    unseen: (next: BuildingRecord) => number,
    change: (next: BuildingRecord) => void,
  ): HTMLElement[] {
    const floors = upperFloors(record);
    if (floors < 1) {
      return record.kind === "block"
        ? [hint("Walls 8 tiles high or more can have balconies and a fire escape.")]
        : [];
    }
    const { from, to } = ironColumns(record);
    const hidden = unseen(record);
    const fits = (next: BuildingRecord) => !validateBuildingRecord(next) && unseen(next) <= hidden;
    const { balconies = [], fireEscape, ...rest } = record;
    type Balcony = (typeof balconies)[number];
    const build = (next: readonly Balcony[], escape = fireEscape) =>
      change({
        ...rest,
        ...(next.length ? { balconies: [...next] } : {}),
        ...(escape ? { fireEscape: escape } : {}),
      });
    // Counted as the walls above are: a shop front has no number of its own.
    const numberOf = (floor: number) => String(floor + (record.storefront ? 0 : 1));
    /** The widest stretch of front that is free, on the lowest floor that has one. */
    const free = (): Balcony | undefined => {
      for (let floor = 1; floor <= floors; floor++) {
        for (let w = to - from; w >= 2; w--) {
          for (let col = from; col + w <= to; col++) {
            const one = { floor, col, w };
            if (fits({ ...record, balconies: [...balconies, one] })) return one;
          }
        }
      }
      return undefined;
    };
    const freeForEscape = Array.from(
      { length: fireEscape ? 0 : Math.max(0, to - from - FIRE_ESCAPE_WIDTH + 1) },
      (_, i) => from + i,
    ).find((col) => fits({ ...record, fireEscape: { col } }));
    const railings = Object.keys(gamePieces().railings ?? {});
    const fromLeft = (col: number) => `${tiles(col)} from the left`;
    const { door } = record;
    const hidesSign =
      door?.sign !== undefined &&
      balconies.some(({ floor, col, w }) => floor === 1 && col <= door.col && door.col < col + w);
    return [
      h("h3", {}, "Ironwork"),
      ...(hidden
        ? [hint("Another part hides the wall behind some of this, so it is left out.")]
        : []),
      ...(hidesSign ? [hint("The balcony over the door hides its sign.")] : []),
      ...balconies.flatMap((one, i) => {
        const set = (next: Balcony) => build(balconies.map((was, j) => (j === i ? next : was)));
        const { posts: _posts, railing: _railing, ...bare } = one;
        const style = one.railing ? { railing: one.railing } : {};
        return [
          choices(
            [
              { value: "balcony", name: "Balcony" },
              { value: "gallery", name: "Gallery on posts" },
            ],
            one.posts ? "gallery" : "balcony",
            (kind) => set({ ...bare, ...style, ...(kind === "gallery" ? { posts: true } : {}) }),
          ),
          floors > 1 &&
            field(
              "On floor",
              select(
                Array.from({ length: floors }, (_, f) => ({
                  value: String(f + 1),
                  name: numberOf(f + 1),
                })),
                String(one.floor),
                (floor) => set({ ...one, floor: Number(floor) }),
              ),
            ),
          slider(
            "Starts",
            { min: from, max: to - 2, value: one.col },
            (col) => set({ ...one, col, w: Math.min(one.w, to - col) }),
            fromLeft,
          ),
          slider(
            "Length",
            { min: 2, max: to - one.col, value: one.w },
            (w) => set({ ...one, w }),
            tiles,
          ),
          railings.length > 0 &&
            field(
              "Railing",
              select(
                [
                  { value: "", name: "Iron" },
                  ...railings.map((name) => ({ value: name, name: plain(name) })),
                ],
                one.railing ?? "",
                (railing) =>
                  set({
                    ...bare,
                    ...(one.posts ? { posts: true } : {}),
                    ...(railing ? { railing } : {}),
                  }),
              ),
            ),
          button("Take this balcony off", () => build(balconies.filter((_, j) => j !== i))),
        ].filter((part): part is HTMLElement => Boolean(part));
      }),
      button(balconies.length ? "Add another balcony" : "Add a balcony", () => {
        const one = free();
        if (one) build([...balconies, one]);
        else say("There is no room left for a balcony.", true);
      }),
      tick("Fire escape", Boolean(fireEscape), (on) => {
        if (on && freeForEscape === undefined) {
          say(`A fire escape needs ${FIRE_ESCAPE_WIDTH} tiles of front with no balcony.`, true);
          drawPanel();
        } else change({ ...record, fireEscape: on ? { col: freeForEscape! } : undefined });
      }),
      ...(fireEscape
        ? [
            slider(
              "Fire escape",
              { min: from, max: to - FIRE_ESCAPE_WIDTH, value: fireEscape.col },
              (col) => build(balconies, { col }),
              fromLeft,
            ),
          ]
        : []),
    ];
  }

  /** Each wall or flat roof the game brings, three tiles wide and high: its edges and its middle. */
  const wallPictures = (all: ReturnType<typeof gameWalls>): Record<string, Art> =>
    Object.fromEntries(
      Object.entries(all).map(([name, { pack, tiles }]) => {
        const parts = tiles.flat().map(([x, y]) => ({ x, y }));
        return [name, { pack, x: 0, y: 0, w: 3, h: 3, parts }];
      }),
    );

  /** Walls or roofs the game brings, to pick one by its picture. */
  function ownPieces(
    all: Readonly<Record<string, Art>>,
    value: string,
    change: (name: string) => void,
  ): HTMLElement {
    const grid = h("div", { className: "ms-shelf" });
    for (const [name, art] of Object.entries(all)) {
      const el = h("button", { type: "button", title: plain(name) }, artCanvas(art, 60));
      el.setAttribute("aria-label", plain(name));
      el.setAttribute("aria-pressed", String(name === value));
      el.addEventListener("click", () => change(name));
      grid.append(el);
    }
    return grid;
  }

  /** The same behind a line to open. There can be hundreds, so they are drawn once somebody looks. */
  function foldedPieces(
    title: string,
    all: () => Readonly<Record<string, Art>>,
    value: string,
    change: (name: string) => void,
    isOpen: boolean,
  ): HTMLElement {
    const pictures = h("details", {}, h("summary", {}, title));
    pictures.addEventListener("toggle", () => {
      if (pictures.childElementCount > 1) return;
      const grid = ownPieces(all(), value, change);
      pictures.append(grid);
      // The panel is drawn again after each pick, and shows the one picked.
      const picked = grid.querySelector<HTMLElement>("[aria-pressed=true]");
      if (picked) grid.scrollTop = picked.offsetTop;
    });
    pictures.open = isOpen;
    return pictures;
  }

  // ---- shapes ----
  const thingsOn = ({ length }: readonly PlanPiece[]) =>
    `${length} thing${length === 1 ? "" : "s"}`;
  /** Without the art that its host took away since. */
  const savedShapes: SavedShape[] = (config.shapes ?? []).map(({ id, name, ...shape }) => ({
    id,
    name,
    ...shapeOf(withoutLostArt(planOfShape(shape)).plan, 0),
  }));
  let areShapesOpen = true;
  let shapesScrolled = 0;
  /** The one picked last, by its id or the name of a ready one. */
  let shapePicked = "";

  /** The look of the draft, or the usual one when that isn't a flat block. */
  function lookOfDraft(): BuildingLook {
    const walls = offered("wall", wallFamilies());
    const isBlock = draft.kind === "block";
    const wall = isBlock ? draft.floors.at(-1)!.family : walls[0]!.id;
    const others = walls.filter(({ id }) => id !== wall);
    const usual = others.find(({ id }) => id === "brick-slate") ?? others[0];
    const windows = isBlock ? draft.windows : { prefab: "WINDOW_LIT_A" };
    const door = isBlock ? draft.door?.prefab : "DOOR_BOARD_BROWN";
    return {
      wall,
      base: isBlock && draft.floors.length > 1 ? draft.floors[0]!.family : (usual?.id ?? wall),
      roofFamily: isBlock ? draft.roofFamily : first("roof", blockRoofFamilies()),
      ...(windows ? { windows } : {}),
      ...(door ? { door } : {}),
    };
  }

  /** The ready ones in that look, or without the windows or the door that don't fit them. */
  function readyShapes(): { name: string; shape: BuildingShape }[] {
    const { door, ...open } = lookOfDraft();
    const { windows: _none, ...bare } = open;
    const looks = [{ ...open, ...(door ? { door } : {}) }, open, bare];
    return READY_SHAPES.flatMap((ready) => {
      const building = looks
        .map((look) => readyBuilding(ready, look))
        .find((made) => !buildingFault(made));
      return building ? [{ name: ready.name, shape: { building, pieces: [] } }] : [];
    });
  }

  const shooter = new MapView(
    (name) => config.sheets.replace("{name}", encodeURIComponent(name)),
    config.gutter,
  );
  const shots = new Map<string, Promise<HTMLCanvasElement | null>>();
  let shooting: Promise<unknown> = Promise.resolve();

  /** A picture of it as the game would show it, one after the other. */
  function shotOf(shape: BuildingShape): Promise<HTMLCanvasElement | null> {
    const key = JSON.stringify(shape);
    const known = shots.get(key);
    if (known) return known;
    if (shots.size > 200) shots.clear();
    const shot = shooting.then(async () => {
      try {
        const alone = planOfShape(shape);
        const { tmj } = compileMapPlan(alone, FOR);
        await shooter.loadSheets(tmj);
        shooter.draw(tmj);
        const { x, y, w, h: high } = boxOf(alone, { kind: "building", index: 0 })!;
        const made = h("canvas", { width: w * TILE, height: high * TILE });
        made.getContext("2d")!.drawImage(shooter.canvas, -x * TILE, -y * TILE);
        return made;
      } catch {
        return null;
      }
    });
    shots.set(key, shot);
    shooting = shot;
    return shot;
  }

  function shapeButton(id: string, name: string, shape: BuildingShape): HTMLElement {
    const shown = h("span", { className: "ms-shot" });
    const tile = h("button", { type: "button", title: name }, shown, h("span", {}, name));
    tile.setAttribute("aria-pressed", String(id === shapePicked));
    tile.addEventListener("click", () => {
      shapePicked = id;
      setDraft(shape);
      drawPanel();
      paint();
    });
    void shotOf(shape).then((made) => {
      if (!made) return;
      const copy = h("canvas", { width: made.width, height: made.height });
      copy.getContext("2d")!.drawImage(made, 0, 0);
      shown.append(copy);
    });
    return tile;
  }

  /** Whole buildings to start from: ready ones in the look of the draft, and the town's own. */
  function shapeShelf(): HTMLElement {
    const chosen = savedShapes.find(({ id }) => id === shapePicked);
    const { removeShape } = config;
    const shelf = h(
      "details",
      { open: areShapesOpen },
      h("summary", {}, "Shapes to start from"),
      h(
        "div",
        { className: "ms-shelf ms-shapes" },
        ...(savedShapes.length
          ? [
              h("h3", {}, "Saved here"),
              ...savedShapes.map(({ id, name, ...shape }) => shapeButton(id, name, shape)),
              h("h3", {}, "Ready-made"),
            ]
          : []),
        ...readyShapes().map(({ name, shape }) => shapeButton(name, name, shape)),
      ),
      ...(chosen && removeShape
        ? [button(`Remove "${chosen.name}" from the shapes`, () => void dropShape(chosen))]
        : []),
    );
    shelf.addEventListener("toggle", () => (areShapesOpen = shelf.open));
    const list = shelf.querySelector(".ms-shapes")!;
    // Once it is on the page: the panel is drawn again after each pick.
    const back = shapesScrolled;
    requestAnimationFrame(() => (list.scrollTop = back));
    list.addEventListener("scroll", () => {
      if (list.isConnected) shapesScrolled = list.scrollTop;
    });
    return shelf;

    async function dropShape({ id, name }: SavedShape): Promise<void> {
      if (!window.confirm(`Remove "${name}" from the shapes? Buildings on maps stay.`)) return;
      try {
        await removeShape!(id);
        savedShapes.splice(0, Infinity, ...savedShapes.filter((one) => one.id !== id));
        say(`"${name}" is gone from the shapes.`);
        drawPanel();
      } catch (error) {
        say(`It is still there. ${error instanceof Error ? error.message : String(error)}`, true);
      }
    }
  }

  function askShape(shape: BuildingShape): void {
    const name = h("input", { type: "text", maxLength: SHAPE_NAME_LENGTH, required: true });
    const about = `It is kept for every map, under Buildings${
      shape.pieces.length ? `, with ${thingsOn(shape.pieces)} on it` : ""
    }.`;
    const save = async () => {
      try {
        const saved = await config.saveShape!(name.value.trim(), shape);
        savedShapes.push(saved);
        savedShapes.sort((a, b) => a.name.localeCompare(b.name));
        say(`"${saved.name}" is with the shapes now.`);
      } catch (error) {
        say(`It is not saved. ${error instanceof Error ? error.message : String(error)}`, true);
      }
    };
    ask("Save as a shape", [field("Name", name), hint(about)], () => void save(), "Save");
  }

  /** The fields of a building: which of its parts they are about, and that part. */
  function buildingForm(
    record: BuildingRecord,
    apply: (next: BuildingRecord) => void,
    refusal: (next: BuildingRecord) => string | null,
  ): HTMLElement[] {
    const all = assembly(record);
    const at = partOf(record);
    const chosen = all[at]!;
    const choose = (next: number) => {
      part = next;
      drawPanel();
      paint();
    };
    const add = (ways: BuildingRecord[]) => {
      const next = ways.find((way) => !refusal(way));
      if (next) {
        part = all.length;
        apply(next);
      } else say(ways[0] ? sentence(refusal(ways[0])!) : "It is as high as it can be.", true);
    };
    const doorsOf = (parts: BuildingRecord[]) => parts.filter(({ door }) => door).length;
    const isDoorHidden = doorsOf(openParts(record, (door) => PIECES[door])) < doorsOf(all);
    // Other floors in one part can leave less room for the iron of another, too.
    const roomForIron = (all: BuildingRecord) => assembled(assembly(all).map(withRoomForIron));
    const withPart = (next: BuildingRecord) => roomForIron(changePart(record, at, next));
    const alike = withLookOf(record, at);
    const floorOnTop = chosen.kind === "block" && withFloorOnTop(record, at);
    return [
      ...(all.length > 1
        ? [
            choices(
              all.map((_, i) => ({ value: String(i), name: i ? `Part ${i + 1}` : "Main part" })),
              String(at),
              (value) => choose(Number(value)),
            ),
          ]
        : []),
      ...(all.length <= MOST_PARTS
        ? [
            h(
              "div",
              { className: "ms-pair" },
              button("Add a part", () => add(withPartBeside(record, at))),
              floorOnTop && button("Add a floor on top", () => add([floorOnTop])),
            ),
          ]
        : []),
      ...(isDoorHidden
        ? [
            h(
              "p",
              { className: "ms-hint" },
              "A door is left out. Another part hides it, or the roof before it isn't one people can walk on.",
            ),
          ]
        : []),
      ...(at > 0 ? placeFields(record, at, apply) : []),
      ...(JSON.stringify(alike) === JSON.stringify(assembled(all))
        ? []
        : [button("Same walls and roof on every part", () => apply(roomForIron(alike)))]),
      ...partForm(
        chosen,
        at > 0,
        aroundOf(all, at),
        (next) => unseenIronwork(withPart(next)),
        (next) => apply(withPart(next)),
      ),
    ];
  }

  /** Where one more part of a building stands. */
  function placeFields(
    record: BuildingRecord,
    at: number,
    apply: (next: BuildingRecord) => void,
  ): HTMLElement[] {
    const { dx, dy, width: w, depth } = record.parts![at - 1]!;
    const words = (less: string, more: string) => (value: number) =>
      value === 0 ? "Level with it" : `${Math.abs(value)} ${value < 0 ? less : more}`;
    // As far as it can go and still touch the main part.
    const range = (from: number, to: number, value: number) => ({
      min: Math.min(from, value),
      max: Math.max(to, value),
      value,
    });
    return [
      ...(tool === "pick"
        ? [
            h(
              "p",
              { className: "ms-hint" },
              "Drag it on the map, or use the arrow keys, to move only this part.",
            ),
          ]
        : []),
      slider(
        "Sideways",
        range(-w, record.width, dx),
        (value) => apply(movePart(record, at, value - dx, 0)),
        words("to the left", "to the right"),
      ),
      slider(
        "Forward or back",
        range(-record.depth, depth, dy),
        (value) => apply(movePart(record, at, 0, value - dy)),
        words("back", "forward"),
      ),
      button("Remove this part", () => {
        part = 0;
        apply(removePart(record, at));
      }),
    ];
  }

  /** What has come down of a flat block, holes in its roof, and cracks. */
  function damageFields(
    record: BuildingRecord,
    around: Around,
    change: (next: BuildingRecord) => void,
  ): HTMLElement[] {
    const cracks = tick("Cracks in the walls", record.damage?.cracked === true, (on) =>
      change(withCracks(record, on)),
    );
    if (record.roofRecipe) return [cracks];
    const { covered, foot } = around;
    const place = around.isOnSlope ? "" : fallenPlace(record);
    const size = fallSize(record, foot);
    const most = mostFallen(record, place, foot);
    const holes = record.damage?.holes ?? [];
    const room = Math.max(holes.length, mostHoles(record, covered));
    const sizes = holeSizes(record, holes.length, covered);
    const places = (Object.keys(FALLEN) as FallenPlace[]).filter((one) => canFall(record, one));
    const dent = (name: string, key: keyof FallSize, least: number, words = tiles) =>
      slider(
        name,
        { min: least, max: most[key], value: size[key] },
        (value) => change(withFallen(record, place, { ...size, [key]: value }, foot)),
        words,
      );
    return [
      ...(around.isOnSlope
        ? []
        : [
            field(
              "Fallen down",
              select(
                places.map((value) => ({ value, name: FALLEN[value] })),
                place,
                (value) => change(withFallen(record, value as FallenPlace)),
              ),
            ),
          ]),
      ...(place
        ? [
            ...(most.w > leastFallen(place) ? [dent("How wide", "w", leastFallen(place))] : []),
            ...(most.depth > 1 ? [dent("How far back", "depth", 1)] : []),
            dent("How far down", "down", 1, (value) =>
              value === most.down ? (foot ? "To the roof below" : "To the ground") : tiles(value),
            ),
          ]
        : []),
      ...(!around.isOnSlope && isPropped(record, around)
        ? [
            h(
              "p",
              { className: "ms-hint" },
              "Another part stands on it or before it, so it holds there.",
            ),
          ]
        : []),
      ...(room > 0
        ? [
            field(
              "Holes in the roof",
              select(
                ["None", "One", "Two", "Three"]
                  .slice(0, room + 1)
                  .map((name, i) => ({ value: String(i), name })),
                String(Math.min(3, holes.length)),
                (value) => {
                  const count = Number(value);
                  const fits = holeSizes(record, count, covered);
                  const wanted = holeSize(record);
                  const best = fits.findLast((one) => one <= wanted) ?? 0;
                  change(withHoles(record, count, best, covered));
                },
              ),
            ),
          ]
        : []),
      ...(holes.length
        ? [
            field(
              "Size of the holes",
              select(
                sizes.map((size) => ({ value: String(size), name: HOLE_NAMES[size]! })),
                String(holeSize(record)),
                (value) => change(withHoles(record, holes.length, Number(value), covered)),
              ),
            ),
            button("Move the holes", () =>
              change(
                withHoles(
                  record,
                  holes.length,
                  holeSize(record),
                  covered,
                  Math.floor(Math.random() * 1e6),
                ),
              ),
            ),
          ]
        : []),
      cracks,
    ];
  }

  function partForm(
    record: BuildingRecord,
    isAdded: boolean,
    around: Around,
    unseen: (next: BuildingRecord) => number,
    apply: (next: BuildingRecord) => void,
  ): HTMLElement[] {
    const change = (next: BuildingRecord) => {
      const roomy = withRoomForIron(next);
      const ladder = roomy.terrace?.ladder;
      if (ladder === undefined) return apply(roomy);
      apply({ ...roomy, terrace: { ladder: ladderPlace(roomy, ladder) } });
    };
    const named = (list: readonly { id: string; name: string }[]) =>
      list.map((item) => ({ value: item.id, name: item.name }));
    const kinds: Record<BuildingRecord["kind"], () => BuildingRecord> = {
      timber: () => ({
        ...bare,
        kind: "timber",
        width: 6,
        depth: 1,
        roofRecipe: "steep-porch",
        roofFamily: first("roof", TIMBER_ROOF_FAMILIES),
        floors: [{ family: first("wall", TIMBER_WALL_FAMILIES) }],
        door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
        windows: { prefab: "WINDOW_LIT_A" },
      }),
      banded: () => ({
        ...bare,
        kind: "banded",
        width: 7,
        depth: 2,
        roofRecipe: "long-ridge",
        roofFamily: first("roof", ROOF_FAMILIES),
        floors: [{ family: first("wall", WALL_VICTORIAN.families) }],
        door: { prefab: "DOOR_BOARD_BROWN", col: 3 },
        windows: { prefab: "WINDOW_LIT_A" },
        pad: SIDEWALK,
      }),
      mansard: () => ({
        ...bare,
        kind: "mansard",
        width: 8,
        depth: 2,
        roofFamily: first("roof", MANSARD_FAMILIES),
        floors: [{ family: first("wall", WALL_VICTORIAN.families) }],
        door: { prefab: "DOOR_BOARD_BROWN", col: 3 },
        windows: { prefab: "WINDOW_LIT_A" },
        pad: SIDEWALK,
      }),
      block: () => ({
        ...bare,
        kind: "block",
        width: 7,
        depth: 4,
        wallRows: BLOCK_WALL_ROWS.usual,
        roofFamily: first("roof", blockRoofFamilies()),
        floors: [{ family: first("wall", wallFamilies()) }],
        door: { prefab: "DOOR_BOARD_BROWN", col: 3 },
      }),
    };
    const bare = { x: record.x, y: record.y };
    const doors = buildingDoorPrefabs();
    const panes = buildingWindowPrefabs();
    const signs = buildingSignPrefabs();
    const fits = (list: FacadePiece[], hung: "door" | "windows") =>
      list.filter(
        (item) =>
          !(item.brickOnly && record.kind === "timber") &&
          !facadeFitError(
            record.corners && record.door
              ? { ...record, door: { ...record.door, col: cornerColumns(record.corners) } }
              : record,
            hung === "door" ? { w: item.w, h: item.h } : undefined,
            hung === "windows" ? { w: item.w, h: item.h } : undefined,
          ),
      );
    /** Those the game brings, by their pictures. None when it brings none. */
    const ownOf = (
      list: FacadePiece[],
      title: string,
      value: string,
      pick: (name: string) => void,
    ): HTMLElement[] => {
      const own = list.filter(({ name }) => Object.hasOwn(gamePrefabs(), name));
      if (!own.length) return [];
      return [
        foldedPieces(
          title,
          () => Object.fromEntries(own.map(({ name }) => [name, PIECES[name]!])),
          value,
          pick,
          own.some(({ name }) => name === value),
        ),
      ];
    };
    const least = minBuildingWidth(record.kind, record.roofRecipe);
    /** Where its door can be: not at a corner that turns aside. */
    const doorRange = ({ width, door, corners }: BuildingRecord) => {
      const aside = corners ? cornerColumns(corners) : 0;
      const doorWidth = door ? (PIECES[door.prefab]?.w ?? 1) : 0;
      return { min: aside, max: Math.max(aside, width - aside - doorWidth) };
    };
    /** With corners that have room, and its door in the straight part of the front. */
    const fitted = (
      { corners, ...next }: BuildingRecord,
      was: BuildingRecord = record,
    ): BuildingRecord => {
      const most = corners && mostCorner(corners.shape, next);
      const made: BuildingRecord = most
        ? { ...next, corners: { ...corners, size: Math.min(corners.size, most) } }
        : next;
      const { min, max } = doorRange(made);
      const safe =
        made.kind === "block" && was.damage
          ? madeSafe(made, was)
          : made.door
            ? { ...made, door: { ...made.door, col: Math.min(max, Math.max(min, made.door.col)) } }
            : made;
      if (safe.terrace?.ladder === undefined) return safe;
      return { ...safe, terrace: { ladder: ladderPlace(safe, safe.terrace.ladder) } };
    };
    const ladderRange = ({ width: w, corners }: BuildingRecord) => {
      const aside = corners ? cornerColumns(corners) : 0;
      return { min: aside, max: w - aside - 1 };
    };
    /** The nearest place to this one that isn't over the door, and where the front still stands
     * and has no iron on it. */
    const ladderPlace = (next: BuildingRecord, near: number) => {
      const { min, max } = ladderRange(next);
      const { door } = next;
      const isFree = (col: number) =>
        (!door || col < door.col || col >= door.col + (PIECES[door.prefab]?.w ?? 1)) &&
        standsAt(next, col, 1, blockWallRows(next)) &&
        ![
          ...(next.balconies ?? []),
          ...(next.fireEscape ? [{ ...next.fireEscape, w: FIRE_ESCAPE_WIDTH }] : []),
        ].some((iron) => col >= iron.col && col < iron.col + iron.w);
      const free = Array.from({ length: max - min + 1 }, (_, i) => min + i).filter(isFree);
      const far = (col: number) => Math.abs(col - near);
      return free.sort((a, b) => far(a) - far(b))[0] ?? min;
    };
    /** Walking on a flat roof, and the ladder up. */
    const roofFields = () => {
      const { terrace, ...plain } = record;
      const last = ladderRange(record).max;
      const withLadder = (col: number) =>
        change({ ...record, terrace: { ladder: ladderPlace(record, col) } });
      const isUp = terrace !== undefined;
      return [
        tick("People can walk on the roof", isUp, (on) => (on ? withLadder(last) : change(plain))),
        ...(isUp
          ? [
              tick("A ladder goes up to it", terrace.ladder !== undefined, (on) =>
                on ? withLadder(last) : change({ ...record, terrace: {} }),
              ),
              ...(terrace.ladder === undefined
                ? [
                    hint(
                      "Give a floor on top of it a door, and people can step out onto this roof.",
                    ),
                  ]
                : [
                    slider(
                      "Ladder position",
                      { ...ladderRange(record), value: terrace.ladder },
                      withLadder,
                      (value) => `${value} from the left`,
                    ),
                  ]),
            ]
          : []),
      ];
    };
    const madeSafe = (next: BuildingRecord, was: BuildingRecord) => {
      const hung = next.door && PIECES[next.door.prefab];
      return refitted(next, was, { w: hung?.w ?? 1, h: hung?.h ?? 2 }, doorRange(next));
    };
    const mostCorner = (shape: BlockCorners["shape"], { width: w, depth }: BuildingRecord) =>
      Math.min(MOST_CORNER[shape], Math.floor(Math.min(w, depth) / 2));
    const width = (value: number): BuildingRecord => fitted({ ...record, width: value });
    const even =
      record.kind === "timber" &&
      Boolean(
        validateBuildingRecord({ ...record, width: least + 1, door: undefined } as BuildingRecord),
      );
    const recipeOptions =
      record.kind === "timber"
        ? named(Object.values(TIMBER_RECIPES))
        : named(roofRecipes().filter((r) => !r.experimental));
    const roofs = offered(
      "roof",
      record.kind === "timber"
        ? TIMBER_ROOF_FAMILIES
        : record.kind === "mansard"
          ? MANSARD_FAMILIES
          : record.kind === "block"
            ? blockRoofFamilies(record.roofRecipe)
            : roofFamiliesOf(record.roofRecipe ?? ""),
      record.roofFamily,
    );
    const allWalls: readonly { id: string; name: string }[] =
      record.kind === "timber" ? TIMBER_WALL_FAMILIES : wallFamilies();
    const wallAbove =
      record.kind === "block" &&
      withWallAbove(record, {
        wallRows: blockWallRows(record),
        most: BLOCK_WALL_ROWS.max,
        // Another one than below it, so that it shows.
        family: offered("wall", allWalls).find(({ id }) => id !== record.floors.at(-1)!.family)!.id,
      });
    /** How high one of the lower walls of a block is. Those above it give way. */
    const rowsOf = (i: number) => {
      const { from, to } = blockFloors(record, blockWallRows(record))[i]!;
      const above = record.floors.length - 1 - i;
      return slider(
        "How high",
        {
          min: LEAST_FLOOR_ROWS,
          max: blockWallRows(record) - from - LEAST_FLOOR_ROWS * above,
          value: to - from,
        },
        (rows) => {
          const floors = record.floors.map((f, j) => (j === i ? { ...f, rows } : f));
          change({ ...record, floors: fittedFloors({ floors }, blockWallRows(record)) });
        },
        tiles,
      );
    };
    const hasOwnWalls = Object.keys(gameWalls()).length > 0;
    const hang = (prefab: string) => {
      const { door: _was, ...rest } = record;
      const doorWidth = PIECES[prefab]?.w ?? 1;
      const centre = Math.floor((record.width - doorWidth) / 2);
      // A wider one than before may not fit where that was.
      const col = Math.min(record.door?.col ?? centre, record.width - doorWidth);
      const sign = record.door?.sign;
      const kept = sign && doorWidth === 1 ? { sign } : {};
      change(prefab ? fitted({ ...rest, door: { prefab, col, ...kept } }) : rest);
    };
    const glaze = (prefab: string) => {
      const { windows: _was, ...rest } = record;
      change(prefab ? { ...rest, windows: { prefab } } : rest);
    };
    return [
      choices(
        [
          { value: "timber", name: "Cabin or hall" },
          { value: "banded", name: hasOwnWalls ? "Brick or your own" : "Brick" },
          { value: "mansard", name: "Mansard" },
          { value: "block", name: "Block or bunker" },
        ],
        record.kind,
        (kind) => {
          if (kind === record.kind) return;
          const next = kinds[kind]();
          // Its front stays where it is.
          change({ ...next, y: record.y + record.depth - next.depth });
        },
      ),
      ...(record.kind === "mansard" || record.kind === "block"
        ? []
        : [
            field(
              "Shape",
              select(recipeOptions, record.roofRecipe ?? "", (roofRecipe) => {
                const floor = minBuildingWidth(record.kind, roofRecipe);
                const next = { ...record, roofRecipe, width: Math.max(record.width, floor) };
                const covers = roofFamiliesOf(roofRecipe);
                // A flat roof is covered with other things than a pitched one.
                if (record.kind === "banded" && !covers.some(({ id }) => id === next.roofFamily)) {
                  next.roofFamily = first("roof", covers);
                }
                if (validateBuildingRecord(next)) next.width += 1;
                if (validateBuildingRecord(next)) {
                  delete next.door;
                  delete next.windows;
                }
                change(next);
              }),
            ),
          ]),
      slider(
        "Width",
        { min: least, max: 20, step: even ? 2 : 1, value: record.width },
        (v) => change(width(v)),
        tiles,
      ),
      ...(record.kind === "block"
        ? [
            slider(
              "Depth",
              { ...BLOCK_DEPTH, value: record.depth },
              // Its front stays where it is.
              (depth) => change(fitted({ ...record, depth, y: record.y + record.depth - depth })),
              tiles,
            ),
            slider(
              isAdded ? "Height from the ground" : "Height",
              {
                min: Math.max(
                  LEAST_FLOOR_ROWS * record.floors.length,
                  ...[record.door, record.windows].map(
                    (one) => (one && PIECES[one.prefab]?.h) ?? 0,
                  ),
                ),
                max: BLOCK_WALL_ROWS.max,
                value: blockWallRows(record),
              },
              (wallRows) =>
                change(fitted({ ...record, wallRows, floors: fittedFloors(record, wallRows) })),
              tiles,
            ),
            ...(canBend(record) && !record.roofRecipe
              ? [
                  field(
                    "Corners",
                    select(
                      [
                        { value: "", name: "Square" },
                        { value: "cut", name: "Cut off" },
                        { value: "round", name: "Round" },
                      ],
                      record.corners?.shape ?? "",
                      (value) => {
                        const { corners, ...square } = record;
                        const shape = value as BlockCorners["shape"] | "";
                        const size = corners?.size ?? 2;
                        change(shape ? fitted({ ...square, corners: { shape, size } }) : square);
                      },
                    ),
                  ),
                  ...(record.corners && mostCorner(record.corners.shape, record) > 1
                    ? [
                        slider(
                          "Size of the corners",
                          {
                            min: 1,
                            max: mostCorner(record.corners.shape, record),
                            value: record.corners.size,
                          },
                          (size) =>
                            change(fitted({ ...record, corners: { ...record.corners!, size } })),
                          tiles,
                        ),
                      ]
                    : []),
                ]
              : []),
            ...damageFields(record, around, (next) => change(fitted(next, next))),
          ]
        : []),
      ...(record.kind === "block"
        ? [
            field(
              "Roof shape",
              select(
                [{ value: "", name: "Flat" }, ...named(SLOPES)],
                record.roofRecipe ?? "",
                (roofRecipe) => {
                  // A sloped roof is covered with other things than a flat one, and has no corners
                  // that are cut off or round, no fallen parts and no
                  // holes, and nobody walks on it.
                  const { roofRecipe: was, corners, terrace, ...rest } = record;
                  const roofFamily =
                    Boolean(was) === Boolean(roofRecipe)
                      ? record.roofFamily
                      : first("roof", blockRoofFamilies(roofRecipe));
                  const next = roofRecipe
                    ? { ...rest, roofRecipe, roofFamily }
                    : {
                        ...rest,
                        roofFamily,
                        ...(corners ? { corners } : {}),
                        ...(terrace ? { terrace } : {}),
                      };
                  change(fitted(next));
                },
              ),
            ),
          ]
        : []),
      field(
        "Roof",
        select(named(roofs), record.roofFamily, (roofFamily) => change({ ...record, roofFamily })),
      ),
      ...(record.roofRecipe === ROOF_OWN.id && record.kind === "banded"
        ? [
            ownPieces(gameRoofs(), record.roofFamily, (roofFamily) =>
              change({ ...record, roofFamily }),
            ),
          ]
        : []),
      ...(record.kind === "block" && !record.roofRecipe && Object.keys(gameTops()).length > 0
        ? [
            foldedPieces(
              "Your own roofs",
              () => wallPictures(gameTops()),
              record.roofFamily,
              (roofFamily) => change({ ...record, roofFamily }),
              Object.hasOwn(gameTops(), record.roofFamily),
            ),
          ]
        : []),
      ...(record.kind === "block" && !record.roofRecipe ? roofFields() : []),
      ...record.floors.flatMap((floor, i) => {
        const build = (family: string) =>
          change({
            ...record,
            floors: record.floors.map((f, j) => (j === i ? { ...f, family } : f)),
          });
        const levels =
          record.floors.length === 2 ? ["Lower", "Upper"] : ["Lower", "Middle", "Upper"];
        const label =
          record.floors.length === 1
            ? "Walls"
            : record.kind === "block"
              ? `${levels[i]} walls`
              : `Floor ${i + 1}`;
        const list = field(
          label,
          select(named(offered("wall", allWalls, floor.family)), floor.family, build),
        );
        const high = i < record.floors.length - 1 && record.kind === "block" ? [rowsOf(i)] : [];
        if (record.kind === "timber" || !hasOwnWalls) return [list, ...high];
        const pictures = foldedPieces(
          "Your own walls",
          () => wallPictures(gameWalls()),
          floor.family,
          build,
          Object.hasOwn(gameWalls(), floor.family),
        );
        return [list, pictures, ...high];
      }),
      ...(record.kind === "block"
        ? [
            h(
              "div",
              { className: "ms-pair" },
              wallAbove && button("Another wall higher up", () => change(wallAbove)),
              record.floors.length > 1 &&
                button("Take the upper wall off", () => change(withoutWallAbove(record))),
            ),
            ...(record.floors.length > 1
              ? [
                  tick("A line of stone between them", Boolean(record.ledges), (on) => {
                    const { ledges: _was, ...plainWalls } = record;
                    change(on ? { ...plainWalls, ledges: true } : plainWalls);
                  }),
                ]
              : []),
          ]
        : []),
      ...(record.kind === "timber" || record.kind === "block"
        ? []
        : [
            h(
              "div",
              { className: "ms-pair" },
              record.floors.length < 3 &&
                button("Add a floor", () =>
                  change({ ...record, floors: [...record.floors, record.floors.at(-1)!] }),
                ),
              record.floors.length > 1 &&
                button("Take one off", () =>
                  change({ ...record, floors: record.floors.slice(0, -1) }),
                ),
            ),
            field(
              "Shop front",
              select(
                [
                  { value: "", name: "None" },
                  ...named(offered("storefront", STOREFRONT_FAMILIES, record.storefront)),
                ],
                record.storefront ?? "",
                (storefront) => {
                  const { storefront: was, shopLit, ...rest } = record;
                  const isLit = was ? shopLit : true;
                  change(
                    storefront
                      ? { ...rest, storefront, ...(isLit ? { shopLit: true } : {}) }
                      : rest,
                  );
                },
              ),
            ),
            ...(record.storefront
              ? [
                  tick("Lights on in the shop", Boolean(record.shopLit), (on) => {
                    const { shopLit: _was, ...rest } = record;
                    change(on ? { ...rest, shopLit: true } : rest);
                  }),
                ]
              : []),
          ]),
      field(
        "Door",
        select(
          [
            { value: "", name: "None" },
            ...fits(doors, "door").map((d) => ({ value: d.name, name: plain(d.name) })),
          ],
          record.door?.prefab ?? "",
          hang,
        ),
      ),
      ...ownOf(fits(doors, "door"), "Your own doors", record.door?.prefab ?? "", hang),
      ...(record.door
        ? [
            slider(
              "Door position",
              {
                ...doorRange(record),
                value: record.door.col,
              },
              (col) => change(fitted({ ...record, door: { ...record.door!, col } })),
              (v) => `${v} from the left`,
            ),
          ]
        : []),
      ...(record.door &&
      record.kind !== "timber" &&
      record.kind !== "block" &&
      (PIECES[record.door.prefab]?.w ?? 1) === 1
        ? [
            field(
              "Sign",
              select(
                [
                  { value: "", name: "None" },
                  ...signs.map((s) => ({ value: s.name, name: plain(s.name) })),
                ],
                record.door.sign ?? "",
                (sign) => {
                  const { prefab, col } = record.door!;
                  change({ ...record, door: { prefab, col, ...(sign ? { sign } : {}) } });
                },
              ),
            ),
          ]
        : []),
      field(
        "Windows",
        select(
          [
            { value: "", name: "None" },
            ...fits(panes, "windows").map((w) => ({ value: w.name, name: plain(w.name) })),
          ],
          record.windows?.prefab ?? "",
          glaze,
        ),
      ),
      ...ownOf(fits(panes, "windows"), "Your own windows", record.windows?.prefab ?? "", glaze),
      ...(isAdded
        ? []
        : [
            field(
              "Paved base",
              select(
                [
                  { value: "", name: "None" },
                  ...OVERLAYS.paving.names.map((name) => ({ value: name, name: plain(name) })),
                ],
                record.pad ?? "",
                (pad) => {
                  const { pad: _was, ...rest } = record;
                  change(pad ? { ...rest, pad } : rest);
                },
              ),
            ),
          ]),
      ...(record.kind === "timber" ? [] : ironFields(record, unseen, change)),
    ];
  }

  // ---- things to place ----
  const thumbs = new Map<string, HTMLImageElement>();
  /** Sheets this game doesn't have yet: what is on them can't be placed. */
  const missing = new Set<string>();
  type Art = PlanRect & Pick<Prefab, "pack" | "drawnFrom"> & { parts?: readonly PlanPoint[] };
  /** Draws a thing from its sheet, whose tiles each have a border when the game serves it. */
  function drawArt(
    c: CanvasRenderingContext2D,
    sheet: HTMLImageElement,
    art: Art,
    at: PlanPoint,
    size: number,
  ): void {
    const gutter = config.gutter ?? 0;
    const from = (tile: number) => tile * (TILE + 2 * gutter) + gutter;
    for (const { x, y } of rectTiles({ x: 0, y: 0, w: art.w, h: art.h })) {
      const { columns, rows } = art.drawnFrom ?? {};
      const [sx, sy] = [from(art.x + (columns?.[x] ?? x)), from(art.y + (rows?.[y] ?? y))];
      c.drawImage(sheet, sx, sy, TILE, TILE, at.x + x * size, at.y + y * size, size, size);
    }
  }

  const picture = (name: string, size: number): HTMLElement => artCanvas(PIECES[name]!, size);

  function artCanvas(art: Art, size: number): HTMLElement {
    const el = h("canvas", { width: art.w * TILE, height: art.h * TILE });
    const scale = Math.min(size / (art.w * TILE), size / (art.h * TILE), 2);
    el.setAttribute(
      "style",
      `width:${art.w * TILE * scale}px;height:${art.h * TILE * scale}px;image-rendering:pixelated`,
    );
    void view.sheet(art.pack).then((sheet) => {
      thumbs.set(art.pack, sheet);
      const c = el.getContext("2d")!;
      if (!art.parts) return drawArt(c, sheet, art, { x: 0, y: 0 }, TILE);
      art.parts.forEach(({ x, y }, i) => {
        const at = { x: (i % art.w) * TILE, y: Math.floor(i / art.w) * TILE };
        drawArt(c, sheet, { pack: art.pack, x, y, w: 1, h: 1 }, at, TILE);
      });
    });
    return el;
  }

  const isChosen = (name: string): boolean =>
    name === things.prefab || sameThing(name).includes(things.prefab);

  function shelf(): HTMLElement {
    const list = h("div", { className: "ms-shelf" });
    const count = h("p", { className: "ms-hint" });
    const find = h("input", { type: "search", placeholder: "Find a thing", value: things.find });
    find.setAttribute("aria-label", "Find a thing");
    const EVERY_SHELF = "every";
    const shelves = select(
      [
        { value: EVERY_SHELF, name: "Every shelf" },
        ...otherShelves.map((s, i) => ({ value: String(i), name: s.name })),
      ],
      String(things.shelf),
      (value) => {
        if (value === EVERY_SHELF) {
          // That is what a search looks through.
          fill();
          find.focus();
          return;
        }
        things.shelf = Number(value);
        things.find = find.value = "";
        fill();
      },
    );
    if (kinds.length) {
      const own = kinds.map(({ name }, i) => {
        const value = String(otherShelves.length + i);
        return h("option", { value, selected: value === String(things.shelf) }, name);
      });
      shelves.append(h("optgroup", { label: "This game's own" }, ...own));
    }
    shelves.setAttribute("aria-label", "Shelf");
    const fill = () => {
      const isSearch = things.find.trim() !== "";
      shelves.value = isSearch ? EVERY_SHELF : String(things.shelf);
      const shelf = thingShelves[things.shelf];
      const pick = (from: readonly string[]) =>
        oneOfEach(
          findThings(
            from.filter((name) => !missing.has(PIECES[name]!.pack)),
            things.find,
            // Also by its look and kind, and by the name its maps go by, for whoever knows that.
            (name) => {
              const { look = "", kind = "" } = groupOf(name) ?? {};
              return [called(name), look, kind, plain(name), spelled(name)];
            },
          ),
          groupOf,
        );
      const parts = isSearch
        ? [{ name: "", pieces: pick(everything) }]
        : (shelf?.parts ?? [{ name: "", pieces: shelf?.pieces ?? [] }])
            .map((part) => ({ name: part.name, pieces: pick(part.pieces) }))
            .filter(({ pieces }) => pieces.length);
      const say = (left: number) =>
        (count.textContent =
          left || !isSearch ? `${left} to pick from` : "Nothing is called that. Try another word.");
      say(parts.reduce((sum, { pieces }) => sum + pieces.length, 0));
      list.replaceChildren();
      // Pictures are drawn as they scroll into sight.
      const seen = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          seen.unobserve(entry.target);
          const name = (entry.target as HTMLElement).dataset.piece!;
          entry.target.append(picture(name, 60));
          const { pack } = PIECES[name]!;
          view.sheet(pack).catch(() => {
            missing.add(pack);
            for (const el of list.querySelectorAll<HTMLElement>("[data-piece]")) {
              if (PIECES[el.dataset.piece!]!.pack === pack) el.remove();
            }
            say(list.querySelectorAll("[data-piece]").length);
            drawChosen();
          });
        }
      });
      const put = (name: string) => {
        const looks = looksOf(name, sameThing(name), groupOf).length;
        const { stretch } = PIECES[name]!;
        const title = [
          called(name),
          ...(looks > 1 ? [`${looks} looks`] : []),
          ...(stretch ? ["can be dragged to size"] : []),
        ].join(", ");
        const el = h("button", { type: "button", title });
        el.dataset.piece = name;
        el.setAttribute("aria-label", title);
        el.setAttribute("aria-pressed", String(isChosen(name)));
        if (looks > 1) el.dataset.looks = String(looks);
        if (stretch) {
          el.dataset.stretch = !stretch.down ? "\u2194" : !stretch.across ? "\u2195" : "\u2921";
        }
        el.addEventListener("click", () => {
          things.prefab = name;
          list
            .querySelectorAll("[aria-pressed=true]")
            .forEach((b) => b.setAttribute("aria-pressed", "false"));
          el.setAttribute("aria-pressed", "true");
          drawChosen();
        });
        seen.observe(el);
        list.append(el);
      };
      for (const { name, pieces } of parts) {
        if (name) list.append(h("h3", {}, name));
        pieces.forEach(put);
      }
    };
    find.addEventListener("input", () => {
      things.find = find.value;
      fill();
    });
    const chosen = h("div", { className: "ms-chosen" });
    const how = h(
      "p",
      { className: "ms-hint" },
      "Drag it out to the size you want, or click to put it down as it is here.",
    );
    /** The one that is picked, with its other looks and facings. */
    const drawChosen = () => {
      const { prefab } = things;
      how.hidden = !PIECES[prefab]?.stretch;
      chosen.replaceChildren(
        h("p", {}, prefab ? called(prefab) : "Nothing picked"),
        ...(prefab
          ? variants(prefab, (next) => {
              things.prefab = next;
              keepingPlace(chosen, drawChosen);
            })
          : []),
      );
      if (!prefab) return;
      const { pack } = PIECES[prefab]!;
      void view.sheet(pack).then((sheet) => thumbs.set(pack, sheet));
    };
    drawChosen();
    fill();
    return h("div", { className: "ms-things" }, find, shelves, chosen, how, count, list);
  }

  // ---- the bar, the tools and the line at the foot ----
  function drawBar(): void {
    const undo = button("Undo", () => travel(past, future));
    undo.disabled = !past.length;
    const redo = button("Redo", () => travel(future, past));
    redo.disabled = !future.length;
    if (trial) {
      const again = button("Start over", () => {
        if (edit(trial.start)) {
          preview.stop();
          pickedSound = undefined;
          picked = null;
          drawPanel();
          fit();
        }
      });
      again.disabled = plan === trial.start;
      const walk = button(
        busy ? "Getting it ready..." : "Walk around in it",
        () => void walkIn(trial),
        "ms-button ms-main",
      );
      walk.disabled = busy;
      bar.replaceChildren(
        ...(config.back
          ? [h("a", { href: config.back.url, className: "ms-link" }, config.back.name)]
          : []),
        h("strong", {}, `Your copy of ${plan.name}`),
        h("span", { className: "ms-gap" }),
        undo,
        redo,
        again,
        walk,
      );
      return;
    }
    const checks = h(
      "details",
      { className: "ms-checks" },
      h(
        "summary",
        { className: concerns.length ? "ms-warn" : "ms-fine" },
        concerns.length
          ? `${concerns.length + notes.length} to look at`
          : notes.length
            ? `Ready to build, ${count(notes.length, "note", "notes")}`
            : "Ready to build",
      ),
      h(
        "ul",
        {},
        ...(concerns.length + notes.length
          ? [...concerns, ...notes].map((concern) => {
              const { at, fix, room = OUTDOORS } = concern;
              return h(
                "li",
                {},
                at || room || fix
                  ? button(concern.text, () => lookAt(concern), "ms-link")
                  : concern.text,
              );
            })
          : [h("li", {}, "Players can arrive, and walk to every way out.")]),
      ),
    );
    drawSave();
    const publish = config.publish;
    // One button for the next step: into the game, and then open to players.
    const opens = canOpen();
    const put = button(
      opens ? "Open to players" : plan === shown ? "Build it again" : "Put it in the game",
      () => (opens ? openUp() : void toGame()),
      plan === shown && !opens ? "ms-button" : "ms-button ms-main",
    );
    put.disabled = busy;
    put.title =
      !opens && plan === shown
        ? "It is in the game. Build it again after an update, to give it what is new."
        : "";
    bar.replaceChildren(
      ...(config.back ? [backLink(config.back)] : []),
      h("strong", {}, plan.name || "Unnamed map"),
      ...(plan.rooms.length ? [placePicker()] : []),
      ...(config.back ? [] : [button("New map", newMap)]),
      button("Open a file", openFile),
      ...(config.save ? [button("Save a file", () => void keepAsFile(plan))] : []),
      h("span", { className: "ms-gap" }),
      undo,
      redo,
      button(inside ? "Whole room" : "Whole map", fit),
      checks,
      saveButton,
      ...(publish ? [put] : []),
    );
  }

  /** Saves first, so that nobody is asked whether they want to lose something. */
  function backLink({ url, name }: NonNullable<StudioConfig["back"]>): HTMLElement {
    const link = h("a", { href: url, className: "ms-link" }, name);
    link.addEventListener("click", async (event) => {
      const isNewTab = event.ctrlKey || event.metaKey || event.shiftKey;
      // After trouble the browser asks: they may want to go all the same.
      if (isNewTab || trouble || (!isDue() && !saving)) return;
      event.preventDefault();
      if (await keep()) window.location.assign(url);
    });
    return link;
  }

  const canOpen = (): boolean => plan === shown && Boolean(config.open && toOpen);

  /** Into the game, or to the first thing that is in the way of it. */
  async function toGame(): Promise<void> {
    if (busy || !config.publish) return;
    if (!concerns.length) return putInGame(config.publish);
    bar.querySelector("details")!.open = true;
    say(`Not yet: ${concerns[0]!.text} Click it in the list to go there.`, true);
  }

  function openUp(): void {
    if (busy) return;
    if (isOpen()) say("Players can go there already.");
    else if (!canOpen()) say("Put it in the game first, as it is now.");
    else if (window.confirm(toOpen!)) void letPlayersIn(config.open!);
  }

  /** Go to what a line in the list is about, with what mends it at hand. */
  function lookAt({ at, fix, room = OUTDOORS }: Concern): void {
    goTo(room, at);
    if (fix === "name") {
      picked = null;
      setTool("pick");
      panel.querySelector<HTMLInputElement>("[name=map-name]")?.focus();
      say("Give the map a name here on the right.");
    } else if (fix === "arrival") {
      setTool("start");
      say("Click the ground where players should arrive.");
    } else if (fix === "way-out") {
      setTool("ways");
      say("Drag over the tiles that lead away from here, such as the end of a road.");
    } else if (at) {
      const index = here().areas.findIndex(
        ({ x, y, exit }) => exit && !exit.url.trim() && x === at.x && y === at.y,
      );
      if (index < 0) return;
      setTool("ways");
      picked = { kind: "area", index };
      drawPanel();
      paint();
      say("Pick where it leads, on the right.");
    }
  }

  function placePicker(): HTMLElement {
    const el = select(
      [
        { value: OUTDOORS, name: "Outdoors" },
        ...plan.rooms.map((room) => ({ value: room.key, name: room.name })),
      ],
      inside,
      (place) => goTo(place),
    );
    el.setAttribute("aria-label", "Which part of the map to show");
    return el;
  }

  /** In front of a building they moved or added, if there is room and a way on from there. */
  function besideTheirs({ start }: Trial): PlanPoint | undefined {
    const stood = new Set(start.buildings.map(({ x, y }) => `${x},${y}`));
    const cutOff = (spot: PlanPoint) => walkConcerns(plan, [spot], outdoorsShut, view.roofs).length;
    const usual = walkConcerns(plan, plan.spawn, outdoorsShut, view.roofs).length;
    return plan.buildings
      .flatMap((building, index) => {
        const box = stood.has(`${building.x},${building.y}`)
          ? null
          : boxOf(plan, { kind: "building", index });
        if (!box) return [];
        return [{ x: box.x + Math.floor(box.w / 2), y: box.y + box.h }];
      })
      .findLast((spot) => !outdoorsShut(spot.x, spot.y) && cutOff(spot) <= usual);
  }

  async function walkIn(trial: Trial): Promise<void> {
    if (busy) return;
    const beside = besideTheirs(trial);
    const going = beside ? { ...plan, spawn: [beside] } : plan;
    const isShut = shutToStand(outdoorsShut, view.roofs);
    const buried = going.spawn.find(({ x, y }) => isShut(x, y));
    if (buried) {
      centreOn(buried);
      say("Something stands where you would arrive. Move it out of the way first.", true);
      return;
    }
    busy = true;
    drawBar();
    say("Building your town. This takes a few seconds.");
    try {
      await trial.walk(going);
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), true);
      busy = false;
      drawBar();
    }
  }

  // ---- saving ----
  /** Whether the page saves by itself. A map that is kept as a file waits to be asked. */
  const autosaves = Boolean(config.save) && !trial;
  let saving: Promise<boolean> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What went wrong last, until a save works. */
  let trouble: SaveError | null = null;
  let failures = 0;
  /** Sent, but nobody knows whether it arrived. */
  let unsure: MapPlan | null = null;

  /** The map without what is being dragged right now. */
  const finished = (): MapPlan => (drag && "before" in drag ? drag.before : plan);
  const isUnsaved = (): boolean => !trial && finished() !== saved;

  /** Whether it may be saved unasked: once somebody changed it, and never while it is being built. */
  const isDue = (): boolean =>
    autosaves &&
    !busy &&
    trouble?.next !== "stop" &&
    past.length + future.length > 0 &&
    isUnsaved();

  const saveButton = button("Saved", () => void keep(), "ms-button ms-save");
  function drawSave(): void {
    const isDone = !isUnsaved() && !saving;
    saveButton.textContent = saving ? "Saving" : isDone ? "Saved" : trouble ? "Not saved" : "Save";
    saveButton.disabled = busy || saving !== null || isDone;
    saveButton.classList.toggle("ms-danger", trouble !== null && !isDone);
    saveButton.classList.toggle("ms-main", !config.publish);
    saveButton.title =
      trouble?.message ??
      (autosaves ? "It saves by itself. Players see changes once you put it in the game." : "");
  }

  /** Save a little later, with all that changes until then. */
  function saveSoon(after = SAVES_AFTER): void {
    if (timer || !isDue()) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (isDue()) void keep(true);
    }, after);
  }

  /** Saves the map as it is now. Answers whether that worked. */
  async function keep(isByItself = false): Promise<boolean> {
    clearTimeout(timer);
    timer = undefined;
    while (saving) await saving;
    let isKept = true;
    while (isKept && isUnsaved()) {
      const going: MapPlan = unsure ?? finished();
      saving = send(going, isByItself);
      drawSave();
      isKept = await saving;
      saving = null;
      // What changed in the meantime can wait for its turn.
      if (going === finished() || isByItself) break;
    }
    drawSave();
    if (isKept) saveSoon();
    else if (trouble?.next === "again") {
      saveSoon(TRIES_AGAIN_AFTER[Math.min(failures, TRIES_AGAIN_AFTER.length) - 1]);
    }
    return isKept;
  }

  async function send(going: MapPlan, isByItself: boolean): Promise<boolean> {
    try {
      await (config.save ?? keepAsFile)(going);
      saved = going;
      unsure = null;
      if (trouble && isByItself) say("It is saved now.");
      trouble = null;
      failures = 0;
      return true;
    } catch (error) {
      const isNews = !trouble;
      trouble = error instanceof Error ? error : new Error(String(error));
      failures++;
      unsure = trouble.isUnsure ? going : null;
      if (isNews || !isByItself) {
        const next = trouble.next === "again" && autosaves ? " It will be tried again." : "";
        say(`It was not saved. ${trouble.message}${next}`, true);
      }
      return false;
    }
  }

  async function putInGame(publish: NonNullable<StudioConfig["publish"]>): Promise<void> {
    busy = true;
    drawBar();
    if (!(await keep())) {
      busy = false;
      drawBar();
      return;
    }
    const going = saved;
    say("Building the map. This takes a few seconds.");
    try {
      const answer = await publish();
      shown = going;
      wasBuilt = true;
      toOpen = answer.toOpen;
      say(answer.message);
      void meet();
    } catch (error) {
      say(
        `It is saved, but not in the game. ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    } finally {
      busy = false;
      drawBar();
      drawIdlePanel();
      saveSoon();
    }
  }

  async function letPlayersIn(open: () => Promise<string>): Promise<void> {
    busy = true;
    drawBar();
    try {
      const answer = await open();
      toOpen = null;
      say(answer);
    } catch (error) {
      say(`It is not open. ${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
      busy = false;
      drawBar();
      drawIdlePanel();
      saveSoon();
    }
  }

  async function keepAsFile(going: MapPlan): Promise<void> {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(going)], { type: "application/json" }),
    );
    h("a", { href: url, download: `${going.name || "map"}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openFile(): void {
    const input = h("input", { type: "file", accept: "application/json,.json" });
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const opened = readMapPlan(JSON.parse(await file.text()));
        if ("error" in opened) throw new Error(opened.error);
        goTo(OUTDOORS);
        if (edit(opened.plan)) {
          preview.stop();
          pickedSound = undefined;
          picked = null;
          drawPanel();
          fit();
        }
      } catch (error) {
        say(
          `That file did not open. ${error instanceof SyntaxError ? "It is not a saved map." : error instanceof Error ? error.message : String(error)}`,
          true,
        );
      }
    });
    input.click();
  }

  /** A small form over the page. `done` runs when it is sent. */
  function ask(
    title: string,
    fields: readonly HTMLElement[],
    done: () => void,
    go = "Start",
  ): void {
    const form = h(
      "form",
      { method: "dialog" },
      h("h2", {}, title),
      ...fields,
      h(
        "div",
        { className: "ms-pair" },
        button("Cancel", () => dialog.close()),
        h("button", { type: "submit", className: "ms-button ms-main" }, go),
      ),
    );
    const dialog = h("dialog", { className: "ms-dialog" }, form);
    form.addEventListener("submit", done);
    dialog.addEventListener("close", () => dialog.remove());
    root.append(dialog);
    dialog.showModal();
  }

  function newMap(): void {
    const name = h("input", { type: "text", value: "", maxLength: 60, required: true });
    const [across, down] = [sized(80, MAP_SIZE), sized(60, MAP_SIZE)];
    ask(
      "New map",
      [
        field("Name", name),
        field("Tiles across", across),
        field("Tiles down", down),
        h(
          "p",
          { className: "ms-hint" },
          `From ${MAP_SIZE.min} to ${MAP_SIZE.max} each way. A large town is about 120 by 88. Undo brings the map you have now back.`,
        ),
      ],
      () => {
        goTo(OUTDOORS);
        edit(blankPlan(name.value.trim(), Number(across.value), Number(down.value)));
        picked = null;
        setTool("ground");
        fit();
      },
    );
  }

  function drawRail(): void {
    rail.replaceChildren(
      ...toolsHere().map((t) => {
        const el = button(t.name, () => setTool(t.id), "");
        el.setAttribute("aria-pressed", String(t.id === tool));
        el.append(h("kbd", {}, t.key.toUpperCase()));
        return el;
      }),
    );
  }

  function setTool(next: ToolId): void {
    preview.stop();
    pickedSound = undefined;
    crossing.first = null;
    tool = next;
    showingWall = false;
    redrawing = undefined;
    if (next !== "pick" && next !== "ways") picked = null;
    part = 0;
    pickedNpc = null;
    npcSpot = null;
    message = null;
    drawRail();
    drawPanel();
    drawStatus();
    paint();
  }

  function drawStatus(): void {
    status.className = `ms-status${message?.bad ? " ms-bad" : ""}`;
    status.textContent =
      message?.text ??
      (hover && !trial
        ? `${hover.x} across, ${hover.y} down`
        : "Scroll to zoom. Hold space and drag to look around.");
  }

  window.addEventListener("keydown", (event) => {
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const target = event.target instanceof Element ? event.target : null;
    if (command && key === "s" && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (!target?.closest("dialog")) saveNow(target);
      return;
    }
    const typing = target?.closest('input:not([type="range"]),textarea,select,dialog');
    if (typing) return;
    if (command && key === "z") {
      event.preventDefault();
      if (event.shiftKey) travel(future, past);
      else travel(past, future);
    } else if (command && key === "y") {
      event.preventDefault();
      travel(future, past);
    } else if (command && !event.shiftKey && !event.altKey && "cxv".includes(key)) {
      onClipboard(event, key);
    } else if (command || event.altKey) {
      return;
    } else if (event.key.startsWith("Arrow")) {
      // A slider has a use for them itself.
      if (target?.closest("input") || drag) return;
      event.preventDefault();
      const by = event.shiftKey ? 5 : 1;
      const dx = key === "arrowleft" ? -by : key === "arrowright" ? by : 0;
      const dy = key === "arrowup" ? -by : key === "arrowdown" ? by : 0;
      if (picked) return nudge(picked, dx, dy);
      const step = 64 / camera.zoom;
      camera.x += dx * step;
      camera.y += dy * step;
      paint();
    } else if (event.key === " ") {
      if (event.target instanceof HTMLButtonElement) return;
      spaceHeld = true;
      event.preventDefault();
    } else if ((event.key === "Delete" || event.key === "Backspace") && picked) {
      event.preventDefault();
      if (drag) return;
      edit(removed(picked));
      picked = null;
      drawPicked();
      paint();
    } else if (event.key === "Escape") {
      if (drag) return;
      picked = null;
      if (crossing.first) say("");
      crossing.first = null;
      drawPicked();
      paint();
    } else {
      const chosen = toolsHere().find((t) => t.key === key);
      if (chosen) setTool(chosen.id);
    }
  });

  /** Ctrl+S, also from a field: what is typed there counts. */
  function saveNow(field: Element | null): void {
    if (field instanceof HTMLElement && field.matches("input,textarea")) {
      field.blur();
      if (field.isConnected) field.focus();
    }
    if (trial) return say("Your copy is kept as you go.");
    if (busy) return;
    void keep().then((isKept) => {
      if (isKept) say("Saved.");
    });
  }

  function onClipboard(event: KeyboardEvent, key: string): void {
    // Words somebody marked are copied as anywhere else.
    if (drag || (key !== "v" && String(window.getSelection()))) return;
    event.preventDefault();
    if (key === "v") return paste(hover);
    if (!picked) return say("Select something first.", true);
    if (!copy(picked)) return;
    if (key === "c") return say("Copied. Point where you want it and press Ctrl+V.");
    if (edit(removed(picked))) say("Cut. Point where you want it and press Ctrl+V.");
    picked = null;
    drawPicked();
    paint();
  }

  window.addEventListener("keyup", (event) => {
    if (event.key === " ") spaceHeld = false;
  });
  window.addEventListener("pagehide", () => preview.stop());
  window.addEventListener("beforeunload", (event) => {
    if (!isUnsaved() && !saving) return;
    // By the time they have answered, it is likely saved.
    if (isDue()) void keep(true);
    event.preventDefault();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && isDue()) void keep(true);
  });
  new ResizeObserver(paint).observe(stage);

  drawRail();
  drawBar();
  say("Getting the pictures.");
  const getting = message;
  const drawn = compile(plan);
  await view.loadSheets(drawn);
  view.draw(drawn);
  // Whatever somebody pressed in the meantime keeps its own words.
  if (message === getting) message = null;
  if (lost > 0) {
    say(
      `${lost === 1 ? "Something on this map is" : `${lost} things on this map are`} gone, because the art was taken away.`,
      true,
    );
  }
  settle();
  drawPanel();
  drawStatus();
  fit();
  if (leadTo) {
    setTool("ways");
    say(`Drag over the tiles that should lead to ${leadTo.name}.`);
  }
  await meet();
  // Somebody was added or changed in another tab.
  window.addEventListener("focus", () => void meet());
}

/** A tile of a sheet, by its column and row. */
type SwatchArt = RoomMaterialSwatch;

const GROUND_COLORS: Record<Ground, string> = {
  Grass: "#6f7a45",
  Dirt: "#8a6a4a",
  Sand: "#b49a6c",
  "Shallow Water": "#5f8a8f",
  "Deep Water": "#365a68",
};
