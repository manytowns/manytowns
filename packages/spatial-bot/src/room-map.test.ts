import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRoomMap,
  EXIT,
  FEET_OFFSET_PX,
  findRoute,
  lampRound,
  loadRoomMap,
} from "./room-map.js";
import { drawnRoom } from "./room-test-support.js";
import { parseRoomLight } from "../../../rpgjs/src/shared/room-light.js";

/** The middle of a tile, where scenarios aim. */
const tile = (column: number, row: number) => ({ x: column * 32 + 16, y: row * 32 + 16 });
/** The avatar position that puts its feet there. */
const standing = (column: number, row: number) => ({
  x: tile(column, row).x,
  y: tile(column, row).y - FEET_OFFSET_PX,
});

test("newcomers start on the start layer, never inside a prop", () => {
  const map = buildRoomMap(...drawnRoom(["SS.", "..."], [[0, 0]]));
  assert.deepEqual(map.entryPoints, [standing(1, 0)]);
  assert.throws(() => buildRoomMap(...drawnRoom(["...", "..."])), /no open place to enter/u);
});

test("a default start area comes before the start layer", () => {
  const [wam, tiled, collections] = drawnRoom(["S..", "..."]);
  wam.areas = [
    { x: 64, y: 32, width: 32, height: 32, properties: [{ type: "start", isDefault: true }] },
  ];
  assert.deepEqual(buildRoomMap(wam, tiled, collections).entryPoints, [standing(2, 1)]);
});

test("routes go round walls and props without cutting their corners", () => {
  const map = buildRoomMap(...drawnRoom(["S.#..", "..#..", "....."], [[1, 1]]));
  assert.deepEqual(findRoute(map, standing(0, 0), tile(3, 0)), [
    standing(0, 1),
    standing(0, 2),
    standing(1, 2),
    standing(2, 2),
    standing(3, 2),
    standing(3, 1),
    standing(3, 0),
  ]);
});

test("where nobody can walk, a rope or a ladder on the ground is a way", () => {
  const [wam, tiled, collections] = drawnRoom(["S.#..", "..#..", "..#.."]);
  const withRopes = (...crossings: object[]) =>
    buildRoomMap(
      wam,
      {
        ...tiled,
        properties: [
          { name: "crossings", value: JSON.stringify(crossings) },
          { name: "roofs", value: JSON.stringify({ roofs: [{ floor: [[4, 0, 1]] }] }) },
        ],
      },
      collections,
    );
  const rope = { from: [1, 1], to: [3, 1] };
  const from = standing(0, 1);
  assert.equal(findRoute(withRopes(), from, tile(4, 1)), null);
  assert.deepEqual(findRoute(withRopes(rope), from, tile(4, 1)), [
    standing(1, 1),
    standing(3, 1),
    standing(4, 1),
  ]);
  const back = { ...rope, oneWay: true };
  assert.equal(findRoute(withRopes(back), standing(4, 1), tile(0, 1)), null);
  // Up to a roof, where NPCs don't go.
  assert.equal(findRoute(withRopes({ from: [1, 0], to: [4, 0] }), from, tile(4, 1)), null);
});

test("an area that leads to another room counts as a way out", () => {
  const [wam, tiled, collections] = drawnRoom(["S..", "..."]);
  wam.areas = [
    { x: 32, y: 32, width: 64, height: 32, properties: [{ type: "exit", url: "../hall.wam" }] },
  ];
  const { costs } = buildRoomMap(wam, tiled, collections);
  assert.deepEqual([...costs], [1, 1, 1, 1, EXIT, EXIT]);
});

test("open floor is crossed diagonally", () => {
  const map = buildRoomMap(...drawnRoom(["S...", "....", "...."]));
  assert.deepEqual(findRoute(map, standing(0, 0), tile(2, 2)), [standing(1, 1), standing(2, 2)]);
});

test("there is no route into a wall, off the map or to a sealed place", () => {
  const map = buildRoomMap(...drawnRoom(["S#.", ".#."]));
  for (const target of [tile(1, 0), tile(9, 0), tile(2, 0)]) {
    assert.equal(findRoute(map, standing(0, 0), target), null);
  }
});

test("a target off the middle of its tile is met with the feet still on it", () => {
  const map = buildRoomMap(...drawnRoom(["S.."]));
  assert.deepEqual(findRoute(map, standing(0, 0), { x: 95, y: 1 })?.at(-1), {
    x: 88,
    y: 8 - FEET_OFFSET_PX,
  });
});

test("map files are read inside the network, other hosts are left alone, and a missing collection only warns", async () => {
  const [wam, tiled] = drawnRoom(["S."]);
  wam.mapUrl = "https://maps.example.test/maps/room.tmj?v=1";
  wam.entityCollections = [
    { url: "/collections/furniture.json" },
    { url: "https://play.example.test/collections/office.json" },
    { url: "https://maps.example.test/maps/ours.json" },
  ];
  const asked: string[] = [];
  const warnings: string[] = [];
  const answers = new Map<string, unknown>([
    ["http://map-storage:3000/maps/room.wam", wam],
    ["http://map-storage:3000/maps/room.tmj?v=1", tiled],
  ]);
  const map = await loadRoomMap(
    {
      wamUrl: "http://map-storage:3000/maps/room.wam",
      publicMapStorageUrl: "https://maps.example.test",
      internalMapStorageUrl: "http://map-storage:3000/",
    },
    {
      onWarning: (message) => warnings.push(message),
      fetch: async (input) => {
        asked.push(String(input));
        const answer = answers.get(String(input));
        return answer ? Response.json(answer) : new Response(null, { status: 404 });
      },
    },
  );
  assert.equal(map.width, 2);
  assert.deepEqual(asked, [...answers.keys(), "http://map-storage:3000/maps/ours.json"]);
  assert.equal(warnings.length, 1);
});

test("a lamp round goes to the nearest lamp first, standing just below each", () => {
  const [wam, tiled, collections] = drawnRoom(
    ["S........", ".........", "....###..", "....#.#..", "....###.."],
    [[1, 1]],
  );
  // What the build writes, and the game client reads, for each room.
  const roomLight = JSON.stringify({
    lights: [
      [7 * 32 + 16, 16, 134, 7, 0, "lamp"],
      [5 * 32 + 16, 3 * 32 + 16, 134, 5, 3, "lamp"],
      [3 * 32 + 16, 16, 109, 3, 0, "fire"],
    ],
    tiles: [],
    props: { crate: [134, "lamp"] },
    solid: [],
  });
  assert.ok(parseRoomLight(roomLight));
  tiled.properties = [{ name: "roomLight", type: "string", value: roomLight }];
  const round = lampRound(buildRoomMap(wam, tiled, collections), { x: 16, y: 0 });
  assert.deepEqual(round, [
    // Placed in the map editor: known by its own id.
    { light: "prop-0", stand: { x: 48, y: 80 } },
    // Walled in, so it is tended from the nearest tile that can be reached.
    { light: "5,3", stand: { x: 3 * 32 + 16, y: 4 * 32 + 16 } },
    { light: "7,0", stand: { x: 7 * 32 + 16, y: 48 } },
  ]);
  assert.deepEqual(buildRoomMap(...drawnRoom(["S."])).lamps, []);
});
