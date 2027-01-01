import {
  PART_REACH,
  validateBuildingRecord,
  type BuildingAddition,
  type BuildingRecord,
} from "../../packs/building-bands.ts";
import { doorSoundOf, ROOM_ADDRESS, SHUTS_AFTER, TOUCHES } from "./doors.ts";
import { ROOM_RUGS } from "./compile-room.ts";
import { roomFloorChoices, roomWallChoices } from "./room-materials.ts";
import { MAX_ROOMS, ROOM_SIZE } from "./edit-room.ts";
import { MOST_CORNER } from "../../packs/bent-walls.ts";
import type { Damage } from "../../packs/broken-walls.ts";
import { assemblyFault, buildingParts } from "../../packs/building-footprint.ts";
import { gamePieces } from "../game-pieces.ts";
import { CROSSING_KINDS, crossingFault, type CrossingKind } from "../crossings.ts";
import { gameGrounds, gameRoomMaterials } from "../game-props.ts";
import { GROUNDS, MAP_SIZE } from "./edit.ts";
import {
  MAP_SLUG,
  placeOf,
  SIDE_GATE_HEIGHT,
  type GroundPlan,
  type MapPlan,
  type PlanArea,
  type PlanLock,
  type PlanOpener,
  type PlanPiece,
  type PlanWay,
  type RoomPlan,
} from "./map-plan.ts";
import { BARE, FENCES, laidNames, MARKINGS, OVERLAYS, type Laid } from "./overlays.ts";
import { PIECES } from "./pieces.ts";
import { AREA_SOUNDS, withZoneNames } from "./zones.ts";
import { parsePlanSounds } from "./sounds.ts";

/** The most of any one kind of thing a plan may hold: far past a big town. */
const MOST = 5000;
const NAME_LENGTH = 80;
const TEXT_LENGTH = 400;

type Json = Record<string, unknown>;

class Unreadable extends Error {}

function fail(what: string): never {
  throw new Unreadable(what);
}

function object(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(what);
  return value as Json;
}

function list(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value) || value.length > MOST) fail(what);
  return value;
}

function whole(value: unknown, least: number, most: number, what: string): number {
  if (!Number.isInteger(value) || (value as number) < least || (value as number) > most) fail(what);
  return value as number;
}

function text(value: unknown, most: number, what: string): string {
  // eslint-disable-next-line no-control-regex
  if (
    typeof value !== "string" ||
    value.length > most ||
    /[\u0000-\u0009\u000b-\u001f]/u.test(value)
  )
    fail(what);
  return value;
}

/**
 * Read a plan that came from outside: a saved file or a browser. The answer
 * holds only what a plan has, each part checked, or says what is wrong.
 */
export function readMapPlan(
  value: unknown,
  /** The rooms of a plan saved before plans held their own (GameMaps' business). */
  withRooms: (plan: Omit<MapPlan, "rooms">) => MapPlan = (plan) => ({ ...plan, rooms: [] }),
): { plan: MapPlan } | { error: string } {
  try {
    return { plan: read(object(value, "It is not a saved map."), withRooms) };
  } catch (error) {
    if (error instanceof Unreadable) return { error: error.message };
    throw error;
  }
}

const each = <T>(value: unknown, what: string, make: (item: Json) => T): T[] =>
  list(value, `${what} could not be read.`).map((item) =>
    make(object(item, `${what} could not be read.`)),
  );

function way(value: unknown, label: string): PlanWay {
  const from = object(value, "A way out could not be read.");
  const url = text(from["url"], 512, "A way out leads nowhere.");
  // Only ever another room of this game, never an outside address. Empty is
  // a way out still being drawn: it saves, and bundleMapPlan refuses it.
  const place = placeOf(url);
  const known =
    place === undefined
      ? !url || /^\.{1,2}\/[A-Za-z0-9_\-./]+\.wam$/u.test(url)
      : !place || MAP_SLUG.test(place);
  if (!known) fail(`"${label}" leads nowhere.`);
  return {
    url,
    ...(from["to"] === undefined
      ? {}
      : { to: text(from["to"], NAME_LENGTH, "A way out could not be read.") }),
  };
}

/** Readers for what stands on a map, or in a room, of this size. */
function within(width: number, height: number) {
  const spot = (at: Json, what: string) => ({
    x: whole(at["x"], 0, width - 1, `${what} is off the map.`),
    y: whole(at["y"], 0, height - 1, `${what} is off the map.`),
  });
  const box = (at: Json, what: string) => {
    const { x, y } = spot(at, what);
    return {
      x,
      y,
      w: whole(at["w"], 1, width - x, `${what} goes over the edge of the map.`),
      h: whole(at["h"], 1, height - y, `${what} goes over the edge of the map.`),
    };
  };
  const piece = (piece: Json): PlanPiece => {
    const prefab = piece["prefab"];
    if (typeof prefab !== "string" || !Object.hasOwn(PIECES, prefab)) {
      fail(`The map uses something this page does not have: ${String(prefab).slice(0, 60)}.`);
    }
    const long = (way: "w" | "h", most: number) =>
      piece[way] === undefined
        ? {}
        : { [way]: whole(piece[way], 1, most, "A thing on the map has a size it cannot have.") };
    return {
      prefab,
      ...spot(piece, "A thing on the map"),
      ...long("w", width),
      ...long("h", height),
      ...(piece["walk"] === true ? { walk: true } : {}),
      ...(piece["anchor"] === undefined
        ? {}
        : { anchor: whole(piece["anchor"], 0, height - 1, "A thing on the map is off the map.") }),
      ...(piece["over"] === true && piece["anchor"] !== undefined ? { over: true } : {}),
      ...(piece["standing"] === true ? { standing: true } : {}),
      ...(piece["on"] === true ? { on: true } : {}),
    };
  };
  const lock = (from: Json, label: string): PlanLock => {
    const bad = `The lock of "${label}" could not be read.`;
    const key = text(from["key"], NAME_LENGTH, bad);
    const name = text(from["name"], NAME_LENGTH, bad).trim();
    if (!MAP_SLUG.test(key) || !name) fail(bad);
    const shutsAfter = from["shutsAfter"];
    if (shutsAfter !== undefined && !SHUTS_AFTER.some((seconds) => seconds === shutsAfter)) {
      fail(bad);
    }
    const sound = from["sound"] === undefined ? "wood" : doorSoundOf(from["sound"]);
    if (!sound) fail(bad);
    const hidden = from["hidden"] === undefined ? undefined : object(from["hidden"], bad);
    return {
      key,
      name,
      opensFor: each(from["opensFor"], "What opens a door", (opener): PlanOpener => {
        // Any kind a game may have, also one this server knows nothing of: it opens nothing.
        const kind = text(opener["kind"], NAME_LENGTH, bad);
        const value = text(opener["value"], NAME_LENGTH, bad);
        if (!/^[a-z][a-z0-9-]*$/u.test(kind) || !value) fail(bad);
        return {
          kind,
          value,
          ...(opener["level"] === undefined ? {} : { level: whole(opener["level"], 1, 3, bad) }),
        };
      }),
      ...(from["locksInside"] === true ? { locksInside: true } : {}),
      ...(shutsAfter === undefined ? {} : { shutsAfter: shutsAfter as number }),
      ...(sound === "wood" ? {} : { sound }),
      ...(hidden
        ? {
            hidden: {
              panelText: text(hidden["panelText"], 200, bad),
              touches: whole(hidden["touches"], TOUCHES.min, TOUCHES.max, bad),
              ...(hidden["opening"] === undefined
                ? {}
                : { opening: box(object(hidden["opening"], bad), "The wall that opens") }),
            },
          }
        : {}),
    };
  };
  const area = (area: Json): PlanArea => {
    const at = box(area, "A way out");
    const label = text(area["name"], NAME_LENGTH, "A way out has no name.").trim();
    if (!label) fail("A way out has no name.");
    const touch = (["panel", "lit", "out"] as const).find((one) => one === area["touch"]);
    return {
      name: label,
      ...at,
      ...(area["exit"] === undefined ? {} : { exit: way(area["exit"], label) }),
      ...(area["arrive"] === true ? { arrive: true } : {}),
      ...(area["claim"] === true ? { claim: true } : {}),
      ...(area["claim"] === true && (area["letsIn"] === "keys" || area["letsIn"] === "owner")
        ? { letsIn: area["letsIn"] }
        : {}),
      ...(area["lock"] === undefined
        ? {}
        : { lock: lock(object(area["lock"], "A lock could not be read."), label) }),
      ...(touch ? { touch } : {}),
      ...(AREA_SOUNDS.some(({ id }) => id === area["sound"])
        ? { sound: area["sound"] as string }
        : {}),
    };
  };
  return { spot, box, piece, area };
}

function readRoom(from: Json): RoomPlan {
  const key = from["key"];
  if (typeof key !== "string" || key.length > NAME_LENGTH || !MAP_SLUG.test(key)) {
    fail("A room's address could not be read.");
  }
  const size = `A room is ${ROOM_SIZE.min} to ${ROOM_SIZE.max} tiles each way.`;
  const width = whole(from["width"], ROOM_SIZE.min, ROOM_SIZE.max, size);
  const height = whole(from["height"], ROOM_SIZE.min, ROOM_SIZE.max, size);
  const sounds = parsePlanSounds(from["sounds"], width, height);
  if (!sounds) fail("A room's sound controls could not be read.");
  const name = text(from["name"], NAME_LENGTH, "A room's name is missing or too long.").trim();
  if (!name) fail("A room needs a name.");
  const address = from["address"];
  if (address !== undefined && !(typeof address === "string" && ROOM_ADDRESS.test(address))) {
    fail(`The address of "${name}" could not be read.`);
  }
  const { box, piece, area } = within(width, height);
  const walls = from["walls"];
  const floor = from["floor"];
  const materials = gameRoomMaterials();
  const floorIds = new Set(roomFloorChoices(materials).map(({ id }) => id));
  if (!roomWallChoices(materials).some(({ id }) => id === walls) || !floorIds.has(floor as string)) {
    fail(`"${name}" has walls or a floor this page does not have.`);
  }
  const floors = Object.entries(
    from["floors"] === undefined
      ? {}
      : object(from["floors"], `The floor of "${name}" could not be read.`),
  );
  for (const [letter, kind] of floors) {
    if (!/^[a-z]$/u.test(letter) || !floorIds.has(kind as string)) {
      fail(`"${name}" has walls or a floor this page does not have.`);
    }
  }
  const letters = new Set([".", "#", ...floors.map(([letter]) => letter)]);
  const tiles = list(from["tiles"], `The floor of "${name}" could not be read.`).map((row) => {
    if (typeof row !== "string" || row.length !== width || [...row].some((c) => !letters.has(c))) {
      fail(`The floor of "${name}" does not fit it.`);
    }
    return row;
  });
  if (tiles.length !== height) fail(`The floor of "${name}" does not fit it.`);
  const door = object(from["door"], `The door of "${name}" could not be read.`);
  const off = `The door of "${name}" is off its wall.`;
  const x = whole(door["x"], 1, width - 2, off);
  return {
    key,
    ...(address === undefined ? {} : { address }),
    name,
    description: text(from["description"], TEXT_LENGTH, "A room's description is too long."),
    width,
    height,
    walls: walls as string,
    floor: floor as string,
    tiles,
    ...(floors.length ? { floors: Object.fromEntries(floors) as Record<string, string> } : {}),
    ...(from["plot"] === "home" || from["plot"] === "shop" ? { plot: from["plot"] } : {}),
    door: {
      x,
      w:
        door["stairs"] === true
          ? whole(door["w"], 2, 2, off)
          : whole(door["w"], 1, width - 1 - x, off),
      ...(door["stairs"] === true ? { stairs: true } : {}),
      ...(door["exit"] === undefined ? {} : { exit: way(door["exit"], name) }),
    },
    rugs: each(from["rugs"], "A rug", (rug) => ({
      color: whole(rug["color"], 1, ROOM_RUGS, "The map uses a rug this page does not have."),
      ...box(rug, "A rug"),
    })),
    tables: each(from["tables"], "A table", (table) => ({
      ...box(table, "A table"),
      ...(table["cloth"] === true ? { cloth: true } : {}),
    })),
    pieces: each(from["pieces"], "A thing in a room", piece),
    areas: withZoneNames(each(from["areas"], "A way out", area)),
    ...(from["sounds"] === undefined ? {} : { sounds }),
  };
}

function read(from: Json, withRooms: (plan: Omit<MapPlan, "rooms">) => MapPlan): MapPlan {
  if (from["version"] !== 1) fail("It is not a saved map.");
  const size = `A map is ${MAP_SIZE.min} to ${MAP_SIZE.max} tiles each way.`;
  const width = whole(from["width"], MAP_SIZE.min, MAP_SIZE.max, size);
  const height = whole(from["height"], MAP_SIZE.min, MAP_SIZE.max, size);
  const sounds = parsePlanSounds(from["sounds"], width, height);
  if (!sounds) fail("The map's sound controls could not be read.");
  const name = text(from["name"], NAME_LENGTH, "The map's name is missing or too long.").trim();
  if (!name) fail("The map needs a name.");

  const { spot, box, piece, area } = within(width, height);
  const corners = (value: unknown, kinds: readonly string[], bare?: string): GroundPlan => {
    const ground = object(value, "The ground could not be read.");
    const legend = Object.fromEntries(
      Object.entries(object(ground["legend"], "The ground could not be read.")).map(
        ([letter, kind]) => {
          const known = letter === bare ? kind === "" : kinds.includes(kind as string);
          if ([...letter].length !== 1 || !known) {
            fail("The map uses a kind of ground this page does not have.");
          }
          return [letter, kind as string];
        },
      ),
    );
    const rows = list(ground["rows"], "The ground could not be read.").map((row) => {
      if (typeof row !== "string" || [...row].length !== width + 1) {
        fail("The ground does not fit the map.");
      }
      if ([...row].some((letter) => !Object.hasOwn(legend, letter))) {
        fail("The map uses a kind of ground this page does not have.");
      }
      return row;
    });
    if (rows.length !== height + 1) fail("The ground does not fit the map.");
    return { legend, rows };
  };
  const overlay = (kind: Laid) =>
    from[kind] === undefined ? {} : { [kind]: corners(from[kind], laidNames(kind), BARE) };

  const wall = object(from["wall"], "The wall could not be read.");
  const plan = {
    version: 1 as const,
    name,
    description: text(from["description"], TEXT_LENGTH, "The map's description is too long."),
    ...(from["summary"] === undefined
      ? {}
      : { summary: text(from["summary"], TEXT_LENGTH, "The map's description is too long.") }),
    width,
    height,
    ground: corners(from["ground"], GROUNDS),
    ...overlay("joining"),
    ...overlay("tracks"),
    ...overlay("paving"),
    ...(from["markings"] === undefined
      ? {}
      : {
          markings: each(from["markings"], "A road marking", (marking) => {
            const at = box(marking, "A road marking");
            const kind = MARKINGS.find(({ id }) => id === marking["kind"]);
            if (!kind || (kind.line && Math.min(at.w, at.h) > 1)) {
              fail("A road marking could not be read.");
            }
            return { ...at, kind: kind.id };
          }),
        }),
    ...(from["pictures"] === undefined
      ? {}
      : {
          pictures: each(from["pictures"], "A picture of ground", (laid) => {
            const picture = laid["picture"];
            if (typeof picture !== "string" || !Object.hasOwn(gameGrounds(), picture)) {
              fail("The map uses a picture of ground this page does not have.");
            }
            return { picture, ...box(laid, "A picture of ground") };
          }),
        }),
    decks: each(from["decks"], "A deck", (deck) => box(deck, "A deck")),
    rocks: each(from["rocks"], "A rock", (rock) => {
      const at = box(rock, "A rock");
      return rock["mouth"] === undefined
        ? at
        : {
            ...at,
            mouth: whole(rock["mouth"], at.x, at.x + at.w - 2, "A cave mouth is off its rock."),
          };
    }),
    ...(from["closed"] === undefined
      ? {}
      : { closed: each(from["closed"], "Closed ground", (rect) => box(rect, "Closed ground")) }),
    wall: {
      runs: each(wall["runs"], "The wall", (run) => {
        const { x, y } = spot(run, "The wall");
        return {
          x,
          y,
          w: whole(run["w"], 1, width - x, "The wall goes over the edge of the map."),
        };
      }),
      sides: each(wall["sides"], "The wall", (side) => {
        const { x, y } = spot(side, "The wall");
        return {
          x,
          y,
          h: whole(side["h"], 1, height - y, "The wall goes over the edge of the map."),
        };
      }),
      gates: each(wall["gates"], "A gate", (gate) => {
        const { x, y } = spot(gate, "A gate");
        return {
          x,
          y,
          w: whole(gate["w"], 1, width - x, "A gate goes over the edge of the map."),
          open: gate["open"] === true,
          ...(gate["posts"] === true ? { posts: true } : {}),
        };
      }),
      ...(wall["sideGates"] === undefined
        ? {}
        : {
            sideGates: each(wall["sideGates"], "A gate", (gate) => {
              const off = "A gate goes over the edge of the map.";
              const out = gate["out"] === -1 ? (-1 as const) : (1 as const);
              return {
                x: whole(gate["x"], out < 0 ? 2 : 0, width - (out < 0 ? 1 : 3), off),
                // Its porch walls stand a row above and a row below it.
                y: whole(gate["y"], 2, height - 1 - SIDE_GATE_HEIGHT, off),
                out,
                open: gate["open"] === true,
              };
            }),
          }),
    },
    ...(from["fences"] === undefined
      ? {}
      : {
          fences: each(from["fences"], "A fence", (fence) => {
            const at = box(fence, "A fence");
            const kind = fence["kind"];
            if (!FENCES.some(({ id }) => id === kind) || Math.min(at.w, at.h) > 1) {
              fail("A fence could not be read.");
            }
            return { ...at, kind: kind as string };
          }),
        }),
    ...(from["crossings"] === undefined
      ? {}
      : {
          crossings: each(from["crossings"], "A crossing", (one) => {
            const bad = "A crossing could not be read.";
            const [id, kind] = [text(one["id"], NAME_LENGTH, bad), String(one["kind"])];
            const called = text(one["name"], NAME_LENGTH, bad).trim();
            if (!MAP_SLUG.test(id) || !called || !Object.hasOwn(CROSSING_KINDS, kind)) fail(bad);
            const crossing = {
              ...{ id, kind: kind as CrossingKind, name: called },
              from: spot(object(one["from"], bad), "A crossing"),
              to: spot(object(one["to"], bad), "A crossing"),
              ...(one["oneWay"] === true ? { oneWay: true as const } : {}),
            };
            const fault = crossingFault(crossing);
            if (fault) fail(`"${called}" can't be built. ${fault}`);
            return crossing;
          }),
        }),
    buildings: each(from["buildings"], "A building", (one) => building(one, width, height)),
    pieces: each(from["pieces"], "A thing on the map", piece),
    spawn: each(from["spawn"], "An arrival tile", (at) => spot(at, "An arrival tile")),
    areas: withZoneNames(each(from["areas"], "A way out", area)),
    ...(from["sounds"] === undefined ? {} : { sounds }),
  };
  const crossings = (plan.crossings ?? []).map(({ id }) => id);
  if (new Set(crossings).size < crossings.length)
    fail("Two crossings of the map are the same one.");
  // Maps from before a plan held its own rooms have none listed.
  if (from["rooms"] === undefined) return withRooms(plan);
  const rooms = each(from["rooms"], "A room", readRoom);
  if (rooms.length > MAX_ROOMS) fail(`A map has at most ${MAX_ROOMS} rooms.`);
  if (new Set(rooms.map(({ key }) => key)).size < rooms.length) {
    fail("Two rooms of the map have the same address.");
  }
  const locks = [plan, ...rooms].flatMap(({ areas }) =>
    areas.flatMap(({ lock }) => lock?.key ?? []),
  );
  if (new Set(locks).size < locks.length) fail("Two doors of the map are the same door.");
  return { ...plan, rooms };
}

type Balcony = NonNullable<BuildingRecord["balconies"]>[number];

function balcony(from: Json): Balcony {
  const bad = "A balcony could not be read.";
  const at = (key: string) => whole(from[key], 0, MAP_SIZE.max, bad);
  const railing = from["railing"];
  if (railing !== undefined && !Object.hasOwn(gamePieces().railings ?? {}, String(railing))) {
    fail("The map uses a railing this page does not have.");
  }
  return {
    floor: at("floor"),
    col: at("col"),
    w: at("w"),
    ...(from["posts"] === true ? { posts: true } : {}),
    ...(railing === undefined ? {} : { railing: railing as string }),
  };
}

/** One more part of a building: the same as a building, but for where it is. */
function addition(from: Json): BuildingAddition {
  const bad = "A part of a building could not be read.";
  if (from["parts"] !== undefined || from["pad"] !== undefined) fail(bad);
  const { x: _x, y: _y, ...part } = building({ ...from, x: 0, y: 0 }, Infinity, Infinity);
  const at = (key: string) => whole(from[key], -PART_REACH, PART_REACH, bad);
  return { ...part, dx: at("dx"), dy: at("dy") };
}

function corners(value: unknown, bad: string): BuildingRecord["corners"] {
  const from = object(value, bad);
  const { shape } = from;
  if (shape !== "cut" && shape !== "round") fail(bad);
  return { shape, size: whole(from["size"], 1, MOST_CORNER[shape], bad) };
}

function damage(value: unknown, bad: string): Damage {
  const from = object(value, bad);
  const at = (one: Json, key: string) => whole(one[key], 0, MAP_SIZE.max, bad);
  const read = (key: string) =>
    (from[key] === undefined ? [] : list(from[key], bad)).map((one) => object(one, bad));
  const falls = read("falls").map((one) => ({
    col: at(one, "col"),
    w: at(one, "w"),
    depth: at(one, "depth"),
    rows: at(one, "rows"),
  }));
  const holes = read("holes").map((one) => ({
    col: at(one, "col"),
    row: at(one, "row"),
    w: at(one, "w"),
    d: at(one, "d"),
  }));
  return {
    ...(falls.length ? { falls } : {}),
    ...(holes.length ? { holes } : {}),
    ...(from["cracked"] === true ? { cracked: true as const } : {}),
  };
}

function terrace(value: unknown, bad: string): BuildingRecord["terrace"] {
  const { ladder } = object(value, bad);
  return ladder === undefined ? {} : { ladder: whole(ladder, 0, MAP_SIZE.max, bad) };
}

function building(from: Json, width: number, height: number): BuildingRecord {
  const bad = "A building could not be read.";
  const kind = from["kind"];
  if (kind !== "banded" && kind !== "mansard" && kind !== "timber" && kind !== "block") fail(bad);
  const at = (key: string) => whole(from[key], 0, MAP_SIZE.max, bad);
  const optional = (key: string) =>
    from[key] === undefined ? {} : { [key]: text(from[key], NAME_LENGTH, bad) };
  const door = from["door"] === undefined ? undefined : object(from["door"], bad);
  const windows = from["windows"] === undefined ? undefined : object(from["windows"], bad);
  const record: BuildingRecord = {
    kind,
    x: at("x"),
    y: at("y"),
    width: at("width"),
    depth: at("depth"),
    ...optional("roofRecipe"),
    roofFamily: text(from["roofFamily"], NAME_LENGTH, bad),
    floors: list(from["floors"], bad).map((floor) => ({
      family: text(object(floor, bad)["family"], NAME_LENGTH, bad),
      ...(object(floor, bad)["rows"] === undefined
        ? {}
        : { rows: whole(object(floor, bad)["rows"], 1, MAP_SIZE.max, bad) }),
    })),
    ...(from["wallRows"] === undefined ? {} : { wallRows: at("wallRows") }),
    ...(from["ledges"] === true ? { ledges: true } : {}),
    ...(from["corners"] === undefined ? {} : { corners: corners(from["corners"], bad) }),
    ...(from["damage"] === undefined ? {} : { damage: damage(from["damage"], bad) }),
    ...(from["terrace"] === undefined ? {} : { terrace: terrace(from["terrace"], bad) }),
    ...optional("storefront"),
    ...(door
      ? {
          door: {
            prefab: text(door["prefab"], NAME_LENGTH, bad),
            col: whole(door["col"], 0, MAP_SIZE.max, bad),
            ...(door["sign"] === undefined ? {} : { sign: text(door["sign"], NAME_LENGTH, bad) }),
          },
        }
      : {}),
    ...(windows ? { windows: { prefab: text(windows["prefab"], NAME_LENGTH, bad) } } : {}),
    ...optional("pad"),
    ...(from["parts"] === undefined
      ? {}
      : { parts: each(from["parts"], "A part of a building", addition) }),
    ...(from["shopLit"] === true ? { shopLit: true } : {}),
    ...(from["balconies"] === undefined
      ? {}
      : { balconies: each(from["balconies"], "A balcony", balcony) }),
    ...(from["fireEscape"] === undefined
      ? {}
      : {
          fireEscape: {
            col: whole(object(from["fireEscape"], bad)["col"], 0, MAP_SIZE.max, bad),
          },
        }),
  };
  if (record.pad !== undefined && !OVERLAYS.paving.names.includes(record.pad)) {
    fail(`A building stands on a paving that isn't known: ${record.pad}.`);
  }
  const reason = validateBuildingRecord(record);
  const fault = reason ?? assemblyFault(record);
  if (fault) fail(`A building cannot be built: ${fault}.`);
  if (record.parts?.length) {
    const cells = buildingParts(record).flatMap(({ below, above }) => [...below, ...above]);
    if (cells.some(({ x, y }) => x < 0 || y < 0 || x >= width || y >= height)) {
      fail("A part of a building goes over the edge of the map.");
    }
  }
  if (buildingParts(record).some((part) => part.deck && part.row >= height)) {
    fail("A balcony goes over the edge of the map.");
  }
  return record;
}
