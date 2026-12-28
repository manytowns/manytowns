import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arrivalsAt,
  frontDoors,
  gridOf,
  exitsOf,
  fromMiddle,
  roomId,
  propWallsOf,
  soundMapOf,
  spotIn,
  squareAside,
  standsIn,
  toMiddle,
  wallsOf,
  type TiledMap,
  type Wam,
} from "../src/world/room.ts";

const wam = (over: Partial<Wam> = {}): Wam => ({
  mapUrl: "",
  entities: {},
  entityCollections: [],
  areas: [],
  ...over,
});
const map = (layers: TiledMap["layers"]): TiledMap => ({
  width: 4,
  height: 3,
  layers,
  tilesets: [
    {
      firstgid: 1,
      image: "",
      columns: 2,
      tilecount: 2,
      imagewidth: 64,
      imageheight: 32,
      tiles: [{ id: 1, properties: [{ name: "collides", value: true }] }],
    },
  ],
});
const FLIPPED = 0x80_00_00_00;

const plain = (boxes: object[]) => boxes.map((box) => ({ ...box, id: undefined }));

test("walls come from solid tiles, also flipped ones, and apart from them from props", () => {
  const room = map([
    { type: "tilelayer", name: "ground", data: [2, FLIPPED + 2, 1, 0, 2, 2, 0, 0, 0, 0, 0, 0] },
  ]);
  const props = new Map([["crate", { id: "crate", imagePath: "", collisionGrid: [[1, 1]] }]]);
  const crate = { x: 96, y: 64, prefabRef: { collectionName: "", id: "crate" } };
  assert.deepEqual(plain(wallsOf(room)), plain([{ x: 0, y: 0, width: 64, height: 64 }]));
  // Half of the crate hangs over the edge of the map.
  assert.deepEqual(propWallsOf(room, wam({ entities: { a: crate } }), props), [
    { x: 96, y: 64, width: 32, height: 32 },
  ]);
});

test("whoever a crate is put down on steps aside, never through a wall", () => {
  const before = [
    [0, 1, 0],
    [0, 1, 0],
    [0, 1, 0],
  ];
  const now = [
    [0, 1, 0],
    [1, 1, 0],
    [1, 1, 0],
  ];
  assert.deepEqual(squareAside(before, now, [0, 2]), [0, 0]);
  assert.equal(
    squareAside(
      before,
      before.map(() => [1, 1, 0]),
      [0, 0],
    ),
    undefined,
  );
});

test("people arrive at the named place, else at the usual one", () => {
  const start = (name: string, x: number, isDefault: boolean) => ({
    id: name,
    name,
    x,
    y: 0,
    width: 32,
    height: 32,
    properties: [{ type: "start", isDefault }],
  });
  const room = wam({ areas: [start("gate", 0, true), start("from-hall", 64, false)] });
  assert.equal(arrivalsAt(map([]), room, "from-hall")[0]!.x, 64);
  assert.equal(arrivalsAt(map([]), room, "nowhere")[0]!.x, 0);
  assert.equal(arrivalsAt(map([]), wam(), "")[0]!.x, 64);
  const at = spotIn(arrivalsAt(map([]), room, "from-hall"), () => 0.999);
  assert.ok(standsIn(at, { x: 64, y: 0, width: 32, height: 32 }));
});

test("a door leads to an address on this site", () => {
  const door = {
    id: "d",
    name: "door",
    x: 1,
    y: 2,
    width: 3,
    height: 4,
    properties: [{ type: "exit", url: "../town.wam", areaName: "from-hall" }],
  };
  assert.equal(
    exitsOf(wam({ areas: [door] }), "/~/maps/interiors/hall.wam")[0]!.to,
    "/~/maps/town.wam#from-hall",
  );
});

test("a door to another world keeps its whole address, and our own address never counts as one", () => {
  const to = (url: string, room: string) => {
    const box = { x: 1, y: 2, width: 3, height: 4 };
    const door = { ...box, id: "d", name: "door", properties: [{ type: "exit", url }] };
    return exitsOf(wam({ areas: [door] }), room)[0]!.to;
  };
  const room = "https://play.town.example/~/maps/town.wam";
  assert.equal(to("https://play.farm.example/", room), "https://play.farm.example/");
  assert.equal(to("https://play.farm.example/", "/~/maps/town.wam"), "https://play.farm.example/");
  assert.equal(to("hall.wam", room), "/~/maps/hall.wam");
  assert.equal(to("https://play.town.example/~/maps/hall.wam", room), "/~/maps/hall.wam");
});

test("a front door is solid, and whoever walks up against it stands at it", () => {
  const front = [2, 2, 2, 0, 2, 0, 2, 0, 0, 0, 0, 0];
  const room = map([{ type: "tilelayer", name: "structures", data: front }]);
  const door = (name: string, x: number, y: number, url?: string) => ({
    id: name,
    name,
    x,
    y,
    width: 32,
    height: 32,
    properties: url ? [{ type: "exit", url }] : [],
  });
  const [open, shut] = [door("in", 32, 32, "shop.wam"), door("door-shop", 32, 32)];
  for (const one of [open, shut]) {
    const here = wam({ areas: [one, door("from-shop", 32, 64), door("door-out", 96, 64)] });
    assert.deepEqual(frontDoors(room, here), [one]);
    assert.equal(gridOf(room, here, new Map())[1]![1], 1);
    assert.equal(gridOf(room, wam(), new Map())[1]![1], 0);
  }
  const here = wam({ areas: [open] });
  const [exit] = exitsOf(here, "/~/maps/town.wam", frontDoors(room, here));
  assert.equal(exit!.isFront, true);
  // Feet against the door, and a step back from it.
  assert.ok(standsIn({ x: 38, y: 64 }, exit!));
  assert.ok(!standsIn({ x: 38, y: 80 }, exit!));
});

test("a figure's middle and the corner of its feet convert both ways", () => {
  assert.deepEqual(fromMiddle(toMiddle({ x: 7, y: 9 })), { x: 7, y: 9 });
});

test("no two rooms share a name inside RPG-JS, and names hold only what it takes", () => {
  const paths = ["maps/a/b.wam", "maps/a_b.wam", "maps/a-b.wam", "maps/a_2f_b.wam"].map(roomId);
  assert.equal(new Set(paths).size, paths.length);
  for (const path of paths) assert.match(path, /^[\w-]+$/u);
});

test("a building keeps sound out, a fence doesn't", () => {
  const solid = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const fence = [0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const room = map([
    { type: "tilelayer", name: "structures", data: solid },
    { type: "tilelayer", name: "fences", data: fence },
  ]);
  assert.deepEqual([...soundMapOf(room, wam(), new Map()).walls].slice(0, 3), [1, 0, 0]);
});
