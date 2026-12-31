import assert from "node:assert/strict";
import { test } from "node:test";
import { spotChoices, type ChoiceScope } from "../src/client/spot-choices.ts";
import type { Point } from "../src/world/room.ts";

function setup() {
  const picks: ReturnType<typeof Promise.withResolvers<Point | null>>[] = [];
  const scopes: ChoiceScope[] = [];
  let cancellations = 0;
  const choices = spotChoices<object>({
    choose(_look, within) {
      scopes.push(within);
      const picked = Promise.withResolvers<Point | null>();
      picks.push(picked);
      return picked.promise;
    },
    cancel() {
      cancellations += 1;
      picks.at(-1)?.resolve(null);
    },
  });
  return { choices, picks, scopes, cancelled: () => cancellations };
}

test("a choice belongs to its frame and its handle", async () => {
  const { choices, picks, cancelled } = setup();
  const [one, other] = [{}, {}];
  const result = choices.choose(one!, "one", "person", "room");
  assert.equal(choices.cancel(other!, "one"), false);
  assert.equal(choices.cancel(one!, "other"), false);
  assert.equal(cancelled(), 0);
  picks[0]!.resolve({ x: 12, y: 20 });
  assert.deepEqual(await result, { x: 12, y: 20 });
});

test("a new frame replaces the earlier choice and a late cancellation leaves it alone", async () => {
  const { choices, picks } = setup();
  const [one, other] = [{}, {}];
  const old = choices.choose(one!, "old", "person", "reach");
  const next = choices.choose(other!, "next", "person", "room");
  assert.equal(await old, null);
  assert.equal(choices.cancel(one!, "old"), false);
  picks[1]!.resolve({ x: 70, y: 80 });
  assert.deepEqual(await next, { x: 70, y: 80 });
});

test("replacement within one frame still has a separate cancellation handle", async () => {
  const { choices, picks } = setup();
  const owner = {};
  const old = choices.choose(owner, "old", "person", "reach");
  const next = choices.choose(owner, "next", "person", "room");
  assert.equal(await old, null);
  assert.equal(choices.cancel(owner, "old"), false);
  picks[1]!.resolve({ x: 3, y: 4 });
  assert.deepEqual(await next, { x: 3, y: 4 });
});

test("closing an unrelated frame leaves the owner's choice open", async () => {
  const { choices, picks, cancelled } = setup();
  const owner = {};
  const result = choices.choose(owner, "choice", "person", "reach");
  choices.drop({});
  assert.equal(cancelled(), 0);
  picks[0]!.resolve({ x: 1, y: 2 });
  assert.deepEqual(await result, { x: 1, y: 2 });
});

test("closing the owner's frame cancels exactly once", async () => {
  const { choices, picks, cancelled } = setup();
  const owner = {};
  const result = choices.choose(owner, "choice", "person", "reach");
  let answers = 0;
  void result.then(() => answers++);
  choices.drop(owner);
  choices.drop(owner);
  picks[0]!.resolve({ x: 1, y: 2 });
  assert.equal(await result, null);
  assert.equal(answers, 1);
  assert.equal(cancelled(), 1);
});

test("leaving the room cancels its choice, and a new room can choose again", async () => {
  const { choices, picks } = setup();
  const owner = {};
  const old = choices.choose(owner, "old", "person", "reach");
  choices.clear();
  assert.equal(await old, null);
  assert.equal(choices.cancel(owner, "old"), false);
  const next = choices.choose(owner, "next", "person", "room");
  picks[0]!.resolve({ x: 1, y: 2 });
  picks[1]!.resolve({ x: 3, y: 4 });
  assert.deepEqual(await next, { x: 3, y: 4 });
});

test("Escape or Keep it settles the owner's request without a second cancellation", async () => {
  const { choices, picks, cancelled } = setup();
  const owner = {};
  const result = choices.choose(owner, "choice", "person", "reach");
  picks[0]!.resolve(null);
  assert.equal(await result, null);
  assert.equal(choices.cancel(owner, "choice"), false);
  choices.drop(owner);
  choices.clear();
  assert.equal(cancelled(), 0);
});

test("a picker error settles once and releases its owner", async () => {
  const { choices, picks } = setup();
  const owner = {};
  const result = choices.choose(owner, "choice", "person", "room");
  picks[0]!.reject(new Error("The room left"));
  await assert.rejects(result, /The room left/u);
  assert.equal(choices.cancel(owner, "choice"), false);
});
