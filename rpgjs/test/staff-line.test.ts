import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createGameAdminRoomJwt } from "../../packages/api/src/player-management/game-admin.ts";
import { keepIn } from "../src/server/keep.ts";
import { presence } from "../src/server/presence.ts";
import { roomsAllowed } from "../src/server/staff-line.ts";

const ROOM = "https://play.example/~/maps/town.wam";

test("our own server's signature opens its room, for a short while", () => {
  const now = Date.now();
  const jwt = createGameAdminRoomJwt(ROOM, "secret", now);
  assert.deepEqual(roomsAllowed(jwt, "secret", now), [ROOM]);
  assert.deepEqual(roomsAllowed(jwt, "other", now), []);
  assert.deepEqual(roomsAllowed(jwt, "secret", now + 60_000), []);
  for (const odd of [undefined, "", "a.b.c", `${jwt}.x`])
    assert.deepEqual(roomsAllowed(odd, "secret", now), []);
});

test("staff see who comes and goes, and remove one person with all their tabs", () => {
  const people = presence();
  const seen: string[] = [];
  const one = (uuid: string, tab: string) => ({
    uuid,
    name: uuid,
    remove: (why: string) => void seen.push(`${tab} ${why}`),
  });
  people.came(ROOM, "p1", one("ann", "p1"));
  const stop = people.watch(
    ROOM,
    ({ uuid }) => seen.push(`+${uuid}`),
    ({ uuid }) => seen.push(`-${uuid}`),
  );
  people.came(ROOM, "p2", one("ann", "p2"));
  people.came(ROOM, "p3", one("bob", "p3"));
  assert.deepEqual(people.counts(), { [ROOM]: 3 });
  people.remove(ROOM, "ann", "out");
  people.left(ROOM, "p1");
  people.left(ROOM, "p1");
  stop();
  people.left(ROOM, "p2");
  assert.deepEqual(seen, ["+ann", "+ann", "+bob", "p1 out", "p2 out", "-ann"]);
});

test("what a room remembers is there after a restart, and a broken file is not written over", () => {
  const file = join(mkdtempSync(join(tmpdir(), "keep-")), "rooms.json");
  const keep = keepIn(file);
  keep.put("town", "lights", { a: false });
  keep.save();
  assert.deepEqual(keepIn(file).of("town"), { lights: { a: false } });
  assert.deepEqual(keepIn(file).of("yard"), {});
  writeFileSync(file, "{");
  assert.throws(() => keepIn(file));
  assert.equal(readFileSync(file, "utf8"), "{");
});
