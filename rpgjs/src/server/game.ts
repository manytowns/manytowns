import { PITCH_DARK_VARIABLE } from "../shared/dark";
import { createServer, provideServerModules, type RpgPlayer } from "@rpgjs/server";
import {
  allLayers,
  FEET,
  feetOf,
  fromMiddle,
  type Point,
  property,
  type PropChange,
  soundMapOf,
  TILE,
  type TiledMap,
  type TiledObject,
  toMiddle,
} from "../world/room";
import { OUTSIDE_VARIABLE } from "../shared/outside";
import { REAL_TIME, TOWN_CLOCK_VARIABLE } from "../shared/room-light";
import {
  REAL_WEATHER_VARIABLE,
  TOWN_WEATHER_VARIABLE,
  WEATHER_NOW_VARIABLE,
} from "../shared/weather";
import { EMOTES } from "../world/emotes";
import { paceOf, quicken, WALK } from "../world/pace";
import { mindBusy } from "./busy";
import { type Cast, castOf, type Npc } from "./cast";
import { Animation, Direction } from "@rpgjs/common";
import { feetAreIn } from "../world/doors";
import type { Facing } from "../world/facing";
import {
  type Crossed,
  type Crossing,
  crossingsOf,
  type End,
  howOver,
  lookOver,
  onWay,
  outOf,
  sagOf,
  STEPS_PX,
  type Way,
  wayAt,
  waysOver,
  wayTakes,
} from "../world/crossings";
import { heightOf, standingAt, standingThere } from "../world/roofs";
import { canSee, withShut } from "../world/reach";
import { SEATED, seatNear, SITS } from "../world/seats";
import { hasWheels, movesOf } from "../../../packages/api/src/chat/rp-moves";
import type { SoundMap } from "../shared/sound-paths";
import { doors } from "./doors";
import { isCopy } from "./forget-rooms";
import { mindFallen } from "./fallen";
import type { Figure, Figures } from "./figures";
import { holding, type HoldNote } from "./holds";
import type { Stage } from "./npc-line";
import type { RoomMap } from "../../../packages/spatial-bot/src/room-map.ts";
import type { PlacedFigure } from "./placed-figures.ts";
import type { Room } from "./rooms";
import { propsSince } from "./rooms";
import { keepIn } from "./keep";
import { keepUp } from "./keep-up";
import { keepLobbyQuiet, leaveLobby } from "./lobby";
import { presence } from "./presence";
import { seating } from "./seats";
import { asSeenBy, hidings, UNSEEN, type Viewer } from "./unseen";
import { playedVisibility } from "./played-visibility.ts";
import { quietSource } from "./npc-sources.ts";
import {
  cameIn,
  forgetTickets,
  isExpected,
  nextId,
  type Visit,
  useTicket,
  wentOut,
} from "./visits";

const LONGEST_LINE = 200;
const LONGEST_NOTE = 20_000;
/** What one person may send in ten seconds. */
const MOST = {
  say: 10,
  emote: 10,
  event: 100,
  remember: 60,
  call: 400,
  pace: 100,
  props: 60,
  drag: 10,
  sit: 20,
  climb: 20,
};
const PER_MS = 10_000;
/** What a room script sends when it moved a door. */
const DOORS_CHANGED = "manytowns-doors";
/** What pages send when the game changed something about the people in the room. */
const GAME_CHANGED = "manytowns-game";
/** Somebody made a move at a game table, which may have won it (api: chat/rp-game-table.ts). */
const TABLE_CHANGED = "manytowns-game-table";
/** When somebody was healed, or died. */
const HEALTH_CHANGED = ["manytowns-heal", GAME_CHANGED];
/** As long as the way through a door may take. */
const ON_THE_WAY_MS = 10_000;

export const people = presence();
export const keep = keepIn(process.env.STATE_FILE ?? "rooms.state.json");

let mayCall = true;
/** Without this no browser can set up a direct call, whatever it was changed to ask for. */
export const refuseCalls = (): void => void (mayCall = false);

const addresses = new Map<string, string>();
const visitOf = new WeakMap<RpgPlayer, Visit>();
/** What people show of themselves to each other: a disguise, a wound, a stand they mind. */
const shown = new Map<string, Record<string, unknown>>();
/** What a room remembers for everybody in it. */
const remembered = new Map<string, Map<string, unknown>>();
/** Said by our own server. No map has them, so nobody in a room can write them. */
const SERVER_SAYS = [REAL_WEATHER_VARIABLE, WEATHER_NOW_VARIABLE, OUTSIDE_VARIABLE];
const variables = new Map<string, Map<string, TiledObject>>();

const sent = new WeakMap<RpgPlayer, Map<string, number[]>>();
function mayDo(player: RpgPlayer, what: keyof typeof MOST): boolean {
  const now = Date.now();
  const mine = sent.get(player) ?? new Map<string, number[]>();
  const recent = (mine.get(what) ?? []).filter((at) => now - at < PER_MS);
  sent.set(player, mine.set(what, recent));
  return recent.length < MOST[what] && !!recent.push(now);
}
const isPlayer = (one: RpgPlayer) => visitOf.has(one);
const nameOf = (map: any) => String(map.id).replace(/^map-/u, "");
const fits = (note: unknown) => JSON.stringify(note ?? null).length <= LONGEST_NOTE;

function variablesOf(map: TiledMap): Map<string, TiledObject> {
  const found = [...allLayers(map.layers)]
    .flatMap(([, { objects }]) => objects ?? [])
    .filter((one) => (one.class || one.type) === "variable");
  const known = new Map(found.map((one) => [one.name, one]));
  // Where there is a time of day there is weather, kept by the same people.
  const clock = known.get(TOWN_CLOCK_VARIABLE);
  if (clock) known.set(TOWN_WEATHER_VARIABLE, { ...clock, name: TOWN_WEATHER_VARIABLE });
  // Any room can be made pitch dark, by whoever keeps the lights, until everybody has gone.
  const properties = [
    { name: "writableBy", type: "string", value: "lightkeeper" },
    { name: "default", type: "bool", value: false },
  ];
  const dark = { name: PITCH_DARK_VARIABLE, type: "variable", properties };
  known.set(PITCH_DARK_VARIABLE, dark as TiledObject);
  return known;
}

/** What props stop people, laid over the walls of the map so it can change around them. */
const PROPS = "props";
/** Where people can sit in the room. */
const SEATS = "seats";
const rooms = new Map<string, Room>();
let lookAtProps = (_room: string): void => {};
/** Who can read a room again when somebody in it says they changed its props. */
export const readPropsWith = (how: typeof lookAtProps) => void (lookAtProps = how);

/** After a room was set up, and after each change to its props. */
export function layProps(room: Room, change?: PropChange): void {
  rooms.set(room.id, room);
  const map = open.get(room.id)?.map;
  map?.replaceStreamedStaticHitboxes(PROPS, room.propWalls);
  if (!change) return;
  map?.broadcast(PROPS, change);
  map?.broadcast(SEATS, room.seats);
}

const holds = holding();
const holdOn = (player: RpgPlayer) => {
  const visit = visitOf.get(player);
  return visit && holds.of(visit.room, visit.uuid);
};

/** Who lies where, and who drags them. A place is as RPG-JS counts it. */
export const fallen = mindFallen(
  (map, at) => {
    const { x, y } = feetOf(at);
    const [room, height] = [rooms.get(nameOf(map)), heightOf(at)];
    const grid = height ? room?.roofGrids[height] : room?.grid;
    const isWall = grid?.[Math.floor(y / TILE)]?.[Math.floor(x / TILE)];
    return !!isWall || doors.shut(map).some((door) => feetAreIn(at, door));
  },
  (player) => !!holdOn(player),
);

/** Who is in the middle of something the game settles. */
export const busy = mindBusy();

const sitters = seating();
/** They stand again, for everybody to see. */
function standUp(map: any, id: string): void {
  if (sitters.leave(nameOf(map), id)) showOf(map, id, SEATED, null);
}
function showOf(map: any, id: string, name: string, value: unknown): void {
  shown.set(id, { ...shown.get(id), [name]: value });
  map.broadcast("shows", { id, name, value });
}

/** Who is on a ladder, a rope or another crossing now. */
const underway = new Map<
  string,
  Crossed & { map: any; to: Required<Point>; since: number; done(): void }
>();
/** On the way over they count as where it takes them: nobody can stay on it. */
const placeOf = (player: RpgPlayer): Point =>
  underway.get(player.id)?.to ?? { x: player.x(), y: player.y(), z: player.z() };

/** Nearer than this somebody stands on the same spot. */
const SAME_SPOT_PX = 20;
/** Where they come out: beside whoever stands there already. Undefined when something is in the way. */
function comesOut(map: any, player: RpgPlayer, { far }: Way): Required<Point> | undefined {
  const there = rooms.get(nameOf(map))!;
  const { height } = far;
  const grid = height ? there.roofGrids[height] : there.grid;
  const shut = height ? [] : doors.shut(map);
  const players: RpgPlayer[] = map.getPlayers().filter(isPlayer);
  const others = players.filter((one) => one.id !== player.id).map(placeOf);
  const npcs = open
    .get(nameOf(map))!
    .cast.list()
    .map(({ at }) => fromMiddle(at));
  const isTaken = (at: Point) =>
    [...others, ...npcs].some(
      (one) => heightOf(one) === height && Math.hypot(one.x - at.x, one.y - at.y) < SAME_SPOT_PX,
    );
  const [column, row] = far.cell;
  const spots = [
    [0, 0],
    [0, 1],
    [1, 0],
    [-1, 0],
    [0, -1],
  ]
    .map(([right, down]) => [column + right!, row + down!] as const)
    .filter(([x, y]) => grid?.[y]?.[x] === 0)
    .map((cell) => outOf(there.map, { cell, height }))
    .filter((at) => !shut.some((door) => feetAreIn(at, door)));
  return spots.find((at) => !isTaken(at)) ?? spots[0];
}
/** Our server moves them, so nobody goes through a wall. */
function setOut(map: any, player: RpgPlayer, way: Way, to: Required<Point>, done: () => void) {
  const { id } = player;
  const from = placeOf(player);
  standUp(map, id);
  map.stopMovement(player);
  player.canMove = false;
  const { faces, isWalking } = lookOver(way);
  player.changeDirection(DIRECTIONS[faces]);
  player.setGraphicAnimation(isWalking ? Animation.Walk : Animation.Stand);
  const note = { from, to, ms: wayTakes(way), how: howOver(way), sag: sagOf(way.crossing) };
  underway.set(id, { ...note, map, since: Date.now(), done });
  holds.moved(nameOf(map), visitOf.get(player)!.uuid, to);
  player.emit("climb", note);
}

interface CrossingAsker {
  whyNotCross(room: string, who: string, crossing: Crossing): Promise<string | null>;
  crossed(room: string, who: string, crossing: Crossing): Promise<void>;
}
let askGame: CrossingAsker | undefined;
/** The game may have a say in who crosses, and hears of it. */
export const askCrossingsWith = (how: CrossingAsker) => void (askGame = how);
const NO_ANSWER = "That didn't work. Try again in a moment.";
/** Who waits for the game's answer. */
const asking = new Set<string>();
/** Over the crossing they stand at. */
async function cross(map: any, player: RpgPlayer, asked: unknown): Promise<void> {
  const { id } = player;
  const crossingId = typeof asked === "string" ? asked : undefined;
  const wayNow = () => {
    const there = rooms.get(nameOf(map));
    const isFree =
      map.players()[id] === player &&
      !underway.has(id) &&
      !holdOn(player) &&
      !fallen.isDown(map, id) &&
      !fallen.isDragged(id);
    return isFree && there ? wayAt(there.map, placeOf(player), STEPS_PX, crossingId) : undefined;
  };
  const way = wayNow();
  if (!way || asking.has(id)) return;
  const { crossing } = way;
  const refuse = (why: string) => player.emit("climb", { why });
  const isLadder = crossing.kind === "ladder";
  if (fallen.isDragging(id))
    return refuse(`You can't ${isLadder ? "climb" : "go across"} while you drag somebody.`);
  if (hasWheels(visitOf.get(player)!.picture)) {
    return refuse(
      isLadder
        ? "You can't get up a ladder in a wheelchair. Look for a door."
        : "You can't get across there in a wheelchair. Look for another way.",
    );
  }
  if (!comesOut(map, player, way)) return refuse("Something is in the way at the other end.");
  const { address, account } = visitOf.get(player)!;
  asking.add(id);
  try {
    const why = await askGame?.whyNotCross(address, account, crossing);
    if (why) return refuse(why);
  } catch (error) {
    console.error("Could not ask the game who may cross", error);
    return refuse(NO_ANSWER);
  } finally {
    asking.delete(id);
  }
  // They may have walked off, or left, while we asked.
  const [now, to] = [wayNow(), comesOut(map, player, way)];
  if (!now || !to || fallen.isDragging(id)) return refuse(NO_ANSWER);
  setOut(map, player, now, to, () => {
    askGame
      ?.crossed(address, account, crossing)
      .catch((error) => console.error("Could not tell the game who crossed", error));
  });
}
/** The game sends somebody over, whatever keeps them there otherwise. */
const REACH_PX = 2.5 * TILE;
function sendOver(map: any, player: RpgPlayer, crossingId: string): boolean {
  const { id } = player;
  if (underway.has(id) || fallen.isDragged(id) || fallen.isDragging(id)) return false;
  const there = rooms.get(nameOf(map))!.map;
  const at = placeOf(player);
  const [nearest] = waysOver(there)
    .filter(({ crossing, near }) => crossing.id === crossingId && near.height === heightOf(at))
    .map((way) => {
      const { x, y } = outOf(there, way.near);
      return { way, px: Math.hypot(x - at.x, y - at.y) };
    })
    .sort((a, b) => a.px - b.px);
  if (!nearest || nearest.px > REACH_PX) return false;
  const to = comesOut(map, player, nearest.way);
  if (to) setOut(map, player, nearest.way, to, () => {});
  return !!to;
}
function crossOn(map: any): void {
  for (const [id, way] of underway) {
    if (way.map !== map) continue;
    const player: RpgPlayer | undefined = map.players()[id];
    if (!player) {
      underway.delete(id);
      continue;
    }
    const part = Math.min(1, (Date.now() - way.since) / way.ms);
    const { x, y, z } = part < 1 ? onWay(way, part) : way.to;
    map.setBodyPosition(id, x, y, "top-left");
    player.z.set(z);
    if (part < 1) continue;
    underway.delete(id);
    player.setGraphicAnimation(Animation.Stand);
    player.canMove = !holdOn(player) && !fallen.isDragged(id);
    way.done();
  }
}
/** Everybody this one is in the room as: one for each window they have open. */
const playersOf = (map: any, uuid: string): RpgPlayer[] =>
  map.getPlayers().filter((one: RpgPlayer) => visitOf.get(one)?.uuid === uuid);

/** They stay where they are, or no longer, and their browser hears of it. */
function minds(map: any, player: RpgPlayer): void {
  const hold = holdOn(player);
  if (hold) map.stopMovement(player);
  player.canMove = !hold && !fallen.isDragged(player.id) && !underway.has(player.id);
  const note: HoldNote = { at: placeOf(player), ...(hold && { says: hold.says }) };
  player.emit("held", note);
}

let isPlacedSource = (_uuid: string): boolean => false;
let placedSourceUuids = (): string[] => [];
/** Source suppression is separate from hiding: even staff see only the placed body. */
export function placedSourcesWith(
  read: typeof isPlacedSource,
  uuids: typeof placedSourceUuids,
): void {
  isPlacedSource = read;
  placedSourceUuids = uuids;
}
const unseen = hidings();
const playedHiding = playedVisibility<RpgPlayer>((one) => visitOf.get(one)?.uuid);
const allPlayers = (): RpgPlayer[] =>
  [...open.values()].flatMap(({ map }) => map.getPlayers().filter(isPlayer));
function hiddenFromViewer(
  room: string,
  viewer: Viewer | undefined,
  uuid: string,
  player?: RpgPlayer,
): boolean {
  if (isPlacedSource(uuid) || unseen.isFrom(room, viewer, uuid)) return true;
  const sources = player
    ? [playedHiding.sourceOf(player)]
    : playersOf(open.get(room)?.map ?? { getPlayers: () => [] }, uuid).map((one) =>
        playedHiding.sourceOf(one),
      );
  return sources.some((source) => {
    if (!source || viewer?.uuid === uuid || viewer?.isStaff) return false;
    return unseen.isFrom(source.room, viewer, source.uuid);
  });
}
function isHiddenFigure(room: string, uuid: string, player?: RpgPlayer): boolean {
  if (isPlacedSource(uuid) || unseen.isHidden(room, uuid)) return true;
  const sources = player
    ? [playedHiding.sourceOf(player)]
    : playersOf(open.get(room)?.map ?? { getPlayers: () => [] }, uuid).map((one) =>
        playedHiding.sourceOf(one),
      );
  return sources.some((source) => {
    if (!source) return false;
    return unseen.isHidden(source.room, source.uuid);
  });
}
/** Who each browser was told is in the room with it. */
const knows = new WeakMap<RpgPlayer, Set<string>>();
function hiddenFrom(map: any, player: RpgPlayer) {
  const room = nameOf(map);
  const visit = visitOf.get(player);
  const viewer = visit && { uuid: visit.uuid, isStaff: visit.tags.includes("admin") };
  const [hidden, hiddenUuids] = [new Set<string>(), new Set<string>()];
  for (const [id, one] of Object.entries<RpgPlayer>(map.players())) {
    if (id === player.id) continue;
    const them = visitOf.get(one);
    // Nobody is shown before we know who they are.
    if (them && !hiddenFromViewer(room, viewer, them.uuid, one)) continue;
    hidden.add(id);
    if (them) hiddenUuids.add(them.uuid);
  }
  for (const npc of open.get(room)?.cast.list() ?? []) {
    if (!isPlacedSource(npc.uuid) && !unseen.isFrom(room, viewer, npc.uuid)) continue;
    hidden.add(npc.id);
    hiddenUuids.add(npc.uuid);
  }
  return { hidden, hiddenUuids };
}
/** Everything a room says goes through here, once for each browser. */
function keepUnseen(map: any): void {
  const send = map.interceptorPacket.bind(map);
  map.interceptorPacket = (player: RpgPlayer | undefined, packet: any, conn: unknown) => {
    if (!player) return send(player, packet, conn);
    // The map may add a full sprite snapshot while it prepares a patch. Filter after that.
    const prepared = send(player, packet, conn);
    if (!prepared) return prepared;
    const seen = asSeenBy({ ...hiddenFrom(map, player), knows: knows.get(player) }, prepared);
    if (seen?.type === "room")
      knows.set(player, new Set(seen.value.people.map(({ id }: { id: string }) => id)));
    return seen;
  };
}
/** Who was hidden just now goes from the screens of the others, and who no longer is comes back. */
function lookWhoIsSeen(map: any): void {
  const inside = map.getPlayers().filter((one: RpgPlayer) => isPlayer(one) && knows.has(one));
  for (const one of inside) {
    const { id } = one;
    const isHidden = isHiddenFigure(nameOf(map), visitOf.get(one)!.uuid, one);
    if (!!shown.get(id)?.[UNSEEN] !== isHidden) showOf(map, id, UNSEEN, isHidden || null);
  }
  for (const viewer of inside) {
    const { hidden } = hiddenFrom(map, viewer);
    let isChanged = false;
    for (const one of inside) {
      const [isKnown, isHidden] = [knows.get(viewer)!.has(one.id), hidden.has(one.id)];
      if (isKnown !== isHidden || viewer === one) continue;
      isChanged = true;
      const figure = { [one.id]: isHidden ? "$delete" : {} };
      if (!isHidden) map.spatialVisiblePlayerIds?.get(viewer.id)?.delete(one.id);
      map.$send((viewer as any).conn, { type: "sync", value: { players: figure } });
      if (isHidden) viewer.emit("left", { id: one.id });
      else viewer.emit("came", aboutPlayer(one));
    }
    for (const npc of open.get(nameOf(map))?.cast.list() ?? []) {
      const isKnown = knows.get(viewer)!.has(npc.id);
      const isHidden = hidden.has(npc.id);
      if (isKnown !== isHidden) continue;
      isChanged = true;
      // Ask RPG-JS for a full event snapshot after this viewer lost its sprite.
      if (!isHidden) map.spatialVisibleEventIds?.get(viewer.id)?.delete(npc.id);
      map.$send((viewer as any).conn, {
        type: "sync",
        value: { events: { [npc.id]: isHidden ? "$delete" : {} } },
      });
      if (isHidden) viewer.emit("left", { id: npc.id });
      else viewer.emit("came", aboutNpc(npc));
    }
    if (!isChanged) continue;
    fallen.tell(map, viewer);
    busy.tell(map, viewer);
  }
}

/** A room as it is now. What it remembers stays, apart from what the map no longer has. */
/** The hour the game's towns start at, until staff pick one. */
let startHour: string | undefined;
function firstOf(name: string, variable: TiledObject): unknown {
  const said = property(variable, "default");
  return name === TOWN_CLOCK_VARIABLE && said === REAL_TIME ? (startHour ?? said) : said;
}
/** Known once somebody comes in. Rooms that are open by then, such as for the NPCs, change over. */
export function startAt(hour: string | undefined): void {
  if (hour === startHour) return;
  startHour = hour;
  for (const [room, known] of variables) {
    const clock = known.get(TOWN_CLOCK_VARIABLE);
    if (!clock || keep.of(room)[TOWN_CLOCK_VARIABLE] !== undefined) continue;
    sayIn(room, TOWN_CLOCK_VARIABLE, firstOf(TOWN_CLOCK_VARIABLE, clock));
    hearers
      .get(room)
      ?.forEach((heard) =>
        heard(TOWN_CLOCK_VARIABLE, remembered.get(room)!.get(TOWN_CLOCK_VARIABLE)),
      );
    weatherPicked(room);
  }
}

export function setUpRoom({ id, map }: Room): void {
  const known = variablesOf(map);
  const before = remembered.get(id) ?? new Map(Object.entries(keep.of(id)));
  variables.set(id, known);
  const now = new Map(
    [...known].map(([name, one]) => [name, before.get(name) ?? firstOf(name, one)]),
  );
  for (const name of SERVER_SAYS) if (before.has(name)) now.set(name, before.get(name));
  remembered.set(id, now);
}

const aboutPlayer = (player: RpgPlayer) => {
  const { id, uuid, name } = visitOf.get(player)!;
  return { id, uuid, name, state: shown.get(id) ?? {} };
};

/** Marked, because a program may send somebody in under any id, also one a player could have. */
const aboutNpc = ({ id, uuid, name }: Pick<Npc, "id" | "uuid" | "name">) => {
  return { id, uuid, name, state: {}, isNpc: true };
};

/** The rooms RPG-JS has open, and the NPCs in them, by the room's id. */
const open = new Map<string, { map: any; cast: Cast }>();
const programEntries = new Map<
  string,
  { address: string; uuid: string; name: string; remove: () => void; listed: boolean }
>();
function listProgram(
  id: string,
  one: { address: string; uuid: string; name: string; remove: () => void; listed: boolean },
): void {
  const wanted = !isPlacedSource(one.uuid);
  if (wanted === one.listed) return;
  one.listed = wanted;
  if (wanted) people.came(one.address, id, { uuid: one.uuid, name: one.name, remove: one.remove });
  else people.left(one.address, id);
}
/** Before a placed body appears, take its autonomous source out of every view and list. */
export function npcSourcesChanged(): void {
  for (const [id, one] of programEntries) listProgram(id, one);
  for (const { map } of open.values()) lookWhoIsSeen(map);
}
const hearers = new Map<string, Set<(name: string, value: unknown) => void>>();

/** Everybody in the room hears of it, unless the map says they may not change it. */
function remember(room: string, tags: string[], name: string, value: unknown): void {
  const variable = variables.get(room)?.get(name);
  if (!variable) return;
  const keeper = property(variable, "writableBy");
  if (keeper && !tags.includes(String(keeper))) return;
  remembered.get(room)!.set(name, value);
  if (property(variable, "persist") === true) keep.put(room, name, value);
  open.get(room)?.map.broadcast("remembers", { name, value });
  hearers.get(room)?.forEach((heard) => heard(name, value));
  if (name === TOWN_WEATHER_VARIABLE || name === TOWN_CLOCK_VARIABLE) weatherPicked(room);
}

let weatherPicked = (_room: string): void => {};
/** Who wants to know that staff picked another weather or hour. */
export const watchWeather = (how: typeof weatherPicked) => void (weatherPicked = how);
/** What a room keeps, also while nobody has been in it. */
export const keptIn = (room: string, name: string): unknown =>
  remembered.get(room)?.get(name) ??
  keep.of(room)[name] ??
  (name === TOWN_CLOCK_VARIABLE ? startHour : undefined);
/** Our own server's word, to everybody in the room and whoever comes in later. */
export function sayIn(room: string, name: string, value: unknown): void {
  remembered.get(room)?.set(name, value);
  open.get(room)?.map.broadcast("remembers", { name, value });
}

/** Long enough to come back after a lost connection. */
const EMPTY_MS = 5 * 60_000;
const emptied = new Map<string, NodeJS.Timeout>();
/** Whoever comes next must not find a room dark that nobody there can light up again. */
function liftDarkLater(room: string): void {
  clearTimeout(emptied.get(room));
  const lift = () => {
    if (isInUse(room)) return;
    sayIn(room, PITCH_DARK_VARIABLE, false);
    if (isCopy(room) && !emptyCopy(room)) liftDarkLater(room);
  };
  emptied.set(room, setTimeout(lift, EMPTY_MS).unref());
}

/** Everybody in the room, and where the middle of their figure is. */
export function everybodyIn(room: string): { id: string; uuid: string; name: string; at: Point }[] {
  const { map, cast } = open.get(room)!;
  const players: RpgPlayer[] = map
    .getPlayers()
    .filter((one: RpgPlayer) => isPlayer(one) && !isPlacedSource(visitOf.get(one)!.uuid));
  return [
    ...players.map((one) => {
      const { id, uuid, name } = visitOf.get(one)!;
      return { id, uuid, name, at: toMiddle(placeOf(one)) };
    }),
    ...cast.list().filter(({ uuid }) => !isPlacedSource(uuid)),
  ];
}

/** A room as the NPCs' program sees it. */
const ownUuid = (uuid: string) => uuid.replace(/^npc:/u, "");
const matchingPlayer = (one: RpgPlayer, uuid: string) => {
  const visit = visitOf.get(one);
  return !!visit && ownUuid(visit.uuid) === ownUuid(uuid);
};
/** Same grid and route search as the townsfolk, with this room's live doors overlaid. */
export function figureRouteMap(room: string): RoomMap | undefined {
  const there = rooms.get(room);
  const current = open.get(room)?.map;
  if (!there || !current) return undefined;
  const { width, height } = there.map;
  const costs = Float64Array.from(there.grid.flat().map((solid) => (solid ? Infinity : 1)));
  for (const box of doors.shut(current)) {
    for (let y = Math.floor(box.y / TILE); y < Math.ceil((box.y + box.height) / TILE); y++) {
      for (let x = Math.floor(box.x / TILE); x < Math.ceil((box.x + box.width) / TILE); x++) {
        if (x >= 0 && y >= 0 && x < width && y < height) costs[y * width + x] = Infinity;
      }
    }
  }
  return {
    width,
    height,
    tileWidth: TILE,
    tileHeight: TILE,
    costs,
    entryPoints: [],
    crossings: new Map(),
    lamps: [],
  };
}
let placedMetadata = (_uuid: string): PlacedFigure | undefined => undefined;
export const placedMetadataWith = (read: typeof placedMetadata) => void (placedMetadata = read);
export function stageOf(room: string, address: string): Stage {
  const { map, cast } = open.get(room)!;
  let height = 0;
  return {
    routeMap: () => figureRouteMap(room),
    hasPlayer: (uuid) => map.getPlayers().some((one: RpgPlayer) => matchingPlayer(one, uuid)),
    isStaff: (uuid) =>
      map
        .getPlayers()
        .some(
          (one: RpgPlayer) =>
            matchingPlayer(one, uuid) &&
            visitOf.get(one)!.tags.some((tag) => tag === "admin" || tag === "editor"),
        ),
    visibilityRoom: room,
    copyVisibility(uuid, to) {
      if (to.visibilityRoom) unseen.copy(room, uuid, to.visibilityRoom);
    },
    copySourceVisibility(sourceUuid, placedUuid) {
      unseen.copySource(sourceUuid, room, placedUuid);
    },
    playingVisibility(sourceUuid, ownerUuid, isIn) {
      const source = { room, uuid: sourceUuid };
      if (isIn) playedHiding.start(source, ownerUuid, allPlayers());
      else playedHiding.end(source, ownerUuid, allPlayers());
      for (const { map } of open.values()) lookWhoIsSeen(map);
    },
    playerAt: (uuid) => {
      const player = map.getPlayers().find((one: RpgPlayer) => matchingPlayer(one, uuid));
      return player ? toMiddle(placeOf(player)) : undefined;
    },
    isOnline: (uuid) =>
      [...open.values()].some(({ map }) =>
        map.getPlayers().some((one: RpgPlayer) => matchingPlayer(one, uuid)),
      ),
    isHiddenFrom(viewer, uuid) {
      const player = [...open.values()]
        .flatMap(({ map }) => map.getPlayers())
        .find((one: RpgPlayer) => matchingPlayer(one, viewer.uuid));
      const visit = player && visitOf.get(player);
      return hiddenFromViewer(
        room,
        visit && { uuid: visit.uuid, isStaff: visit.tags.includes("admin") },
        uuid,
      );
    },
    remembered: () => [...(remembered.get(room) ?? [])],
    // An NPC that turned to somebody hidden, or greeted them, would give them away.
    // Nor does it know who is over its head.
    people: () =>
      everybodyIn(room).filter(
        ({ uuid, at }) => !isHiddenFigure(room, uuid) && heightOf(at) === height,
      ),
    onRemember(heard) {
      const all = hearers.get(room) ?? new Set();
      hearers.set(room, all.add(heard));
      return () => void all.delete(heard);
    },
    async enter({ tags, ...npc }, removed) {
      const { uuid, name } = npc;
      const id = nextId();
      const { z } = standingAt(rooms.get(room)!.map, fromMiddle(npc.at));
      height = heightOf({ ...npc.at, z });
      try {
        await cast.add({ id, ...npc, at: { ...npc.at, z } });
      } catch (error) {
        cast.remove(id);
        throw error;
      }
      map.broadcast("came", aboutNpc({ id, uuid, name }));
      const entry = { address, uuid, name, remove: removed, listed: false };
      programEntries.set(id, entry);
      listProgram(id, entry);
      return quietSource(
        {
          move: (at, facing) => cast.move(id, at, facing),
          say: (text) => map.broadcast("said", { id, text, kind: "say", ms: 0 }),
          tell(name, data) {
            map.broadcast("event", { name, data, from: id });
            if (name === DOORS_CHANGED) doors.look(map);
          },
          remember: (name, value) => remember(room, tags, name, value),
          leave() {
            map.broadcast("left", { id });
            cast.remove(id);
            people.left(address, id);
            programEntries.delete(id);
          },
        },
        () => isPlacedSource(uuid),
      );
    },
  };
}
/** What somebody in that room could reach past, with its doors as they stand now. */
export function wallsNow(room: string): SoundMap | undefined {
  const [there, map] = [rooms.get(room), open.get(room)?.map];
  return there && map && withShut(soundMapOf(there.map, there.wam, there.props), doors.shut(map));
}
export const mapOf = (room: string): TiledMap | undefined => rooms.get(room)?.map;

const LOOKS = {
  [Direction.Up]: "up",
  [Direction.Down]: "down",
  [Direction.Left]: "left",
  [Direction.Right]: "right",
} as const;
const DIRECTIONS = {
  up: Direction.Up,
  down: Direction.Down,
  left: Direction.Left,
  right: Direction.Right,
};

function figureOf(room: string, player: RpgPlayer): Figure {
  const { uuid, name, picture } = visitOf.get(player)!;
  const seat = sitters.seatOf(room, player.id);
  return {
    ...{ uuid, name, isNpc: false },
    at: toMiddle(placeOf(player)),
    faces: seat?.faces ?? LOOKS[player.direction() as keyof typeof LOOKS] ?? "down",
    isSitting: !!seat || shown.get(player.id)?.[SITS] === true || hasWheels(picture),
    heldUntil: holds.of(room, uuid)?.until ?? null,
    isUnseen: isHiddenFigure(room, uuid, player),
  };
}
function turn(player: RpgPlayer, to: Facing): void {
  player.changeDirection(DIRECTIONS[to]);
  // RPG-JS tells their own browser which way they looked at their last step.
  const told = (player as any)._lastFramePositions?.position;
  if (told) told.direction = DIRECTIONS[to];
  player.emit("posed", { at: placeOf(player), faces: to });
}
function sitDown(map: any, room: string, player: RpgPlayer): boolean {
  const { picture } = visitOf.get(player)!;
  if (sitters.seatOf(room, player.id) || shown.get(player.id)?.[SITS] === true) return true;
  // Creatures and other figures drawn whole can't: there is no picture of it.
  if (fallen.isDown(map, player.id) || !movesOf(picture)) return false;
  const at = placeOf(player);
  const seats = rooms.get(room)?.seats ?? [];
  const free = seatNear(
    at,
    seats.filter((seat) => !sitters.isTaken(room, seat)),
  );
  map.stopMovement(player);
  if (free) {
    player.emit("posed", { at });
    showOf(map, player.id, SEATED, sitters.take(room, seats, { id: player.id, at }, free));
  } else if (!hasWheels(picture)) {
    showOf(map, player.id, SITS, true);
    player.emit("posed", { at, sits: true });
  }
  return true;
}
function getUp(map: any, player: RpgPlayer): void {
  standUp(map, player.id);
  if (shown.get(player.id)?.[SITS] === true) showOf(map, player.id, SITS, false);
  player.emit("posed", { sits: false });
}

const aboutCrossing = ({ id, kind, name, from, to, oneWay }: Crossing) => {
  const endOf = ({ cell: [x, y], height }: End) => ({ x, y, height });
  return { id, kind, name, from: endOf(from), to: endOf(to), oneWay };
};

/** What a game's own server knows of the figures in a room, and may do with them. */
export const figures: Figures = {
  who(room) {
    const there = open.get(room);
    if (!there) return [];
    const players: RpgPlayer[] = there.map
      .getPlayers()
      .filter((one: RpgPlayer) => isPlayer(one) && !isPlacedSource(visitOf.get(one)!.uuid));
    return [
      ...players.map((one) => figureOf(room, one)),
      ...there.cast
        .list()
        .filter(({ uuid }) => !isPlacedSource(uuid))
        .map(({ uuid, name, at, facing, picture }) => ({
          ...{ uuid, name, isNpc: true, at },
          id: placedMetadata(uuid)?.id ?? uuid,
          placedBy: placedMetadata(uuid)?.placedBy ?? "server",
          faces: facing.toLowerCase() as Facing,
          isSitting: hasWheels(picture),
          ...{ heldUntil: null, isUnseen: unseen.isHidden(room, uuid) },
        })),
    ];
  },
  canSee(room, from, to) {
    const walls = wallsNow(room);
    return !!walls && canSee(walls, from, to);
  },
  unseen(room, by) {
    const person = allPlayers().find((one) => matchingPlayer(one, by));
    const visit = person && visitOf.get(person);
    const viewer = { uuid: visit?.uuid ?? by, isStaff: visit?.tags.includes("admin") ?? false };
    const hidden = new Set(viewer.isStaff ? [] : unseen.from(room, viewer.uuid));
    // A paused source can still have a database presence after its connection has left.
    for (const uuid of placedSourceUuids()) hidden.add(uuid);
    for (const one of open.get(room)?.map.getPlayers().filter(isPlayer) ?? []) {
      const uuid = visitOf.get(one)!.uuid;
      if (hiddenFromViewer(room, viewer, uuid, one)) hidden.add(uuid);
    }
    return [...hidden];
  },
  crossings(room) {
    const there = rooms.get(room)?.map;
    return there ? crossingsOf(there).map(aboutCrossing) : [];
  },
  does(room, who, deed) {
    const map = open.get(room)?.map;
    const players = map ? playersOf(map, who) : [];
    if (!players.length) {
      const npc = open
        .get(room)
        ?.cast.list()
        .find((one) => one.uuid === who);
      if (!npc) return false;
      if (deed.do === "hide") {
        unseen.hide(room, who, deed);
        for (const { map } of open.values()) lookWhoIsSeen(map);
        return true;
      }
      if (deed.do === "show") {
        unseen.end(room, who);
        for (const { map } of open.values()) lookWhoIsSeen(map);
        return true;
      }
      return false;
    }
    const all = (act: (player: RpgPlayer) => boolean) => players.map(act).some(Boolean);
    switch (deed.do) {
      case "turn":
        return all((one) => !sitters.seatOf(room, one.id) && (turn(one, deed.to), true));
      case "sit":
        return all((one) => sitDown(map, room, one));
      case "stand":
        players.forEach((one) => getUp(map, one));
        return true;
      case "hold": {
        const { forMs, says } = deed;
        if (!holds.hold(room, who, { at: placeOf(players[0]!), forMs, says })) return false;
        players.forEach((one) => minds(map, one));
        return true;
      }
      case "let go":
        if (holds.end(room, who)) players.forEach((one) => minds(map, one));
        return true;
      case "hide":
        unseen.hide(room, who, deed);
        for (const { map } of open.values()) lookWhoIsSeen(map);
        return true;
      case "show":
        if (unseen.end(room, who)) for (const { map } of open.values()) lookWhoIsSeen(map);
        return true;
      case "cross":
        return all((one) => sendOver(map, one, deed.crossing));
    }
  },
};
export const isInUse = (room: string) => !!open.get(room)?.map.getPlayers().some(isPlayer);
/** Whether a program of ours or of the game's has somebody standing there. */
const hasCast = (room: string) => !!open.get(room)?.cast.list().length;
/** Each room looks after its people now and then, until it is put away. */
const lookers = new Map<string, NodeJS.Timeout>();
/**
 * Puts away what an empty room is made of. What it remembers stays, and it is built again when somebody
 * comes. For the rooms only one person is ever in: there can be thousands of those.
 */
export function putAway(room: string, forget: (room: string) => boolean): boolean {
  if (isInUse(room) || isExpected(room) || hasCast(room) || !forget(room)) return false;
  clearInterval(lookers.get(room));
  lookers.delete(room);
  open.delete(room);
  rooms.delete(room);
  doors.forget(room);
  return true;
}
let emptyCopy = (_room: string): boolean => true;
/** Who puts away the rooms only one person is ever in, once they have been empty for a while. */
export const whenCopyEmpties = (how: typeof emptyCopy) => void (emptyCopy = how);
/** What these rooms remember goes too. */
export function forgetRooms(isGone: (room: string) => boolean): string[] {
  const gone = [...remembered.keys()].filter(
    (room) => isGone(room) && !isInUse(room) && !isExpected(room),
  );
  for (const room of gone) {
    clearTimeout(emptied.get(room));
    emptied.delete(room);
    remembered.delete(room);
    variables.delete(room);
    hearers.delete(room);
  }
  keep.forget((room) => isGone(room) && !isInUse(room) && !isExpected(room));
  return gone;
}
export const tellRoom = (room: string, news: string) => open.get(room)?.map.broadcast(news, {});
/** After a map changed: RPG-JS cleared it. */
export const castAgain = (room: string) => open.get(room)?.cast.drawAgain();

const engine = {
  onStart({ roomRegistry }: any) {
    keepLobbyQuiet(roomRegistry.roomClasses);
  },
  auth(_server: unknown, socket: any) {
    const visit = useTicket(socket.handshake.query.ticket);
    // A ticket is for one room: nobody listens in on another by asking for its socket.
    const asked = new URL(socket.request.url).pathname.split("/").at(-1);
    if (!visit || ![`map-${visit.room}`, "lobby-1"].includes(asked!)) throw new Error("No ticket");
    return { id: visit.id, data: visit };
  },
};

const player = {
  onAuthSuccess(player: RpgPlayer, { data }: any) {
    visitOf.set(player, data);
    player.name = data.name;
    player.setGraphic(`person:${data.picture}`);
    player.setHitbox(FEET.w, FEET.h);
    player.speed = WALK;
  },
  async onConnected(player: RpgPlayer) {
    const { room, at } = visitOf.get(player)!;
    await player.changeMap(room, at);
  },
  onLeaveRoom: leaveLobby,
};

/** Where people are goes out this often: 30 times a second. RPG-JS does it 20 times. */
const TELL_MS = 33;

/** The last step of each player after which we told their browser where they came to stand. */
const stoodAfter = new WeakMap<RpgPlayer, number>();
const lastHiddenLook = new WeakMap<object, number>();

const map = {
  onStart(map: any) {
    // RPG-JS writes its own number over ours right after this, and reads it later.
    Object.defineProperty(map, "throttleSync", { get: () => TELL_MS, set() {} });
    keepUnseen(map);
  },
  onTick(map: any) {
    open.get(nameOf(map))?.cast.tick();
    fallen.tick(map);
    crossOn(map);
    const room = nameOf(map);
    const placeIfUp = (id: string) => {
      const one = visitOf.has(map.players()[id]) && !fallen.isDown(map, id) && map.players()[id];
      return one ? placeOf(one) : undefined;
    };
    for (const id of sitters.gone(room, rooms.get(room)?.seats ?? [], placeIfUp)) standUp(map, id);
    for (const uuid of holds.over(room)) for (const one of playersOf(map, uuid)) minds(map, one);
    const needsHiddenLook =
      playedHiding.has(map.getPlayers().filter(isPlayer)) &&
      Date.now() - (lastHiddenLook.get(map) ?? 0) >= 200;
    if (unseen.over(room).length || needsHiddenLook) {
      lastHiddenLook.set(map, Date.now());
      lookWhoIsSeen(map);
    }
    // RPG-JS keeps telling a browser where its player stood at their last step. They glide on a
    // little after it, and may be put elsewhere, and the browser would pull them back there.
    for (const player of map.getPlayers()) {
      const told = player._lastFramePositions?.position;
      if (!told || player.lastProcessedInputTs || player.pendingInputs.length) continue;
      const { x, y } = map.getBodyPosition(player.id, "top-left") ?? told;
      Object.assign(told, { x: Math.round(x), y: Math.round(y) });
      // A small difference is left alone while they walk. Once they stand it would stay for good.
      const { frame } = player._lastFramePositions;
      const speed = map.getBody(player.id)?.velocity;
      if (stoodAfter.get(player) === frame || !speed || speed.x || speed.y) continue;
      stoodAfter.set(player, frame);
      player.emit("stands", { frame, x: told.x, y: told.y });
    }
  },
  async onJoin(player: RpgPlayer, map: any) {
    const { room, address, account, uuid, name, token, propsVersion, ...visit } =
      visitOf.get(player)!;
    playedHiding.sourceOf(player);
    // Whoever is held here doesn't get away by coming in again.
    const at: Point = holds.of(room, uuid)?.at ?? visit.at;
    // Whoever took too long to load the room was forgotten on the way (see onLoad), and comes in as
    // somebody new, in the corner of the map.
    const z = at.z ?? 0;
    player.z.set(z);
    if (player.x() !== at.x || player.y() !== at.y) await player.teleport(at);
    cameIn(player.id, room);
    unseen.came(room, uuid);
    if (isHiddenFigure(room, uuid, player))
      shown.set(player.id, { ...shown.get(player.id), [UNSEEN]: true });
    map.broadcast("came", aboutPlayer(player));
    player.emit("room", {
      people: [
        ...map.getPlayers().filter(isPlayer).map(aboutPlayer),
        ...open
          .get(room)!
          .cast.list()
          .filter(({ uuid }) => !isPlacedSource(uuid))
          .map(aboutNpc),
      ],
      remembered: Object.fromEntries(remembered.get(room) ?? []),
      seats: rooms.get(room)!.seats,
      z,
    });
    // Moved between reading the map and getting here.
    const now = rooms.get(room)!;
    if (now.propsVersion !== propsVersion) player.emit(PROPS, propsSince(now));
    if (holds.of(room, uuid)) minds(map, player);
    doors.join(room, map, player, token);
    fallen.join(map, address, player, account);
    busy.join(map, address, player);
    addresses.set(map.id, address);
    people.came(address, player.id, {
      uuid: account,
      name,
      remove(message) {
        forgetTickets(account);
        player.emit("removed", message);
        // Once they have heard why, or in any case.
        setTimeout(() => (player as any).conn?.close(), 500);
      },
    });
  },
  onLeave(player: RpgPlayer, map: any) {
    const { id } = player;
    const room = nameOf(map);
    wentOut(id, room);
    standUp(map, id);
    liftDarkLater(nameOf(map));
    doors.leave(map, id);
    fallen.leave(map, id);
    busy.leave(map, id);
    people.left(addresses.get(map.id) ?? "", id);
    map.broadcast("left", { id });
    const uuid = visitOf.get(player)?.uuid ?? "";
    if (!fallen.isDragged(id)) holds.moved(room, uuid, placeOf(player));
    underway.delete(id);
    if (shown.get(id)?.[UNSEEN]) shown.set(id, { ...shown.get(id), [UNSEEN]: null });
    // RPG-JS keeps a place for five minutes for whoever may come back. Ours come back with a new
    // ticket (see lines.ts), so the old figure must not stand about.
    setTimeout(() => {
      delete map.players()[id];
      playedHiding.left(player);
      // Not before their figure is gone, or it would show for a moment.
      if (!playersOf(map, uuid).length) unseen.left(room, uuid);
    });
  },
  /** Each time RPG-JS loads a room's walls it forgets everything else that is solid there. */
  onPhysicsInit(map: any) {
    const room = rooms.get(nameOf(map));
    if (room) map.replaceStreamedStaticHitboxes(PROPS, room.propWalls);
    doors.layAgain(map);
  },
  onLoad(map: any) {
    // RPG-JS loads a map again when several people come at once. Its ground is new then, and its
    // props with it, but it still listens: twice over, everything said here was heard twice.
    const isAgain = open.get(nameOf(map))?.map === map;
    if (!isAgain) open.set(nameOf(map), { map, cast: castOf(map) });
    const room = rooms.get(nameOf(map));
    if (room) layProps(room);
    if (isAgain) return;
    keepUp(map.inputProcessor, map);
    // RPG-JS puts somebody in a room before their browser is there. Closed on the way, they never
    // come and never leave, and would stand there as a name without a figure.
    let late = new Set<RpgPlayer>();
    const looker = setInterval(() => {
      const people = Object.entries<RpgPlayer>(map.players());
      const missing = people.filter(([, one]) => !visitOf.has(one));
      for (const [id, one] of missing) if (late.has(one)) delete map.players()[id];
      late = new Set(missing.map(([, one]) => one));
    }, ON_THE_WAY_MS).unref();
    lookers.set(nameOf(map), looker);
    // Browsers can send us anything. Whatever goes wrong with one note must not stop the game.
    const hear = (what: string, take: (from: RpgPlayer, note: any) => unknown) =>
      map.on(what, async (from: RpgPlayer, note: unknown) => {
        try {
          await take(from, note);
        } catch (error) {
          console.error(`A "${what}" from ${from.id} went wrong`, error);
        }
      });
    // Not map.getPlayer(): it looks the id up in a plain object, which "constructor" is in too.
    const whoIs = (id: unknown): RpgPlayer | undefined =>
      map.getPlayers().find((one: RpgPlayer) => one.id === String(id));
    hear("say", (from: RpgPlayer, note: any) => {
      if (isPlacedSource(visitOf.get(from)?.uuid ?? "")) return;
      const text = String(note?.text ?? "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, LONGEST_LINE);
      if (!mayDo(from, "say")) return;
      map.broadcast("said", {
        id: from.id,
        text,
        kind: note?.kind === "think" ? "think" : "say",
        ms: Number(note?.ms) || 0,
      });
    });
    hear("emote", (from: RpgPlayer, which: any) => {
      if (Number.isInteger(which) && EMOTES[which] && mayDo(from, "emote"))
        map.broadcast("emoted", { id: from.id, which });
    });
    hear("event", (from: RpgPlayer, note: any) => {
      if (isPlacedSource(visitOf.get(from)?.uuid ?? "")) return;
      if (typeof note?.name !== "string" || !fits(note) || !mayDo(from, "event")) return;
      const line = { name: note.name, data: note.data, from: from.id };
      if (note.to === undefined) map.broadcast("event", line);
      else whoIs(note.to)?.emit("event", line);
      // The script of whoever moved a door. We look for ourselves, so a made-up note opens nothing.
      if (note.name === DOORS_CHANGED) doors.look(map);
      if (HEALTH_CHANGED.includes(note.name)) fallen.look(map);
      if (note.name === GAME_CHANGED || note.name === TABLE_CHANGED) busy.look(map);
    });
    /** Take hold of somebody who lies there. */
    hear("drag", async (from: RpgPlayer, whom: unknown) => {
      if (!mayDo(from, "drag")) return;
      const isHidden = hiddenFrom(map, from).hidden.has(String(whom));
      const why = await fallen.start(map, from.id, isHidden ? "" : String(whom));
      if (why) from.emit("drag", { by: from.id, whom: String(whom), isOver: true, why });
    });
    hear("let go", (from: RpgPlayer, couldNotCome: unknown) =>
      fallen.letGo(from.id, couldNotCome === true),
    );
    /** Two browsers setting up a voice call. */
    hear("call", (from: RpgPlayer, note: any) => {
      if (!mayCall) return;
      if (!fits(note) || !mayDo(from, "call")) return;
      whoIs(note?.to)?.emit("call", { from: from.id, data: note.data });
    });
    hear("show", (from: RpgPlayer, note: any) => {
      if (typeof note?.name !== "string" || !fits(note) || !mayDo(from, "remember")) return;
      // Who has which seat is ours to say.
      if (note.name === SEATED || note.name === UNSEEN) return;
      if (!fits({ ...shown.get(from.id), [note.name]: note.value })) return;
      showOf(map, from.id, note.name, note.value);
    });
    /** On a chair, or up from it. */
    hear("sit", (from: RpgPlayer, seat: any) => {
      if (!mayDo(from, "sit")) return;
      if (!seat) return standUp(map, from.id);
      if (fallen.isDown(map, from.id)) return;
      const room = nameOf(map);
      const at = placeOf(from);
      const who = { id: from.id, at };
      const seated = sitters.take(room, rooms.get(room)?.seats ?? [], who, seat);
      if (seated) showOf(map, from.id, SEATED, seated);
    });
    hear("remember", (from: RpgPlayer, note: any) => {
      if (isPlacedSource(visitOf.get(from)?.uuid ?? "")) return;
      const visit = visitOf.get(from);
      if (!visit || typeof note?.name !== "string" || !fits(note) || !mayDo(from, "remember"))
        return;
      remember(visit.room, visit.tags, note.name, note.value);
    });
    /** Staff turn off a microphone somebody left on. */
    hear("mute", (from: RpgPlayer, id: unknown) => {
      if (visitOf.get(from)?.tags.includes("admin")) whoIs(id)?.emit("mute");
    });
    /** Our own server let them change a prop. We read the room for ourselves. */
    hear(PROPS, (from: RpgPlayer) => {
      if (mayDo(from, "props")) lookAtProps(nameOf(map));
    });
    /** Running, or limping. */
    hear("pace", (from: RpgPlayer, asked: unknown) => {
      if (!mayDo(from, "pace")) return;
      const pace = paceOf(asked);
      from.speed = WALK * (fallen.isDragging(from.id) ? Math.min(pace, 1) : pace);
      quicken(map.getBody(from.id));
    });
    hear("teleport", (from: RpgPlayer, to: any) => {
      const { width, height } = rooms.get(nameOf(map))!.shape;
      // Far outside the room, looking for what stands there never ends.
      if (!(to?.x >= 0 && to?.x <= width && to?.y >= 0 && to?.y <= height)) return;
      if (holdOn(from)) return minds(map, from);
      map.stopMovement(from);
      if (underway.delete(from.id)) from.canMove = !fallen.isDragged(from.id);
      const z = Number.isFinite(to.z) ? Number(to.z) : undefined;
      const at = standingThere(mapOf(nameOf(map))!, { x: Number(to.x), y: Number(to.y), z });
      from.z.set(at.z);
      return from.teleport(at);
    });
    hear("climb", (from: RpgPlayer, id: unknown) => {
      if (mayDo(from, "climb")) void cross(map, from, id);
    });
    /** Out of what the game holds them with. */
    hear("break free", (from: RpgPlayer) => {
      const { room, uuid } = visitOf.get(from)!;
      if (holds.breakFree(room, uuid)) for (const one of playersOf(map, uuid)) minds(map, one);
    });
    /** Through a door: the new ticket was given after our server let them in. */
    hear("go", async (from: RpgPlayer, ticket: unknown) => {
      const visit = useTicket(ticket);
      if (!visit || visit.id !== from.id) return;
      const before = visitOf.get(from)!;
      holds.end(before.room, before.uuid);
      unseen.goesThroughDoor(before.room, before.uuid);
      underway.delete(from.id);
      from.canMove = !fallen.isDragged(from.id);
      visitOf.set(from, visit);
      fallen.goThrough(from.id, visit.address);
      await from.changeMap(visit.room, visit.at);
    });
  },
};

export default createServer({
  providers: [provideServerModules([{ engine, player, map } as any])],
});
