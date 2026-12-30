/** Roofs people walk on: how high somebody is, what stops them up there, and the ladders. */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  climbAt,
  heightOf,
  levelOfArea,
  onSquare,
  onWay,
  overGround,
  roofEdges,
  standingAt,
  standingThere,
  waysUp,
  zOf,
} from "../src/world/roofs.ts";
import { reached } from "../src/world/reach.ts";
import {
  type Area,
  exitsOf,
  FEET,
  frontDoors,
  gridOf,
  markLevels,
  type Point,
  propWallsOf,
  standsIn,
  TILE,
  type TiledMap,
  toMiddle,
  type Wam,
  wallsOf,
} from "../src/world/room.ts";
import { hearingIn } from "../src/client/hearing.ts";
import { figureAt, isNear, seatsOf } from "../src/world/seats.ts";

/**
 * Twelve squares each way. The front of the building is on row 9, three high, so its roof of six by
 * three is on rows 4 to 6. A higher one, two by one, is on row 2, over a door on row 3.
 */
const written = {
  roofs: [
    {
      height: 3,
      floor: [
        [3, 4, 6],
        [3, 5, 6],
        [3, 6, 6],
      ],
      walls: [[5, 4, 2]],
      solid: [[8, 5, 1]],
    },
    { height: 5, floor: [[5, 2, 2]], walls: [], solid: [] },
  ],
  ladders: [{ x: 4, foot: 10, low: 0, top: 6, height: 3 }],
  doors: [{ x: 5, y: 3, w: 1, height: 3 }],
};
const SIZE = 12;
const map = {
  width: SIZE,
  height: SIZE,
  tilesets: [],
  layers: [],
  properties: [{ name: "roofs", type: "string", value: JSON.stringify(written) }],
} as unknown as TiledMap;
const plain = { ...map, properties: [] } as TiledMap;
const area = (name: string, x: number, y: number, w: number, h: number, exit = false): Area => ({
  id: name,
  name,
  properties: exit ? [{ id: name, type: "exit", url: "inside.wam", areaName: "" } as any] : [],
  ...{ x: x * TILE, y: y * TILE, width: w * TILE, height: h * TILE },
});
const wamOf = (over: Partial<Wam>): Wam =>
  ({ mapUrl: "", entities: {}, entityCollections: [], areas: [], ...over }) as Wam;

const isStopped = (at: Point): boolean =>
  roofEdges(map).some(
    (box) =>
      at.z! >= box.z! &&
      at.z! < box.z! + box.zHeight! &&
      at.x < box.x + box.width &&
      at.x + FEET.w > box.x &&
      at.y < box.y + box.height &&
      at.y + FEET.h > box.y,
  );

test("how high somebody is reads back from what the game counts in", () => {
  for (const height of [0, 1, 3, 12])
    assert.equal(heightOf({ x: 0, y: 0, z: zOf(height) }), height);
  assert.equal(heightOf({ x: 0, y: 0 }), 0);
  assert.deepEqual(overGround({ x: 5, y: 100, z: zOf(3) }), { x: 5, y: 100 + 3 * TILE, z: zOf(3) });
});

test("whoever is put down on a roof stands on the highest one there, clear of its edge", () => {
  assert.equal(standingAt(map, { x: 4 * TILE, y: 5 * TILE }).z, zOf(3));
  assert.equal(standingAt(map, { x: 5 * TILE + 6, y: 2 * TILE + 9 }).z, zOf(5));
  assert.equal(standingAt(map, { x: 0, y: 0 }).z, 0);
  for (const [height, floor] of written.roofs.map((one) => [one.height, one.floor] as const))
    for (const [x, y, w] of floor as [number, number, number][])
      for (let i = 0; i < w; i++)
        assert.equal(isStopped(onSquare(map, [x + i, y], height)), false, `${x + i},${y}`);
});

test("only who says they are up there, and can be, stays there", () => {
  const behind = { x: 4 * TILE, y: 5 * TILE };
  assert.equal(standingThere(map, { ...behind, z: 0 }).z, 0);
  assert.equal(standingThere(map, { ...behind, z: zOf(3) }).z, zOf(3));
  assert.equal(standingThere(map, { ...behind, z: zOf(5) }).z, 0);
  assert.equal(standingThere(map, { x: 0, y: 0, z: zOf(3) }).z, 0);
});

test("the edge stops them on every side, but not before a door", () => {
  const at = (x: number, y: number) => ({ x, y, z: zOf(3) });
  assert.ok(isStopped(at(3 * TILE - 2, 5 * TILE)));
  assert.ok(isStopped(at(9 * TILE - FEET.w + 2, 5 * TILE)));
  assert.ok(isStopped(at(7 * TILE, 7 * TILE - FEET.h - 8)));
  assert.ok(isStopped(at(8 * TILE, 4 * TILE + 4)));
  assert.equal(isStopped(at(5 * TILE + 8, 4 * TILE + 1)), false);
  assert.ok(isStopped(at(5 * TILE + 8, 4 * TILE - 1)));
});

test("the ground and the roof over it have walls of their own", () => {
  const crate = { x: 5 * TILE, y: 5 * TILE, prefabRef: { collectionName: "", id: "crate" } };
  const props = new Map([["crate", { id: "crate", imagePath: "", collisionGrid: [[1]] }]]) as any;
  const wam = wamOf({ entities: { a: crate } });
  assert.equal(gridOf(map, wam, props)[5]![5], 0);
  const roof = gridOf(map, wam, props, 3);
  assert.equal(roof[5]![5], 1);
  assert.equal(roof[5]![6], 0);
  assert.equal(roof[5]![8], 1);
  assert.equal(roof[9]![5], 1);
  assert.deepEqual(propWallsOf(map, wam, props), [
    { x: 5 * TILE, y: 5 * TILE, width: TILE, height: TILE, z: zOf(3), zHeight: 1 },
  ]);
  // A map without roofs is as it was.
  assert.deepEqual(propWallsOf(plain, wam, props), [
    { x: 5 * TILE, y: 5 * TILE, width: TILE, height: TILE },
  ]);
  assert.deepEqual(wallsOf(plain), []);
});

test("a door up there is for who is up there, and one behind the building isn't", () => {
  const up = area("door-up", 5, 3, 1, 1, true);
  const street = area("door-back", 4, 5, 1, 1, true);
  const block = area("block", 2, 2, 8, 9);
  const wam = wamOf({ areas: [up, street, block] });
  markLevels(map, wam);
  assert.equal(up.level, 3);
  assert.equal(levelOfArea(map, area("bar", 3, 4, 2, 2)), 3);
  assert.equal(block.level, undefined);
  const fronts = frontDoors(map, wam);
  assert.ok(fronts.includes(up));
  const exit = exitsOf(wam, "http://town.example.com/_/a/town.wam", fronts).find(
    ({ level }) => level === 3,
  )!;
  const before = { x: 5 * TILE + 6, y: 4 * TILE, z: zOf(3) };
  assert.ok(standsIn(before, exit));
  assert.equal(standsIn({ ...before, z: 0 }, exit), false);
  // Over the block, though they are drawn further up.
  assert.ok(standsIn(onSquare(map, [7, 4], 3), block));
});

test("a ladder goes up from its foot and down from its top", () => {
  const foot = { x: 4 * TILE + 6, y: 10 * TILE + 2, z: 0 };
  const up = climbAt(map, foot)!;
  assert.ok(up.isUp);
  assert.deepEqual(up.to, onSquare(map, [4, 6], 3));
  const down = climbAt(map, up.to)!;
  assert.equal(down.isUp, false);
  assert.equal(down.to.z, 0);
  // Behind the building, on the same part of the picture.
  assert.equal(climbAt(map, { ...up.to, z: 0 }), undefined);
  assert.equal(climbAt(map, { ...foot, x: foot.x + 20 }), undefined);
  assert.deepEqual(onWay(foot, up.to, 0), foot);
  assert.deepEqual(onWay(foot, up.to, 1), up.to);
});

test("the way to a roof goes by its ladder, where one leads there", () => {
  const anywhere = () => true;
  const from = { cell: [0, 11] as const, height: 0 } as any;
  const to = (height: number) => ({ cell: [6, 5], height }) as any;
  assert.deepEqual(waysUp(map, from, to(3), anywhere), written.ladders);
  assert.equal(waysUp(map, from, to(5), anywhere), undefined);
  assert.equal(
    waysUp(map, from, to(3), (height) => height > 0),
    undefined,
  );
});

test("a chair on a roof is for who is up there, in front of the roof", () => {
  const chairs = {
    ...map,
    tilesets: [{ firstgid: 1, name: "props-chairs", image: "", columns: 1, tilecount: 2 }],
    layers: [
      {
        type: "tilelayer",
        name: "above-standing@9",
        data: Array.from({ length: SIZE * SIZE }, (_, i) => (i === 5 * SIZE + 6 ? 1 : 0)),
      },
    ],
  } as unknown as TiledMap;
  const [seat] = seatsOf(chairs, wamOf({}), {
    props: {},
    tiles: { "props-chairs": { 0: "any" } },
  } as any);
  assert.equal(seat?.level, 3);
  const beside = onSquare(map, [6, 6], 3);
  assert.ok(isNear(beside, seat!));
  assert.equal(isNear({ ...beside, z: 0 }, seat!), false);
  const onGround = figureAt({ ...seat!, faces: "down", isBehind: false, level: 0 } as any);
  const up = figureAt({ ...seat!, faces: "down", isBehind: false } as any);
  assert.equal(up.depth - onGround.depth, zOf(3));
});

test("nobody hands anything up to a roof, and voices carry up to it", () => {
  const walls = { width: SIZE, height: SIZE, walls: new Array(SIZE * SIZE).fill(1), doors: [] };
  const up = toMiddle(onSquare(map, [4, 6], 3));
  const spot = { x: 4.5 * TILE, y: 6.5 * TILE };
  assert.equal(reached(walls as any, up, spot, map), "ok");
  assert.equal(reached(walls as any, { ...up, z: 0 }, spot, map), "far");
  const { wayFrom } = hearingIn({ walls: () => walls as any, muffler: () => ({}) as any });
  const street = { x: 4.5 * TILE, y: 10 * TILE };
  const way = wayFrom(street, overGround(up))!;
  assert.ok(way.direct);
  assert.ok(way.distance >= 3 * TILE);
});
