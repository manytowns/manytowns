import { describe, expect, it } from "vitest";
import * as game from "../../../rpgjs/src/shared/weather.ts";
import {
  pickedSky,
  REAL_WEATHER,
  REAL_WEATHER_VARIABLE,
  SKIES,
  skySource,
  TOWN_WEATHER_VARIABLE,
  WEATHER_NOW_VARIABLE,
} from "../src/chat/rp-light.ts";
import { readReport } from "../src/town-weather.ts";

const NOW = new Date("2026-12-26T17:00:00Z");
const SKY_CLEAR = [{ amount: "CLR" }];
const report = (said: object, timestamp = "2026-12-26T16:52:00+00:00") => ({
  properties: { timestamp, cloudLayers: SKY_CLEAR, presentWeather: [], ...said },
});
const kindOf = (said: object) => readReport(report(said), NOW)?.kind;
const falling = (weather: string, intensity: string | null = null, inVicinity = false) => ({
  presentWeather: [{ weather, intensity, inVicinity }],
});

describe("an airport's report", () => {
  it("becomes one kind of weather", () => {
    expect(kindOf({})).toBe("clear");
    expect(kindOf({ cloudLayers: [{ amount: "FEW" }, { amount: "OVC" }] })).toBe("overcast");
    expect(kindOf(falling("rain", "light"))).toBe("drizzle");
    expect(kindOf(falling("rain", null))).toBe("rain");
    expect(kindOf(falling("rain", "heavy"))).toBe("rain");
    expect(kindOf(falling("snow", "light"))).toBe("snow");
    expect(kindOf(falling("thunderstorms"))).toBe("storm");
    expect(kindOf({ windGust: { value: 52 } })).toBe("wind");
  });

  it("leaves out what is only nearby, and mist you can see through", () => {
    expect(kindOf(falling("thunderstorms", null, true))).toBe("clear");
    expect(kindOf({ ...falling("fog_mist"), visibility: { value: 8000 } })).toBe("clear");
    expect(kindOf({ ...falling("fog_mist"), visibility: { value: 400 } })).toBe("fog");
  });

  it("says nothing when it is old, broken, or has no word on the sky", () => {
    expect(kindOf({ cloudLayers: [] })).toBeUndefined();
    expect(readReport(report({}, "2026-12-23T16:52:00Z"), NOW)).toBeUndefined();
    for (const broken of [null, {}, { properties: {} }, "no"]) {
      expect(readReport(broken, NOW)).toBeUndefined();
    }
  });
});

describe("the weather on the staff's screen", () => {
  it("offers every kind the game can show, under the game's names", () => {
    expect(new Set(Object.keys(SKIES))).toEqual(new Set(Object.keys(game.SKIES)));
    expect([
      TOWN_WEATHER_VARIABLE,
      REAL_WEATHER_VARIABLE,
      WEATHER_NOW_VARIABLE,
      REAL_WEATHER,
    ]).toEqual([
      game.TOWN_WEATHER_VARIABLE,
      game.REAL_WEATHER_VARIABLE,
      game.WEATHER_NOW_VARIABLE,
      game.REAL_WEATHER,
    ]);
  });

  it("says where the weather comes from", () => {
    const real = { place: "Boston, MA", kind: "rain", at: "2026-12-26T16:52:00Z" };
    expect(skySource(null, real)).toBe("Real weather in Boston, MA, seen at 11:52 AM");
    expect(skySource(null, { place: "Boston, MA" })).toContain("No word from Boston, MA");
    expect(skySource(null, undefined)).toContain("no real place");
    expect(skySource("rain", real)).toBe("Held until somebody changes it.");
    expect(skySource("fireflies", real)).toContain("after dark");
    expect(pickedSky("real")).toBeNull();
    expect(pickedSky("toString")).toBeNull();
  });
});
