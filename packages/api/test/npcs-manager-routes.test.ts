/**
 * Script-NPC authoring through the production app surface and a migrated
 * Postgres database. This pins the manager gate, form validation, persistence,
 * and the live `/chat/npcs.json` read seam together.
 */
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { signRoomToken } from "../src/room-token.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";
import { fillTestWorld } from "./support/test-world.ts";

const TEST_DB = "platform_test_npcs_manager_routes";
const STAFF_EMAIL = "npc-manager-staff@example.test";
const STAFF_SUB = "npc-manager-staff-sub";
const NONSTAFF_EMAIL = "npc-manager-player@example.test";
const ROOM_PATH = "maps/test/npc-manager-route.wam";
const MANAGED_KEY = "manager-route-guide";

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  APP_EXTERNAL_URL: "https://app.example.test",
  PLAY_URL: "https://play.example.test",
  PUBLIC_MAP_STORAGE_URL: "https://play.example.test/map-storage",
  PLATFORM_ADMIN_EMAILS: STAFF_EMAIL,
} as NodeJS.ProcessEnv);

const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": STAFF_SUB,
  "x-authentik-email": STAFF_EMAIL,
  "x-authentik-username": "npc-manager-staff",
  origin: config.appExternalUrl,
};

const nonStaffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "npc-manager-player-sub",
  "x-authentik-email": NONSTAFF_EMAIL,
  "x-authentik-username": "npc-manager-player",
  origin: config.appExternalUrl,
};

type NpcForm = {
  key: string;
  displayName: string;
  roomPath: string;
  areaName: string;
  lines: string;
  lifecycle: string;
  scheduleKind: string;
  startsAt: string;
  endsAt: string;
  startTime: string;
  endTime: string;
  enabled: string;
};

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;

function npcForm(overrides: Partial<NpcForm> = {}): NpcForm {
  return {
    key: MANAGED_KEY,
    displayName: "Manager Route Guide",
    roomPath: ROOM_PATH,
    areaName: "manager-route-area",
    lines: "The first authored line.\nThe second authored line.",
    lifecycle: "always",
    scheduleKind: "absolute",
    startsAt: "",
    endsAt: "",
    startTime: "",
    endTime: "",
    enabled: "true",
    ...overrides,
  };
}

function form(values: Record<string, string>): string {
  return new URLSearchParams(values).toString();
}

async function npcRowCount(): Promise<number> {
  return (await db.select({ id: schema.npcs.id }).from(schema.npcs)).length;
}

async function postNpc(url: string, values?: Record<string, string>) {
  return app.inject({
    method: "POST",
    url,
    headers: {
      ...staffHeaders,
      ...(values ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(values ? { payload: form(values) } : {}),
  });
}

async function chatNpcs(roomToken: string) {
  const response = await app.inject({
    method: "GET",
    url: "/chat/npcs.json?room=maps%2Fforged-other-room.wam",
    headers: { origin: "null", "x-room-token": roomToken },
  });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    npcs: Array<{
      key: string;
      displayName: string;
      areaName: string;
      lines: Array<{ text: string }>;
    }>;
  };
}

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
  await fillTestWorld(db);
  await db.insert(schema.npcs).values({
    key: "gate-guide",
    displayName: "Gate Guide",
    roomPath: "maps/demo/mainstreet.wam",
    areaName: "gate-guide",
    lines: [{ text: "Open Travel when you are ready to go elsewhere." }],
  });
  app = buildApp({ config, db });
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("script NPC manager routes", () => {
  it("keeps every page and mutation unavailable to anonymous and nonstaff callers", async () => {
    const validPayload = form(npcForm({ key: "auth-boundary-guide" }));
    const deletePayload = form({ confirm: "auth-boundary-guide" });
    const surface = [
      { method: "GET", url: "/manager/npcs" },
      { method: "GET", url: "/manager/npcs/new" },
      { method: "GET", url: "/manager/npcs/auth-boundary-guide/edit" },
      { method: "POST", url: "/manager/npcs", payload: validPayload },
      { method: "POST", url: "/manager/npcs/auth-boundary-guide", payload: validPayload },
      { method: "POST", url: "/manager/npcs/auth-boundary-guide/enable" },
      { method: "POST", url: "/manager/npcs/auth-boundary-guide/disable" },
      {
        method: "POST",
        url: "/manager/npcs/auth-boundary-guide/delete",
        payload: deletePayload,
      },
    ] as const;
    const before = await npcRowCount();

    for (const route of surface) {
      const anonymous = await app.inject({
        ...route,
        headers: {
          origin: config.appExternalUrl,
          ...("payload" in route ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        },
      });
      expect(anonymous.statusCode, `anonymous ${route.method} ${route.url}`).toBe(401);
      expect(anonymous.headers["cache-control"]).toBe("no-store");

      const nonStaff = await app.inject({
        ...route,
        headers: {
          ...nonStaffHeaders,
          ...("payload" in route ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        },
      });
      expect(nonStaff.statusCode, `nonstaff ${route.method} ${route.url}`).toBe(403);
      expect(nonStaff.headers["cache-control"]).toBe("no-store");
    }

    expect(await npcRowCount()).toBe(before);
  });

  const invalidCases: Array<{
    label: string;
    override: Partial<NpcForm>;
    statusCode: 400 | 409;
    message: string;
  }> = [
    {
      label: "duplicate key",
      override: { key: "gate-guide" },
      statusCode: 409,
      message: "already in use",
    },
    {
      label: "non-slug key",
      override: { key: "Not A Slug" },
      statusCode: 400,
      message: "lowercase slug",
    },
    {
      label: "empty dialogue",
      override: { key: "invalid-empty-lines", lines: "" },
      statusCode: 400,
      message: "at least one dialogue line",
    },
    {
      label: "blank dialogue line",
      override: { key: "invalid-blank-line", lines: "First line.\n   \nThird line." },
      statusCode: 400,
      message: "Dialogue line 2 is blank",
    },
    {
      label: "blank display name",
      override: { key: "invalid-display-name", displayName: "   " },
      statusCode: 400,
      message: "Display name is required",
    },
    {
      label: "blank room path",
      override: { key: "invalid-room-path", roomPath: "   " },
      statusCode: 400,
      message: "Room path is required",
    },
    {
      label: "blank area name",
      override: { key: "invalid-area-name", areaName: "   " },
      statusCode: 400,
      message: "Area name is required",
    },
    {
      label: "database-invalid null text",
      override: { key: "invalid-null-text", lines: "Before\u0000after" },
      statusCode: 400,
      message: "NPC text cannot contain null characters",
    },
    {
      label: "unknown lifecycle",
      override: { key: "invalid-lifecycle", lifecycle: "recurring" },
      statusCode: 400,
      message: "Lifecycle must be always, scheduled, or summoned",
    },
    {
      label: "invalid schedule",
      override: {
        key: "invalid-schedule",
        lifecycle: "scheduled",
        startsAt: "2026-08-15T20:00:00Z",
        endsAt: "2026-08-14T20:00:00Z",
      },
      statusCode: 400,
      message: "end must be later than the start",
    },
    {
      label: "scheduled lifecycle with missing timestamps",
      override: {
        key: "invalid-schedule-missing",
        lifecycle: "scheduled",
        startsAt: "",
        endsAt: "",
      },
      statusCode: 400,
      message: "need start and end timestamps: either America/New_York local",
    },
    {
      label: "scheduled lifecycle with timezone-less timestamps",
      override: {
        key: "invalid-schedule-timezone-less",
        lifecycle: "scheduled",
        startsAt: "2026-08-14T20:00:00",
        endsAt: "2026-08-14T21:00:00",
      },
      statusCode: 400,
      message: "need start and end timestamps: either America/New_York local",
    },
    {
      label: "non-scheduled lifecycle with schedule timestamps",
      override: {
        key: "invalid-always-schedule",
        lifecycle: "always",
        startsAt: "2026-08-14T20:00:00Z",
        endsAt: "2026-08-14T21:00:00Z",
      },
      statusCode: 400,
      message: "Only scheduled NPCs can have a schedule window",
    },
    {
      label: "invalid enabled value",
      override: { key: "invalid-enabled", enabled: "yes" },
      statusCode: 400,
      message: "Enabled must be true or false",
    },
  ];

  it.each(invalidCases)(
    "rejects $label without changing the NPC row count",
    async ({ override, statusCode, message }) => {
      const before = await npcRowCount();
      const response = await postNpc("/manager/npcs", npcForm(override));

      expect(response.statusCode).toBe(statusCode);
      expect(response.body).toContain(message);
      expect(await npcRowCount()).toBe(before);
    },
  );

  it("persists and re-renders a wrapping daily schedule", async () => {
    const key = "manager-daily-curfew";
    const created = await postNpc(
      "/manager/npcs",
      npcForm({
        key,
        lifecycle: "scheduled",
        scheduleKind: "daily",
        startsAt: "",
        endsAt: "",
        startTime: "22:00",
        endTime: "02:00",
      }),
    );

    expect(created.statusCode).toBe(303);
    await expect(
      db.query.npcs.findFirst({ where: eq(schema.npcs.key, key) }),
    ).resolves.toMatchObject({
      lifecycle: "scheduled",
      scheduleWindow: { kind: "daily", startTime: "22:00", endTime: "02:00" },
    });

    const list = await app.inject({ method: "GET", url: "/manager/npcs", headers: staffHeaders });
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain("daily 22:00–02:00 (America/New_York)");
    const edit = await app.inject({
      method: "GET",
      url: `/manager/npcs/${key}/edit`,
      headers: staffHeaders,
    });
    expect(edit.statusCode).toBe(200);
    expect(edit.body).toContain('<option value="daily" selected>daily recurring window</option>');
    expect(edit.body).toContain('name="startTime" value="22:00"');
    expect(edit.body).toContain('name="endTime" value="02:00"');

    const deleted = await postNpc(`/manager/npcs/${key}/delete`, { confirm: key });
    expect(deleted.statusCode).toBe(303);
  });

  it("creates, edits, disables, enables, and deletes an NPC with live chat reads", async () => {
    const initial = npcForm();
    const created = await postNpc("/manager/npcs", initial);
    expect(created.statusCode).toBe(303);
    expect(created.headers.location).toBe("/manager/npcs?created=1");

    const stored = await db.query.npcs.findFirst({
      where: eq(schema.npcs.key, MANAGED_KEY),
    });
    expect(stored).toMatchObject({
      key: MANAGED_KEY,
      displayName: initial.displayName,
      roomPath: ROOM_PATH,
      areaName: initial.areaName,
      lines: [{ text: "The first authored line." }, { text: "The second authored line." }],
      lifecycle: "always",
      scheduleWindow: null,
      enabled: true,
    });

    const staff = await db.query.players.findFirst({
      where: eq(schema.players.authentikSub, STAFF_SUB),
    });
    if (!staff) throw new Error("staff fixture was not provisioned through the manager gate");
    const roomToken = signRoomToken(STAFF_SUB, config.roomTokenSecret, Date.now(), undefined, {
      roomId: ROOM_PATH,
      sessionVersion: staff.roomTokenVersion,
    });
    expect((await chatNpcs(roomToken)).npcs).toEqual([
      {
        key: MANAGED_KEY,
        displayName: initial.displayName,
        areaName: initial.areaName,
        lines: [{ text: "The first authored line." }, { text: "The second authored line." }],
      },
    ]);

    const editedForm = npcForm({
      displayName: "Edited Manager Guide",
      areaName: "edited-manager-route-area",
      lines: "Edited dialogue is live immediately.\nA newly authored second line.",
    });
    const edited = await postNpc(`/manager/npcs/${MANAGED_KEY}`, editedForm);
    expect(edited.statusCode).toBe(303);
    expect(edited.headers.location).toBe(`/manager/npcs/${MANAGED_KEY}/edit?saved=1`);

    const editor = await app.inject({
      method: "GET",
      url: `/manager/npcs/${MANAGED_KEY}/edit?saved=1`,
      headers: staffHeaders,
    });
    expect(editor.statusCode).toBe(200);
    expect(editor.body).toContain("Edited Manager Guide");
    expect(editor.body).toContain("Edited dialogue is live immediately.");
    expect((await chatNpcs(roomToken)).npcs).toEqual([
      {
        key: MANAGED_KEY,
        displayName: "Edited Manager Guide",
        areaName: "edited-manager-route-area",
        lines: [
          { text: "Edited dialogue is live immediately." },
          { text: "A newly authored second line." },
        ],
      },
    ]);

    const disabled = await postNpc(`/manager/npcs/${MANAGED_KEY}/disable`);
    expect(disabled.statusCode).toBe(303);
    expect(disabled.headers.location).toBe("/manager/npcs?toggled=manager-route-guide&on=0");
    expect(
      await db.query.npcs.findFirst({ where: eq(schema.npcs.key, MANAGED_KEY) }),
    ).toMatchObject({ enabled: false });
    expect((await chatNpcs(roomToken)).npcs).toEqual([]);

    const enabled = await postNpc(`/manager/npcs/${MANAGED_KEY}/enable`);
    expect(enabled.statusCode).toBe(303);
    expect(enabled.headers.location).toBe("/manager/npcs?toggled=manager-route-guide&on=1");
    expect(
      await db.query.npcs.findFirst({ where: eq(schema.npcs.key, MANAGED_KEY) }),
    ).toMatchObject({ enabled: true });
    expect((await chatNpcs(roomToken)).npcs[0]?.lines).toEqual([
      { text: "Edited dialogue is live immediately." },
      { text: "A newly authored second line." },
    ]);

    const deleted = await postNpc(`/manager/npcs/${MANAGED_KEY}/delete`, {
      confirm: MANAGED_KEY,
    });
    expect(deleted.statusCode).toBe(303);
    expect(deleted.headers.location).toBe("/manager/npcs?deleted=1");
    expect(
      await db.query.npcs.findFirst({ where: eq(schema.npcs.key, MANAGED_KEY) }),
    ).toBeUndefined();
    expect((await chatNpcs(roomToken)).npcs).toEqual([]);
  });
});
