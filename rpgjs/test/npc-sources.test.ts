import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { quietSource } from "../src/server/npc-sources.ts";
import {
  placedFigures,
  FIGURE_LIMITS,
  readPlacedCommand,
  type FigureActor,
  type PlacedCommand,
} from "../src/server/placed-figures.ts";
import { answerFigures, readAsked, type Figures } from "../src/server/figures.ts";
import { hidings } from "../src/server/unseen.ts";
import type { Stage } from "../src/server/npc-line.ts";

const room = "https://play.example.com/~/maps/room.wam";
const staff: FigureActor = { id: "staff", uuid: "staff-uuid", isStaff: true };
const other: FigureActor = { id: "other", uuid: "other-uuid", isStaff: true };
const serverActor: FigureActor = { id: "server", uuid: "server", isStaff: true };
const sourceUuid = "npc:cook";
const placement: PlacedCommand = {
  do: "place",
  npcId: "cook",
  characterId: "cook-body",
  sourceUuid,
  name: "Cook",
  picture: "/cook.png",
  at: { x: 48, y: 32 },
};
function scene() {
  let now = 0;
  let nextId = 0;
  const events: string[] = [];
  const map = {
    width: 10,
    height: 8,
    tileWidth: 32,
    tileHeight: 32,
    costs: new Float64Array(80).fill(1),
    entryPoints: [],
    crossings: new Map(),
    lamps: [],
  };
  const stage: Stage = {
    routeMap: () => map,
    hasPlayer: () => true,
    isStaff: () => true,
    isOnline: () => true,
    remembered: () => [],
    people: () => [],
    onRemember: () => () => {},
    copySourceVisibility: () => {
      events.push("copy hiding");
    },
    async enter() {
      assert.equal(cast.isSource(sourceUuid), true, "reserve before publishing the placed sprite");
      events.push("enter");
      return {
        move() {},
        say() {},
        tell() {},
        remember() {},
        leave() {
          events.push("leave");
        },
      };
    },
  };
  const cast = placedFigures(async () => stage, {
    now: () => now,
    id: () => String(++nextId),
    sourcesChanged: () => {
      events.push(cast.isSource(sourceUuid) ? "suppressed" : "resumed");
    },
  });
  const ask = (command: PlacedCommand, actor = staff, where = room) =>
    cast.command(where, actor, command);
  const select = (doWhat: PlacedCommand["do"], actor = staff, where = room): PlacedCommand => {
    const figures = cast.list(where, actor);
    return {
      do: doWhat,
      ids: figures.map(({ id }) => id),
      revisions: Object.fromEntries(figures.map(({ id, revision }) => [id, revision])),
    };
  };
  return {
    cast,
    stage,
    ask,
    select,
    events,
    setNow: (time: number) => {
      now = time;
    },
  };
}

test("a source is reserved before appearance and through stepping and takeover, then resumes on removal", async () => {
  const s = scene();
  const result = await s.ask(placement);
  assert.deepEqual(s.events, ["copy hiding", "suppressed", "enter"]);
  assert.equal(JSON.stringify(result).includes(sourceUuid), false, "source identity stays private");
  assert.deepEqual(s.cast.sources(), { characterIds: ["cook-body"], npcIds: ["cook"] });
  assert.deepEqual(s.cast.sourceUuids(), [sourceUuid]);
  await s.ask(s.select("step in"));
  assert.equal(s.cast.isSource(sourceUuid), true);
  await s.ask(s.select("take"), other);
  assert.equal(s.cast.isSource(sourceUuid), true);
  await s.ask(s.select("step in", other), other);
  await s.ask({ ...s.select("step out", other), at: { x: 176, y: 96 }, leave: true }, other);
  assert.equal(s.cast.isSource(sourceUuid), true);
  await s.ask(s.select("remove", other), other);
  assert.equal(s.cast.isSource(sourceUuid), false);
  assert.deepEqual(s.cast.sourceUuids(), []);
  assert.deepEqual(s.cast.sources(), { characterIds: [], npcIds: [] });
  assert.equal(
    (await s.ask({ do: "reports" })).figures.length,
    1,
    "a report tombstone holds no reservation",
  );
  assert.equal(s.events.at(-1), "resumed");
  s.cast.close();
});

test("a shared source resumes only after the last trusted placement is removed", async () => {
  const s = scene();
  const anotherRoom = `${room}?second=1`;
  await s.ask(placement, serverActor);
  await s.ask(placement, serverActor, anotherRoom);
  assert.deepEqual(s.cast.sources(), { characterIds: ["cook-body"], npcIds: ["cook"] });
  await s.ask(s.select("remove", serverActor), serverActor);
  assert.equal(s.cast.isSource(sourceUuid), true);
  assert.notEqual(s.events.at(-1), "resumed");
  await s.ask(s.select("remove", serverActor, anotherRoom), serverActor, anotherRoom);
  assert.equal(s.cast.isSource(sourceUuid), false);
  assert.equal(s.events.at(-1), "resumed");
  s.cast.close();
});

test("a source singleton cannot be duplicated even without a part id", async () => {
  for (const firstSingle of [false, true]) {
    const s = scene();
    await s.ask({ ...placement, npcId: undefined, single: firstSingle }, serverActor);
    const result = await s.ask(
      { ...placement, npcId: "another", single: !firstSingle },
      serverActor,
    );
    assert.equal(result.ok, false);
    assert.match(result.why!, /already placed/u);
    s.cast.close();
  }
});

test("source reservations end with owner expiry and start empty after a restart", async () => {
  const s = scene();
  await s.ask(placement);
  s.stage.isOnline = () => false;
  s.cast.sweep();
  s.setNow(FIGURE_LIMITS.awayMs - 1);
  s.cast.sweep();
  assert.equal(s.cast.isSource(sourceUuid), true);
  const restarted = placedFigures(async () => s.stage);
  assert.equal(restarted.isSource(sourceUuid), false);
  assert.deepEqual(restarted.sources(), { characterIds: [], npcIds: [] });
  s.setNow(FIGURE_LIMITS.awayMs);
  s.cast.sweep();
  assert.equal(s.cast.isSource(sourceUuid), false);
  assert.equal(s.events.at(-1), "resumed");
  restarted.close();
  s.cast.close();
});

test("a failed source handoff releases its reservation", async () => {
  const s = scene();
  s.stage.enter = async () => {
    throw new Error("The look did not load.");
  };
  await assert.rejects(s.ask(placement), /look did not load/u);
  assert.equal(s.cast.isSource(sourceUuid), false);
  assert.deepEqual(s.cast.sources(), { characterIds: [], npcIds: [] });
  assert.equal(s.events.at(-1), "resumed");
  s.cast.close();
});

test("source hiding from another room is copied before render with its original deadline", async () => {
  const s = scene();
  let now = 0;
  const hiding = hidings(() => now);
  const viewer = { uuid: "player", isStaff: false };
  const allowed = { uuid: "allowed", isStaff: false };
  hiding.hide("source-room", sourceUuid, { seenBy: [allowed.uuid], forMs: 1000 });
  now = 400;
  s.stage.copySourceVisibility = (source, placed) => hiding.copySource(source, room, placed);
  s.stage.isHiddenFrom = (by, uuid) => hiding.isFrom(room, by, uuid);
  s.stage.enter = async (npc) => {
    assert.equal(hiding.isFrom(room, viewer, npc.uuid), true);
    assert.equal(hiding.isFrom(room, allowed, npc.uuid), false);
    return { move() {}, say() {}, tell() {}, remember() {}, leave() {} };
  };
  const created = await s.ask(placement);
  const id = created.createdIds![0]!;
  assert.equal((await s.ask({ do: "list" }, { id: "player", ...viewer })).figures.length, 0);
  assert.equal((await s.ask({ do: "list" }, { id: "allowed", ...allowed })).figures.length, 1);
  await s.ask(s.select("remove"));
  assert.equal(
    hiding.isFrom("source-room", viewer, sourceUuid),
    true,
    "the source resumes with its own hiding intact",
  );
  assert.equal(hiding.isFrom(room, viewer, id), true);
  now = 1001;
  assert.equal(hiding.isFrom(room, viewer, id), false, "placing did not reset the hiding deadline");
  s.cast.close();
});

test("a reserved source keeps its connection and position while its side effects pause and resume", () => {
  let reserved = false;
  const events: string[] = [];
  const part = quietSource(
    {
      move: () => {
        events.push("move");
      },
      say: () => {
        events.push("say");
      },
      tell: () => {
        events.push("tell");
      },
      remember: () => {
        events.push("remember");
      },
      leave: () => {
        events.push("leave");
      },
    },
    () => reserved,
  );
  reserved = true;
  part.move({ x: 16, y: 0 }, "DOWN");
  part.say("Hello");
  part.tell("lamp", true);
  part.remember("lamp", true);
  assert.deepEqual(events, ["move"]);
  reserved = false;
  part.say("Hello");
  part.tell("lamp", true);
  part.remember("lamp", true);
  assert.deepEqual(events, ["move", "say", "tell", "remember"]);
  part.leave();
  assert.equal(events.at(-1), "leave");
});

test("source identity is optional and accepts only bounded NPC identities with a character", () => {
  assert.ok(readPlacedCommand(placement));
  for (const bad of [
    { ...placement, sourceUuid: "player" },
    { ...placement, sourceUuid: "npc:" },
    { ...placement, sourceUuid: `npc:${"a".repeat(201)}` },
    { ...placement, characterId: undefined },
    { ...placement, sourceUuid: 3 },
  ])
    assert.equal(readPlacedCommand(bad), null);
});

test("the global source read is authenticated and never resolves a room", async () => {
  const s = scene();
  await s.ask(placement);
  const app = express();
  answerFigures(
    app,
    { apiToken: "test-token" },
    () => {
      throw new Error("A global read must not open a room.");
    },
    {} as Figures,
    s.cast,
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/figures`;
  const body = JSON.stringify({ room: "https://play.example.com", ask: "npc sources" });
  try {
    assert.equal(
      (await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }))
        .status,
      401,
    );
    const result = await fetch(url, {
      method: "POST",
      headers: { Authorization: "test-token", "Content-Type": "application/json" },
      body,
    });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), {
      answer: { characterIds: ["cook-body"], npcIds: ["cook"] },
    });
    assert.deepEqual(readAsked(JSON.parse(body)), JSON.parse(body));
  } finally {
    await new Promise<void>((done, reject) =>
      server.close((error) => (error ? reject(error) : done())),
    );
    s.cast.close();
  }
});

test("the global NPC reservations include fixed parts without an autonomous source", async () => {
  const s = scene();
  s.stage.enter = async () => ({ move() {}, say() {}, tell() {}, remember() {}, leave() {} });
  await s.ask({ ...placement, sourceUuid: undefined, single: true });
  assert.deepEqual(s.cast.sources(), { characterIds: [], npcIds: ["cook"] });
  await s.ask(s.select("step in"));
  assert.deepEqual(s.cast.sources(), { characterIds: [], npcIds: ["cook"] });
  await s.ask(s.select("remove"));
  assert.deepEqual(s.cast.sources(), { characterIds: [], npcIds: [] });
  s.cast.close();
});
