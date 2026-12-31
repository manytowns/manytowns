import assert from "node:assert/strict";
import { test } from "node:test";
import { readAsked } from "../src/server/figures.ts";
import { FREE_MS, holding } from "../src/server/holds.ts";
import { asSeenBy, hidings, SOMEBODY } from "../src/server/unseen.ts";
import { canSee, withShut } from "../src/world/reach.ts";
import { seatNear } from "../src/world/seats.ts";

const room = "https://play.example/~/maps/mill.wam";
const clock = () => {
  const time = { now: 1000 };
  return { time, now: () => time.now };
};

test("only whole questions about figures are taken", () => {
  const does = (deed: unknown) => readAsked({ room, ask: "do", who: "ada", deed });
  for (const fine of [
    { do: "turn", to: "left" },
    { do: "sit" },
    { do: "hold", forMs: 10_000, says: "The rope holds." },
    { do: "hide", forMs: 5000, from: ["bo"] },
    { do: "hide", forMs: 5000, seenBy: [] },
  ])
    assert.deepEqual(does(fine), { room, ask: "do", who: "ada", deed: fine });
  for (const odd of [
    undefined,
    { do: "dance" },
    { do: "turn", to: "north" },
    { do: "hold", forMs: 60_001, says: "" },
    { do: "hold", forMs: 1000 },
    { do: "hide", forMs: Infinity, from: [] },
    { do: "hide", forMs: 5000 },
    { do: "hide", forMs: 5000, from: ["bo"], seenBy: ["cy"] },
    { do: "hide", forMs: 5000, from: [3] },
  ])
    assert.equal(does(odd), null, JSON.stringify(odd));
  assert.deepEqual(readAsked({ room, ask: "who" }), { room, ask: "who" });
  assert.equal(readAsked({ room: "mill", ask: "who" }), null);
  assert.equal(readAsked({ room, ask: "sight", from: { x: 1, y: 2 } }), null);
  assert.equal(readAsked(undefined), null);
});

test("people see each other through a way, not through a wall or a shut door", () => {
  const rows = ["....", "##.#", "...."].join("");
  const open = {
    ...{ width: 4, height: 3 },
    walls: Uint8Array.from(rows, (one) => Number(one === "#")),
    doors: new Int16Array(rows.length).fill(-1),
  };
  const shut = withShut(open, [{ x: 64, y: 32, width: 32, height: 32 }]);
  const [above, below, corner] = [
    { x: 80, y: 0 },
    { x: 80, y: 64 },
    { x: 16, y: 64 },
  ];
  assert.equal(canSee(open, above, below), true);
  assert.equal(canSee(shut, above, below), false);
  assert.equal(canSee(open, above, corner), false);
  assert.equal(canSee(open, above, { x: 80, y: 500 }), false, "nobody stands off the map");
  const all = [above, below, corner, { x: 16, y: 0 }, { x: 112, y: 64 }];
  for (const one of all)
    for (const other of all) assert.equal(canSee(open, one, other), canSee(open, other, one));
});

test("the nearest seat within reach, whichever way they look", () => {
  const seat = (column: number, row = 0) => ({ column, row });
  const at = { x: 34, y: 9 };
  assert.deepEqual(seatNear(at, [seat(9), seat(2), seat(0)]), seat(0));
  assert.equal(seatNear(at, [seat(9)]), undefined);
});

test("a hold ends by itself, stays with them, and they can always break free", () => {
  const { time, now } = clock();
  const holds = holding(now);
  const hold = (forMs = 10_000) =>
    holds.hold("mill", "ada", { at: { x: 1, y: 1 }, says: "", forMs });
  assert.ok(hold());
  assert.equal(holds.of("mill", "ada")?.until, 11_000);
  assert.equal(holds.of("inn", "ada"), undefined, "only in this room");
  holds.moved("mill", "ada", { x: 5, y: 5 });
  assert.deepEqual(holds.of("mill", "ada")?.at, { x: 5, y: 5 });
  assert.deepEqual(holds.over("mill"), []);
  time.now = 11_000;
  assert.equal(holds.of("mill", "ada"), undefined);
  assert.deepEqual(holds.over("inn"), []);
  assert.deepEqual(holds.over("mill"), ["ada"]);
  assert.deepEqual(holds.over("mill"), [], "told once");

  assert.ok(hold());
  assert.ok(holds.breakFree("mill", "ada"));
  assert.ok(!holds.breakFree("mill", "ada"));
  assert.ok(!hold(), "not again at once");
  time.now += FREE_MS;
  assert.ok(hold());
});

test("who is hidden from whom, and until when", () => {
  const { time, now } = clock();
  const all = hidings(now);
  const [bo, cy] = ["bo", "cy"].map((uuid) => ({ uuid, isStaff: false }));
  all.hide("mill", "ada", { from: ["bo"], forMs: 60_000 });
  assert.ok(all.isFrom("mill", bo, "ada"));
  assert.ok(!all.isFrom("mill", cy, "ada"));
  assert.ok(!all.isFrom("inn", bo, "ada"));
  assert.ok(!all.isFrom("mill", { uuid: "bo", isStaff: true }, "ada"), "staff see all");
  assert.ok(all.isFrom("mill", undefined, "ada"), "nor whoever we don't know yet");

  all.hide("mill", "ada", { seenBy: ["bo"], forMs: 60_000 });
  assert.ok(!all.isFrom("mill", bo, "ada"));
  assert.ok(all.isFrom("mill", cy, "ada"));
  assert.ok(!all.isFrom("mill", { uuid: "ada", isStaff: false }, "ada"), "they see themselves");
  assert.deepEqual(all.from("mill", "cy"), ["ada"]);
  assert.deepEqual(all.from("mill", "ada"), []);

  // A lost connection must not give them away.
  all.left("mill", "ada");
  time.now += 10_000;
  assert.deepEqual(all.over("mill"), []);
  all.came("mill", "ada");
  time.now += 40_000;
  assert.deepEqual(all.over("mill"), []);
  time.now += 10_000;
  assert.deepEqual(all.over("mill"), ["ada"]);
  assert.ok(!all.isIn("mill"));

  all.hide("mill", "ada", { from: ["bo"], forMs: 60_000 });
  all.left("mill", "ada");
  time.now += 15_000;
  assert.deepEqual(all.over("mill"), ["ada"], "gone for good");
  all.hide("mill", "ada", { from: ["bo"], forMs: 60_000 });
  all.goesThroughDoor("mill", "ada");
  assert.ok(all.isFrom("mill", bo, "ada"), "not before they are out");
  all.left("mill", "ada");
  assert.ok(!all.isIn("mill"));
});

test("nothing that goes to a browser tells of somebody it may not see", () => {
  const sees = { hidden: new Set(["p2"]), hiddenUuids: new Set(["ada"]), knows: new Set(["p1"]) };
  const told = (type: string, value: unknown, more = {}) =>
    asSeenBy(sees, { type, value, ...more });
  const dropped = {
    came: { id: "p2" },
    left: { id: "p2" },
    said: { id: "p2", text: "Boo" },
    emoted: { id: "p2", which: 1 },
    shows: { id: "p2", name: "lantern", value: true },
    call: { from: "p2", data: {} },
    user_disconnected: { publicId: "p2" },
  };
  for (const [type, value] of Object.entries(dropped)) {
    assert.equal(told(type, value), null, type);
    const other = JSON.parse(JSON.stringify(value).replace("p2", "p1"));
    assert.deepEqual(told(type, other)?.value, other, type);
  }
  assert.deepEqual(told("event", { name: "knock", data: 1, from: "p2" })?.value, {
    ...{ name: "knock", data: 1 },
    from: SOMEBODY,
  });
  const people = [{ id: "p1" }, { id: "p2" }];
  assert.deepEqual(told("room", { people, seats: [] })?.value, {
    people: [{ id: "p1" }],
    seats: [],
  });
  assert.deepEqual(told("fallen", { p1: "dead", p2: "dead" })?.value, { p1: "dead" });
  assert.deepEqual(told("busy", { bo: "Plays", ada: "Plays" })?.value, { bo: "Plays" });
  assert.deepEqual(told("remembers", { name: "door" })?.value, { name: "door" });
  const moved = { players: { p1: { x: 1 }, p2: { x: 2, y: 3 } }, events: { n1: {} } };
  const events = { "players.p2.flash": [1], "players.p1.flash": [1] };
  assert.deepEqual(told("sync", moved, { events }), {
    type: "sync",
    value: { players: { p1: { x: 1 }, p2: "$delete" }, events: { n1: {}, p2: "$delete" } },
    events: { "players.p1.flash": [1] },
  });
});

test("whoever goes out of sight goes like anybody who leaves, once", () => {
  const knows = new Set(["p2"]);
  const sees = { hidden: new Set(["p2"]), hiddenUuids: new Set(["ada"]), knows };
  assert.ok(asSeenBy(sees, { type: "left", value: { id: "p2" } }));
  assert.equal(asSeenBy(sees, { type: "left", value: { id: "p2" } }), null);
  const now = { ...sees, hidden: new Set<string>(), hiddenUuids: new Set<string>() };
  assert.ok(asSeenBy(now, { type: "came", value: { id: "p2" } }));
  assert.ok(knows.has("p2"));
});

test("hidden placed sprites are removed from event snapshots and event effects", () => {
  const sees = { hidden: new Set(["p2"]), hiddenUuids: new Set(["placed:one"]) };
  const packet = {
    type: "sync",
    value: { events: { p2: { name: "Cook", x: 42 }, p3: { name: "Miller" } } },
    events: { "events.p2.flash": [1], "events.p3.flash": [2] },
  };
  assert.deepEqual(asSeenBy(sees, packet), {
    type: "sync",
    value: { players: { p2: "$delete" }, events: { p2: "$delete", p3: { name: "Miller" } } },
    events: { "events.p3.flash": [2] },
  });
});
