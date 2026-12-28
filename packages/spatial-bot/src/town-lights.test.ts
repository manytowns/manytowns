import assert from "node:assert/strict";
import test from "node:test";
import * as client from "../../../rpgjs/src/shared/room-light.js";
import {
  NavigationError,
  type BotContext,
  type NavigationResult,
  type Waypoint,
} from "./bot-context.js";
import {
  LIGHT_SWITCHES_VARIABLE,
  sunAltitude,
  tendLights,
  TOWN_CLOCK_VARIABLE,
  townTime,
} from "./town-lights.js";

const NOON = Date.parse("2026-12-23T12:00:00-05:00");
const lights = ["1,1", "2,1", "3,1"].map((light, index) => ({
  light,
  stand: { x: index * 32 + 16, y: 112 },
}));

/** A town whose hours pass only while the keeper waits or walks. */
function town(variables: Record<string, unknown>) {
  const walked: string[] = [];
  const stop = new AbortController();
  let now = NOON;
  /** Runs before each look around, wait at a lamp, or walk. */
  let meanwhile: (event: string) => void = () => undefined;
  const blocked = new Set<string>();
  const context = {
    town: {
      read: (name: string) => variables[name],
      write: (name: string, value: unknown) => void (variables[name] = value),
      lampRound: async () => lights,
    },
    getPosition: async () => ({ x: 304, y: 288 }),
    checkpoint: () => undefined,
    async wait(durationMs: number) {
      now += durationMs;
      meanwhile("wait");
      return !stop.signal.aborted;
    },
    async moveTo(waypoint: Waypoint) {
      now += 1_000;
      walked.push(waypoint.name!);
      meanwhile(waypoint.name!);
      const result = { position: waypoint, target: waypoint, attempts: 1, distancePx: 0 };
      if (blocked.has(waypoint.name!)) throw new NavigationError("blocked", result);
      return { ...result, status: "arrived" } satisfies NavigationResult;
    },
  } as unknown as BotContext;
  return {
    variables,
    walked,
    blocked,
    switches: () => variables[LIGHT_SWITCHES_VARIABLE],
    rounds: [] as boolean[],
    /** Runs the keeper until `each` says to stop. */
    async run(each: (event: string) => boolean | void, finishWithinMs = 60_000) {
      let turns = 0;
      meanwhile = (event) => {
        if (each(event) || ++turns > 200) stop.abort();
      };
      await tendLights(
        context,
        {
          pauseMs: 500,
          finishWithinMs,
          onSetOff: async (lighting) => void this.rounds.push(lighting),
          now: () => now,
        },
        stop.signal,
      );
      assert.ok(turns <= 200, "the keeper never got there");
    },
  };
}

test("the keeper's sun and clock are the ones the game client lights the town by", () => {
  for (let hour = 0; hour < 24 * 400; hour += 7) {
    const time = NOON + hour * 3_600_000;
    assert.ok(Math.abs(sunAltitude(time) - client.sunAt(time).altitude) < 1e-9);
    const asked = client.parseTownClock("20:30");
    assert.equal(townTime(time, "20:30"), time + client.clockOffset(time, asked));
  }
  assert.equal(townTime(NOON, "real"), NOON);
  assert.equal(TOWN_CLOCK_VARIABLE, client.TOWN_CLOCK_VARIABLE);
  assert.equal(LIGHT_SWITCHES_VARIABLE, client.LIGHT_SWITCHES_VARIABLE);
});

test("by day the keeper puts the lamps out one at a time, and lights them at dusk", async () => {
  const place = town({ [LIGHT_SWITCHES_VARIABLE]: { fire: "off" } });
  const seen: number[] = [];
  let day: unknown;
  await place.run((event) => {
    if (event.startsWith("light")) seen.push(Object.keys(place.switches() as object).length);
    if (event === "wait" && place.walked.filter((name) => name === "home").length === 2) {
      day ??= place.switches();
      place.variables[TOWN_CLOCK_VARIABLE] = "20:30";
      return place.rounds.length === 2;
    }
  });
  assert.deepEqual(day, { fire: "off", "1,1": "off", "2,1": "off", "3,1": "off" });
  assert.deepEqual(seen.slice(0, 3), [1, 2, 3]);
  assert.deepEqual(place.rounds, [false, true]);
  assert.deepEqual(place.switches(), { fire: "off" });
});

test("a lamp out of reach, or left when time runs out, still changes", async () => {
  const done = (place: ReturnType<typeof town>) => (event: string) =>
    event === "home" && place.walked.length > 1;
  const off = (names: string[]) => Object.fromEntries(names.map((name) => [name, "off"]));

  const blocked = town({});
  let atHome: unknown;
  blocked.blocked.add("light 2,1");
  await blocked.run((event) => {
    if (!done(blocked)(event)) return false;
    atHome = blocked.switches();
    return true;
  });
  assert.deepEqual(atHome, off(["1,1", "2,1", "3,1"]));

  const late = town({});
  await late.run((event) => {
    if (!done(late)(event)) return false;
    atHome = late.switches();
    return true;
  }, 1_000);
  assert.deepEqual(late.walked.slice(0, 2), ["light 1,1", "home"]);
  assert.deepEqual(atHome, off(["1,1", "2,1", "3,1"]));
});

test("staff setting every lamp ends the round and takes the keeper's switches off", async () => {
  const place = town({});
  await place.run((event) => {
    if (event === "light 2,1") {
      place.variables[LIGHT_SWITCHES_VARIABLE] = { ...(place.switches() as object), lamp: "on" };
    }
    return event === "wait" && Object.keys(place.switches() ?? {}).join() === "lamp";
  });
  assert.ok(!place.walked.includes("light 3,1"));
  assert.deepEqual(place.switches(), { lamp: "on" });
});

test("a keeper who goes off duty leaves no lamp dark", async () => {
  const place = town({});
  await place.run((event) => event === "light 3,1");
  assert.deepEqual(place.switches(), {});
});

test("a test browser cannot tend the lights, and says so", async () => {
  await assert.rejects(
    tendLights({} as BotContext, { pauseMs: 0, finishWithinMs: 1 }, new AbortController().signal),
    /test browser cannot reach/u,
  );
});
