import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import type { Session } from "../src/game/game.ts";
import { loadConfig } from "../src/config.ts";
import { registerNpcRoutes } from "../src/routes/npc.ts";
import { FIGURE_LIMITS } from "../../../rpgjs/src/shared/placed-figures.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const state = vi.hoisted(() => ({
  figure: null as any,
  active: false,
  commands: [] as string[],
  herePlayers: [] as string[],
  inCount: 0,
  endedPlayIds: [] as string[],
  inWait: Promise.resolve(),
  hereWait: Promise.resolve(),
  inStarted: () => {},
  hereStarted: () => {},
  heartbeatSigned: () => {},
}));
vi.mock("../src/figures.ts", () => ({
  placedNpcSources: async () => ({ npcIds: new Set(), characterIds: new Set() }),
  createFigures: () => ({ in: async () => [{ playerId: "staff", x: 64, y: 80 }] }),
  placedForSession: async (_config: unknown, _db: unknown, session: Session, command: any) => {
    state.commands.push(command.do);
    if (command.do === "step in") {
      state.figure.steppedInBy = session.player.id;
      state.figure.revision++;
    }
    if (command.do === "step out") {
      state.figure.steppedInBy = null;
      state.figure.revision++;
    }
    return { ok: true, figures: state.figure ? [structuredClone(state.figure)] : [] };
  },
}));
vi.mock("../src/npc-parts.ts", async (original) => ({
  ...(await original<typeof import("../src/npc-parts.ts")>()),
  stepIn: async () => {
    state.inCount++;
    state.inStarted();
    await state.inWait;
    state.active = true;
    return { name: "Cook", roomPath: "/~/maps/town.wam", playId: "new-play" };
  },
  npcHere: async (_db: unknown, _rules: unknown, player: { id: string }) => {
    const playing =
      state.active && player.id === "staff" ? { id: "play", npc: "npc", name: "Cook" } : null;
    state.herePlayers.push(player.id);
    state.hereStarted();
    await state.hereWait;
    return {
      isStaff: true,
      playing,
      turn: null,
      arrive: null,
      told: null,
      assigned: [],
      isGameOn: false,
    };
  },
}));
vi.mock("../src/npc-plays.ts", async (original) => ({
  ...(await original<typeof import("../src/npc-plays.ts")>()),
  endPlays: async (
    _tx: unknown,
    _players: string[],
    _why: string,
    _tell: unknown,
    playId: string,
  ) => {
    state.endedPlayIds.push(playId);
    state.active = false;
  },
}));

function latch() {
  let open!: () => void;
  return {
    promise: new Promise<void>((done) => {
      open = done;
    }),
    open: () => open(),
  };
}
let app: FastifyInstance;
const figureId = "placed:one";
beforeEach(async () => {
  state.figure = {
    id: figureId,
    npcId: "00000000-0000-4000-8000-000000000001",
    characterId: "body",
    name: "Cook",
    at: { x: 160, y: 192 },
    ownerId: "staff",
    revision: 1,
    steppedInBy: null,
  };
  state.active = false;
  state.commands = [];
  state.herePlayers = [];
  state.inCount = 0;
  state.endedPlayIds = [];
  state.inWait = Promise.resolve();
  state.hereWait = Promise.resolve();
  state.inStarted = () => {};
  state.hereStarted = () => {};
  state.heartbeatSigned = () => {};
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
    { transaction: async (work: (tx: unknown) => Promise<unknown>) => work({}) } as unknown as Db,
    {
      resolveSession: async (request) => {
        if (request.url.endsWith("/here")) state.heartbeatSigned();
        const id = request.headers["x-test-player"] === "other" ? "other" : "staff";
        return {
          player: { id, authentikSub: id, isStaff: true, isGm: false },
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
const enter = () =>
  app.inject({
    method: "POST",
    url: "/chat/npc/figure/in",
    payload: { id: figureId, revision: 1 },
  });
const here = (other = false) =>
  app.inject({
    method: "POST",
    url: "/chat/npc/here",
    payload: {},
    headers: other ? { "x-test-player": "other" } : {},
  });

it("waits for step-in before the same player's heartbeat checks a suspended figure", async () => {
  const entered = latch();
  const commit = latch();
  const signed = latch();
  state.inStarted = entered.open;
  state.inWait = commit.promise;
  state.heartbeatSigned = signed.open;
  const stepping = enter().then((reply) => reply);
  await entered.promise;
  const heartbeat = here().then((reply) => reply);
  await signed.promise;
  await new Promise<void>((done) => setImmediate(done));
  expect(state.herePlayers).toEqual([]);
  expect((await here(true)).statusCode).toBe(200);
  expect(state.herePlayers).toEqual(["other"]);
  commit.open();
  expect((await stepping).statusCode).toBe(200);
  expect((await heartbeat).json()).toMatchObject({
    playingPlaced: figureId,
    playing: { name: "Cook" },
  });
  expect(state.figure.steppedInBy).toBe("staff");
  expect(state.commands).not.toContain("step out");
});

it("finishes an older heartbeat before starting step-in, so its snapshot cannot become stale", async () => {
  const started = latch();
  const finish = latch();
  state.hereStarted = started.open;
  state.hereWait = finish.promise;
  const heartbeat = here().then((reply) => reply);
  await started.promise;
  const stepping = enter().then((reply) => reply);
  await new Promise<void>((done) => setImmediate(done));
  expect(state.inCount).toBe(0);
  finish.open();
  expect((await heartbeat).json()).toMatchObject({ playing: null, playingPlaced: null });
  expect((await stepping).statusCode).toBe(200);
  expect(state.figure.steppedInBy).toBe("staff");
  expect(state.commands).not.toContain("step out");
});

it("gives a plain limit before forwarding a group that is too large", async () => {
  const reply = await app.inject({
    method: "POST",
    url: "/chat/npc/place",
    payload: {
      npc: "00000000-0000-4000-8000-000000000001",
      count: FIGURE_LIMITS.owner + 1,
      at: { x: 64, y: 80 },
    },
  });
  expect(reply.statusCode).toBe(409);
  expect(reply.json().message).toBe(`You can have ${FIGURE_LIMITS.owner} figures at once.`);
  expect(state.commands).toEqual([]);
});

it.each(["take", "remove"])(
  "ends the new play if another staff member can %s its source during step-in",
  async (action) => {
    const started = latch();
    const commit = latch();
    state.inStarted = started.open;
    state.inWait = commit.promise;
    const stepping = enter().then((reply) => reply);
    await started.promise;
    if (action === "take") {
      state.figure.ownerId = "other";
      state.figure.steppedInBy = null;
      state.figure.revision++;
    } else {
      state.figure = null;
    }
    commit.open();
    const reply = await stepping;
    expect(reply.statusCode).toBe(409);
    expect(reply.json().message).toBe("That figure was taken or removed. Choose another.");
    expect(state.active).toBe(false);
    expect(state.endedPlayIds).toEqual(["new-play"]);
    expect(state.commands).not.toContain("step out");
    if (action === "take") expect(state.figure.ownerId).toBe("other");
    else expect(state.figure).toBeNull();
  },
);
