/**
 * Locked doors on a map: what the page does to them, and what is wrong with one
 * (test/map-plan-doors.test.ts). How they are handed to the server is in
 * built-doors.ts.
 */
import { lightSources } from "../light/sources.ts";
import { comingOut, freeAreaName, grow, overlap, pieceBox, swap, type Concern } from "./edit.ts";
import {
  isElsewhere,
  OUTDOORS,
  placeOf,
  placeUrl,
  type DoorSound,
  type MapPlan,
  type PlanArea,
  type PlanLock,
  type PlanOpener,
  type PlanPiece,
  type PlanWay,
  type RoomPlan,
} from "./map-plan.ts";
import { PIECES } from "./pieces.ts";

/** Seconds a door can stand open before it shuts by itself. */
export const SHUTS_AFTER = [15, 60, 600] as const;
/** What players hear of a door. Wood goes without saying in a plan. */
export const DOOR_SOUNDS = [
  { value: "wood", name: "Wood" },
  { value: "creaky", name: "Creaky wood" },
  { value: "metal", name: "Metal" },
  { value: "silent", name: "No sound" },
] as const satisfies readonly { value: DoorSound; name: string }[];

export const doorSoundOf = (value: unknown): DoorSound | undefined =>
  DOOR_SOUNDS.find((sound) => sound.value === value)?.value;

export const TOUCHES = { min: 1, max: 10 } as const;
/** The part of a room's address nobody can guess: 128 random bits. */
export const ROOM_ADDRESS = /^[0-9a-f]{32}$/u;

export const openerValue = ({ kind, value, level }: PlanOpener): string =>
  JSON.stringify(level ? [kind, value, level] : [kind, value]);

export function openerOf(text: string): PlanOpener {
  const [kind, value, level] = JSON.parse(text) as [string, string, number?];
  return { kind, value, ...(level ? { level } : {}) };
}

type Place = Pick<MapPlan, "pieces" | "areas">;

const hiddenIn = (place: Pick<Place, "areas">): PlanArea[] =>
  place.areas.filter(({ lock }) => lock?.hidden);

export const hasHiddenWay = (place: Pick<Place, "areas">): boolean => hiddenIn(place).length > 0;

/** The light a spot is by: the lit thing nearest to it that touches it. */
export function lampBy(place: Pick<Place, "pieces">, area: PlanArea): PlanPiece | undefined {
  const off = (piece: PlanPiece) => {
    const foot = pieceBox(piece);
    return Math.hypot(
      foot.x + foot.w / 2 - area.x - area.w / 2,
      piece.y + 0.5 - area.y - area.h / 2,
    );
  };
  const lights = lightSources();
  return place.pieces
    .filter(
      (piece) =>
        Object.hasOwn(lights, piece.prefab) &&
        lights[piece.prefab]!.kind !== "window" &&
        PIECES[piece.prefab] &&
        overlap(grow(pieceBox(piece), 1), area),
    )
    .sort((a, b) => off(a) - off(b))[0];
}

// ---- changing them ----

const placesOf = (plan: MapPlan): { key: string; place: MapPlan | RoomPlan }[] => [
  { key: OUTDOORS, place: plan },
  ...plan.rooms.map((place) => ({ key: place.key, place })),
];

function changeArea(
  plan: MapPlan,
  place: string,
  index: number,
  change: (area: PlanArea) => PlanArea,
): MapPlan {
  if (place === OUTDOORS) return { ...plan, areas: swap(plan.areas, index, change) };
  return {
    ...plan,
    rooms: plan.rooms.map((room) =>
      room.key === place ? { ...room, areas: swap(room.areas, index, change) } : room,
    ),
  };
}

/**
 * Give every room behind a lock an address nobody can guess, unless it is in the
 * game already: moving it then would leave behind what staff placed in it.
 */
export function hideAddresses(
  plan: MapPlan,
  inGame: ReadonlySet<string>,
  make: () => string,
): MapPlan {
  const locked = new Set(
    placesOf(plan).flatMap(({ place }) =>
      place.areas.flatMap(({ exit, lock }) => (lock && exit && placeOf(exit.url)) || []),
    ),
  );
  const open = ({ key, address }: RoomPlan) => locked.has(key) && !address && !inGame.has(key);
  if (!plan.rooms.some(open)) return plan;
  return {
    ...plan,
    rooms: plan.rooms.map((room) => (open(room) ? { ...room, address: make() } : room)),
  };
}

/**
 * Make a locked way a hidden one. Players see the name of whatever spot they step
 * on, so the way and the spot outside it lose the names that tell of a room.
 */
export function hideWay(plan: MapPlan, place: string, index: number): MapPlan {
  const at = placesOf(plan).find(({ key }) => key === place)!.place;
  const area = at.areas[index]!;
  const { locksInside: _, ...lock } = area.lock!;
  const hidden = changeArea(plan, place, index, (now) => ({
    ...now,
    name: freeAreaName(at, "panel"),
    lock: {
      ...lock,
      shutsAfter: lock.shutsAfter ?? SHUTS_AFTER[0],
      hidden: { panelText: "", touches: 2 },
    },
  }));
  const key = area.exit && placeOf(area.exit.url);
  const told = key ? comingOut(key) : "";
  const spot = plan.areas.findIndex(({ name, arrive }) => arrive && name === told);
  if (!key || spot === -1) return hidden;
  const name = freeAreaName(hidden, "spot");
  const renamed = changeArea(hidden, OUTDOORS, spot, (now) => ({ ...now, name }));
  return {
    ...renamed,
    rooms: renamed.rooms.map((room) =>
      room.key === key && !room.door.exit
        ? { ...room, door: { ...room.door, exit: { url: placeUrl(OUTDOORS), to: name } } }
        : room,
    ),
  };
}

// ---- before it is built ----

/** What keeps a map with these doors out of the game. */
export function doorFaults(plan: MapPlan): Concern[] {
  return placesOf(plan).flatMap(({ key, place }) => {
    const faults: Concern[] = [];
    const fault = (text: string, { x, y }: PlanArea) =>
      faults.push({ text, at: { x, y }, ...(key ? { room: key } : {}) });
    for (const area of place.areas) {
      const { lock, exit, name } = area;
      if (!lock) continue;
      const door = `The door "${lock.name}"`;
      if (exit && placeOf(exit.url) === OUTDOORS) {
        fault(`${door} leads outdoors, where players arrive, so it can't be locked.`, area);
      }
      if (exit && isElsewhere(exit.url)) {
        fault(`${door} leads to another world, so it can't be locked here.`, area);
      }
      if (place.areas.some((other) => other !== area && other.name === name)) {
        fault(`Two spots are called "${name}", and one is a locked door. Rename one.`, area);
      }
      if (!lock.hidden) continue;
      if (!exit) fault(`${door} is hidden, so it has to lead to a room of its own.`, area);
      if (!lock.shutsAfter) fault(`Pick how long ${lock.name} stays open.`, area);
      if (!lock.hidden.opening)
        fault(`Show which part of the wall opens for "${lock.name}".`, area);
      if (!lock.hidden.panelText.trim()) {
        fault(`Say what the panels say to whoever looks closer, at "${name}".`, area);
      }
    }
    const [first, second] = hiddenIn(place);
    if (second) fault("A place can have one hidden door.", second);
    if (!first) return faults;
    const lamps = new Set<PlanPiece>();
    for (const area of place.areas) {
      if (area.touch !== "lit" && area.touch !== "out") continue;
      const lamp = lampBy(place, area);
      if (!lamp) fault(`There is no light by "${area.name}" to put out.`, area);
      else if (lamps.has(lamp)) fault(`"${area.name}" is by a light that has its spot.`, area);
      else lamps.add(lamp);
    }
    return faults;
  });
}

/**
 * Rooms behind a lock that can also be walked into. The game asks for a pass at the
 * room itself, so the open way turns away everybody without one.
 */
export function lockConcerns(plan: MapPlan): Concern[] {
  const ways = placesOf(plan).flatMap(({ key: room, place }) =>
    place.areas.flatMap(({ exit, lock, name, x, y }) =>
      exit ? [{ room, to: placeOf(exit.url), lock, name, at: { x, y } }] : [],
    ),
  );
  const locked = new Set(ways.flatMap(({ lock, to }) => (lock && to) || []));
  return ways
    .filter(({ lock, to, room }) => !lock && to && locked.has(to) && room !== to)
    .map(({ room, to, name, at }) => ({
      text: `"${name}" has no lock, but "${plan.rooms.find(({ key }) => key === to)?.name}" has one at another door. Players without a key are turned away here.`,
      at,
      ...(room ? { room } : {}),
    }));
}

// ---- into the game ----

/**
 * The plan with every room under the name its address has. Only the server's build
 * uses it: names a player can see stay as they are.
 */
export function atAddresses(plan: MapPlan): MapPlan {
  const addresses = new Map(plan.rooms.map(({ key, address }) => [key, address ?? key]));
  if (!plan.rooms.some(({ address }) => address)) return plan;
  const way = (exit: PlanWay): PlanWay => {
    const address = addresses.get(placeOf(exit.url) ?? OUTDOORS);
    return address ? { ...exit, url: placeUrl(address) } : exit;
  };
  const ways = (areas: readonly PlanArea[]) =>
    areas.map((area) => (area.exit ? { ...area, exit: way(area.exit) } : area));
  return {
    ...plan,
    areas: ways(plan.areas),
    rooms: plan.rooms.map((room) => ({
      ...room,
      key: addresses.get(room.key)!,
      areas: ways(room.areas),
      door: {
        ...room.door,
        exit: way(room.door.exit ?? { url: placeUrl(OUTDOORS), to: comingOut(room.key) }),
      },
    })),
  };
}

/**
 * The room of this map whose only spot to claim makes `area` its owner's front door: a plain
 * locked way in, and the only one. The server finds it the same way (findHomeDoor).
 */
export function homeBehind(plan: MapPlan, area: PlanArea): RoomPlan | undefined {
  const { exit, lock } = area;
  if (!exit || !lock || lock.hidden || lock.opensFor.length) return undefined;
  const target = placeOf(exit.url);
  const room = plan.rooms.find(({ key }) => key === target);
  if (room?.areas.filter(({ claim }) => claim).length !== 1) return undefined;
  const ways = placesOf(plan).flatMap(({ place }) =>
    place.areas.filter((one) => one.lock && one.exit && placeOf(one.exit.url) === target),
  );
  return ways.length === 1 ? room : undefined;
}

/** A lock for a door just drawn. */
export const newLock = (key: string, name: string): PlanLock => ({ key, name, opensFor: [] });

/**
 * What the game calls a spot. It shows the name to whoever steps there, so a
 * locked door goes by the name players know it by. A hidden one never does.
 */
export function shownName(areas: readonly PlanArea[], area: PlanArea): string {
  const known = ({ lock }: PlanArea) => (lock && !lock.hidden ? lock.name : undefined);
  const name = known(area);
  const taken = areas.some(
    (other) => other !== area && (other.name === name || known(other) === name),
  );
  return name && !taken ? name : area.name;
}
