/** Sitting down right after a run, while their own screen is still put right. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { seatsHere } from "../src/client/seats.ts";
import { feetOf, type Point, TILE } from "../src/world/room.ts";
import type { Seat } from "../src/world/seats.ts";

const SEAT: Seat = { column: 1, row: 0, faces: "down" };
const zero = feetOf({ x: 0, y: 0 });

function someone(t: { mock: any }) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const at: Point = { x: 1.5 * TILE - zero.x, y: 1.5 * TILE - zero.y };
  const sent: unknown[] = [];
  const seats = seatsHere({
    me: () => "me",
    feet: () => ({ ...at }),
    looks: () => "up",
    picture: () => "/avatars/char-00000000-0000-4000-8000-000000000000.png",
    isHeld: () => false,
    send: (seat) => void sent.push(seat),
    walk: async () => {},
    screen: { offer() {}, withdraw() {} } as never,
    changed() {},
  });
  seats.enter([SEAT], []);
  const pass = async (ms: number) => {
    for (; ms > 0; ms -= 20) {
      t.mock.timers.tick(20);
      await new Promise((done) => setImmediate(done));
    }
  };
  const putRight = (x: number) => {
    at.x += x;
    seats.shifted({ x, y: 0 });
  };
  return { at, sent, seats, pass, putRight };
}
const TAKEN = { column: 1, row: 0 };

test("whoever is put right after they sat down stays seated", async (t) => {
  const { at, sent, seats, pass, putRight } = someone(t);
  void seats.sit(SEAT);
  await pass(100);
  seats.told("me", { ...SEAT, isBehind: false });
  for (let left = 6; left; left--) {
    putRight(3);
    await pass(20);
  }
  await pass(300);
  assert.deepEqual(sent, [TAKEN]);
  // A step of their own still stands them up.
  at.y += 8;
  await pass(200);
  assert.deepEqual(sent, [TAKEN, null]);
});

test("being put right doesn't keep them from sitting down", async (t) => {
  const { sent, seats, pass, putRight } = someone(t);
  void seats.sit(SEAT);
  for (let left = 10; left; left--) {
    putRight(1);
    await pass(20);
  }
  assert.deepEqual(sent, [TAKEN]);
});
