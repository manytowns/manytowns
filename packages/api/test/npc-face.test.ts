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
    PLAY_URL: "https://play.example.com/",
    ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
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

it.each([
  ["GET", "/chat/npc/figures.json", "x-room-token"],
  ["POST", "/chat/npc/figures", "x-room-token, content-type"],
] as const)("lets only the play origin use %s %s from the map", async (method, url, headers) => {
  const play = "https://play.example.com";
  for (const origin of [
    play,
    "null",
    "https://other.example.com",
    "https://play.example.com.evil.example",
  ]) {
    const preflight = await app.inject({
      method: "OPTIONS",
      url,
      headers: {
        origin,
        "access-control-request-method": method,
        "access-control-request-headers": headers,
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe(
      origin === play ? play : undefined,
    );
    if (origin === play) {
      expect(preflight.headers["access-control-max-age"]).toBe("600");
      expect(preflight.headers["access-control-allow-methods"]).toBe(method);
      expect(preflight.headers["access-control-allow-headers"]).toBe(headers);
    } else {
      expect(preflight.headers).not.toHaveProperty("access-control-allow-methods");
      expect(preflight.headers).not.toHaveProperty("access-control-allow-headers");
    }
    const denied = await app.inject({
      method,
      url,
      headers: { origin, "x-test-player": "player" },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["access-control-allow-origin"]).toBe(origin === play ? play : undefined);
    expect(denied.headers["cache-control"]).toBe("private, no-store");
  }
  expect(state.calls).toEqual([]);
  const allowed = await app.inject({
    method,
    url,
    headers: { origin: play },
    ...(method === "POST"
      ? {
          payload: {
            do: "face",
            ids: ["placed:one"],
            revisions: { "placed:one": 1 },
            at: { x: 96, y: 32 },
          },
        }
      : {}),
  });
  expect(allowed.statusCode).toBe(200);
  expect(allowed.headers["access-control-allow-origin"]).toBe(play);
});
