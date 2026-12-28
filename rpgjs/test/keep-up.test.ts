import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, provideServerModules, RpgMap } from "@rpgjs/server";
import { keepUp } from "../src/server/keep-up.ts";

/** What RPG-JS itself does with the steps that come in. It hands that out only in a room. */
const storage = Object.assign(new Map(), { list: () => new Map() });
const room: any = { id: "lobby-1", env: { TEST: "true" }, storage };
await new (createServer({ providers: [provideServerModules([])] }) as any)(room).onStart();
const { inputProcessor } = new (RpgMap as any)(room);
const RpgSteps = inputProcessor.constructor;

/** How far a body gets in one step, in times the velocity it is given. */
const PER_STEP = 0.8 / 60;
/**
 * Somebody walks as `way` says for each of their steps, or stands where it says nothing, and their
 * steps come in as many of ours later as `lag` says, under the number `count` gives them. Gives where they are after each of ours.
 */
async function walk(
  way: (tick: number) => [number, number] | undefined,
  lag: (tick: number) => number,
  ticks: number,
  isKeptUp = true,
  count = (tick: number) => tick,
) {
  let now = 0;
  const at = { x: 0, y: 0 };
  const body = {
    velocity: { x: 0, y: 0 },
    maxLinearVelocity: Infinity,
    setVelocity: (to: { x: number; y: number }) => void (body.velocity = to),
  };
  const one: any = {
    id: "p1",
    pendingInputs: [],
    lastProcessedInputTs: 0,
    lastProcessedInputTick: null,
    lastProcessedInputServerTick: null,
    isConnected: () => true,
    knockbackActive: () => false,
    changeDirection() {},
  };
  const steps = new RpgSteps({
    getPlayer: () => one,
    getPlayers: () => [one],
    getTick: () => now,
    getBodyPosition: () => ({ x: 0, y: 0 }),
    movePlayer: async (_: unknown, _way: unknown, vector: any) =>
      body.setVelocity({ x: vector.x / PER_STEP, y: vector.y / PER_STEP }),
    dashBody() {},
    stopMovement: () => body.setVelocity({ x: 0, y: 0 }),
  });
  if (isKeptUp)
    keepUp(steps, { getTick: () => now, getBody: () => body, getBodyPosition: () => at });
  const places: { x: number; y: number }[] = [];
  const real = Date.now;
  let arrived = 0;
  try {
    for (now = 1; now <= ticks; now++) {
      Date.now = () => 1_000_000 + (now * 1000) / 60;
      // In order, as on any line: one that is late holds up those behind it.
      for (; arrived + 1 + lag(arrived + 1) <= now; arrived++) {
        const step = way(arrived + 1);
        if (!step) continue;
        const input = {
          type: "move",
          direction: "right",
          vector: { x: step[0], y: step[1] },
        };
        one.pendingInputs.push({
          input,
          frame: arrived + 1,
          tick: count(arrived + 1),
          timestamp: 1_000_000 + ((arrived + 1) * 1000) / 60,
        });
      }
      await steps.processPendingInputsForTick();
      // As RPG-JS does it: slower by a fifth each time, unless they take another step.
      body.velocity = { x: body.velocity.x * 0.8, y: body.velocity.y * 0.8 };
      at.x += body.velocity.x / 60;
      at.y += body.velocity.y / 60;
      places.push({ ...at });
    }
  } finally {
    Date.now = real;
  }
  return places;
}
const right = (): [number, number] => [1, 0];
/** 3 steps late, but for a break of half a second that begins at their step 60. */
const broken = (tick: number) => (tick >= 60 && tick < 90 ? 93 - tick : 3);
/** How many steps they are behind their own screen at our step `now`. */
const behind = (places: { x: number }[], now: number) => now - places[now - 1]!.x;

test("RPG-JS by itself stays behind after a break", async () => {
  const places = await walk(right, broken, 400, false);
  assert.ok(behind(places, 400) > 20, `${behind(places, 400)}`);
});
test("a break is made up while they walk on, and nobody loses or gains a step", async () => {
  const places = await walk(right, broken, 400);
  assert.ok(behind(places, 400) >= 3 && behind(places, 400) <= 5, `${behind(places, 400)}`);
  const most = Math.max(...places.map(({ x }, at) => x - (places[at - 1]?.x ?? 0)));
  assert.ok(Math.abs(most - 2) < 1e-6, `${most}`);
});
test("a line that is always slow is left as it is", async () => {
  const places = await walk(right, () => 12, 300);
  assert.ok(Math.abs(behind(places, 300) - 12) < 1e-6);
});
test("an uneven line isn't hurried and halted by turns", async () => {
  const places = await walk(right, (tick) => 3 + (tick % 7), 400);
  const late = places.slice(200);
  assert.ok(late.every(({ x }, at) => at === 0 || Math.abs(x - late[at - 1]!.x - 1) < 1e-6));
});
test("who stops while they catch up stands where they would have", async () => {
  const stops = (tick: number) => (tick <= 130 ? right() : undefined);
  const late = await walk(stops, broken, 300);
  const straight = await walk(stops, () => 3, 300);
  assert.ok(Math.abs(late.at(-1)!.x - straight.at(-1)!.x) < 1e-6);
});
test("how far they glide on while nothing comes is taken off their next steps", async () => {
  const hiccup = (tick: number) => (tick >= 60 && tick < 66 ? 69 - tick : 3);
  const stops = (tick: number) => (tick <= 80 ? right() : undefined);
  const places = await walk(stops, hiccup, 200);
  const straight = await walk(stops, () => 3, 200);
  assert.ok(Math.abs(places.at(-1)!.x - straight.at(-1)!.x) < 1e-6);
  assert.ok(places.every(({ x }, at) => at === 0 || x - places[at - 1]!.x > -1e-6));
});
test("who stops right after a hiccup stands where they would have", async () => {
  for (const lastStep of [61, 62, 63, 65]) {
    const hiccup = (tick: number) => (tick >= 60 && tick < 68 ? 71 - tick : 3);
    const stops = (tick: number) => (tick <= lastStep ? right() : undefined);
    const [late, straight] = [await walk(stops, hiccup, 200), await walk(stops, () => 3, 200)];
    const off = late.at(-1)!.x - straight.at(-1)!.x;
    assert.ok(Math.abs(off) < 1e-6, `${lastStep}: ${off}`);
  }
});
test("a browser that draws only every other step makes up a break as well", async () => {
  const slow = (tick: number) => (tick % 2 ? undefined : right());
  const stops = (tick: number) => (tick <= 300 ? slow(tick) : undefined);
  const [late, straight] = [await walk(slow, broken, 260), await walk(slow, () => 3, 260)];
  const off = straight.at(-1)!.x - late.at(-1)!.x;
  assert.ok(off >= -1e-6 && off <= 3, `${off}`);
  const [end, straightEnd] = [await walk(stops, broken, 400), await walk(stops, () => 3, 400)];
  assert.ok(Math.abs(end.at(-1)!.x - straightEnd.at(-1)!.x) < 1e-6);
  assert.ok(late.every(({ x }, at) => at === 0 || x - late[at - 1]!.x < 2 + 1e-6));
});
test("steps that a browser counted twice aren't waited for", async () => {
  const twice = (tick: number) => (tick < 100 ? tick : tick + 12);
  const [counted, straight] = [
    await walk(right, () => 3, 200, true, twice),
    await walk(right, () => 3, 200),
  ];
  assert.deepEqual(counted, straight);
});
test("corners are kept while they catch up", async () => {
  const zigzag = (tick: number): [number, number] => ((tick + 5) % 20 < 10 ? [1, 0] : [0, 1]);
  const stops = (tick: number) => (tick <= 300 ? zigzag(tick) : undefined);
  const [with_, without] = [await walk(stops, broken, 400), await walk(stops, () => 3, 400)].map(
    (places) => places.at(-1)!,
  );
  assert.ok(
    Math.hypot(with_!.x - without!.x, with_!.y - without!.y) <= 1,
    JSON.stringify({ with_, without }),
  );
});
test("whoever stood still sets off at once", async () => {
  const pauses = (tick: number) => (tick < 100 || tick > 160 ? right() : undefined);
  const places = await walk(pauses, broken, 200);
  const setOff = places.findIndex(({ x }, at) => at > 150 && x > places[at - 1]!.x) + 1;
  assert.ok(setOff - 161 <= 4, `${setOff}`);
});
