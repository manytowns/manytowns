import Fastify from "fastify";
import { expect, it } from "vitest";
import type { Db } from "@manytowns/db";
import type { ApiConfig } from "../src/config.ts";
import { registerGameTableRoutes } from "../src/routes/game-table.ts";

/** Places and counts, set by the page's scripts on the element that needs them. */
const FROM_SCRIPTS = new Set("wide n step turn across down x y tall gone c i gap".split(" "));

it("the game tables use no color that a look doesn't have", async () => {
  const app = Fastify();
  registerGameTableRoutes(app, { playUrl: "http://play.test" } as ApiConfig, {} as Db, {
    resolveSession: async () => null,
    game: { tables: {}, openSite: undefined } as never,
    whispers: {} as never,
    mayNotWhisper: async () => null,
  });
  const { body } = await app.inject({ method: "GET", url: "/chat/game-table" });
  const has = new Set([...body.matchAll(/(?<=[{;\s"])--([\w-]+):/gu)].map(([, name]) => name!));
  const uses = new Set([...body.matchAll(/var\(--([\w-]+)\)/gu)].map(([, name]) => name!));
  expect(uses.size).toBeGreaterThan(40);
  expect([...uses].filter((name) => !has.has(name) && !FROM_SCRIPTS.has(name))).toEqual([]);
});
