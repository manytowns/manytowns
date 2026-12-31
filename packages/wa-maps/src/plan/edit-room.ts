/**
 * What the map-building page does to a room inside, and how rooms join the
 * map they belong to. Like edit.ts: a plan in, a new one out, no screen
 * (test/map-plan-rooms.test.ts).
 */
import { BACK_WALL_ROWS, startCells } from "../interiors/dressing.ts";
import { spotRow } from "./zones.ts";
import { fitPlanSounds } from "./sounds.ts";
import { FLOOR_TILE } from "./compile-room.ts";
import { canCarry } from "./fronts.ts";
import { artOf } from "./pieces.ts";
import {
  comingOut,
  doorsOfBuilding,
  freeAreaName,
  overlap,
  pieceBox,
  shiftArea,
  swap,
  walkConcerns,
  without,
  type Concern,
  type House,
} from "./edit.ts";
import {
  OUTDOORS,
  placeOf,
  placeUrl,
  slugFor,
  type MapPlan,
  type PlanArea,
  type PlanPiece,
  type PlanPoint,
  type PlanRect,
  type PlanWay,
  type RoomPlan,
} from "./map-plan.ts";

export const ROOM_SIZE = { min: 6, max: 60 } as const;
export const MAX_ROOMS = 40;
const WALL_TILE = "#";

// ---- making and joining rooms ----

export function blankRoom(options: {
  key: string;
  name: string;
  width: number;
  height: number;
  walls: string;
  floor: string;
  /** How wide its doorway is: as wide as the door it is reached by. */
  doorWidth: number;
}): RoomPlan {
  const { width, height, doorWidth: w, ...rest } = options;
  const room: RoomPlan = {
    key: rest.key,
    name: rest.name,
    description: "",
    width,
    height,
    walls: rest.walls,
    floor: rest.floor,
    tiles: Array.from({ length: height }, () => WALL_TILE.repeat(width)),
    door: { x: Math.floor(width / 2) - Math.floor(w / 2), w },
    rugs: [],
    tables: [],
    pieces: [],
    areas: [],
  };
  return layFloor(room, { x: 0, y: 0, w: width, h: height }, true);
}

/** An address for a new room that no room of the map has, nor its way out. */
export function freeRoomKey(plan: MapPlan, name: string): string {
  const stem = slugFor(name, "room");
  const taken = (key: string) =>
    plan.rooms.some((room) => room.key === key) ||
    plan.areas.some((area) => area.name === comingOut(key));
  for (let i = 1; ; i++) {
    const key = i === 1 ? stem : `${stem}-${i}`;
    if (!taken(key)) return key;
  }
}

/** The first door of a house that no way in lies on yet. */
export const freeDoor = (plan: MapPlan, house: House): PlanRect | undefined =>
  doorsOfBuilding(plan, house).find(({ way }) => !way)?.door;

/** Add a room, and join it to these door tiles outdoors, both ways. */
export function addRoom(plan: MapPlan, room: RoomPlan, door?: PlanRect): MapPlan {
  const areas: PlanArea[] = door
    ? [
        {
          name: freeAreaName(plan, `door-${room.key}`),
          ...door,
          exit: { url: placeUrl(room.key) },
        },
        { name: comingOut(room.key), ...door, y: door.y + door.h, h: 1, arrive: true },
      ]
    : [];
  return { ...plan, rooms: [...plan.rooms, room], areas: [...plan.areas, ...areas] };
}

/** Take a room away, with every way that led to it and where they came out. */
export function removeRoom(plan: MapPlan, key: string): MapPlan {
  const gone = (area: PlanArea) => area.exit && placeOf(area.exit.url) === key;
  return {
    ...plan,
    areas: plan.areas.filter(
      (area) => !gone(area) && !(area.arrive && area.name === comingOut(key)),
    ),
    rooms: plan.rooms
      .filter((room) => room.key !== key)
      .map((room) =>
        room.areas
          .filter(gone)
          .reduce<RoomPlan>(
            (left, area) => removeInRoom(left, { kind: "area", index: left.areas.indexOf(area) }),
            room,
          ),
      ),
  };
}

export const changeRoom = (
  plan: MapPlan,
  key: string,
  change: (room: RoomPlan) => RoomPlan,
): MapPlan => ({
  ...plan,
  rooms: plan.rooms.map((room) => (room.key === key ? change(room) : room)),
});

// ---- floor and doorways ----

function setTiles(room: RoomPlan, rect: PlanRect, letter: string): RoomPlan {
  const tiles = room.tiles.map((row, y) =>
    y < rect.y || y >= rect.y + rect.h
      ? row
      : row.slice(0, rect.x) + letter.repeat(rect.w) + row.slice(rect.x + rect.w),
  );
  return tiles.join() === room.tiles.join() ? room : { ...room, tiles };
}

function clip(rect: PlanRect, to: PlanRect): PlanRect | null {
  const x = Math.max(rect.x, to.x);
  const y = Math.max(rect.y, to.y);
  const w = Math.min(rect.x + rect.w, to.x + to.w) - x;
  const h = Math.min(rect.y + rect.h, to.y + to.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** Where floor can lie: inside the outer walls. */
const within = (room: RoomPlan): PlanRect => ({
  x: 1,
  y: BACK_WALL_ROWS,
  w: room.width - 2,
  h: room.height - BACK_WALL_ROWS - 1,
});

/** Lay a floor over these tiles, the room's own if none is named, or wall them up. */
export function layFloor(
  room: RoomPlan,
  rect: PlanRect,
  lay: boolean,
  name = room.floor,
): RoomPlan {
  const inside = clip(rect, within(room));
  if (!inside) return room;
  if (!lay) return tidyFloors(setTiles(room, inside, WALL_TILE));
  if (name === room.floor) return tidyFloors(setTiles(room, inside, FLOOR_TILE));
  const floors = room.floors ?? {};
  const letter =
    Object.keys(floors).find((one) => floors[one] === name) ??
    [..."abcdefghijklmnopqrstuvwxyz"].find((one) => !(one in floors));
  if (!letter) return room;
  return tidyFloors(setTiles({ ...room, floors: { ...floors, [letter]: name } }, inside, letter));
}

/** Forget the floors that lie nowhere any more. */
function tidyFloors(room: RoomPlan): RoomPlan {
  if (!room.floors) return room;
  const { floors, ...rest } = room;
  const laid = Object.entries(floors).filter(([letter]) =>
    room.tiles.some((row) => row.includes(letter)),
  );
  if (laid.length === Object.keys(floors).length) return room;
  return laid.length ? { ...rest, floors: Object.fromEntries(laid) } : rest;
}

type Side = "north" | "south" | "west" | "east";

/** The outer wall a doorway drawn over these tiles goes through, if any. */
function sideOf(room: RoomPlan, rect: PlanRect): Side | null {
  if (rect.x === 0) return "west";
  if (rect.x + rect.w === room.width) return "east";
  if (rect.y + rect.h === room.height) return "south";
  return rect.y < BACK_WALL_ROWS ? "north" : null;
}

/** The outermost tiles of that doorway: what someone leaving steps on. */
function threshold(room: RoomPlan, rect: PlanRect, side: Side): PlanRect {
  const inner = within(room);
  if (side === "west" || side === "east") {
    const h = Math.min(rect.h, inner.h);
    const y = Math.max(inner.y, Math.min(rect.y, inner.y + inner.h - h));
    return { x: side === "west" ? 0 : room.width - 1, y, w: 1, h };
  }
  const w = Math.min(rect.w, inner.w);
  const x = Math.max(inner.x, Math.min(rect.x, inner.x + inner.w - w));
  return { x, y: side === "north" ? 0 : room.height - 1, w, h: 1 };
}

/** Cut a doorway through the wall, or fill it in again. The back wall is deep. */
const cut = (room: RoomPlan, at: PlanRect, side: Side, open: boolean): RoomPlan =>
  setTiles(
    room,
    side === "north" ? { ...at, h: BACK_WALL_ROWS } : at,
    open ? FLOOR_TILE : WALL_TILE,
  );

export const doorTiles = (room: RoomPlan): PlanRect => ({
  x: room.door.x,
  y: room.height - 1,
  w: room.door.w,
  h: 1,
});

/**
 * Add a way out, or a spot to arrive at. Drawn on an outer wall it is a
 * doorway cut through it. Null where the room's own door is.
 */
export function addArea(
  room: RoomPlan,
  { x, y, w, h, ...rest }: PlanArea,
  index = room.areas.length,
): RoomPlan | null {
  const rect = { x, y, w, h };
  const side = sideOf(room, rect);
  const at = side ? threshold(room, rect, side) : rect;
  if (overlap(at, doorTiles(room))) return null;
  const areas = [...room.areas];
  areas.splice(index, 0, { ...rest, ...at });
  return { ...(side ? cut(room, at, side, true) : room), areas };
}

/**
 * Make the room wider, narrower, deeper or shallower at its right and bottom
 * walls. What is in those walls goes with them. Null when something stands
 * where the room would end.
 */
export function resizeRoom(room: RoomPlan, width: number, height: number): RoomPlan | null {
  const [dx, dy] = [width - room.width, height - room.height];
  // A new column is a copy of the last one inside the wall.
  const stretch = <T>(list: readonly T[], by: number): T[] => {
    const last = list.length - 1;
    return [
      ...list.slice(0, last + Math.min(0, by)),
      ...Array.from({ length: Math.max(0, by) }, () => list[last - 1]!),
      list[last]!,
    ];
  };
  const shift = <T extends PlanPoint>(item: T): T => ({
    ...item,
    x: item.x >= room.width - 1 ? item.x + dx : item.x,
    y: item.y >= room.height - 1 ? item.y + dy : item.y,
  });
  const next: RoomPlan = {
    ...room,
    width,
    height,
    tiles: stretch(room.tiles, dy).map((row) => stretch([...row], dx).join("")),
    door: {
      ...room.door,
      x: Math.max(1, Math.min(room.door.x, width - 1 - room.door.w)),
    },
    rugs: room.rugs.map(shift),
    tables: room.tables.map(shift),
    pieces: room.pieces.map(shift),
    areas: room.areas.map(shift),
    ...(room.sounds === undefined ? {} : { sounds: fitPlanSounds(room.sounds, width, height) }),
  };
  const boxes = [...next.rugs, ...next.tables, ...next.areas, ...next.pieces.map(pieceBox)];
  const fits = boxes.every(
    (box) =>
      (box.x + box.w <= width - 1 || box.x === width - 1) &&
      (box.y + box.h <= height - 1 || box.y === height - 1),
  );
  // A room that only grows holds everything it did.
  return fits || (dx >= 0 && dy >= 0) ? next : null;
}

// ---- picking things up ----

export interface RoomPicked {
  kind: "piece" | "area" | "rug" | "table" | "door";
  index: number;
}

const covers = (rect: PlanRect, at: PlanPoint): boolean => overlap(rect, { ...at, w: 1, h: 1 });

/** Everything under a tile, the one drawn on top first. */
export function pickInRoom(room: RoomPlan, at: PlanPoint): RoomPicked[] {
  const hits: { kind: RoomPicked["kind"]; index: number; row: number }[] = [];
  room.areas.forEach((area, index) => {
    if (covers(area, at)) {
      hits.push({ kind: "area", index, row: spotRow(area) });
    }
  });
  if (covers(doorTiles(room), at)) hits.push({ kind: "door", index: 0, row: 1000 });
  room.pieces.forEach((piece, index) => {
    if (covers(pieceBox(piece), at)) {
      hits.push({ kind: "piece", index, row: piece.on ? 500 + piece.y : piece.y + 0.5 });
    }
  });
  room.tables.forEach((table, index) => {
    if (covers(table, at)) hits.push({ kind: "table", index, row: table.y + table.h - 1 });
  });
  room.rugs.forEach((rug, index) => {
    if (covers(rug, at)) hits.push({ kind: "rug", index, row: -1 });
  });
  return hits.sort((a, b) => b.row - a.row).map(({ kind, index }) => ({ kind, index }));
}

export function boxInRoom(room: RoomPlan, { kind, index }: RoomPicked): PlanRect | null {
  switch (kind) {
    case "piece":
      return room.pieces[index] ? pieceBox(room.pieces[index]) : null;
    case "area":
      return room.areas[index] ?? null;
    case "rug":
      return room.rugs[index] ?? null;
    case "table":
      return room.tables[index] ?? null;
    case "door":
      return doorTiles(room);
  }
}

/** Whether a small thing put on this tile has something to stand on. */
export function canStandOn(room: RoomPlan, at: PlanPoint): boolean {
  return (
    room.tables.some((table) => covers(table, at)) ||
    room.pieces.some((piece) =>
      artOf(piece)?.surfaceHeight !== undefined
        ? canCarry(piece, at)
        : !piece.on && covers(pieceBox(piece), at),
    )
  );
}

/** The small things that stand on a table or a piece, and go where it goes. */
function carried(room: RoomPlan, { kind, index }: RoomPicked): ReadonlySet<PlanPiece> {
  const what = kind === "table" ? room.tables[index] : room.pieces[index];
  if ((kind !== "table" && kind !== "piece") || !what) return new Set();
  if (kind === "piece" && room.pieces[index]!.on) return new Set();
  const box = boxInRoom(room, { kind, index })!;
  return new Set(room.pieces.filter((piece) => piece.on && covers(box, piece)));
}

/** Take it away. A room always keeps its own door. */
export function removeInRoom(room: RoomPlan, what: RoomPicked): RoomPlan {
  const { kind, index } = what;
  const onIt = carried(room, what);
  const pieces = room.pieces.filter((piece) => !onIt.has(piece));
  switch (kind) {
    case "piece":
      return { ...room, pieces: pieces.filter((piece) => piece !== room.pieces[index]) };
    case "table":
      return { ...room, pieces, tables: without(room.tables, index) };
    case "rug":
      return { ...room, rugs: without(room.rugs, index) };
    case "area": {
      const area = room.areas[index]!;
      const side = sideOf(room, area);
      return { ...(side ? cut(room, area, side, false) : room), areas: without(room.areas, index) };
    }
    case "door":
      return room;
  }
}

export function moveInRoom(room: RoomPlan, what: RoomPicked, dx: number, dy: number): RoomPlan {
  const { kind, index } = what;
  const shift = <T extends PlanPoint>(item: T): T => ({ ...item, x: item.x + dx, y: item.y + dy });
  const onIt = carried(room, what);
  const pieces = room.pieces.map((piece) => (onIt.has(piece) ? shift(piece) : piece));
  switch (kind) {
    case "piece":
      return { ...room, pieces: swap(pieces, index, shift) };
    case "table":
      return { ...room, pieces, tables: swap(room.tables, index, shift) };
    case "rug":
      return { ...room, rugs: swap(room.rugs, index, shift) };
    case "area": {
      const area = room.areas[index]!;
      const side = sideOf(room, area);
      if (!side) return { ...room, areas: swap(room.areas, index, (at) => shiftArea(at, dx, dy)) };
      // A doorway slides along its own wall.
      const along = side === "west" || side === "east" ? { dx: 0, dy } : { dx, dy: 0 };
      const to = shiftArea(area, along.dx, along.dy);
      return (
        addArea(removeInRoom(room, what), { ...to, ...threshold(room, to, side) }, index) ?? room
      );
    }
    case "door": {
      const x = Math.max(1, Math.min(room.door.x + dx, room.width - 1 - room.door.w));
      return { ...room, door: { ...room.door, x } };
    }
  }
}

// ---- before it is built ----

/** What someone would trip over in this room. `shut` as in planConcerns. */
export function roomConcerns(room: RoomPlan, shut: (x: number, y: number) => boolean): Concern[] {
  const starts = startCells(room.door.x, room.door.w, room.height);
  const blocked = starts.find(({ x, y }) => shut(x, y));
  return [
    ...(blocked
      ? [{ text: `Something stands in the doorway of "${room.name}".`, at: blocked }]
      : []),
    ...walkConcerns(room, starts, shut),
  ].map((concern) => ({ ...concern, room: room.key }));
}

/** Rooms nobody can get into, and ways in or out that miss their other end.
 * Where a room comes out is of no matter until there is a way in. */
export function joinConcerns(plan: MapPlan): Concern[] {
  const concerns: Concern[] = [];
  const nameOf = (key: string) => plan.rooms.find((room) => room.key === key)?.name;
  const ledTo = new Set<string>();
  const check = (way: PlanWay, label: string, from: { at: PlanPoint; room?: string }) => {
    const key = placeOf(way.url);
    if (key === undefined) return;
    if (key !== from.room) ledTo.add(key);
    const place = key === OUTDOORS ? plan : plan.rooms.find((room) => room.key === key);
    if (!place) {
      concerns.push({ text: `${label} leads to a room that is gone.`, ...from });
    } else if (way.to && !place.areas.some((area) => area.arrive && area.name === way.to)) {
      const where = key === OUTDOORS ? "outdoors" : `in "${nameOf(key)}"`;
      concerns.push({
        text: `${label} comes out at "${way.to}", and there is no arrival spot ${where} with that name.`,
        ...from,
      });
    }
  };
  const ways = (areas: readonly PlanArea[], room?: string) => {
    for (const { exit, name, x, y } of areas) {
      if (exit) check(exit, `"${name}"`, { at: { x, y }, ...(room ? { room } : {}) });
    }
  };
  ways(plan.areas);
  for (const room of plan.rooms) {
    ways(room.areas, room.key);
    const { x, y } = doorTiles(room);
    const way = room.door.exit ?? { url: placeUrl(OUTDOORS), to: comingOut(room.key) };
    if (!way.url) {
      concerns.push({
        text: `The door of "${room.name}" does not lead anywhere yet.`,
        at: { x, y },
        room: room.key,
      });
    }
    check(way, `The door of "${room.name}"`, { at: { x, y }, room: room.key });
  }
  const shut = plan.rooms.filter(({ key }) => !ledTo.has(key));
  return [
    ...concerns.filter(({ room }) => !shut.some(({ key }) => key === room)),
    ...shut.map(({ key, name }) => ({
      text: `Nobody can get into "${name}" yet. Draw a way out that leads there.`,
      room: key,
    })),
  ];
}
