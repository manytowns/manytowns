import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseUrl, schema } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import { describeGround } from "../src/routes/manager/npc-builder-data.ts";
import { renderNpcBuilderPage } from "../src/routes/manager/npc-builder-page.ts";
import { registerNpcBuilderRoutes } from "../src/routes/manager/npc-builder-routes.ts";
import type {
  NpcRuntimeAdminService,
  NpcRuntimeCreateInput,
  NpcRuntimeCreateResult,
} from "../src/routes/manager/npc-runtimes.ts";
import { createNpcScenarioAdminService } from "../src/routes/manager/npc-scenarios.ts";
import { renderNpcScenarioEditorPage } from "../src/routes/manager/npc-scenarios-page.ts";
import { renderNpcSummonPage } from "../src/routes/manager/npc-summon-page.ts";
import { TEST_ADMIN_API_TOKEN, TEST_REQUIRED_SECRETS } from "./internal-secret-fixture.ts";

const TEST_DB = "platform_test_npc_builder";
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  APP_EXTERNAL_URL: "https://app.example.test",
  PLAY_URL: "https://play.example.test",
  START_ROOM_URL: "/~/maps/millbrook.wam",
} as NodeJS.ProcessEnv);
const STEPS = [
  { type: "walk", x: 4, y: 5 },
  { type: "wait-for-passerby", x: 2, y: 3, w: 5, h: 5 },
  { type: "say", message: "Mind the mud.", radius: "normal" },
];

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let gm: { id: string; isGm: boolean };

beforeAll(async () => {
  adminPool = new pg.Pool({ connectionString: databaseUrl() });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const url = new URL(databaseUrl());
  url.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: url.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  const [player] = await db
    .insert(schema.players)
    .values({ authentikSub: "gm", email: "gm@example.test", displayName: "GM", isGm: true })
    .returning();
  gm = { id: player!.id, isGm: true };
  const [world] = await db
    .insert(schema.worlds)
    .values({ slug: "builder-world", name: "Builder world" })
    .returning();
  await db.insert(schema.rooms).values([
    { worldId: world!.id, path: "maps/ashford.wam", name: "Ashford" },
    { worldId: world!.id, path: "maps/millbrook.wam", name: "Millbrook" },
  ]);
}, 120_000);

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

beforeEach(async () => {
  await db.delete(schema.npcScenarios);
});

async function builder(
  created: NpcRuntimeCreateResult = { kind: "created", key: "old-marta", characterId: "c" },
  actor = gm,
) {
  const cast: Record<string, unknown>[] = [];
  const runtimes = {
    identityCreationAvailable: true,
    listRuntimes: vi.fn(async () => cast),
    createNpc: vi.fn(async (_input: NpcRuntimeCreateInput, _actor: string) => created),
    setEnabled: vi.fn(async () => true),
    setScheduleWindow: vi.fn(async () => true),
  };
  const scenarios = createNpcScenarioAdminService(db);
  const app = Fastify();
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );
  registerNpcBuilderRoutes(
    app,
    config,
    db,
    runtimes as unknown as NpcRuntimeAdminService,
    scenarios,
    () => actor,
  );
  const post = (url: string, form: Record<string, string>) =>
    app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Old Marta",
        roomPath: "maps/millbrook.wam",
        stepsJson: JSON.stringify(STEPS),
        when: "always",
        duty: "town",
        ...form,
      }).toString(),
    });
  return { app, cast, post, runtimes, scenarios };
}

describe("the NPC builder", () => {
  it("opens on the room it was asked for, else where newcomers arrive", async () => {
    const { app } = await builder();
    const asked = await app.inject({ url: "/npc-builder?room=/~/maps/ashford.wam" });
    expect(asked.body).toContain('<option value="maps/ashford.wam" selected>Ashford</option>');
    const plain = await app.inject({ url: "/npc-builder" });
    expect(plain.body).toContain('<option value="maps/millbrook.wam" selected>Millbrook</option>');
  });

  it("starts them at the spot picked on the Maps page, in the room it was picked in", async () => {
    const { app } = await builder();
    const spotIn = async (query: string) => {
      const { body } = await app.inject({ url: `/npc-builder?${query}` });
      return JSON.parse(/id="nb-data">(.*?)<\/script>/su.exec(body)![1]!).at;
    };
    expect(await spotIn("room=maps/ashford.wam&at=12,7")).toEqual({ x: 12, y: 7 });
    expect(await spotIn("room=maps/gone.wam&at=12,7")).toBeUndefined();
    expect(await spotIn("room=maps/ashford.wam&at=here")).toBeUndefined();
    expect(await spotIn("room=maps/ashford.wam")).toBeUndefined();
  });

  it("makes the routine and the NPC, and puts them in town, in one go", async () => {
    const { post, runtimes, scenarios } = await builder();
    const response = await post("/npc-builder", {
      when: "daily",
      startTime: "18:00",
      endTime: "23:00",
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npc-runtimes/old-marta?created=town");
    expect(await scenarios.findScenario("old-marta")).toMatchObject({
      enabled: true,
      roomPath: "/~/maps/millbrook.wam",
      document: { loop: true, actor: "Old Marta" },
    });
    expect(runtimes.createNpc).toHaveBeenCalledExactlyOnceWith(
      {
        displayName: "Old Marta",
        roomPath: "/~/maps/millbrook.wam",
        scenarioKey: "old-marta",
        scheduleWindow: { kind: "daily", startTime: "18:00", endTime: "23:00" },
        requireAudience: true,
        speechGapSeconds: null,
        startOffsetSeconds: null,
      },
      gm.id,
    );
    expect(runtimes.setEnabled).toHaveBeenCalledExactlyOnceWith("old-marta", true);
  });

  it("keeps somebody out of sight when asked, and takes the next free routine key", async () => {
    const { post, runtimes, scenarios } = await builder();
    await post("/npc-builder", { duty: "offstage" });
    await post("/npc-builder", { duty: "offstage" });
    expect(runtimes.setEnabled).not.toHaveBeenCalled();
    expect(await scenarios.findScenario("old-marta-2")).toMatchObject({ name: "Old Marta" });
  });

  it("leaves no routine behind when the NPC can't be made, and keeps the typing", async () => {
    const { post, scenarios } = await builder({ kind: "duplicate-display-name" });
    const response = await post("/npc-builder", {});
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("Somebody already has that name");
    expect(response.body).toContain("Mind the mud.");
    expect(await scenarios.listScenarios()).toEqual([]);
  });

  it("refuses a routine that would spin on the spot", async () => {
    const { post, runtimes } = await builder();
    const response = await post("/npc-builder", {
      stepsJson: JSON.stringify([STEPS[0], STEPS[2]]),
    });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("never stop to breathe");
    expect(runtimes.createNpc).not.toHaveBeenCalled();
  });

  it("changes what somebody does without touching a one-off window", async () => {
    const { app, cast, post, runtimes, scenarios } = await builder();
    await post("/npc-builder", {});
    cast.push({
      key: "old-marta",
      displayName: "Old Marta",
      scenarioKey: "old-marta",
      enabled: true,
      scheduleWindow: { startsAt: "2026-12-24T20:00:00Z", endsAt: "2026-12-24T23:00:00Z" },
    });
    const page = await app.inject({ url: "/npc-builder/old-marta" });
    expect(page.body).toContain("What Old Marta does");
    expect(page.body).toContain('value="dates" checked');
    const saved = await post("/npc-builder/old-marta", {
      when: "dates",
      stepsJson: JSON.stringify([STEPS[0], { type: "wait", seconds: 60 }]),
    });
    expect(saved.headers.location).toBe("/manager/npc-runtimes/old-marta?routineSaved=1");
    expect((await scenarios.findScenario("old-marta"))?.document.steps).toMatchObject([
      { type: "move", x: 4, y: 5 },
      { type: "wait", durationMs: 60_000 },
    ]);
    expect(runtimes.setScheduleWindow).not.toHaveBeenCalled();
  });

  it("is for GMs, and says when it cannot show a routine", async () => {
    const player = await builder(undefined, { ...gm, isGm: false });
    expect((await player.app.inject({ url: "/npc-builder" })).statusCode).toBe(403);
    expect((await player.post("/npc-builder", {})).statusCode).toBe(403);
    expect(player.runtimes.createNpc).not.toHaveBeenCalled();
    const { app, cast } = await builder();
    cast.push({ key: "wick", displayName: "Wick", scenarioKey: "wick-gate" });
    const wick = await app.inject({ url: "/npc-builder/wick" });
    expect(wick.statusCode).toBe(409);
    expect(wick.body).toContain("missing or has steps this page can&#39;t show");
  });
});

it("the ground says where somebody who came in can walk, and shows placed props", () => {
  const cells = [3, 0, 1, 0, 0, 0, 1, 0];
  const files = {
    wam: {
      areas: [],
      entities: {
        front: { x: 0, y: 32, prefabRef: { collectionName: "Yard", id: "crate" } },
        back: { x: 32, y: 0, prefabRef: { collectionName: "Yard", id: "crate" } },
      },
    },
    tiled: {
      width: 4,
      height: 2,
      tilewidth: 32,
      tileheight: 32,
      layers: [
        { type: "tilelayer", name: "start", data: cells.map((cell) => (cell === 3 ? 2 : 0)) },
        { type: "tilelayer", name: "walls", data: cells.map((cell) => (cell === 1 ? 1 : 0)) },
      ],
      tilesets: [
        {
          firstgid: 1,
          tiles: [{ id: 0, properties: [{ name: "collides", type: "bool", value: true }] }],
        },
      ],
    },
    collections: [
      {
        url: "https://play.example.test/yard/props.json",
        file: {
          collectionName: "Yard",
          collection: [{ id: "crate", imagePath: "crate.png", collisionGrid: [[0]] }],
        },
      },
    ],
  };
  expect(describeGround(files)).toEqual({
    cols: 4,
    rows: 2,
    tileWidth: 32,
    walk: "11001100",
    start: { x: 0, y: 0 },
    lamps: [],
    props: [
      { src: "https://play.example.test/yard/crate.png", x: 32, y: 0 },
      { src: "https://play.example.test/yard/crate.png", x: 0, y: 32 },
    ],
  });
});

it("every inline script on the NPC pages parses", () => {
  const room = { id: "r", path: "maps/millbrook.wam", name: "Millbrook", group: "Towns" as const };
  const pages = {
    builder: renderNpcBuilderPage({
      rooms: [room],
      draft: {
        name: "",
        roomPath: room.path,
        steps: [],
        when: "always",
        startTime: "",
        endTime: "",
      },
    }),
    scenario: renderNpcScenarioEditorPage({
      rooms: [room],
      draft: { key: null, name: "", roomPath: "", loop: true, stepsJson: "[]" },
    }),
    summon: renderNpcSummonPage([], { canPossess: true }),
  };
  for (const [name, html] of Object.entries(pages)) {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map((match) => match[1]!);
    expect(scripts.length, name).toBeGreaterThan(0);
    for (const script of scripts) expect(() => new Function(script), name).not.toThrow();
  }
});
