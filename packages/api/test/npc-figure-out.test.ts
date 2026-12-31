import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import type { Session } from "../src/game/game.ts";
import { loadConfig } from "../src/config.ts";
import { registerNpcRoutes } from "../src/routes/npc.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const state = vi.hoisted(() => ({
  figure: null as any,
  commands: [] as any[],
  order: [] as string[],
  commitFails: false,
  takeDuringCommit: false,
}));
vi.mock("../src/figures.ts", () => ({
  placedNpcSources: async () => ({ npcIds: new Set(), characterIds: new Set() }),
  createFigures: () => ({ in: async () => [{ playerId: "staff", x: 64, y: 80 }] }),
  placedForSession: async (_config: unknown, _db: unknown, session: Session, command: any) => {
    state.commands.push(command);
    state.order.push(command.do);
    if (command.do === "step out") {
      if (
        state.figure?.revision !== command.revisions[state.figure.id] ||
        state.figure?.steppedInBy !== session.player.id ||
        state.figure?.ownerId !== session.player.id
      ) {
        return {
          ok: false,
          why: "The figure changed.",
          figures: state.figure ? [structuredClone(state.figure)] : [],
        };
      }
      if (!command.leave) state.figure = null;
    }
    return { ok: true, figures: state.figure ? [structuredClone(state.figure)] : [] };
  },
}));
vi.mock("../src/npc-parts.ts", async (original) => ({
  ...(await original<typeof import("../src/npc-parts.ts")>()),
  stepOut: async (
    _db: unknown,
    _player: string,
    _rules: unknown,
    beforeCommit?: () => Promise<void>,
  ) => {
    state.order.push("db work");
    await beforeCommit?.();
    if (state.takeDuringCommit) {
      state.figure.ownerId = "other staff";
      state.figure.steppedInBy = null;
      state.figure.revision++;
    }
    if (state.commitFails) throw new Error("COMMIT failed");
    state.order.push("db commit");
    return { name: "Own character", roomPath: "/~/maps/town.wam" };
  },
}));

let app: FastifyInstance;
beforeEach(async () => {
  state.figure = {
    id: "placed:one",
    ownerId: "staff",
    steppedInBy: "staff",
    revision: 3,
    at: { x: 64, y: 80 },
  };
  state.commands = [];
  state.order = [];
  state.commitFails = false;
  state.takeDuringCommit = false;
  const config = loadConfig({
    ...TEST_REQUIRED_SECRETS,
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
      resolveSession: async () => ({
        player: { id: "staff", authentikSub: "staff", isStaff: true, isGm: false },
        roomId: "maps/town.wam",
        roomUrl: "https://play.example.com/~/maps/town.wam",
      }),
      game: {},
    },
  );
  await app.ready();
});
afterEach(async () => app.close());
const takeOut = () =>
  app.inject({ method: "POST", url: "/chat/npc/out", payload: { leavePlaced: false } });

it("keeps the suspended figure when ending the play fails to commit", async () => {
  state.commitFails = true;
  const before = structuredClone(state.figure);
  expect((await takeOut()).statusCode).toBe(500);
  expect(state.figure).toEqual(before);
  expect(state.commands.map(({ do: action }) => action)).toEqual(["list"]);
});
it("takes the figure out only after the play commits", async () => {
  expect((await takeOut()).statusCode).toBe(200);
  expect(state.order).toEqual(["list", "db work", "db commit", "step out"]);
  expect(state.figure).toBeNull();
});
it("keeps a figure another member of staff took over during the commit", async () => {
  state.takeDuringCommit = true;
  expect((await takeOut()).statusCode).toBe(200);
  expect(state.figure).toMatchObject({ ownerId: "other staff", steppedInBy: null, revision: 4 });
  expect(state.commands.at(-1)).toMatchObject({
    do: "step out",
    revisions: { "placed:one": 3 },
    leave: false,
  });
});
