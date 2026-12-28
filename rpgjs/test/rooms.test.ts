import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { openRooms, type Room } from "../src/server/rooms.ts";
import type { PropChange, Wam } from "../src/world/room.ts";

const at = (id: string, x: number) => ({ x, y: 0, prefabRef: { collectionName: "", id } });

/** A room of four squares, and what the game is told about it. */
function town(t: TestContext) {
  const files: Record<string, any> = {
    "/room.wam": {
      mapUrl: "room.tmj",
      areas: [],
      entities: { a: at("crate", 0) },
      entityCollections: [{ url: "http://maps/list.json" }],
    } satisfies Wam,
    "/room.tmj": { width: 4, height: 1, layers: [], tilesets: [] },
    "/list.json": { collection: [{ id: "crate", imagePath: "", collisionGrid: [[1]] }] },
    "/seats.json": { props: { stool: { faces: "any", places: [[0, 0]] } }, tiles: {} },
    "/art.json": { collection: [{ id: "art:1", imagePath: "", collisionGrid: [[1]] }] },
  };
  const read: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const { pathname } = new URL(url);
    read.push(pathname);
    return Response.json(files[pathname]);
  });
  const told: (string | PropChange)[] = [];
  const rooms = openRooms(
    { artUrl: "http://maps/art.json", seatsUrl: "http://maps/seats.json" },
    async (_room: Room, isChanged) => told.push(isChanged ? "changed" : "new"),
    (_room, change) => told.push(change),
  );
  return { files, read, told, open: () => rooms.open("room", "http://maps/room.wam"), rooms };
}

test("a prop that was moved, placed or taken away is told, and stops people from then on", async (t) => {
  const { files, read, told, open } = town(t);
  assert.deepEqual((await open()).grid, [[1, 0, 0, 0]]);
  files["/room.wam"].entities = { b: at("crate", 32), c: at("art:1", 96) };
  const { grid, propWalls } = await open();
  assert.deepEqual(grid, [[0, 1, 0, 1]]);
  assert.deepEqual(
    propWalls.map(({ x }) => x),
    [32, 96],
  );
  const { props, room } = told[1] as PropChange;
  assert.equal(room, "room");
  assert.deepEqual(props, { a: null, b: at("crate", 32), c: at("art:1", 96) });
  // Known props aren't looked up again.
  read.length = 0;
  files["/room.wam"].entities.b.x = 64;
  await open();
  assert.deepEqual(read, ["/room.wam", "/room.tmj"]);
  assert.deepEqual((told[2] as PropChange).props, { b: at("crate", 64) });
});

test("anything else that changed is a new map", async (t) => {
  const { files, told, open } = town(t);
  await open();
  await open();
  files["/room.wam"].areas = [{ id: "x", name: "gate", properties: [] }];
  await open();
  assert.deepEqual(told, ["new", "changed"]);
});

test("a change is seen even when a look was under way", async (t) => {
  const { files, told, open, rooms } = town(t);
  await open();
  const early = open();
  await new Promise(setImmediate);
  files["/room.wam"].entities = {};
  await Promise.all([early, rooms.lookNow("room")]);
  assert.deepEqual((told.at(-1) as PropChange).props, { a: null });
});

test("a change is seen even while the first people come in, and a room nobody was in stays unread", async (t) => {
  const { files, read, told, open, rooms } = town(t);
  await rooms.lookNow("room");
  assert.deepEqual(read, []);
  // It has read the props by now, and knows no room yet.
  const first = open();
  files["/room.wam"].entities = {};
  await Promise.all([first, rooms.lookNow("room")]);
  assert.deepEqual((told.at(-1) as PropChange).props, { a: null });
});
