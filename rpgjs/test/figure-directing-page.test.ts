import assert from "node:assert/strict";
import { test } from "node:test";
import { figureDirectingPage } from "../src/client/figure-directing-page.ts";

function fixture() {
  const replies: ((result: boolean) => void)[] = [];
  let stopped = 0,
    restored = 0,
    permitted = true;
  const pages = figureDirectingPage<string>({
    start: () => new Promise((resolve) => replies.push(resolve)),
    stop: () => stopped++,
    aside: () => () => restored++,
    valid: () => permitted,
  });
  return {
    pages,
    replies,
    counts: () => ({ stopped, restored }),
    revoke: () => (permitted = false),
  };
}

test("dropping an unrelated page leaves directing active", async () => {
  const { pages, replies, counts } = fixture();
  const entering = pages.start("staff");
  replies[0]!(true);
  assert.equal(await entering, true);
  pages.end("other");
  assert.deepEqual(counts(), { stopped: 0, restored: 0 });
  pages.end("staff");
  pages.end("staff");
  assert.deepEqual(counts(), { stopped: 1, restored: 1 });
});

test("a dropped entry cannot activate after a late roster", async () => {
  const { pages, replies, counts } = fixture();
  const entering = pages.start("staff");
  pages.end("staff");
  replies[0]!(true);
  assert.equal(await entering, false);
  assert.deepEqual(counts(), { stopped: 1, restored: 1 });
});

test("a late entry cannot stop its replacement in the same page", async () => {
  const { pages, replies, counts } = fixture();
  const old = pages.start("staff"),
    next = pages.start("staff");
  replies[1]!(true);
  assert.equal(await next, true);
  replies[0]!(false);
  assert.equal(await old, false);
  assert.deepEqual(counts(), { stopped: 1, restored: 1 });
  pages.end();
  assert.deepEqual(counts(), { stopped: 2, restored: 2 });
});

test("revoked access releases the panel and prevents another entry", async () => {
  const { pages, replies, counts, revoke } = fixture();
  const entering = pages.start("staff");
  revoke();
  replies[0]!(true);
  assert.equal(await entering, false);
  assert.deepEqual(counts(), { stopped: 1, restored: 1 });
  assert.equal(await pages.start("staff"), false);
});
