/** Ladders on buildings, and the ladders, ziplines, ropes and rubble somebody put on the map. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  crossingsOf,
  howOver,
  lookOver,
  onWay,
  outOf,
  sagOf,
  wayAt,
  waysOver,
  waysThere,
  wayTakes,
  wordsFor,
} from "../src/world/crossings.ts";
import { reaching } from "../src/world/paths.ts";
import { onSquare, zOf } from "../src/world/roofs.ts";
import { TILE, type TiledMap } from "../src/world/room.ts";

/** A roof three rows up, with a ladder at its front. */
const roofs = {
  roofs: [
    {
      height: 3,
      floor: [
        [3, 5, 5],
        [3, 6, 5],
      ],
      walls: [],
      solid: [],
    },
  ],
  ladders: [{ x: 4, foot: 10, low: 0, top: 6, height: 3 }],
  doors: [],
};
const zipline = { id: "zipline-1", kind: "zipline", name: "Zipline", from: [7, 5], to: [17, 11] };
const rope = { id: "rope-1", kind: "rope", name: "Old rope", from: [12, 2], to: [18, 2] };
const mapWith = (...crossings: object[]) =>
  ({
    ...{ width: 20, height: 14, layers: [], tilesets: [] },
    properties: [
      { name: "roofs", type: "string", value: JSON.stringify(roofs) },
      { name: "crossings", type: "string", value: JSON.stringify(crossings) },
    ],
  }) as unknown as TiledMap;
const map = mapWith(zipline, rope);
const middle = (x: number, y: number, height = 0) => onSquare(map, [x, y], height);

test("a ladder goes up from its foot and down from its top", () => {
  const foot = { x: 4 * TILE + 6, y: 10 * TILE + 2, z: 0 };
  const up = wayAt(map, foot)!;
  assert.equal(wordsFor(up), "climb up");
  const top = outOf(map, up.far);
  assert.deepEqual(top, onSquare(map, [4, 6], 3));
  const down = wayAt(map, top)!;
  assert.equal(wordsFor(down), "climb down");
  assert.equal(outOf(map, down.far).z, 0);
  // Behind the building, on the same part of the picture.
  assert.equal(wayAt(map, { ...top, z: 0 }), undefined);
  assert.equal(wayAt(map, { ...foot, x: foot.x + 20 }), undefined);
  assert.equal(wayTakes(up), 3 * 190);
  const over = { from: foot, to: top, how: howOver(up), sag: 0 };
  assert.deepEqual(onWay(over, 0), foot);
  assert.deepEqual(onWay(over, 1), top);
});

test("an end is as high as the roof seen there", () => {
  const [, down] = crossingsOf(map);
  assert.deepEqual([down!.from.height, down!.to.height], [3, 0]);
  assert.ok(wayAt(map, middle(7, 5, 3)));
  assert.equal(wayAt(map, middle(7, 5)), undefined);
});

test("one way is only from its first end", () => {
  const once = mapWith({ ...rope, oneWay: true });
  assert.ok(wayAt(once, middle(12, 2)));
  assert.equal(wayAt(once, middle(18, 2)), undefined);
  assert.equal(waysOver(once).length, 3);
});

test("with two at one spot, the one asked for counts", () => {
  const both = mapWith(rope, { ...rope, id: "rope-2", to: [12, 8] });
  assert.equal(wayAt(both, middle(12, 2))!.crossing.id, "rope-1");
  assert.equal(wayAt(both, middle(12, 2), 0, "rope-2")!.crossing.id, "rope-2");
  assert.equal(wayAt(both, middle(12, 2), 0, "rope-3"), undefined);
});

test("each kind has its own way over, and both ends stay where they are", () => {
  const kinds = [
    ["zipline", [18, 2], "hangs", "ride the zipline: Old rope", "right", false],
    ["rope", [18, 2], "hangs", "cross on the rope: Old rope", "right", true],
    ["rope", [12, 8], "climbs", "climb down the rope: Old rope", "up", true],
    ["rubble", [12, 8], "hops", "climb over the rubble: Old rope", "down", true],
  ] as const;
  for (const [kind, to, how, words, faces, isWalking] of kinds) {
    const [way] = waysOver(mapWith({ ...rope, kind, to })).slice(2);
    assert.equal(howOver(way!), how);
    assert.equal(wordsFor(way!), words);
    assert.deepEqual(lookOver(way!), { faces, isWalking });
    const over = { from: middle(12, 2), to: middle(...(to as [number, number])) };
    const all = { ...over, how, sag: sagOf(way!.crossing) };
    assert.deepEqual(onWay(all, 0), over.from);
    assert.deepEqual(onWay(all, 1), over.to);
  }
  const leap = waysOver(mapWith({ ...rope, kind: "rubble", from: [7, 5], to: [12, 5] }))[2]!;
  assert.equal(howOver(leap), "leaps");
});

test("whoever hangs from a rope is in front of what they pass", () => {
  const over = { from: middle(12, 2), to: middle(18, 2), how: "hangs", sag: 10 } as const;
  assert.ok(onWay(over, 0.5).z > zOf(20));
  assert.equal(onWay(over, 0.5).y, middle(12, 2).y + 10);
});

test("the way there takes a crossing only where people can't walk", () => {
  // A ravine from top to bottom, under the rope.
  const grid = Array.from({ length: 14 }, () =>
    Array.from({ length: 20 }, (_, x) => (x === 14 || x === 15 ? 1 : 0)),
  );
  const isReached = reaching((height) =>
    height ? grid.map((row, y) => row.map((_, x) => +(x < 3 || x > 7 || y < 5 || y > 6))) : grid,
  );
  const ids = (from: [number, number], to: [number, number], height = 0) =>
    waysThere(map, { cell: from, height: 0 }, { cell: to, height }, isReached)?.map(
      ({ crossing }) => crossing.id,
    );
  assert.deepEqual(ids([0, 0], [13, 12]), []);
  assert.deepEqual(ids([0, 0], [19, 12]), ["rope-1"]);
  assert.deepEqual(ids([0, 11], [6, 5], 3), ["ladder-at-4-10"]);
  assert.deepEqual(ids([0, 0], [6, 5], 5), undefined);
  assert.deepEqual(ids([0, 0], [14, 3]), undefined);
});
