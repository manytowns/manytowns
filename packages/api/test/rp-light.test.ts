import { describe, expect, it } from "vitest";
import * as build from "../../wa-maps/src/light/room-light.ts";
import { lightSources } from "../../wa-maps/src/light/sources.ts";
import {
  chosenMinutes,
  clockValue,
  hourLabel,
  LIGHT_KINDS,
  LIGHT_SWITCHES_VARIABLE,
  positionOf,
  REAL_TIME,
  realMinutes,
  TOWN_CLOCK_VARIABLE,
  withPosition,
} from "../src/chat/rp-light.ts";

describe("time and lights screen", () => {
  it("names the variables and the kinds of light as the maps do", () => {
    expect(TOWN_CLOCK_VARIABLE).toBe(build.TOWN_CLOCK_VARIABLE);
    expect(LIGHT_SWITCHES_VARIABLE).toBe(build.LIGHT_SWITCHES_VARIABLE);
    expect(REAL_TIME).toBe(build.REAL_TIME);
    const kinds = new Set(Object.values(lightSources()).map(({ kind }) => kind));
    expect(new Set(Object.keys(LIGHT_KINDS))).toEqual(kinds);
  });

  it("writes the hour the way the town's clock holds it, and reads it back", () => {
    for (const minutes of [0, 15, 750, 1230, 1425]) {
      expect(chosenMinutes(clockValue(minutes))).toBe(minutes);
    }
    expect(clockValue(75)).toBe("01:15");
    expect(chosenMinutes("real")).toBeNull();
    expect(chosenMinutes(undefined)).toBeNull();
  });

  it("names hours for people", () => {
    expect([0, 75, 720, 1230].map(hourLabel)).toEqual([
      "12:00 AM",
      "1:15 AM",
      "12:00 PM",
      "8:30 PM",
    ]);
  });

  it("knows the real hour in the east, summer and winter", () => {
    expect(realMinutes(new Date("2026-12-23T17:05:00Z"))).toBe(12 * 60 + 5);
    expect(realMinutes(new Date("2026-06-23T04:30:00Z"))).toBe(30);
  });

  it("switches one kind and leaves the rest, single lights included", () => {
    const before = { "31,23": "off", fire: "off" };
    expect(withPosition(before, "lamp", "on")).toEqual({ ...before, lamp: "on" });
    expect(withPosition(before, "fire", "auto")).toEqual({ "31,23": "off" });
    expect(before).toEqual({ "31,23": "off", fire: "off" });
    // A room nobody has touched holds an empty string.
    expect(withPosition("", "window", "off")).toEqual({ window: "off" });
    expect(positionOf("", "window")).toBe("auto");
    expect(positionOf(before, "fire")).toBe("off");
  });
});
