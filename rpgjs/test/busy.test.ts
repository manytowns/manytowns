import assert from "node:assert/strict";
import { test } from "node:test";
import { mindBusy } from "../src/server/busy.ts";

const later = (ms = 5) => new Promise((go) => setTimeout(go, ms));
function town(everyMs?: number) {
  const told: unknown[] = [];
  const room = { broadcast: (_what: string, value: unknown) => void told.push(value) };
  const heard: unknown[] = [];
  const person = (id: string) => ({
    id,
    emit: (_what: string, value: unknown) => void heard.push(value),
  });
  return { all: mindBusy(everyMs), told, room, heard, person };
}

test("a room hears who is busy when that changes, and whoever comes in hears it at once", async () => {
  const { all, told, room, heard, person } = town();
  let now = [{ uuid: "ada", says: "In a race" }];
  all.askWith(async () => now);
  all.join(room, "square", person("p1"));
  await later();
  all.look(room);
  await later();
  assert.deepEqual(told, [{ ada: "In a race" }]);
  all.join(room, "square", person("p2"));
  assert.deepEqual(heard, [{}, { ada: "In a race" }]);
  now = [];
  all.look(room);
  await later();
  assert.deepEqual(told.at(-1), {});
});

test("news during a look asks once more, and a failed one changes nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  const { all, told, room, person } = town();
  let asked = 0;
  all.askWith(async () => {
    asked++;
    await later();
    if (asked === 3) throw new Error("away");
    return [{ uuid: "ada", says: `Race ${asked}` }];
  });
  all.join(room, "square", person("p1"));
  for (let i = 0; i < 5; i++) all.look(room);
  await later(40);
  assert.equal(asked, 2);
  all.look(room);
  await later(20);
  assert.equal(asked, 3);
  assert.deepEqual(told, [{ ada: "Race 1" }, { ada: "Race 2" }]);
});

test("an empty room isn't asked about, nor one in a game where nobody is ever busy", async () => {
  const { all, room, person } = town(5);
  let asked = 0;
  all.askWith(async () => (asked++, null));
  all.join(room, "square", person("p1"));
  await later(40);
  assert.equal(asked, 1);
  all.leave(room, "p1");
  all.look(room);
  await later();
  assert.equal(asked, 1);
});
