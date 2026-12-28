import assert from "node:assert/strict";
import { test } from "node:test";
import { WebSocket } from "ws";
import type { FirstWord, GameWord, NpcWord } from "../../packages/spatial-bot/src/npc-words.ts";
import { npcLine, type Stage } from "../src/server/npc-line.ts";

const ADDRESS = "127.0.0.1:50951";
const ROOM = "https://play.example/~/maps/town.wam";
const hollis: FirstWord = {
  do: "enter",
  token: "secret",
  room: ROOM,
  uuid: "npc:1",
  name: "Hollis",
  picture: "https://play.example/a.png?v=1",
  tags: ["npc"],
  x: 5,
  y: 6,
  facing: "LEFT",
};
const until = async (done: () => unknown) => {
  while (!done()) await new Promise((go) => setTimeout(go, 10));
};

/** What happened on the stage, and a line to it. */
function theatre(t: { after(stop: () => void): void }) {
  const seen: unknown[] = [];
  const parts: { remove(): void }[] = [];
  const stage: Stage = {
    remembered: () => [
      ["townClock", { hour: 9 }],
      ["forgotten", undefined],
    ],
    people: () => [{ id: "p7", uuid: "ann", name: "Ann", at: { x: 10.4, y: 20 } }],
    onRemember(heard) {
      heard("lightSwitches", { fire: "off" });
      return () => seen.push("deaf");
    },
    async enter(npc, removed) {
      seen.push(npc);
      parts.push({ remove: removed });
      return {
        move: (...where) => seen.push(where),
        say: (...what) => seen.push(what),
        tell: (...what) => seen.push(what),
        remember: (...what) => seen.push(what),
        leave: () => seen.push("left"),
      };
    },
  };
  const server = npcLine(ADDRESS, "secret", async (room) => {
    assert.equal(room, ROOM);
    return stage;
  });
  t.after(() => {
    server.clients.forEach((one) => one.terminate());
    server.close();
  });
  function call(...words: (FirstWord | NpcWord)[]) {
    const heard: GameWord[] = [];
    const line = new WebSocket(`ws://${ADDRESS}`);
    line.on("message", (raw) => heard.push(JSON.parse(String(raw))));
    line.on("open", () => words.forEach((word) => line.send(JSON.stringify(word))));
    return { heard, line, isClosed: () => line.readyState === WebSocket.CLOSED };
  }
  return { seen, parts, call };
}
const patience = { timeout: 5000 };

test("an NPC walks, speaks and is sent away", patience, async (t) => {
  const { seen, parts, call } = theatre(t);
  // All sent at once: none of it may overtake the coming in.
  const { heard, isClosed } = call(
    hollis,
    { do: "move", x: 7, y: 6, facing: "LEFT" },
    { do: "say", text: "Hi" },
    { do: "remember", name: "townClock", value: { hour: 10 } },
    { do: "tell", id: 3, name: "news", data: ["a", null] },
  );
  await until(() => heard.length === 2);
  assert.deepEqual(seen.splice(0), [
    {
      uuid: "npc:1",
      name: "Hollis",
      picture: "/a.png?v=1",
      tags: ["npc"],
      at: { x: 5, y: 6 },
      facing: "LEFT",
    },
    [{ x: 7, y: 6 }, "LEFT"],
    ["Hi"],
    ["townClock", { hour: 10 }],
    ["news", ["a", null]],
  ]);
  assert.deepEqual(heard.splice(0), [
    { is: "in", remembered: [{ name: "townClock", value: { hour: 9 } }, { name: "forgotten" }] },
    { is: "told", id: 3 },
  ]);
  parts[0]!.remove();
  await until(isClosed);
  assert.deepEqual(heard, [{ is: "removed" }]);
  assert.deepEqual(seen, ["left"]);
});

test("the watcher is told who is there and what the room remembers", patience, async (t) => {
  const { seen, call } = theatre(t);
  const { heard, line } = call({ do: "watch", token: "secret", room: ROOM });
  await until(() => heard.length === 2);
  assert.deepEqual(heard, [
    { is: "remembered", name: "lightSwitches", value: { fire: "off" } },
    { is: "people", people: [{ id: 7, uuid: "ann", name: "Ann", x: 10, y: 20 }], gone: [] },
  ]);
  line.close();
  await until(() => seen.length);
  assert.deepEqual(seen, ["deaf"]);
});

test("nobody without the token puts a figure in a room", patience, async (t) => {
  const { seen, call } = theatre(t);
  for (const word of [{ ...hollis, token: "guess" }, { do: "say", text: "Hi" } as const]) {
    const { heard, isClosed } = call(word);
    await until(isClosed);
    assert.deepEqual(heard, [{ is: "no", why: "Not one of our own programs." }]);
  }
  assert.deepEqual(seen, []);
});

test("an NPC that calls again takes the place of its old self", patience, async (t) => {
  const { seen, call } = theatre(t);
  const old = call(hollis);
  await until(() => old.heard.length);
  const { heard, line } = call(hollis);
  await until(() => heard.length && old.isClosed());
  assert.deepEqual(seen.filter((one) => one === "left").length, 1);
  assert.equal(line.readyState, WebSocket.OPEN);
});
