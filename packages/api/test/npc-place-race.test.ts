import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Db } from "@manytowns/db";
import type { Session } from "../src/game/game.ts";
import { loadConfig } from "../src/config.ts";
import { NpcError } from "../src/npc-error.ts";
import { registerNpcRoutes } from "../src/routes/npc.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const state = vi.hoisted(() => ({
  active: false,
  figure: null as any,
  bodyChecks: 0,
  partChecks: 0,
  reservedNpcIds: [] as string[],
  reservedCharacterIds: [] as string[],
  places: 1,
  bodyWait: Promise.resolve(),
  inWait: Promise.resolve(),
  bodyStarted: () => {},
  inStarted: () => {},
}));
vi.mock("../src/figures.ts", () => ({
  placedNpcSources: async () => ({
    npcIds: new Set([...state.reservedNpcIds, ...(state.figure ? [state.figure.npcId] : [])]),
    characterIds: new Set(state.reservedCharacterIds),
  }),
  createFigures: () => ({ in: async () => [{ playerId: "staff", x: 64, y: 80 }] }),
  placedForSession: async (_config: unknown, _db: unknown, session: Session, command: any) => {
    if (command.do === "place")
      state.figure = {
        ...command,
        id: "placed:one",
        ownerId: session.player.id,
        steppedInBy: null,
        revision: 1,
      };
    if (command.do === "step in") state.figure.steppedInBy = session.player.id;
    return {
      ok: true,
      figures: state.figure ? [structuredClone(state.figure)] : [],
      createdIds: ["placed:one"],
    };
  },
}));
vi.mock("../src/npc-parts.ts", async (original) => ({
  ...(await original<typeof import("../src/npc-parts.ts")>()),
  findPart: async (_db: unknown, _rules: unknown, _player: unknown, npcId: string) => {
    state.partChecks++;
    return { part: { id: npcId, places: state.places, characterId: "body", runtimeId: "runtime" } };
  },
  bodyToPlace: async (_db: unknown, _rules: unknown, _player: unknown, npcId: string) => {
    state.bodyChecks++;
    if (state.active) throw new NpcError("Somebody is playing them now.");
    state.bodyStarted();
    await state.bodyWait;
    return { npcId, characterId: "body", name: "Cook", single: true };
  },
  npcPictures: () => async () => new Map([["body", "https://example.com/cook.png"]]),
  npcAnswer: async () => ({ npcs: [] }),
  stepIn: async () => {
    state.inStarted();
    await state.inWait;
    state.active = true;
    return { name: "Cook", roomPath: "/~/maps/town.wam", playId: "play" };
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
const npc = "abcdefab-0000-4000-8000-000000000001";
beforeEach(async () => {
  state.active = false;
  state.figure = null;
  state.bodyChecks = 0;
  state.partChecks = 0;
  state.reservedNpcIds = [];
  state.reservedCharacterIds = [];
  state.places = 1;
  state.bodyWait = Promise.resolve();
  state.inWait = Promise.resolve();
  state.bodyStarted = () => {};
  state.inStarted = () => {};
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
      resolveSession: async (request) => {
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
const place = (other = false) =>
  app.inject({
    method: "POST",
    url: "/chat/npc/place",
    payload: { npc, at: { x: 64, y: 80 } },
    headers: other ? { "x-test-player": "other" } : {},
  });
const enter = (other = false) =>
  app.inject({
    method: "POST",
    url: "/chat/npc/in",
    payload: { npc: other ? npc.toUpperCase() : npc },
    headers: other ? { "x-test-player": "other" } : {},
  });

it("finishes placement before another staff member checks whether the NPC can be played", async () => {
  const checked = latch();
  const finish = latch();
  state.bodyStarted = checked.open;
  state.bodyWait = finish.promise;
  const placing = place().then((reply) => reply);
  await checked.promise;
  const stepping = enter(true).then((reply) => reply);
  try {
    await new Promise<void>((done) => setImmediate(done));
    expect(state.partChecks).toBe(0);
  } finally {
    finish.open();
  }
  expect((await placing).statusCode).toBe(200);
  expect((await stepping).statusCode).toBe(409);
  expect(state.active).toBe(false);
  expect(state.figure).toMatchObject({ npcId: npc });
});

it("finishes a new play before another staff member checks whether the NPC can be placed", async () => {
  const checked = latch();
  const commit = latch();
  state.inStarted = checked.open;
  state.inWait = commit.promise;
  const stepping = enter().then((reply) => reply);
  await checked.promise;
  const placing = place(true).then((reply) => reply);
  try {
    await new Promise<void>((done) => setImmediate(done));
    expect(state.bodyChecks).toBe(0);
  } finally {
    commit.open();
  }
  expect((await stepping).statusCode).toBe(200);
  expect((await placing).statusCode).toBe(409);
  expect(state.active).toBe(true);
  expect(state.figure).toBeNull();
});

it("uses the same NPC queue when staff step into a placed figure", async () => {
  state.figure = {
    id: "placed:one",
    npcId: npc,
    characterId: "body",
    name: "Cook",
    ownerId: "staff",
    steppedInBy: null,
    revision: 1,
    at: { x: 64, y: 80 },
  };
  const checked = latch();
  const commit = latch();
  state.inStarted = checked.open;
  state.inWait = commit.promise;
  const stepping = app
    .inject({
      method: "POST",
      url: "/chat/npc/figure/in",
      payload: { id: "placed:one", revision: 1 },
    })
    .then((reply) => reply);
  await checked.promise;
  const placing = place(true).then((reply) => reply);
  try {
    await new Promise<void>((done) => setImmediate(done));
    expect(state.bodyChecks).toBe(0);
  } finally {
    commit.open();
  }
  expect((await stepping).statusCode).toBe(200);
  expect((await placing).statusCode).toBe(409);
  expect(state.figure.steppedInBy).toBe("staff");
});

it.each(["npc", "character"])(
  "refuses a fixed NPC reserved by %s in another room without revealing that room",
  async (by) => {
    if (by === "npc") state.reservedNpcIds = [npc];
    else state.reservedCharacterIds = ["body"];
    // The verified room's list is empty; the reservation belongs to another room.
    expect(state.figure).toBeNull();
    const reply = await enter(true);
    expect(reply.statusCode).toBe(409);
    expect(reply.json().message).toBe("That NPC is busy. Choose another.");
    expect(state.active).toBe(false);
  },
);

it("keeps normal one-body play for a multi-place kind reserved in another room", async () => {
  state.places = 8;
  state.reservedNpcIds = [npc];
  const reply = await enter(true);
  expect(reply.statusCode).toBe(200);
  expect(state.active).toBe(true);
});
