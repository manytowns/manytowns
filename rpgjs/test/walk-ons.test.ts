import assert from "node:assert/strict";
import { test } from "node:test";
import { readOrders, walkOns } from "../src/server/walk-ons.ts";

const who = { uuid: "bram", name: "Old Bram", picture: "/bram.png", at: { x: 0, y: 0 } };
const orders = { room: "https://play.example/~/maps/street.wam", who, steps: [{ say: "Hello?" }] };

test("only whole orders are taken", () => {
  assert.ok(readOrders(orders));
  for (const odd of [
    undefined,
    {},
    { ...orders, room: 3 },
    { ...orders, who: { ...who, at: { x: "0", y: 0 } } },
    { ...orders, steps: [{ dance: true }] },
    { ...orders, steps: Array(31).fill({ say: "Hello?" }) },
  ])
    assert.equal(readOrders(odd), null);
});

test("somebody walks on once, does as they are told in turn, and leaves", async () => {
  const seen: string[] = [];
  const left = Promise.withResolvers<void>();
  const cast = walkOns((async () => ({
    routeMap: () => ({
      width: 2,
      height: 1,
      tileWidth: 32,
      tileHeight: 32,
      costs: new Float64Array(2).fill(1),
      crossings: new Map(),
      entryPoints: [],
      lamps: [],
    }),
    enter: async ({ name }: { name: string }) => {
      seen.push(`+${name}`);
      return {
        move: ({ x }: { x: number }, facing: string) => seen.push(`${facing} ${x}`),
        say: (words: string) => seen.push(words),
        tell: (name: string) => seen.push(name),
        leave: () => left.resolve(),
      };
    },
  })) as never);
  cast.order({ ...orders, steps: [{ go: { x: 22, y: 0 } }, { say: "Hello?" }] });
  cast.order({
    ...orders,
    steps: [{ tell: { name: "manytowns-doors", data: null } }, { leave: true }],
  });
  await left.promise;
  assert.deepEqual(seen, ["+Old Bram", "RIGHT 22", "Hello?", "manytowns-doors"]);
});
