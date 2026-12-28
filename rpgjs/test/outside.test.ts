import assert from "node:assert/strict";
import { test } from "node:test";
import { OUTSIDE_VARIABLE, skyOutside } from "../src/shared/outside.ts";

const NOON = Date.parse("2026-12-26T17:00:00Z");
const NIGHT = Date.parse("2026-12-27T04:00:00Z");
const told = (variables: Record<string, unknown>) => (name: string) => variables[name];
const inModule = (clock: string, weather = "clear") =>
  told({ [OUTSIDE_VARIABLE]: { clock, weather } });

test("it is the hour in town, or the one staff hold it at", () => {
  assert.equal(skyOutside(inModule("real"), {}, NOON).hour, "day");
  const night = skyOutside(inModule("real"), {}, NIGHT);
  assert.deepEqual([night.hour, night.lamps], ["night", 1]);
  assert.equal(skyOutside(inModule("23:00"), {}, NOON).hour, "night");
  assert.equal(skyOutside(inModule("17:00"), {}, NOON).hour, "dusk");
});

test("the town's outdoors goes by its own clock and weather", () => {
  const { hour, weather } = skyOutside(told({ townClock: "23:00", weatherNow: "snow" }), {}, NOON);
  assert.deepEqual([hour, weather], ["night", [["snow", 1]]]);
});

test("an hour and a weather that are asked for take the place of the town's", () => {
  const { hour, weather, tint } = skyOutside(
    inModule("real", "rain"),
    { hour: "night", weather: "clear" },
    NOON,
  );
  assert.deepEqual([hour, weather, tint], ["night", [["clear", 1]], [84, 96, 152]]);
  const dark = skyOutside(inModule("real", "rain"), { hour: "night" }, NOON);
  assert.deepEqual(dark.weather, [["rain", 1]]);
});

test("anything odd is the town as it is, and without a word from it a clear sky", () => {
  const odd = { hour: "toString", weather: "__proto__" };
  assert.deepEqual(
    skyOutside(inModule("real", "fog"), odd, NOON),
    skyOutside(inModule("real", "fog"), null, NOON),
  );
  assert.deepEqual(skyOutside(told({}), undefined, NOON).weather, [["clear", 1]]);
});
