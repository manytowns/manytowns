import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import { registerNpcRoutes } from "../src/routes/npc.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

it("refuses every staff figure call for a player before reading or changing figures", async () => {
  const query = vi.fn(() => {
    throw new Error("A player reached staff state");
  });
  const app = Fastify();
  registerNpcRoutes(
    app,
    loadConfig({
      ...TEST_REQUIRED_SECRETS,
      ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
    } as NodeJS.ProcessEnv),
    {
      query: { players: { findFirst: query } },
    } as unknown as Db,
    {
      resolveSession: async () => ({
        player: { id: "player", authentikSub: "player", isStaff: false, isGm: false },
        roomId: "maps/town.wam",
        roomUrl: "https://play.example.com/~/maps/town.wam",
      }),
      game: {},
    },
  );
  try {
    for (const url of ["/chat/npc/place", "/chat/npc/figures", "/chat/npc/figure/in"]) {
      expect(
        (await app.inject({ method: "POST", url, payload: { isStaff: true } })).statusCode,
      ).toBe(403);
    }
    expect((await app.inject("/chat/npc/figures.json")).statusCode).toBe(403);
    expect(query).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
