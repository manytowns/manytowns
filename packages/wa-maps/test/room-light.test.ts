import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import * as client from "../../../rpgjs/src/shared/room-light.ts";
import type { WorldPropAssetManifestV1 } from "../src/asset-library/prop-asset-manifest.ts";
import { NO_PIECES, setGamePieces } from "../src/game-pieces.ts";
import { flickerSets } from "../src/light/flicker.ts";
import {
  LIGHT_SWITCHES_VARIABLE,
  litProps,
  REAL_TIME,
  ROOM_LIGHT_PROPERTY,
  roomLightFor,
  TOWN_CLOCK_VARIABLE,
  unlitTwins,
} from "../src/light/room-light.ts";
import { FRONT_PREFABS } from "../packs/brick-fronts.ts";
import { PROPS } from "../packs/prop-prefabs.ts";

const { isLit, lightAt, parseTownClock, sunAt, TownClock, townMinutes } = client;
const eastern = (text: string) => Date.parse(text);

const manifest = JSON.parse(
  readFileSync(new URL("../generated/prop-asset-manifest.json", import.meta.url), "utf8"),
) as WorldPropAssetManifestV1;

describe("room light: the build and the game client", () => {
  it("use the same names (the staff screen: packages/api/test/rp-light.test.ts)", () => {
    expect(client.ROOM_LIGHT_PROPERTY).toBe(ROOM_LIGHT_PROPERTY);
    expect(client.TOWN_CLOCK_VARIABLE).toBe(TOWN_CLOCK_VARIABLE);
    expect(client.LIGHT_SWITCHES_VARIABLE).toBe(LIGHT_SWITCHES_VARIABLE);
    expect(parseTownClock(REAL_TIME)).toBeUndefined();
  });

  it("the client reads what the build writes", () => {
    const { pack, x, y } = PROPS["BRAZIER_LIT"] as { pack: string; x: number; y: number };
    const unlit = PROPS["BRAZIER_BOWL_UNLIT"] as { x: number; y: number };
    const tileset = {
      firstgid: 101,
      name: pack,
      image: "",
      imagewidth: 0,
      imageheight: 0,
      tilewidth: 32,
      tileheight: 32,
      columns: 16,
      tilecount: 1600,
      margin: 0,
      spacing: 0,
    };
    const lamp = { x: 48.4, y: 80, radius: 100, column: 1, row: 2, kind: "fire" as const };
    const room = (mode: "sun" | "indoor") =>
      client.parseRoomLight(
        JSON.stringify(roomLightFor([tileset], { lights: [lamp], solid: [3, 4, 5, 9] }, mode)),
      )!;

    const town = room("sun");
    expect(town.dim).toBeUndefined();
    expect(town.lights).toEqual([[48, 80, 100, 1, 2, "fire"]]);
    expect(town.solid).toEqual([
      [3, 3],
      [9, 1],
    ]);
    const gid = (at: { x: number; y: number }) => 101 + at.y * 16 + at.x;
    expect(town.tiles).toContainEqual([gid({ x, y }), gid(unlit), "fire", 0, 0]);
    expect(town.props.WINDOW_LIT_A).toEqual([61, "window", "WINDOW_VIOLET_A"]);

    // Indoors flames reach further, and a window is only glass.
    const hall = room("indoor");
    expect(hall.dim).toBeDefined();
    expect(hall.lights[0]![2]).toBe(150);
    expect(hall.props.WINDOW_LIT_A).toBeUndefined();
  });

  it("ignores a property it cannot read", () => {
    for (const value of [undefined, 7, "", "{", "null", "{}", '{"lights":[]}']) {
      expect(client.parseRoomLight(value)).toBeUndefined();
    }
  });
});

describe("things of a game's own that move", () => {
  afterEach(() => setGamePieces());

  it("may give no light", () => {
    const before = [...litProps().keys()];
    setGamePieces({ ...NO_PIECES, flicker: [{ frames: ["PUMP_A", "PUMP_B"], duration: 200 }] });
    expect([...litProps().keys()]).toEqual(before);
  });

  it("throw their light where the map has it, also when somebody put them down by hand", () => {
    const window = { radius: 2, drop: 0, kind: "window" as const };
    setGamePieces({ ...NO_PIECES, lights: { WALL: window, SHOP: { ...window, across: 2 } } });
    const { props } = client.parseRoomLight(
      JSON.stringify(roomLightFor([], { lights: [], solid: [] }, "sun")),
    )!;
    expect(props.WALL).toEqual([64, "window"]);
    expect(props.SHOP).toEqual([64, "window", null, 2]);
    const box = { x: 320, y: 64, width: 128, height: 96 };
    expect(client.placedPool(box, 64)).toEqual([384, 144, 64]);
    expect(client.placedPool(box, 64, 2)).toEqual([400, 144, 64]);
  });

  it("are all alight when one of them is", () => {
    const fire = { radius: 3, drop: 0, kind: "fire" as const };
    setGamePieces({
      ...NO_PIECES,
      lights: { BARREL_A: fire },
      flicker: [{ frames: ["BARREL_A", "BARREL_B"], duration: 200 }],
    });
    expect(litProps().get("BARREL_B")).toEqual(fire);
  });
});

describe("lights that are off", () => {
  const named = (name: string) => manifest.items.filter((item) => item.prefabName === name);

  it("every moving flame has an unlit drawing, the same one for the whole set", () => {
    // Chickens move as well, and give no light.
    const flames = flickerSets().filter(({ frames }) => !frames[0]!.startsWith("CHICKEN_"));
    for (const { frames } of flames) {
      expect(litProps().has(frames[0]!), frames.join()).toBe(true);
      expect(new Set(frames.map((frame) => unlitTwins()[frame])).size, frames.join()).toBe(1);
      expect(unlitTwins()[frames[0]!], frames.join()).toBeDefined();
    }
  });

  it("an unlit drawing is in the same collection as the lit one, and no bigger", () => {
    const lights = litProps();
    for (const [lit, unlit] of Object.entries(unlitTwins())) {
      expect(lights.has(lit), lit).toBe(true);
      if (lit in FRONT_PREFABS) {
        // Not in the editor's collections: one sheet, one size.
        const { x: _x, y: _y, ...on } = FRONT_PREFABS[lit]!;
        const { x: _x2, y: _y2, ...off } = FRONT_PREFABS[unlit]!;
        expect(off, lit).toEqual(on);
        continue;
      }
      const [on] = named(lit);
      const [off] = named(unlit);
      expect(on, lit).toBeDefined();
      expect(off, unlit).toBeDefined();
      const namespace = (key: string) => key.slice(0, key.lastIndexOf(":"));
      expect(namespace(off!.manifestKey), lit).toBe(namespace(on!.manifestKey));
      expect(off!.geometry.width, lit).toBe(on!.geometry.width);
      expect(off!.geometry.height, lit).toBeLessThanOrEqual(on!.geometry.height);
    }
  });
});

describe("switches", () => {
  it("the closest one wins", () => {
    const night = 1;
    expect(isLit("3,4", "fire", {}, night)).toBe(true);
    expect(isLit("3,4", "fire", { all: "off" }, night)).toBe(false);
    expect(isLit("3,4", "fire", { all: "off", fire: "on" }, night)).toBe(true);
    expect(isLit("3,4", "fire", { all: "on", fire: "on", "3,4": "off" }, night)).toBe(false);
    expect(isLit("5,4", "fire", { "3,4": "off" }, night)).toBe(true);
  });

  it("windows go by the hour until switched; lamps and fires always burn", () => {
    expect(isLit("3,4", "window", {}, 0)).toBe(false);
    expect(isLit("3,4", "window", {}, 1)).toBe(true);
    expect(isLit("3,4", "window", { window: "on" }, 0)).toBe(true);
    expect(isLit("3,4", "lamp", {}, 0)).toBe(true);
    // Half way through dusk some are lit and some are not.
    const lit = Array.from({ length: 60 }, (_, x) => isLit(`${x},9`, "window", {}, 0.55));
    expect(new Set(lit).size).toBe(2);
  });

  it("drops what a script got wrong", () => {
    for (const value of [undefined, null, "", "off", 3]) {
      expect(client.parseLightSwitches(value)).toEqual({});
    }
    expect(client.parseLightSwitches({ fire: "off", lamp: false, all: "dim" })).toEqual({
      fire: "off",
    });
  });
});

describe("the sun over the towns", () => {
  /** Minutes past midnight at which the sun crosses the horizon after `from`. */
  const crossing = (from: number) => {
    const up = sunAt(from).altitude > -0.833;
    let time = from;
    while (sunAt(time).altitude > -0.833 === up) time += 60_000;
    return townMinutes(time);
  };

  // US Naval Observatory times for 39.9 N 74.5 W, within a few minutes.
  it.each([
    ["2026-12-21T12:00:00-05:00", 16 * 60 + 35],
    ["2026-06-21T12:00:00-04:00", 20 * 60 + 29],
    ["2026-12-21T02:00:00-05:00", 7 * 60 + 17],
    ["2026-06-21T02:00:00-04:00", 5 * 60 + 31],
  ])("rises and sets when it should: after %s", (from, expected) => {
    expect(Math.abs(crossing(eastern(from)) - expected)).toBeLessThanOrEqual(4);
  });

  it("makes a winter game at eight dark and a June one still light", () => {
    const winter = lightAt(eastern("2026-12-19T20:00:00-05:00"));
    const summer = lightAt(eastern("2026-06-20T20:00:00-04:00"));
    expect(winter.lamps).toBe(1);
    expect(winter.sky[0]).toBeLessThan(100);
    expect(summer.lamps).toBeLessThan(0.5);
    expect(summer.sky[0]).toBeGreaterThan(200);
  });

  it("moves the shadows across the day and never jumps", () => {
    const at = (hour: number) => lightAt(eastern("2026-03-20T04:00:00Z") + hour * 3_600_000);
    expect(at(9).shadows!.am).toBeGreaterThan(at(9).shadows!.pm);
    expect(at(17).shadows!.pm).toBeGreaterThan(at(17).shadows!.am);
    expect(at(13).shadows!.noon).toBeGreaterThan(0.8);
    for (let minute = 1; minute < 24 * 60; minute++) {
      const [before, after] = [at((minute - 1) / 60), at(minute / 60)];
      expect(Math.abs(after.lamps - before.lamps)).toBeLessThan(0.05);
      after.sky.forEach((value, i) => expect(Math.abs(value - before.sky[i]!)).toBeLessThan(6));
      for (const time of ["am", "noon", "pm"] as const) {
        expect(Math.abs(after.shadows![time] - before.shadows![time])).toBeLessThan(0.05);
      }
    }
  });
});

describe("the town clock", () => {
  const noon = eastern("2026-12-23T12:00:00-05:00");

  it("reads an hour or falls back to real time", () => {
    expect(parseTownClock("20:30")).toBe(1230);
    for (const value of [undefined, "", "24:00", "8:30", 1230]) {
      expect(parseTownClock(value)).toBeUndefined();
    }
  });

  it("shows the hour already set on arrival, without a run", () => {
    const clock = new TownClock();
    clock.ask(20 * 60, noon);
    expect(townMinutes(clock.shown(noon))).toBeCloseTo(20 * 60);
    expect(clock.isRunning(noon)).toBe(false);
  });

  it("runs to a new hour, the short way round, and back to real time", () => {
    const clock = new TownClock();
    clock.ask(undefined, noon);
    clock.ask(23 * 60, noon);
    // Eleven hours ahead, or thirteen back.
    const half = clock.shown(noon + client.CLOCK_CHANGE_MS / 2);
    expect(clock.isRunning(noon + client.CLOCK_CHANGE_MS / 2)).toBe(true);
    expect(half).toBeGreaterThan(noon + 5 * 3_600_000);
    expect(half).toBeLessThan(noon + 6 * 3_600_000);
    const done = noon + client.CLOCK_CHANGE_MS;
    expect(clock.isRunning(done)).toBe(false);
    expect(townMinutes(clock.shown(done))).toBeCloseTo(23 * 60, 1);

    clock.ask(undefined, done);
    expect(clock.shown(done)).toBeCloseTo(done + 11 * 3_600_000 - client.CLOCK_CHANGE_MS, -3);
    expect(clock.shown(done + client.CLOCK_CHANGE_MS)).toBe(done + client.CLOCK_CHANGE_MS);
  });

  it("holds the hour that was picked", () => {
    const clock = new TownClock();
    clock.ask(20 * 60, noon);
    const later = noon + 90 * 60_000;
    clock.ask(20 * 60, later);
    expect(townMinutes(clock.shown(later))).toBeCloseTo(20 * 60);
    expect(clock.isRunning(later)).toBe(false);
  });
});
