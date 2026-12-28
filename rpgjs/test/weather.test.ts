import assert from "node:assert/strict";
import { test } from "node:test";
import { townWeather, type TownSky } from "../src/server/weather.ts";
import {
  flashAt,
  isFireflyHour,
  lastStrike,
  lightUnder,
  parseWeather,
  SKIES,
  Turning,
} from "../src/shared/weather.ts";

const NOON = { sky: [255, 255, 255], lamps: 0, shadows: { am: 0, noon: 1, pm: 0 } } as const;

test("a clear sky changes nothing, and every other one lets no light in", () => {
  assert.deepEqual(lightUnder(NOON, [["clear", 1]]), NOON);
  for (const kind of Object.keys(SKIES).map(parseWeather)) {
    const { sky, lamps, shadows } = lightUnder(NOON, [[kind, 1]]);
    assert.ok(
      sky.every((part) => part >= 100 && part <= 255),
      kind,
    );
    assert.ok(lamps >= 0 && lamps <= 1);
    assert.ok(shadows!.noon > 0 && shadows!.noon <= 1);
  }
});

test("rain at night never makes it lighter or puts the lamps out", () => {
  const night = { sky: [84, 96, 152], lamps: 1 } as const;
  const { sky, lamps } = lightUnder(night, [["storm", 1]]);
  assert.ok(sky.every((part, at) => part < night.sky[at]!));
  assert.equal(lamps, 1);
});

test("anything unknown is a clear sky", () => {
  for (const odd of [undefined, null, 7, {}, "", "real", "toString", "__proto__"])
    assert.equal(parseWeather(odd), "clear");
});

test("the weather is there on arrival, and turns slowly after that", () => {
  const turning = new Turning();
  assert.deepEqual(turning.look("rain", 0), [["rain", 1]]);
  turning.look("snow", 100);
  assert.ok(turning.isTurning());
  const [rain, snow] = turning.look("snow", 3000);
  assert.ok(rain![1] > 0.4 && rain![1] < 0.6 && snow![1] > 0.4 && snow![1] < 0.6);
  assert.deepEqual(turning.look("snow", 60_000), [["snow", 1]]);
  assert.ok(!turning.isTurning());
});

test("lightning is a slow swell that never flickers", () => {
  let strikes = 0;
  let last = 0;
  for (let now = 1_800_000_000_000; now < 1_800_000_000_000 + 600_000; now += 20) {
    const flash = flashAt(now);
    assert.ok(flash >= 0 && flash <= 1);
    const at = lastStrike(now)?.at;
    if (!at || at === last) continue;
    // Far apart: nothing here may flash three times in a second.
    assert.ok(!last || at - last > 5000);
    last = at;
    strikes++;
  }
  assert.ok(strikes > 8 && strikes < 28, `${strikes} strikes in ten minutes`);
});

test("fireflies come out on early summer evenings", () => {
  assert.ok(isFireflyHour(Date.parse("2026-07-02T01:30:00Z")));
  assert.ok(!isFireflyHour(Date.parse("2026-07-02T17:00:00Z")));
  assert.ok(!isFireflyHour(Date.parse("2026-12-27T01:30:00Z")));
});

const TOWN = "maps_2f_town";
const sky = (kind: string): TownSky => ({
  town: "maps/town.wam",
  place: "Boston, MA",
  real: { kind, at: "2026-12-26T16:52:00.000Z" },
});
const settle = () => new Promise((go) => setImmediate(go));

function weatherWith(answer: (address: string) => Promise<TownSky | null>) {
  const told: Record<string, unknown> = {};
  const picked: Record<string, unknown> = { [TOWN]: "" };
  const clocks: Record<string, unknown> = {};
  let time = Date.parse("2026-12-26T17:00:00Z");
  let asked = 0;
  const weather = townWeather((address) => (asked++, answer(address)), {
    chosen: (town) => picked[town],
    clock: (town) => clocks[town],
    tell: (room, name, value) => void (told[`${room} ${name}`] = value),
    now: () => time,
  });
  return { weather, told, picked, clocks, wait: (ms: number) => (time += ms), asked: () => asked };
}

test("staff's pick wins in the whole town, and letting go brings the real sky back", async () => {
  const { weather, told, picked } = weatherWith(async () => sky("rain"));
  weather.open(TOWN, "town");
  weather.open("shop", "shop");
  await settle();
  assert.equal(told["shop weatherNow"], "rain");
  picked[TOWN] = "embers";
  weather.picked(TOWN);
  assert.equal(told[`${TOWN} weatherNow`], "embers");
  assert.equal(told["shop weatherNow"], "embers");
  picked[TOWN] = "real";
  weather.picked(TOWN);
  assert.equal(told["shop weatherNow"], "rain");
});

test("a crowd at the door is one question, asked again only later", async () => {
  const { weather, wait, asked } = weatherWith(async () => sky("snow"));
  for (let one = 0; one < 20; one++) weather.open(TOWN, "town");
  await settle();
  await weather.lookAgain(() => true);
  assert.equal(asked(), 1);
  wait(6 * 60_000);
  await weather.lookAgain(() => false);
  assert.equal(asked(), 1);
  await weather.lookAgain(() => true);
  assert.equal(asked(), 2);
});

test("without an answer staff can still pick, and rooms in no town have no weather", async (t) => {
  t.mock.method(console, "error", () => {});
  const down = weatherWith(async () => Promise.reject(new Error("down")));
  down.picked[TOWN] = "fog";
  down.weather.open(TOWN, "town");
  await settle();
  assert.equal(down.told[`${TOWN} weatherNow`], "fog");

  const nowhere = weatherWith(async () => null);
  nowhere.weather.open("module", "module");
  await settle();
  assert.deepEqual(nowhere.told, {});
});

test("a module's room is told the town's hour and weather, and hears neither", async () => {
  const { weather, told, picked } = weatherWith(async (address) => ({
    ...sky("rain"),
    isElsewhere: address === "module",
  }));
  weather.open("module", "module");
  weather.open("shop", "shop");
  await settle();
  assert.deepEqual(told["module outside"], { clock: "real", weather: "rain" });
  assert.deepEqual(told["shop outside"], told["module outside"]);
  assert.equal(told["module weatherNow"], undefined);
  picked[TOWN] = "ash";
  weather.picked(TOWN);
  assert.deepEqual(told["module outside"], { clock: "real", weather: "ash" });
});

test("a module's room follows the hour staff hold, also in a town with no real weather", async () => {
  const { weather, told, picked, clocks } = weatherWith(async () => ({
    town: "maps/town.wam",
    place: null,
    isElsewhere: true,
    real: null,
  }));
  weather.open("module", "module");
  await settle();
  assert.deepEqual(told["module outside"], { clock: "real", weather: "clear" });
  clocks[TOWN] = "23:00";
  picked[TOWN] = "rain";
  weather.picked(TOWN);
  assert.deepEqual(told["module outside"], { clock: "23:00", weather: "rain" });
  assert.equal(told["module realWeather"], undefined);
});
