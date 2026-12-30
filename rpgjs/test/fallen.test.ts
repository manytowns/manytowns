import assert from "node:assert/strict";
import { test } from "node:test";
import { mindFallen, trailing } from "../src/server/fallen.ts";
import { WALK } from "../src/world/pace.ts";
import type { Point } from "../src/world/room.ts";

const later = () => new Promise((go) => setTimeout(go, 20));
const WALL_X = 200;

function town() {
  let lying: { uuid: string; isDead: boolean }[] = [{ uuid: "ada", isDead: false }];
  let whyNot: string | null = null;
  const at = new Map<string, Point>();
  const notes = new Map<string, any[]>();
  const all = mindFallen((_map, { x }) => x > WALL_X && x < WALL_X + 20);
  all.askWith({ fallen: async () => lying, whyNotDrag: async () => whyNot });
  const room = () => ({
    broadcast() {},
    stopMovement() {},
    getBodyPosition: (id: string) => at.get(id),
    setBodyPosition: (id: string, x: number, y: number) => void at.set(id, { x, y }),
  });
  const person = (id: string, spot: Point) => {
    at.set(id, spot);
    notes.set(id, []);
    return {
      ...{ id, speed: WALK * 2.5, canMove: true },
      ...{ x: () => at.get(id)!.x, y: () => at.get(id)!.y },
      z: Object.assign(() => 0, { set() {} }),
      emit: (what: string, note: unknown) => what === "drag" && notes.get(id)!.push(note),
    } as any;
  };
  const street = room();
  const bo = person("p1", { x: 100, y: 100 });
  const ada = person("p2", { x: 130, y: 100 });
  all.join(street, "street", bo, "bo");
  all.join(street, "street", ada, "ada");
  return {
    ...{ all, at, bo, ada, street, room },
    last: (id: string) => notes.get(id)!.at(-1),
    say: (now: typeof lying, why: string | null = null) => {
      lying = now;
      whyNot = why;
    },
    walk(to: Point, steps = 40) {
      const from = at.get("p1")!;
      for (let i = 1; i <= steps; i++) {
        const [x, y] = [
          from.x + ((to.x - from.x) * i) / steps,
          from.y + ((to.y - from.y) * i) / steps,
        ];
        at.set("p1", { x, y });
        all.tick(street);
      }
    },
  };
}

test("the way behind somebody is measured round the corner", () => {
  const way = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 10 },
  ];
  assert.deepEqual(trailing(way, 30), [{ x: 80, y: 0 }, ...way.slice(1)]);
  assert.equal(trailing(way, 500), way, "too short a way moves nobody");
});

test("both walk, the one behind on the other's footsteps, and can move again after it", async () => {
  const { all, at, bo, ada, street, walk, last } = town();
  const twice = [all.start(street, "p1", "p2"), all.start(street, "p1", "p2")];
  assert.deepEqual(await Promise.all(twice), [undefined, undefined]);
  assert.deepEqual([bo.speed, ada.canMove, all.isDragging("p1")], [WALK, false, true]);
  walk({ x: 100, y: 300 });
  assert.deepEqual(at.get("p2"), { x: 100, y: 266 });
  walk({ x: 180, y: 300 });
  assert.deepEqual(at.get("p2"), { x: 146, y: 300 });
  all.letGo("p1");
  assert.equal(ada.canMove, true);
  assert.deepEqual(last("p1"), { by: "p1", whom: "p2", isOver: true, why: undefined });
  walk({ x: 100, y: 300 });
  assert.deepEqual(at.get("p2"), { x: 146, y: 300 });
});

test("nobody is taken from afar, through a wall, by two, or against our server's word", async () => {
  const { all, at, bo, street, say } = town();
  at.set("p2", { x: 170, y: 100 });
  assert.match((await all.start(street, "p1", "p2"))!, /next to them/u);
  at.set("p1", { x: WALL_X - 10, y: 100 });
  at.set("p2", { x: WALL_X + 30, y: 100 });
  assert.match((await all.start(street, "p1", "p2"))!, /next to them/u);
  at.set("p2", { x: WALL_X - 20, y: 100 });
  say([{ uuid: "ada", isDead: false }], "Not during a fight.");
  assert.equal(await all.start(street, "p1", "p2"), "Not during a fight.");
  assert.match((await all.start(street, "p1", "nobody"))!, /not here/u);
  say([{ uuid: "ada", isDead: false }]);
  const cy = { ...bo, id: "p3" };
  all.join(street, "street", { ...cy, x: bo.x, y: bo.y }, "cy");
  assert.equal(await all.start(street, "p1", "p2"), undefined);
  assert.match((await all.start(street, "p3", "p2"))!, /already/u);
});

test("who makes them let go isn't dragged by the same one until they were up again", async () => {
  const { all, street, last, say } = town();
  await all.start(street, "p1", "p2");
  all.letGo("p2");
  assert.match(last("p1").why, /don't want/u);
  assert.match((await all.start(street, "p1", "p2"))!, /don't want/u);
  say([]);
  all.look(street);
  await later();
  assert.equal(await all.start(street, "p1", "p2"), undefined);
});

test("it ends when they are up, when our server says so, or when one is put elsewhere", async () => {
  const { all, at, ada, street, last, say } = town();
  await all.start(street, "p1", "p2");
  say([{ uuid: "ada", isDead: true }], "Not during a fight.");
  all.look(street);
  await later();
  assert.equal(last("p1").why, "Not during a fight.");
  say([{ uuid: "ada", isDead: true }]);
  await all.start(street, "p1", "p2");
  say([]);
  all.look(street);
  await later();
  assert.deepEqual([last("p1").isOver, last("p1").why], [true, undefined]);
  say([{ uuid: "ada", isDead: true }]);
  await all.start(street, "p1", "p2");
  at.set("p1", { x: 900, y: 900 });
  all.tick(street);
  assert.equal(ada.canMove, true);
  assert.deepEqual(at.get("p2"), { x: 130, y: 100 });
});

test("through a door they come along, or are left where they are", async () => {
  const { all, at, bo, ada, street, room, last } = town();
  await all.start(street, "p1", "p2");
  const hall = room();
  all.goThrough("p1", "hall");
  assert.equal(last("p2").goTo, "hall");
  all.leave(street, "p1");
  at.set("p1", { x: 40, y: 40 });
  all.join(hall, "hall", bo, "bo");
  all.leave(street, "p2");
  all.join(hall, "hall", ada, "ada");
  assert.deepEqual(at.get("p2"), { x: 40, y: 40 });
  assert.equal(all.isDragging("p1"), true);
  assert.equal(last("p2").goTo, undefined);

  all.goThrough("p1", "attic");
  all.leave(hall, "p1");
  all.letGo("p2", true);
  assert.equal(ada.canMove, true);
  assert.equal(all.isDragging("p1"), false);
});
