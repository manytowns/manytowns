import assert from "node:assert/strict";
import { test } from "node:test";
import { castOf, type Npc } from "../src/server/cast.ts";
import type { Point } from "../src/world/room.ts";

const cook: Npc = {
  ...{ id: "p1", uuid: "npc:cook", name: "Cook", picture: "/cook.png" },
  ...{ at: { x: 100, y: 100 }, facing: "DOWN" as const },
};

/** A room with the cook in it, and a clock that only moves when it is told to. */
async function kitchen(t: { mock: any }) {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const figures = new Map<string, any>();
  const places = new Map<string, Point>();
  /** Every time they are told to move their legs or stop: each one goes to every browser. */
  const told: string[] = [];
  const map = {
    async createDynamicEvent({ id, x, y }: { id: string } & Point) {
      let does = "stand";
      places.set(id, { x, y });
      figures.set(id, {
        animationName: () => does,
        setGraphicAnimation: (name: string) => told.push((does = name)),
        changeDirection() {},
      });
    },
    getEvent: (id: string) => figures.get(id),
    getBodyPosition: (id: string) => places.get(id),
    setBodyPosition: (id: string, x: number, y: number) => void places.set(id, { x, y }),
  };
  const cast = castOf(map);
  await cast.add(cook);
  const pass = (ms: number) => {
    for (let gone = 0; gone < ms; gone += 20) {
      t.mock.timers.tick(20);
      cast.tick();
    }
  };
  return { cast, pass, told, figures, places };
}

test("whoever is moved walks there, and stands once they are there", async (t) => {
  const { cast, pass, told } = await kitchen(t);
  pass(400);
  assert.deepEqual(told, []);
  for (let x = 120; x <= 200; x += 20) {
    cast.move("p1", { x, y: 100 }, "RIGHT");
    pass(200);
  }
  assert.deepEqual(told, ["walk"]);
  pass(400);
  assert.deepEqual(told, ["walk", "stand"]);
});

test("a word that comes a little late doesn't stop their legs", async (t) => {
  const { cast, pass, told } = await kitchen(t);
  for (const ms of [200, 300, 260, 200]) {
    cast.move("p1", { x: 100 + ms, y: 100 }, "RIGHT");
    pass(ms);
  }
  assert.deepEqual(told, ["walk"]);
});

test("turning round on the spot is no walk", async (t) => {
  const { cast, pass, told } = await kitchen(t);
  cast.move("p1", cook.at, "LEFT");
  pass(400);
  assert.deepEqual(told, []);
});

test("whoever is drawn again halfway walks on", async (t) => {
  const { cast, pass, figures } = await kitchen(t);
  cast.move("p1", { x: 120, y: 100 }, "RIGHT");
  pass(100);
  figures.clear();
  await cast.drawAgain();
  pass(20);
  assert.equal(figures.get("p1").animationName(), "walk");
});
