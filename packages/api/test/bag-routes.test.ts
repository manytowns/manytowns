import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Db } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import type { GameParts } from "../src/game/game.ts";
import { registerChatRoutes } from "../src/routes/chat.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PLAY_URL: "https://play.example.com",
} as NodeJS.ProcessEnv);
const apps: ReturnType<typeof Fastify>[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function town(game: GameParts = {}) {
  const app = Fastify();
  apps.push(app);
  // Public screen shells need no player or database reads.
  registerChatRoutes(app, config, {} as Db, async () => null, { game });
  return app;
}

describe("the bag without a game's item inventory", () => {
  it("opens Items as an empty page and keeps Papers and Keys within reach", async () => {
    const app = town();
    const response = await app.inject("/chat/inventory");

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/html");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.body).toContain("You carry no items.");
    expect(response.body).toContain('href="/chat/inventory" aria-current="page">Items</a>');
    expect(response.body).toContain('href="/chat/papers">Papers</a>');
    expect(response.body).toContain('href="/chat/keys">Keys</a>');
    expect(response.body).toContain('src="/chat/mod/rp-bag.js"');

    for (const path of ["/chat/papers", "/chat/keys", "/chat/mod/rp-bag.js"]) {
      expect((await app.inject(path)).statusCode, path).toBe(200);
    }
  });

  it("leaves unknown inventory resources as missing", async () => {
    const app = town();
    for (const path of ["/chat/inventory.json", "/chat/inventory/missing"]) {
      expect((await app.inject(path)).statusCode, path).toBe(404);
    }
  });

  it.each([200, 401, 403, 404])(
    "preserves a game's item page and its %i response",
    async (status) => {
      const app = town({
        routes(app) {
          app.get("/chat/inventory", async (_request, reply) =>
            reply.code(status).send({ gameInventory: true }),
          );
        },
      });
      const response = await app.inject("/chat/inventory");

      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual({ gameInventory: true });
    },
  );

  it("lets a game's deferred route take precedence", async () => {
    const app = town({
      routes(app) {
        app.register(async (scope) => {
          await Promise.resolve();
          scope.get("/chat/inventory", async () => ({ gameInventory: true }));
        });
      },
    });

    const response = await app.inject("/chat/inventory");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ gameInventory: true });
  });
});
