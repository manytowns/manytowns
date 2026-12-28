import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { RoomPresence, RoomWatcher } from "./room-client.js";
import { FakeGame, until } from "./room-test-support.js";

const ROOM = "http://play.example.test/~/maps/test/npc.wam";
const wick = {
  name: "Wick",
  userUuid: "wick-uuid",
  textures: [{ id: "t", url: "http://t/a.png" }],
};

async function joined(t: TestContext, options: { reconnectWindowMs?: number } = {}) {
  const game = new FakeGame();
  const address = await game.start();
  const reasons: string[] = [];
  const presence = new RoomPresence(
    address,
    ROOM,
    wick,
    { x: 48, y: 32 },
    {
      onReconnect: (reason) => reasons.push(reason),
      reconnectDelaysMs: [10],
      ...options,
    },
  );
  t.after(() => {
    presence.leave();
    game.stop();
  });
  await presence.join();
  return { game, address, presence, reasons };
}

test("an NPC joins as itself, marked as an NPC, with its token", async (t) => {
  const { game } = await joined(t);
  assert.deepEqual(game.connections[0]!.join, {
    do: "enter",
    token: "npc-token",
    room: ROOM,
    uuid: "npc:wick-uuid",
    name: "Wick",
    picture: "http://t/a.png",
    tags: ["npc"],
    x: 48,
    y: 32,
    facing: "DOWN",
  });
});

test("a dropped NPC comes back where it stood", async (t) => {
  const { game, presence, reasons } = await joined(t);
  presence.place({ x: 100.4, y: 64 }, "LEFT");
  game.connections[0]!.drop();
  await until(() => game.connections.length === 2 && presence.connected, "a second join");
  const { uuid, x, y, facing } = game.connections[1]!.join;
  assert.deepEqual([uuid, x, y, facing], ["npc:wick-uuid", 100, 64, "LEFT"]);
  assert.equal(reasons.length, 1);
});

test("an NPC that cannot get back in reports its room lost", async (t) => {
  const { game, presence } = await joined(t, { reconnectWindowMs: 50 });
  game.refuseJoins = true;
  game.connections[0]!.drop();
  assert.match((await presence.lost).message, /lost its room: The room is closed\./u);
});

test("an NPC staff removed stays out until the supervisor says otherwise", async (t) => {
  const { game, presence, reasons } = await joined(t);
  game.connections[0]!.send({ is: "removed" });
  assert.match((await presence.lost).message, /Staff removed the NPC/u);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(game.connections.length, 1);
  assert.deepEqual(reasons, []);
});

test("a line that went silent is given up, and one that says it is there is not", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { game, presence, reasons } = await joined(t);
  t.mock.timers.tick(90_000);
  // Anything it says will do.
  await presence.broadcast("ping", null);
  t.mock.timers.tick(90_000);
  assert.deepEqual(reasons, []);
  t.mock.timers.tick(20_000);
  assert.deepEqual(reasons, ["The room went silent."]);
});

test("the watcher follows players and sees through the NPC mark", async (t) => {
  const { game, address } = await joined(t);
  const heard: unknown[] = [];
  const watcher = new RoomWatcher(address, ROOM, undefined, (one) => heard.push(one.value));
  t.after(() => watcher.close());
  await until(() => game.watchers.length === 1, "the watcher");
  const [feed] = game.watchers;
  const ada = { id: 1, uuid: "ada", name: "Ada", x: 10, y: 20 };
  const npc = { id: 2, uuid: "npc:wick-uuid", name: "Wick", x: 10, y: 20 };
  feed!.send({ is: "people", people: [ada, npc], gone: [] });
  feed!.send({ is: "people", people: [{ ...ada, x: 330 }], gone: [] });
  await until(() => watcher.list().some(({ position: { x } }) => x === 330), "Ada's move");
  assert.deepEqual(
    watcher.list().map(({ name, uuid }) => [name, uuid]),
    [
      ["Ada", "ada"],
      ["Wick", "wick-uuid"],
    ],
  );
  feed!.send({ is: "people", people: [], gone: [1] });
  feed!.send({ is: "remembered", name: "townClock", value: "22:00" });
  await until(() => heard.length === 1, "what the room remembers");
  assert.equal(watcher.list().length, 1);
  assert.deepEqual(heard, ["22:00"]);
});
