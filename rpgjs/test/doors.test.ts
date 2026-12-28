import assert from "node:assert/strict";
import { test } from "node:test";
import { mindDoors } from "../src/server/doors.ts";
import { doorwaysOf, inPixels } from "../src/world/doors.ts";

// Two rooms with a gap in the wall between them, in the third column.
const grid = ["....", "##.#", "...."].map((row) => [...row].map((c) => Number(c === "#")));
const area = { id: "a", name: "cell", x: 32, y: 32, width: 96, height: 32, properties: [] };
const room: any = {
  id: "jail",
  grid,
  map: { width: 4, height: 3, layers: [], tilesets: [] },
  wam: { areas: [area] },
};
const door = (open: boolean) => ({ id: "d", area: "cell", open, sound: "wood" as const });
const GAP = { x: 64, y: 32, width: 32, height: 32 };
const later = () => new Promise((go) => setTimeout(go, 250));

test("a door fills only the gap in the wall it is drawn over", () => {
  assert.deepEqual(
    doorwaysOf([door(false), { ...door(false), area: "gone" }], room).map(({ opening }) =>
      inPixels(opening),
    ),
    [GAP],
  );
});

test("a shut door stops people once nobody stands in it, and no longer when it is opened", async () => {
  const doors = mindDoors();
  let isOpen = false;
  let asked = 0;
  doors.askWith(async () => {
    asked++;
    return { doors: [door(isOpen)], shutsIn: Infinity };
  });
  doors.setUp(room);
  let solid: unknown[] = [];
  let at = { x: 70, y: 40 };
  const one: any = { id: "p1", x: () => at.x, y: () => at.y, emit() {} };
  const map = {
    getPlayers: () => [one],
    broadcast() {},
    replaceStreamedStaticHitboxes: (_: string, boxes: unknown[]) => (solid = boxes),
    clearStreamedStaticHitboxes: () => (solid = []),
  };
  doors.join("jail", map, one, "token");
  await later();
  assert.deepEqual(solid, []);
  at = { x: 70, y: 70 };
  await later();
  assert.deepEqual(solid, [GAP]);

  // The map was put together anew.
  solid = [];
  doors.setUp(room);
  await later();
  assert.deepEqual(solid, [GAP]);

  isOpen = true;
  doors.look(map);
  doors.look(map);
  await later();
  assert.deepEqual(solid, []);
  assert.equal(asked, 3, "news that comes while it looks asks for one more look, not one each");
  doors.leave(map, "p1");
});
