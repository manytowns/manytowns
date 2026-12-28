import { describe, expect, it } from "vitest";
import { NO_GAME_ROOMS } from "../src/game-rooms.ts";
import type { BundleOptions } from "../src/plan/bundle.ts";
import { bundleMapPlan } from "../src/plan/bundle.ts";
import {
  atAddresses,
  doorFaults,
  hideAddresses,
  hideWay,
  lampBy,
  lockConcerns,
  newLock,
  openerOf,
  openerValue,
} from "../src/plan/doors.ts";
import { compileRoomPlan } from "../src/plan/compile-room.ts";
import { addRoom, blankRoom, layFloor, moveInRoom, roomConcerns } from "../src/plan/edit-room.ts";
import { blankPlan } from "../src/plan/edit.ts";
import {
  OUTDOORS,
  placeUrl,
  type MapPlan,
  type PlanArea,
  type PlanLock,
  type RoomPlan,
} from "../src/plan/map-plan.ts";
import { readMapPlan } from "../src/plan/read-plan.ts";
import type { TmjMap } from "../src/tmj.ts";
import { shutTiles } from "../studio/shut-tiles.ts";
import { blankArt } from "./fixtures/blank-art.ts";

const ADDRESS = "0123456789abcdef0123456789abcdef";
const room = (key: string, name: string): RoomPlan =>
  blankRoom({
    key,
    name,
    width: 14,
    height: 11,
    walls: "wall.lpc.cabin",
    floor: "Boards",
    doorWidth: 2,
  });
const lockAt = (plan: MapPlan, name: string, over: Partial<PlanArea> = {}): MapPlan => ({
  ...plan,
  areas: plan.areas.map((area) =>
    area.name === name ? { ...area, lock: newLock("door-1", "The vault"), ...over } : area,
  ),
});
const vault = lockAt(
  addRoom(blankPlan("Field", 40, 30), room("vault", "The Vault"), { x: 10, y: 10, w: 2, h: 1 }),
  "door-vault",
);
const seal = (plan: MapPlan, inGame: string[] = []) =>
  hideAddresses(plan, new Set(inGame), () => ADDRESS);

const bundle = (plan: MapPlan, over: Partial<BundleOptions> = {}) =>
  bundleMapPlan({
    slug: "field",
    plan,
    buildId: "b1",
    chatPanelUrl: "https://app.example.test/chat/panel",
    game: NO_GAME_ROOMS,
    entityCollections: [],
    hasRoom: (path) => path === "maps/millbrook.wam",
    atlas: async (name) => blankArt(name),
    ...over,
  });

/** A chapel with two candles and three plaques; the last hides the way below. */
function chapel(): MapPlan {
  const spot = (name: string, x: number, y: number, more: Partial<PlanArea>): PlanArea => ({
    name,
    x,
    y,
    w: 1,
    h: 1,
    ...more,
  });
  const nave: RoomPlan = {
    ...room("chapel", "Chapel"),
    pieces: [
      { prefab: "CANDLE_STAND_LIT_A", x: 3, y: 6 },
      { prefab: "CANDLE_STAND_LIT_A", x: 9, y: 6 },
    ],
    areas: [
      spot("Faith", 3, 7, { touch: "lit" }),
      spot("Doubt", 9, 7, { touch: "out" }),
      spot("Names, west", 2, 3, { touch: "panel" }),
      spot("Names, east", 11, 3, { touch: "panel" }),
      spot("Names, middle", 6, 3, {
        w: 2,
        exit: { url: placeUrl("below") },
        lock: {
          ...newLock("way", "Behind the names"),
          shutsAfter: 15,
          hidden: { panelText: "Names.", touches: 2, opening: { x: 6, y: 0, w: 2, h: 3 } },
        },
      }),
    ],
  };
  const plan = addRoom(blankPlan("Field", 40, 30), nave, { x: 10, y: 10, w: 2, h: 1 });
  const below = room("below", "Below");
  const out = { url: placeUrl("chapel") };
  return seal(addRoom(plan, { ...below, door: { ...below.door, exit: out } }));
}

describe("a locked door on a map", () => {
  it("can't stand in the way to another world, which has its own say about who comes in", async () => {
    const away = { exit: { url: "https://play.farm.example/" } };
    await expect(bundle(seal(lockAt(vault, "door-vault", away)))).rejects.toThrow(/another world/u);
  });

  it("keeps the way it guards out of the map's files", async () => {
    const plan = seal(vault);
    expect(plan.rooms[0]!.address).toBe(ADDRESS);
    const { rooms, files, doors } = await bundle(plan);
    const path = `built/field/interiors/field/${ADDRESS}.wam`;
    expect(rooms.map((built) => built.path)).toEqual(["built/field/field.wam", path]);
    const outdoors =
      JSON.stringify(rooms[0]!.wam) + Buffer.from(files.get("field.tmj")!).toString("utf8");
    expect(outdoors).not.toContain(ADDRESS);
    // The game shows a spot's name, so the door goes by the one players know.
    expect(outdoors).not.toContain("door-vault");
    const door = rooms[0]!.wam.areas.find(({ name }) => name === "The vault");
    expect(door?.properties).toEqual([]);
    expect(doors).toEqual([
      {
        key: "door-1",
        name: "The vault",
        opensFor: [],
        roomPath: "built/field/field.wam",
        areaName: "The vault",
        targetPath: path,
        targetEntry: null,
        locksInside: false,
        shutsAfterSeconds: null,
        sound: "wood",
        isHome: false,
        hidden: null,
      },
    ]);
    // Out again by the room's own door, to where it was joined.
    const exits = rooms[1]!.wam.areas.flatMap(({ properties }) =>
      properties.filter(({ type }) => type === "exit"),
    );
    expect(exits).toMatchObject([{ url: "../../field.wam", areaName: "from-vault" }]);
  });

  it("leaves a room that is in the game where it is", () => {
    expect(seal(vault, ["vault"])).toBe(vault);
    expect(atAddresses(vault)).toBe(vault);
  });

  it("keeps its own name when another spot has the one players know", async () => {
    const spot = { name: "The vault", x: 2, y: 2, w: 1, h: 1, arrive: true };
    const { doors } = await bundle(seal({ ...vault, areas: [...vault.areas, spot] }));
    expect(doors).toMatchObject([{ name: "The vault", areaName: "door-vault" }]);
  });

  it("can lead to another map, if the game has it", async () => {
    const to = (url: string) => lockAt(vault, "door-vault", { exit: { url, to: "gate" } });
    const { doors } = await bundle(to("../../maps/millbrook.wam"));
    expect(doors).toMatchObject([{ targetPath: "maps/millbrook.wam", targetEntry: "gate" }]);
    await expect(bundle(to("../../maps/gone.wam"))).rejects.toThrow("a map the game does not have");
  });

  it("can fill a doorway, wall to wall", async () => {
    const halved = layFloor(room("inn", "The Inn"), { x: 1, y: 6, w: 12, h: 3 }, false);
    const passage = layFloor(halved, { x: 6, y: 6, w: 2, h: 3 }, true);
    const lock = {
      ...newLock("cell", "The cell"),
      locksInside: true,
      shutsAfter: 60,
      sound: "metal" as const,
    };
    const door = { name: "cell door", x: 6, y: 7, w: 2, h: 1, lock };
    const concerns = (inn: RoomPlan) => {
      const { tmj } = compileRoomPlan(inn, { slug: "t", entityCollections: [], unpadded: true });
      return roomConcerns(inn, shutTiles(tmj)).map(({ text }) => text);
    };
    const inn = { ...passage, areas: [door] };
    expect(concerns(inn)).toEqual([]);
    expect(concerns({ ...passage, areas: [{ ...door, w: 1 }] })).toEqual([
      'The door "The cell" does not fill its doorway. Draw it from wall to wall.',
    ]);
    const plan = addRoom(blankPlan("Field", 40, 30), inn, { x: 10, y: 10, w: 2, h: 1 });
    expect((await bundle(plan)).doors).toMatchObject([
      {
        areaName: "The cell",
        targetPath: null,
        locksInside: true,
        shutsAfterSeconds: 60,
        sound: "metal",
      },
    ]);
  });

  it("says when the room can also be walked into, or the lock would shut everyone out", () => {
    const back = { name: "back", x: 20, y: 10, w: 2, h: 1, exit: { url: placeUrl("vault") } };
    expect(lockConcerns(vault)).toEqual([]);
    expect(lockConcerns({ ...vault, areas: [...vault.areas, back] })).toMatchObject([
      { text: expect.stringContaining('"back" has no lock'), at: { x: 20, y: 10 } },
    ]);
    const out = { ...back, exit: { url: placeUrl(OUTDOORS) }, lock: newLock("out", "Out") };
    const [inside] = vault.rooms;
    const shutIn = { ...vault, rooms: [{ ...inside!, areas: [out] }] };
    expect(doorFaults(shutIn)).toMatchObject([
      { text: expect.stringContaining("where players arrive"), room: "vault" },
    ]);
  });

  it("is read back as it was saved, and not when it is broken", () => {
    const plan = chapel();
    expect(readMapPlan(JSON.parse(JSON.stringify(plan)))).toEqual({ plan });
    const skill = { kind: "skill", value: "Lore", level: 2 } as const;
    expect(openerOf(openerValue(skill))).toEqual(skill);
    const withLock = (lock: object) =>
      readMapPlan(lockAt(vault, "door-vault", { lock: lock as PlanArea["lock"] }));
    const good = newLock("a", "A");
    for (const lock of [
      { ...good, opensFor: [skill] },
      { ...good, sound: "creaky" },
      // What opens a door is the game's to say: a kind the engine has never heard of is kept.
      { ...good, opensFor: [{ kind: "wish", value: "x" }] },
    ]) {
      expect(withLock(lock)).toHaveProperty("plan");
    }
    for (const bad of [
      { ...good, shutsAfter: 7 },
      { ...good, sound: "gong" },
      { ...good, name: " " },
      { ...good, opensFor: [{ kind: "A wish", value: "x" }] },
      { ...good, hidden: { panelText: "x", touches: 0 } },
    ]) {
      expect(withLock(bad)).toHaveProperty("error");
    }
    const twice = lockAt(lockAt(vault, "door-vault"), "from-vault", { arrive: false });
    expect(readMapPlan(twice)).toEqual({ error: "Two doors of the map are the same door." });
  });
});

describe("a hidden door on a map", () => {
  it("finds its lights and its wall on the finished map", async () => {
    const plan = chapel();
    expect(doorFaults(plan)).toEqual([]);
    const { rooms, doors, files } = await bundle(plan);
    const [door] = doors;
    expect(door).toMatchObject({
      targetPath: `built/field/interiors/field/${ADDRESS}.wam`,
      hidden: { leaveLit: ["Faith"], touches: 2, panelText: "Names." },
    });
    // In an order that does not say which panel is the door.
    expect(door!.hidden!.panels).toEqual(["Names, east", "Names, middle", "Names, west"]);
    // The room is padded out to a screen, so everything has moved by as much as its areas.
    const { areas } = rooms[1]!.wam;
    const at = (name: string) => {
      const { x, y } = areas.find((area) => area.name === name)!;
      return { x: x / 32, y: y / 32 };
    };
    const way = at("Names, middle");
    expect(way.x).toBeGreaterThan(6);
    expect(door!.hidden!.opening).toEqual({ x: way.x, y: way.y - 3, w: 2, h: 3 });
    for (const { area, light } of door!.hidden!.lights) {
      const [column, row] = light.split(",").map(Number);
      expect(column).toBe(at(area).x);
      expect(at(area).y - row!).toBeGreaterThan(0);
      expect(at(area).y - row!).toBeLessThan(4);
    }
    expect(door!.hidden!.lights.map(({ area }) => area)).toEqual(["Faith", "Doubt"]);
    // Players may switch these lights, and nothing they can read names the room.
    const tmj = Buffer.from(files.get("interiors/field/chapel.tmj")!).toString("utf8");
    const switches = (from: string) => {
      const all = JSON.parse(from) as TmjMap;
      const objects = all.layers.flatMap((layer) =>
        layer.type === "objectgroup" ? layer.objects : [],
      );
      return objects
        .find(({ name }) => name === "lightSwitches")!
        .properties!.map(({ name }) => name);
    };
    expect(switches(tmj)).not.toContain("writableBy");
    const outdoors = Buffer.from(files.get("field.tmj")!).toString("utf8");
    expect(switches(outdoors)).toContain("writableBy");
    expect(tmj + JSON.stringify(rooms[1]!.wam)).not.toMatch(new RegExp(`${ADDRESS}|elow`, "u"));
  });

  it("knows the front door of a home that is a room of its own", async () => {
    const claim: PlanArea = { name: "home", x: 3, y: 4, w: 5, h: 4, claim: true, letsIn: "keys" };
    const home = (more: readonly PlanArea[] = [], lock: Partial<PlanLock> = {}): MapPlan => {
      const plan = lockAt(vault, "door-vault", {
        lock: { ...newLock("door-1", "The hut"), ...lock },
      });
      const [room] = plan.rooms;
      return { ...plan, rooms: [{ ...room!, plot: "home", areas: [claim, ...more] }] };
    };
    const isHome = async (plan: MapPlan) => (await bundle(seal(plan))).doors.map((d) => d.isHome);
    expect(await isHome(home())).toEqual([true]);
    expect(await isHome(vault)).toEqual([false]);
    // Two live there, or staff say who may come in.
    expect(await isHome(home([{ ...claim, name: "other", x: 9, w: 2 }]))).toEqual([false]);
    expect(await isHome(home([], { opensFor: [{ kind: "trade", value: "miller" }] }))).toEqual([
      false,
    ]);
    const { rooms } = await bundle(home());
    const built = rooms[1]!.wam.areas.find(({ name }) => name === "home")!;
    expect(built.properties).toContainEqual(expect.objectContaining({ letsIn: "keys" }));
    const read = readMapPlan(JSON.parse(JSON.stringify(home())));
    expect("plan" in read && read.plan.rooms[0]!.areas).toEqual([claim]);
  });

  it("names what is missing", () => {
    const plan = chapel();
    const nave = plan.rooms[0]!;
    const without = (change: (area: PlanArea) => PlanArea) =>
      doorFaults({ ...plan, rooms: [{ ...nave, areas: nave.areas.map(change) }] }).map(
        ({ text }) => text,
      );
    const [bare] = without(({ lock, ...area }) =>
      lock ? { ...area, lock: { ...lock, hidden: { panelText: "Names.", touches: 2 } } } : area,
    );
    expect(bare).toBe('Show which part of the wall opens for "Behind the names".');
    expect(without((area) => (area.name === "Doubt" ? { ...area, x: 6 } : area))).toEqual([
      'There is no light by "Doubt" to put out.',
    ]);
    expect(lampBy(nave, nave.areas[0]!)).toBe(nave.pieces[0]);
  });

  it("drops the names that tell of a room, and takes its wall along when moved", () => {
    const hidden = hideWay(seal(vault), OUTDOORS, 0);
    expect(hidden.areas.map(({ name }) => name)).toEqual(["panel", "spot"]);
    expect(hidden.areas[0]!.lock).toMatchObject({ shutsAfter: 15, hidden: { touches: 2 } });
    expect(hidden.rooms[0]!.door.exit).toEqual({ url: placeUrl(OUTDOORS), to: "spot" });
    const nave = moveInRoom(chapel().rooms[0]!, { kind: "area", index: 4 }, 1, 0);
    expect(nave.areas.find(({ lock }) => lock)!.lock!.hidden!.opening).toMatchObject({ x: 7 });
  });
});
