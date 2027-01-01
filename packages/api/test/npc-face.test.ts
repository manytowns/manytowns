import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import type { Session } from "../src/game/game.ts";
import { loadConfig } from "../src/config.ts";
import { registerNpcRoutes } from "../src/routes/npc.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const state = vi.hoisted(() => ({
  calls: [] as { session: Session; command: unknown }[],
  refused: false,
}));
vi.mock("../src/figures.ts", () => ({
  createFigures: () => ({}),
  placedForSession: async (_config: unknown, _db: unknown, session: Session, command: unknown) => {
    state.calls.push({ session, command });
    return {
      ok: !state.refused,
      why: state.refused ? "A figure changed. Check your selection." : undefined,
      figures: [],
    };
  },
}));
vi.mock("../src/npc-parts.ts", async (original) => ({
  ...(await original<typeof import("../src/npc-parts.ts")>()),
  npcAnswer: async () => ({ npcs: [] }),
}));

let app: FastifyInstance;
beforeEach(async () => {
  state.calls = [];
  state.refused = false;
  const config = loadConfig({
    ...TEST_REQUIRED_SECRETS,
    ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
    PLAY_URL: "https://play.example.com",
  } as NodeJS.ProcessEnv);
  app = Fastify();
  registerNpcRoutes(
    app,
    {
      ...config,
      gameAdmin: {
        httpUrl: "https://game.example.com",
        webSocketUrl: "",
        adminApiToken: "",
        adminSocketsToken: "",
      },
    },
    {} as Db,
    {
      resolveSession: async (request) => {
        const isStaff = request.headers["x-test-player"] !== "player";
        return {
          player: { id: isStaff ? "staff" : "player", authentikSub: "test", isStaff, isGm: false },
          roomId: "maps/town.wam",
          roomUrl: "https://play.example.com/~/maps/town.wam",
        };
      },
      game: {},
    },
  );
  await app.ready();
});
afterEach(async () => app.close());

const order = (action: "face" | "walk", at: unknown, player = false) =>
  app.inject({
    method: "POST",
    url: "/chat/npc/figures",
    headers: player ? { "x-test-player": "player" } : {},
    payload: {
      do: action,
      ids: ["placed:one"],
      revisions: { "placed:one": 2 },
      at,
      actor: { id: "other", isStaff: true },
      room: "https://play.example.com/~/maps/other.wam",
    },
  });
const face = (at: unknown, player = false) => order("face", at, player);

it.each(["/chat/npc/figures.json", "/chat/npc/figures"])(
  "allows only the game origin's preflight for %s",
  async (url) => {
    const response = await app.inject({
      method: "OPTIONS",
      url,
      headers: {
        origin: "https://play.example.com",
        "access-control-request-headers": "x-room-token, content-type",
      },
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe("https://play.example.com");
    expect(response.headers["access-control-allow-headers"]).toContain("x-room-token");
    expect(state.calls).toEqual([]);
    for (const origin of [
      "null",
      "https://elsewhere.example.com",
      "https://play.example.com.evil.example",
    ]) {
      const refused = await app.inject({ method: "OPTIONS", url, headers: { origin } });
      expect(refused.headers).not.toHaveProperty("access-control-allow-origin");
    }
  },
);

it("keeps native refusals readable while retaining staff checks", async () => {
  const response = await app.inject({
    method: "GET",
    url: "/chat/npc/figures.json",
    headers: { origin: "https://play.example.com", "x-test-player": "player" },
  });
  expect(response.statusCode).toBe(403);
  expect(response.headers["access-control-allow-origin"]).toBe("https://play.example.com");
  expect(state.calls).toEqual([]);
  const control = await app.inject({
    method: "POST",
    url: "/chat/npc/figures",
    headers: { origin: "https://play.example.com" },
    payload: {
      do: "face",
      ids: ["placed:one"],
      revisions: { "placed:one": 1 },
      at: { x: 96, y: 32 },
    },
  });
  expect(control.statusCode).toBe(200);
  expect(control.headers["access-control-allow-origin"]).toBe("https://play.example.com");
});

it("forwards a walk to the room's top edge using the same middle coordinates", async () => {
  const response = await order("walk", { x: 96, y: -16 });
  expect(response.statusCode).toBe(200);
  expect(response.json().done).toBe("Walking to the spot.");
  expect(state.calls[0]!.command).toEqual({
    do: "walk",
    ids: ["placed:one"],
    revisions: { "placed:one": 2 },
    at: { x: 96, y: -16 },
  });
});

it("forwards only the facing order and the trusted staff session, including the room's top edge", async () => {
  const response = await face({ x: 96.2, y: -15.5 });
  expect(response.statusCode).toBe(200);
  expect(response.json().done).toBe("Facing the spot.");
  expect(state.calls).toEqual([
    {
      session: expect.objectContaining({
        player: expect.objectContaining({ id: "staff", isStaff: true }),
        roomUrl: "https://play.example.com/~/maps/town.wam",
      }),
      command: {
        do: "face",
        ids: ["placed:one"],
        revisions: { "placed:one": 2 },
        at: { x: 96, y: -15 },
      },
    },
  ]);
});

it("rejects malformed facing targets before asking the game server", async () => {
  for (const at of [
    undefined,
    { x: -1, y: 0 },
    { x: 0, y: -17 },
    { x: 100_000, y: 0 },
    { x: 0, y: 100_000 },
    { x: null, y: 0 },
    { x: "32", y: 0 },
    { x: 32, y: 0, z: 1 },
  ])
    expect((await face(at)).statusCode).toBe(409);
  expect(state.calls).toEqual([]);
});

it("refuses players and preserves the game server's refusal", async () => {
  expect((await face({ x: 96, y: 32 }, true)).statusCode).toBe(403);
  expect(state.calls).toEqual([]);
  state.refused = true;
  const response = await face({ x: 96, y: 32 });
  expect(response.statusCode).toBe(409);
  expect(response.json().message).toBe("A figure changed. Check your selection.");
});
