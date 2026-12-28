import assert from "node:assert/strict";
import test from "node:test";
import type { TownNews } from "./runtime-repository.js";
import { callTheNews } from "./town-news.js";

/** What it says at each of `turns` points of its round, its own line there being "own". */
async function round(next: (own: string) => Promise<string | null>, turns: number) {
  const said: Array<string | null> = [];
  for (let turn = 0; turn < turns; turn += 1) said.push(await next("own"));
  return said;
}

const caller = (calls: () => TownNews | null) => {
  const errors: unknown[] = [];
  return {
    next: callTheNews(
      async () => calls(),
      (error) => errors.push(error),
    ),
    errors,
  };
};

test("news and usual lines take turns, and each goes round", async () => {
  const { next } = caller(() => ({ news: ["n1", "n2"], usual: ["u1", "u2", "u3"] }));
  assert.deepEqual(await round(next, 7), ["n1", "u1", "n2", "u2", "n1", "u3", "n2"]);
});

test("a new line is called next, and one taken down is not called again", async () => {
  let calls: TownNews = { news: ["n1"], usual: ["u1"] };
  const { next } = caller(() => calls);
  assert.deepEqual(await round(next, 1), ["n1"]);
  calls = { news: ["n2", "n1"], usual: ["u1"] };
  assert.deepEqual(await round(next, 3), ["n2", "u1", "n1"]);
  calls = { news: [], usual: ["u1"] };
  assert.deepEqual(await round(next, 2), ["u1", "u1"]);
});

test("it says only news when every usual line is off, and nothing when there is neither", async () => {
  const { next } = caller(() => ({ news: ["n1", "n2"], usual: [] }));
  assert.deepEqual(await round(next, 3), ["n1", "n2", "n1"]);
  assert.deepEqual(await round(caller(() => ({ news: [], usual: [] })).next, 2), [null, null]);
});

test("without a game, or when the news can't be read, it keeps to its routine", async () => {
  assert.deepEqual(await round(caller(() => null).next, 2), ["own", "own"]);
  const broken = caller(() => {
    throw new Error("down");
  });
  assert.deepEqual(await round(broken.next, 1), ["own"]);
  assert.equal(broken.errors.length, 1);
});
