/** The database with only the engine's tables, as `db:start` makes it. */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, databaseUrl, schema, startEngineDatabase } from "../src/index.ts";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const name = `platform_test_engine_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const url = new URL(databaseUrl());
url.pathname = `/${name}`;

let admin: pg.Pool;
let engineDb: ReturnType<typeof createDb>;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: databaseUrl() });
  await admin.query(`CREATE DATABASE "${name}"`);
  await startEngineDatabase({ url: url.toString() });
  engineDb = createDb(url.toString());
}, 120_000);

afterAll(async () => {
  await engineDb?.pool.end();
  await admin?.query(`DROP DATABASE IF EXISTS "${name}"`);
  await admin?.end();
});

const tables = Object.values(schema as Record<string, unknown>)
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableName(table))
  .sort();

describe("the engine's own database", () => {
  it("has exactly the engine's tables", async () => {
    const { rows } = await engineDb.pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    expect(rows.map((row) => row.tablename)).toEqual(tables);
  });

  it("has the avatar pieces, one empty world and nothing else", async () => {
    const filled: string[] = [];
    for (const name of tables) {
      const { rows } = await engineDb.pool.query(`SELECT 1 FROM "${name}" LIMIT 1`);
      if (rows.length > 0) filled.push(name);
    }
    expect(filled.sort()).toEqual(["asset_registry", "asset_registry_audit", "worlds"]);
    const worlds = await engineDb.db.select().from(schema.worlds);
    expect(worlds).toHaveLength(1);
    expect(worlds[0]).toMatchObject({ slug: "main", isDefault: true });
  });

  it("starts again without changing anything", async () => {
    const before = await engineDb.db.select().from(schema.worlds);
    await startEngineDatabase({ url: url.toString(), worldSlug: "other", worldName: "Other" });
    expect(await engineDb.db.select().from(schema.worlds)).toEqual(before);
  });

  it("keeps a private request when its public setting is removed", async () => {
    const { listedSettings, settingInquiries } = schema;
    const [setting] = await engineDb.db
      .insert(listedSettings)
      .values({
        setting: "old-mill",
        name: "Old Mill",
        page: null,
      })
      .returning();
    const [request] = await engineDb.db
      .insert(settingInquiries)
      .values({
        setting: setting!.setting,
        settingName: setting!.name,
        purpose: "pilot",
        groupName: "A local troupe",
        role: "Organizer",
        replyEmail: "organizer@example.com",
        message: "We would like to evaluate a staff-led scene.",
      })
      .returning();
    try {
      await engineDb.db.delete(listedSettings);
      expect(await engineDb.db.select().from(settingInquiries)).toMatchObject([
        {
          id: request!.id,
          setting: null,
          settingName: "Old Mill",
          status: "new",
        },
      ]);
      const { rows } = await engineDb.pool.query(`select
        has_table_privilege('manytowns_api_runtime', 'setting_inquiries', 'SELECT') as reads,
        has_column_privilege('manytowns_api_runtime', 'setting_inquiries', 'id', 'INSERT') as adds,
        has_column_privilege('manytowns_api_runtime', 'setting_inquiries', 'status', 'UPDATE') as changes,
        has_column_privilege('manytowns_api_runtime', 'setting_inquiries', 'reply_email', 'UPDATE') as rewrites_contact,
        has_column_privilege('manytowns_api_runtime', 'setting_inquiries', 'created_at', 'INSERT') as sets_created_at,
        has_table_privilege('manytowns_api_runtime', 'setting_inquiries', 'DELETE') as deletes`);
      expect(rows).toEqual([
        {
          reads: true,
          adds: true,
          changes: true,
          rewrites_contact: false,
          sets_created_at: false,
          deletes: false,
        },
      ]);
    } finally {
      await engineDb.db.delete(settingInquiries);
      await engineDb.db.delete(listedSettings);
    }
  });
});

describe("a site that has players already", () => {
  it("keeps the id they have in the game when its column gets a new name", async () => {
    const old = `${name}_old`;
    const oldUrl = new URL(url);
    oldUrl.pathname = `/${old}`;
    await admin.query(`CREATE DATABASE "${old}"`);
    const client = new pg.Client({ connectionString: oldUrl.toString() });
    await client.connect();
    try {
      const folder = path("../migrations/engine");
      const files = readdirSync(folder)
        .filter((file) => file.endsWith(".sql"))
        .sort();
      const renames = files.findIndex((file) => file.startsWith("0005_"));
      const run = async (some: string[]) => {
        for (const file of some) {
          const steps = readFileSync(`${folder}/${file}`, "utf8").split("--> statement-breakpoint");
          for (const step of steps) await client.query(step);
        }
      };
      const join = (sub: string) =>
        client.query(
          "INSERT INTO players (authentik_sub, email, display_name) VALUES ($1, $2, 'Cook')",
          [sub, `${sub}@example.com`],
        );
      await run(files.slice(0, renames));
      await join("before");
      await run(files.slice(renames));
      await join("after");

      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('manytowns.authentik_sub_reconciliation_protocol', 'preserve-game-user-uuid@1', true)",
      );
      await client.query(
        "UPDATE players SET authentik_sub = 'moved' WHERE authentik_sub = 'before'",
      );
      await client.query("COMMIT");
      const { rows } = await client.query(
        "SELECT authentik_sub, game_user_uuid FROM players ORDER BY email DESC",
      );
      expect(rows).toEqual([
        { authentik_sub: "moved", game_user_uuid: "before" },
        { authentik_sub: "after", game_user_uuid: "after" },
      ]);
      await expect(client.query("UPDATE players SET game_user_uuid = 'x'")).rejects.toThrow(
        "players.game_user_uuid is immutable",
      );
      await expect(client.query("UPDATE players SET authentik_sub = 'x'")).rejects.toThrow(
        "requires candidate reconciliation protocol",
      );
    } finally {
      await client.end();
      await admin.query(`DROP DATABASE IF EXISTS "${old}"`);
    }
  }, 120_000);
});

describe("the wall around the engine's tables", () => {
  it("keeps the engine's folder from reading the game's", () => {
    const folder = path("../src/schema/engine");
    const files = readdirSync(folder).map((file) => `${folder}/${file}`);
    files.push(path("../src/index.ts"), path("../src/start-engine-database.ts"));
    const crossing = files.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/from "([^"]+)"/g)]
        .map((match) => match[1] ?? "")
        .filter((from) => /games\/|^\.\.\/index/.test(from))
        .map((from) => `${file}: ${from}`),
    );
    expect(crossing).toEqual([]);
  });
});
