import assert from "node:assert/strict";
import { test } from "node:test";
import { goalIn, isThere, type Lead, mapPathOf, nextCorner, readLead } from "../src/world/lead.ts";
import { type Box, cellOf, middleOf } from "../src/world/room.ts";

const TOWN = "maps/town.wam";
const SHOP = "maps/interiors/shop.wam";
const on = (column: number, row: number): Box => ({
  x: column * 32,
  y: row * 32,
  width: 32,
  height: 32,
});
const exit = (column: number, row: number, to: string) => ({
  ...on(column, row),
  isFront: true,
  to: `/~/${to}#from-there`,
});
const shop: Lead = {
  id: "door:door-shop",
  called: "the outfitter",
  room: SHOP,
  spots: [{ room: TOWN, box: on(4, 1) }, { room: SHOP }],
};

test("whoever follows the arrow gets round the walls to the goal", () => {
  const grid = [
    ".........",
    ".#######.",
    ".#.....#.",
    ".#.###.#.",
    ".#...#.#.",
    ".###.#.#.",
    ".....#...",
  ].map((row) => [...row].map((c) => Number(c === "#")));
  let at = middleOf([4, 4]);
  const turns: string[] = [];
  for (let i = 0; i < 40; i++) {
    const { corner, isLast } = nextCorner(grid, at, on(3, 2));
    if (turns.at(-1) !== cellOf(corner).join()) turns.push(cellOf(corner).join());
    const [x, y] = [corner.x - at.x, corner.y - at.y];
    const far = Math.hypot(x, y);
    if (isLast && far < 16) break;
    at = { x: at.x + (x / far) * Math.min(far, 16), y: at.y + (y / far) * Math.min(far, 16) };
    const [column, row] = cellOf(at);
    assert.equal(grid[row]![column], 0, `in a wall at ${column},${row}`);
  }
  assert.equal(turns.at(-1), "3,2");
  assert.ok(turns.length > 2, turns.join(" "));
});

test("a door is a place in the room behind it", () => {
  const at = middleOf([4, 2]);
  assert.deepEqual(goalIn(shop, TOWN, [], at), on(4, 1));
  assert.equal(isThere(shop, TOWN, at), false);
  assert.equal(isThere(shop, SHOP, at), true);
});

test("from another building the way is out of its door, and nowhere from a room apart", () => {
  const out = exit(5, 9, TOWN);
  assert.equal(goalIn(shop, "maps/interiors/hall.wam", [out], middleOf([5, 5])), out);
  const apart = exit(5, 9, "maps/elsewhere.wam");
  assert.equal(goalIn(shop, "maps/interiors/hall.wam", [apart], middleOf([5, 5])), undefined);
});

test("a door to another world is no way to a room here, whatever it is called there", () => {
  const away = { ...exit(5, 9, TOWN), to: `https://play.farm.example/~/${TOWN}` };
  assert.equal(goalIn(shop, "maps/interiors/hall.wam", [away], middleOf([5, 5])), undefined);
});

test("of several the nearest is the one, and standing beside it is being there", () => {
  const zones: Lead = {
    id: "zone:Artisan Zone",
    called: "the Artisan Zone",
    room: TOWN,
    spots: [
      { room: TOWN, box: on(1, 1) },
      { room: TOWN, box: on(9, 9) },
    ],
  };
  assert.deepEqual(goalIn(zones, TOWN, [], middleOf([8, 7])), on(9, 9));
  assert.equal(isThere(zones, TOWN, middleOf([5, 5])), false);
  assert.equal(isThere(zones, TOWN, middleOf([2, 1])), true);
});

test("a page can only ask for something that makes sense", () => {
  assert.deepEqual(readLead(shop), shop);
  for (const wrong of [
    null,
    "the outfitter",
    { ...shop, spots: [] },
    { ...shop, spots: [{ room: TOWN, box: { x: 1, y: Number.NaN, width: 1, height: 1 } }] },
    { ...shop, called: "" },
  ])
    assert.equal(readLead(wrong), null);
});

test("a map is the same one at every address", () => {
  assert.equal(mapPathOf("http://maps.example/maps/town.wam?v=3"), TOWN);
  assert.equal(mapPathOf("/~/maps/interiors/shop.wam#from-street"), SHOP);
  assert.equal(mapPathOf("/somewhere"), "");
});

test("built maps and visitor copies keep their canonical source for the arrow", () => {
  const town = "built/town/town.wam";
  const room = "built/town/interiors/mill.wam";
  for (const source of [TOWN, SHOP, town, room, "built/maps/built/maps.wam"]) {
    for (const address of [
      source,
      `/~/${source}`,
      `https://maps.example/map-storage/${source}`,
      `https://maps.example/${source}?v=2#door`,
      `/~/maps/visits/one/${source}#door`,
    ]) {
      assert.equal(mapPathOf(address), source, address);
    }
  }
  const mill: Lead = {
    id: "mill",
    called: "the mill",
    room,
    spots: [{ room: town, box: on(4, 1) }, { room }],
  };
  const out = { ...exit(5, 9, town), to: `/~/maps/visits/one/${town}#door` };
  assert.equal(goalIn(mill, "built/town/interiors/shop.wam", [out], middleOf([5, 5])), out);
  assert.equal(isThere(mill, mapPathOf(`/~/maps/visits/one/${room}`), middleOf([5, 5])), true);
});

test("an invalid room address does not become an arrow destination", () => {
  for (const address of [
    "maps/../maps/town.wam",
    "/~/built/town/../town.wam",
    "maps//town.wam",
    "maps/%2ftown.wam",
    "maps/%5ctown.wam",
    "maps/%ZZ.wam",
    "maps/.wam",
    "maps/..wam",
    "maps/...wam",
    "maps/town.wam/extra",
    "maps/visits/one/../maps/town.wam",
  ]) {
    assert.equal(mapPathOf(address), "", address);
  }
});
