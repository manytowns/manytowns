import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Db } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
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

describe("the shared navigation screen in a game without map configuration", () => {
  it("serves the screen and browser module without exposing any player map data", async () => {
    const app = Fastify();
    apps.push(app);
    // A public shell and an unauthenticated refusal require no database access.
    registerChatRoutes(app, config, {} as Db, async () => null);
    const shell = await app.inject("/chat/map");
    expect(shell.statusCode).toBe(200);
    expect(shell.headers["cache-control"]).toBe("no-store");
    expect(shell.headers["content-type"]).toContain("text/html");
    expect(shell.body).toContain('src="/chat/mod/rp-map.js"');
    const module = await app.inject("/chat/mod/rp-map.js");
    expect(module.statusCode).toBe(200);
    expect(module.headers["content-type"]).toContain("application/javascript");
    const data = await app.inject("/chat/map.json?roomUrl=/~/maps/other.wam&staffView=true");
    expect(data.statusCode).toBe(401);
    expect(data.headers["cache-control"]).toBe("private, no-store");
    expect(data.json()).toEqual({ error: "unauthenticated" });
    const picture = await app.inject(`/chat/map-picture/town/${"a".repeat(64)}.png`);
    expect(picture.statusCode).toBe(401);
    expect(picture.headers["cache-control"]).toBe("private, no-store");
    expect(picture.headers.vary).toBe("x-room-token");
  });
});
