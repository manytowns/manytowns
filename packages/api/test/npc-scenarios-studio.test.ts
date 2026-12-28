/**
 * The scenario studio's first api-side tests. It shipped untested across three
 * modules; these pin the surfaces the production rehearsal proved staff need —
 * the delete control the route always had but no page reached, the say-radius
 * vocabulary the builder supports, and the dead-end back links a refusal used
 * to leave staff on.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { npcRuntimeAppearanceReturnHref } from "../src/npc-runtime-return.ts";
import {
  renderNpcScenarioEditorPage,
  renderNpcScenariosPage,
} from "../src/routes/manager/npc-scenarios-page.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";

const TEST_DB = "platform_test_npc_scenarios_studio";
const GM_EMAIL = "scenario-studio-gm@example.test";
const GM_SUB = "scenario-studio-gm-sub";
const ROOM_PATH = "/~/maps/millbrook.wam";

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  APP_EXTERNAL_URL: "https://app.example.test",
  PLAY_URL: "https://play.example.test",
  PUBLIC_MAP_STORAGE_URL: "https://play.example.test/map-storage",
  PLATFORM_ADMIN_EMAILS: GM_EMAIL,
} as NodeJS.ProcessEnv);

const gmHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": GM_SUB,
  "x-authentik-email": GM_EMAIL,
  "x-authentik-username": "scenario-studio-gm",
  origin: config.appExternalUrl,
};

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;
let gmPlayerId: string;

const STUDIO_DOCUMENT = {
  version: 1,
  name: "Studio Fixture",
  actor: "Studio Fixture",
  loop: false,
  steps: [{ type: "say", message: "A line.", radiusPx: 160 }],
};

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  app = buildApp({ config, db });
  await app.ready();
  const [gm] = await db
    .insert(schema.players)
    .values({
      authentikSub: GM_SUB,
      email: GM_EMAIL,
      displayName: "Studio GM",
      isStaff: true,
      isGm: true,
    })
    .returning();
  gmPlayerId = gm!.id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

async function seedScenario(key: string, document: unknown = STUDIO_DOCUMENT) {
  await db.insert(schema.npcScenarios).values({
    key,
    name: key,
    roomPath: ROOM_PATH,
    document: document as typeof STUDIO_DOCUMENT,
    authoredByPlayerId: gmPlayerId,
  });
}

function postDelete(key: string, confirm: string) {
  return app.inject({
    method: "POST",
    url: `/manager/npc-scenarios/${key}/delete`,
    headers: { ...gmHeaders, "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ confirm }).toString(),
  });
}

describe("scenario studio pages", () => {
  it("should offer a delete control gated on the typed key", () => {
    const html = renderNpcScenariosPage([
      {
        key: "lamplight-crier",
        name: "Lamplight Crier",
        roomPath: ROOM_PATH,
        enabled: true,
        stepCount: 7,
        updatedAt: new Date("2026-08-24T04:00:00.000Z"),
      },
    ]);
    expect(html).toContain('action="/manager/npc-scenarios/lamplight-crier/delete"');
    expect(html).toContain("Type <code>lamplight-crier</code>");
    // The distinction staff must not have to guess at.
    expect(html).toContain("Withdrawing keeps the scenario");
  });

  it("should publish the builder's own radius vocabulary to the editor", () => {
    const html = renderNpcScenarioEditorPage({
      draft: { key: null, name: "", roomPath: ROOM_PATH, loop: false, stepsJson: "[]" },
      rooms: [{ id: "room-1", path: "maps/millbrook.wam" }],
    });
    // Derived from STUDIO_SAY_RADII, never hand-written: a builder that gained
    // a fourth range would otherwise leave the studio silently unable to emit it.
    expect(html).toContain('var RADII=["near","normal","far"]');
    expect(html).toContain("How far this carries");
  });
});

describe("scenario editor round-trip", () => {
  /**
   * The editor rebuilds its working set from the stored document and REFUSES
   * anything the studio vocabulary cannot express, because a best guess would
   * rewrite the step on the next save. A passer-by wait is the crier's whole
   * cadence, so a hydration gap here would silently turn its zone back into a
   * timer the first time a staffer opened it.
   */
  it("should reopen a passer-by wait instead of refusing the scenario", async () => {
    await seedScenario("zone-round-trip", {
      version: 1,
      name: "Zone Round Trip",
      actor: "Zone Round Trip",
      loop: true,
      steps: [
        {
          type: "wait-for-zone-entry",
          zone: { x: 34, y: 49, w: 4, h: 5 },
          timeoutMs: 900_000,
          onTimeout: "continue",
        },
        { type: "say", message: "A line.", radiusPx: 160 },
      ],
    });

    const response = await app.inject({
      method: "GET",
      url: "/manager/npc-scenarios/zone-round-trip/edit",
      headers: gmHeaders,
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("Scenario cannot be edited here");
    expect(response.body).toContain(
      "{&quot;type&quot;:&quot;wait-for-passerby&quot;,&quot;x&quot;:34,&quot;y&quot;:49," +
        "&quot;w&quot;:4,&quot;h&quot;:5}",
    );
  });

  it("should still refuse a step the studio genuinely cannot express", async () => {
    await seedScenario("hold-round-trip", {
      version: 1,
      name: "Hold Round Trip",
      actor: "Hold Round Trip",
      loop: false,
      steps: [{ type: "hold" }],
    });

    const response = await app.inject({
      method: "GET",
      url: "/manager/npc-scenarios/hold-round-trip/edit",
      headers: gmHeaders,
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("Scenario cannot be edited here");
  });

  it("should save a passer-by zone the editor posts back", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/manager/npc-scenarios",
      headers: { ...gmHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Zone Save",
        roomPath: ROOM_PATH,
        loop: "1",
        stepsJson: JSON.stringify([{ type: "wait-for-passerby", x: 34, y: 49, w: 4, h: 5 }]),
      }).toString(),
    });

    expect(response.statusCode).toBe(303);
    const [row] = await db
      .select({ document: schema.npcScenarios.document })
      .from(schema.npcScenarios)
      .where(eq(schema.npcScenarios.key, "zone-save"));
    expect((row!.document as { steps: unknown[] }).steps[0]).toEqual({
      type: "wait-for-zone-entry",
      zone: { x: 34, y: 49, w: 4, h: 5 },
      timeoutMs: 900_000,
      onTimeout: "continue",
    });
  });

  it("should save a lamplighter and open it again as it was written", async () => {
    const steps = [
      { type: "walk", x: 38, y: 30 },
      { type: "look-after-lamps", lighting: "Light's going.", dousing: "" },
    ];
    const saved = await app.inject({
      method: "POST",
      url: "/manager/npc-scenarios",
      headers: { ...gmHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        name: "Lamplighter",
        roomPath: ROOM_PATH,
        stepsJson: JSON.stringify(steps),
      }).toString(),
    });
    expect(saved.statusCode).toBe(303);

    const opened = await app.inject({
      method: "GET",
      url: "/manager/npc-scenarios/lamplighter/edit",
      headers: gmHeaders,
    });
    expect(opened.statusCode).toBe(200);
    expect(opened.body).toContain(
      JSON.stringify(steps).replaceAll('"', "&quot;").replaceAll("'", "&#39;"),
    );
  });
});

describe("scenario delete route", () => {
  it("should refuse without the typed key and offer a way back", async () => {
    await seedScenario("delete-needs-confirm");
    const response = await postDelete("delete-needs-confirm", "wrong");
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain("Back to Scenarios");
    const rows = await db
      .select({ key: schema.npcScenarios.key })
      .from(schema.npcScenarios)
      .where(eq(schema.npcScenarios.key, "delete-needs-confirm"));
    expect(rows).toHaveLength(1);
  });

  it("should delete an unbound scenario and return to the list", async () => {
    await seedScenario("delete-unbound");
    const response = await postDelete("delete-unbound", "delete-unbound");
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe("/manager/npc-scenarios");
    const rows = await db
      .select({ key: schema.npcScenarios.key })
      .from(schema.npcScenarios)
      .where(eq(schema.npcScenarios.key, "delete-unbound"));
    expect(rows).toHaveLength(0);
  });

  it("should refuse while a cast member is bound, without stranding the staffer", async () => {
    await seedScenario("delete-in-use");
    const [npcPlayer] = await db
      .insert(schema.players)
      .values({
        authentikSub: "studio-bound-npc-sub",
        email: "studio-bound-npc@example.test",
        displayName: "Bound NPC",
        isNpc: true,
      })
      .returning();
    const [character] = await db
      .insert(schema.characters)
      .values({ playerId: npcPlayer!.id, name: "Bound character" })
      .returning();
    await db.insert(schema.npcRuntimes).values({
      key: "studio-bound-runtime",
      displayName: "Bound runtime",
      playerId: npcPlayer!.id,
      characterId: character!.id,
      roomPath: ROOM_PATH,
      scenarioKey: "delete-in-use",
    });

    const response = await postDelete("delete-in-use", "delete-in-use");
    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("1 cast member is bound");
    // The old back link pointed at the editor, which cannot open a scenario
    // outside the studio vocabulary — exactly when delete is reached for.
    expect(response.body).toContain("Back to Scenarios");
    expect(response.body).not.toContain("/delete-in-use/edit");
  });
});

describe("npcRuntimeAppearanceReturnHref", () => {
  it("should send a cast member's dressing back to its own page", async () => {
    const [npcPlayer] = await db
      .insert(schema.players)
      .values({
        authentikSub: "studio-return-npc-sub",
        email: "studio-return-npc@example.test",
        displayName: "Return NPC",
        isNpc: true,
      })
      .returning();
    const [character] = await db
      .insert(schema.characters)
      .values({ playerId: npcPlayer!.id, name: "Return character" })
      .returning();
    await db.insert(schema.npcRuntimes).values({
      key: "return-runtime",
      displayName: "Return runtime",
      playerId: npcPlayer!.id,
      characterId: character!.id,
      roomPath: ROOM_PATH,
      scenarioKey: "wick-gate",
    });

    expect(await npcRuntimeAppearanceReturnHref(db, character!.id)).toBe(
      "/manager/npc-runtimes/return-runtime",
    );
  });

  it("should return null for an ordinary player's character so the caller keeps its fallback", async () => {
    const [player] = await db
      .insert(schema.players)
      .values({
        authentikSub: "studio-return-human-sub",
        email: "studio-return-human@example.test",
        displayName: "Human",
      })
      .returning();
    const [character] = await db
      .insert(schema.characters)
      .values({ playerId: player!.id, name: "Human character" })
      .returning();
    expect(await npcRuntimeAppearanceReturnHref(db, character!.id)).toBeNull();
  });
});
