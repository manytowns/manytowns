import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildOf,
  EMOTE_FACES,
  faceAt,
  FACES,
  GESTURES,
  hasWheels,
  headAt,
  MOVES,
} from "../../packages/api/src/chat/rp-moves.ts";
import { EMOTES } from "../src/world/emotes.ts";

test("every emote has a face, and its gesture is made of frames that are drawn", () => {
  assert.equal(GESTURES.length, EMOTES.length);
  assert.equal(EMOTE_FACES.length, EMOTES.length);
  for (const gesture of GESTURES) {
    if (!gesture) continue;
    const [move, frames] = gesture;
    for (const frame of frames) assert.ok(frame < MOVES[move].frames);
  }
});

test("faces are under the moves on the sheet, and nobody has one from behind", () => {
  const { top } = MOVES.run;
  assert.deepEqual(faceAt("blush", 0, true), { x: 0, y: (top + 4) * 64 });
  assert.deepEqual(faceAt("sad", 2, false), { x: FACES.sad * 64, y: (top + 6) * 64 });
  assert.deepEqual(faceAt("sad", 2, true), { x: FACES.sad * 64, y: (top + 8) * 64 });
  assert.equal(faceAt("sad", 3, true), null);
});

test("a face is laid where the head is", () => {
  assert.deepEqual(headAt(null, 0, 1, false), [0, 0]);
  assert.deepEqual(headAt("sit", 0, 1, false), [0, 8]);
  // In a wheelchair they sit up, and their arms move from there.
  assert.deepEqual(headAt(null, 0, 1, true), [-3, 0]);
  assert.deepEqual(headAt("sit", 0, 1, true), [-3, 0]);
  assert.deepEqual(headAt("sit", 2, 1, true), [-3, 0]);
  assert.deepEqual(headAt("gesture", 2, 0, true), [0, -4]);
});

test("the address of their picture says who has a wheelchair", () => {
  assert.ok(hasWheels("/avatars/char-1.png?r=a&v=1&wheels=1"));
  assert.ok(!hasWheels("/avatars/char-1.png?r=a&v=1"));
  assert.ok(!hasWheels(null));
});

test("a face stays on somebody of another build", () => {
  assert.deepEqual(buildOf("/avatars/char-1.png?r=a&build=-5.2&wheels=1"), { legs: -5, trunk: 2 });
  assert.deepEqual(buildOf("/avatars/char-1.png?r=a"), { legs: 0, trunk: 0 });
  // Their legs count while they stand, and not on a chair.
  assert.deepEqual(headAt(null, 0, 1, false, -5), [0, 0]);
  assert.deepEqual(headAt("sit", 0, 1, false, -5), [0, 3]);
  assert.deepEqual(headAt(null, 0, 1, true, -5), [-3, -5]);
  assert.deepEqual(headAt("sit", 0, 1, true, -5), [-3, -5]);
});
