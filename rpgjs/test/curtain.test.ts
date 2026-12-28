import assert from "node:assert/strict";
import { test } from "node:test";
import { roomCurtain, whenDrawn } from "../src/client/curtain.ts";

const curtain = () => {
  const classes = new Set<string>();
  const classList = {
    add: (name: string) => classes.add(name),
    remove: (name: string) => classes.delete(name),
  };
  return { isClosed: () => classes.has("closed"), ...roomCurtain({ classList } as any) };
};

test("the curtain opens once the room is drawn", async () => {
  const { isClosed, close, open } = curtain();
  await close();
  const drawn = Promise.withResolvers<void>();
  const opened = open(drawn.promise);
  assert.equal(isClosed(), true);
  drawn.resolve();
  await opened;
  assert.equal(isClosed(), false);
});

test("a second door keeps it closed while the first room is still being drawn", async () => {
  const { isClosed, close, open } = curtain();
  await close();
  const drawn = Promise.withResolvers<void>();
  const opened = open(drawn.promise);
  const closed = close();
  drawn.resolve();
  await Promise.all([opened, closed]);
  assert.equal(isClosed(), true);
  await open();
  assert.equal(isClosed(), false);
});

test("a room that is never drawn, or in a tab behind another, is shown all the same", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // No picture is ever asked for in such a tab.
  (globalThis as any).requestAnimationFrame = () => 0;
  const shown = whenDrawn(() => true);
  t.mock.timers.tick(1500);
  await shown;
});
