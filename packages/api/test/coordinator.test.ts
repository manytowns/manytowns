import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, databaseUrl, schema } from "@manytowns/db";
import pg from "pg";
import { buildCoordinator } from "../src/coordinator/app.ts";
import { loadCoordinatorConfig } from "../src/coordinator/config.ts";
import { startCoordinatorDatabase } from "../src/coordinator/start-database.ts";
import { configureRuntimeRole } from "../../db/src/configure-runtime-roles.ts";

const NAME = "platform_test_coordinator";
const ASSERTION = "coordinator-test-assertion-000000000000001";
const PASSWORD = "coordinator_test_db_password_00000000001";
const PUBLIC = "http://directory.localhost:3100";
const env = { COORDINATOR_PUBLIC_URL: PUBLIC, PROXY_ASSERTION_TOKEN: ASSERTION };
const identity = {
  "x-manytowns-proxy-assertion": ASSERTION,
  "x-authentik-uid": "directory-staff",
  "x-authentik-email": "staff@example.com",
  "x-authentik-username": "Directory staff",
};

describe("coordinator configuration", () => {
  it("requires its own origin, database and proxy authority without game secrets", () => {
    expect(() => loadCoordinatorConfig({ ...env })).toThrow("DATABASE_URL");
    const config = loadCoordinatorConfig({ ...env, DATABASE_URL: "postgres://example.com/test" });
    expect(config.coordinationOnly).toBe(true);
    expect(config).not.toHaveProperty("adminApiToken");
    expect(config).not.toHaveProperty("startRoomUrl");
    for (const url of [
      "http://example.com",
      "https://example.com/path",
      "https://user@example.com",
      "file:///tmp/a",
    ]) {
      expect(() => loadCoordinatorConfig({ ...env, COORDINATOR_PUBLIC_URL: url })).toThrow(
        "HTTPS origin",
      );
    }
  });
});

describe("a directory without a town", () => {
  let admin: pg.Pool;
  let owner: pg.Pool;
  let client: ReturnType<typeof createDb>;
  let app: ReturnType<typeof buildCoordinator>;
  let ownerUrl: string;
  const config = loadCoordinatorConfig({
    ...env,
    DATABASE_URL: "unused",
    PLATFORM_ADMIN_EMAILS: "staff@example.com",
  });

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: databaseUrl() });
    await admin.query(`DROP DATABASE IF EXISTS ${NAME}`);
    await admin.query(`CREATE DATABASE ${NAME}`);
    const url = new URL(databaseUrl());
    url.pathname = `/${NAME}`;
    ownerUrl = url.href;
    await startCoordinatorDatabase(ownerUrl);
    owner = new pg.Pool({ connectionString: ownerUrl });
    const connection = await owner.connect();
    try {
      await configureRuntimeRole(
        connection,
        { login: "manytowns_api_login", group: "manytowns_api_runtime" },
        PASSWORD,
      );
    } finally {
      connection.release();
    }
    url.username = "manytowns_api_login";
    url.password = PASSWORD;
    client = createDb(url.href);
    app = buildCoordinator({ config, db: client.db });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await client?.pool.end();
    await owner?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${NAME}`);
    await admin?.end();
  });

  it("starts alone, with no world, signing key, map or game endpoints", async () => {
    expect((await app.inject("/healthz")).json()).toEqual({ ok: true, role: "coordinator" });
    expect((await app.inject("/settings.json")).json()).toEqual({ format: 1, settings: [] });
    expect((await app.inject("/worlds.json")).json()).toEqual({
      format: 1,
      setting: null,
      worlds: [],
      leftOut: [],
    });
    for (const path of [
      "/world.json",
      "/api/map",
      "/api/room/access",
      "/try",
      "/characters",
      "/editor-assets/seats.json",
      "/internal/avatar-policy",
      "/manager/maps",
    ]) {
      expect((await app.inject(path)).statusCode).toBe(404);
    }
    for (const table of [
      "worlds",
      "hubs",
      "rooms",
      "world_keys",
      "characters",
      "character_appearance",
    ]) {
      expect((await owner.query(`select count(*)::int as n from ${table}`)).rows[0].n).toBe(0);
    }
    expect(
      (await client.pool.query("select rolsuper from pg_roles where rolname = current_user"))
        .rows[0].rolsuper,
    ).toBe(false);
  });

  it("does not trust forged identities or provision staff before checking browser origin", async () => {
    const forged = { ...identity, "x-manytowns-proxy-assertion": "wrong" };
    expect((await app.inject({ url: "/manager/world-list", headers: forged })).statusCode).toBe(
      401,
    );
    const before = await client.db.$count(schema.players);
    for (const origin of [undefined, "https://other.example.com", "null"]) {
      const response = await app.inject({
        method: "POST",
        url: "/manager/world-list/settings/delete",
        headers: { ...identity, ...(origin ? { origin } : {}) },
        payload: { setting: "town" },
      });
      expect(response.statusCode).toBe(403);
    }
    expect(await client.db.$count(schema.players)).toBe(before);
    expect((await app.inject({ url: "/manager/world-list", headers: identity })).statusCode).toBe(
      200,
    );
    expect(await client.db.$count(schema.players)).toBe(before + 1);
    const page = (await app.inject({ url: "/manager/world-list", headers: identity })).body;
    expect(page).not.toContain('href="/characters"');
    expect(page).not.toContain('href="/manager/maps"');
    expect(page).toContain('href="/manager/setting-inquiries"');
  });

  it("keeps published directory state across restart and repeat initialization", async () => {
    const form = new FormData();
    form.set("setting", "town");
    form.set("name", "Town");
    form.set("isShown", "yes");
    form.set("home", "http://keeper.localhost:3200");
    const body = new Request(PUBLIC, { method: "POST", body: form });
    const saved = await app.inject({
      method: "POST",
      url: "/manager/world-list/settings",
      headers: { ...identity, origin: PUBLIC, "content-type": body.headers.get("content-type")! },
      payload: Buffer.from(await body.arrayBuffer()),
    });
    expect(saved.statusCode).toBe(303);
    const before = (await app.inject("/settings.json")).json();
    expect(before.settings).toEqual([
      { setting: "town", name: "Town", home: "http://keeper.localhost:3200" },
    ]);
    await app.close();
    await startCoordinatorDatabase(ownerUrl);
    app = buildCoordinator({ config, db: client.db });
    expect((await app.inject("/settings.json")).json()).toEqual(before);
    expect((await owner.query("select count(*)::int as n from worlds")).rows[0].n).toBe(0);
  });

  it("refuses a town database or an unrelated schema", async () => {
    const other = `${NAME}_other`;
    await admin.query(`DROP DATABASE IF EXISTS ${other}`);
    await admin.query(`CREATE DATABASE ${other}`);
    const url = new URL(ownerUrl);
    url.pathname = `/${other}`;
    const pool = new pg.Pool({ connectionString: url.href });
    try {
      await pool.query(
        "create table town_state (note text); insert into town_state values ('keep this')",
      );
      await expect(startCoordinatorDatabase(url.href)).rejects.toThrow("own empty database");
      expect((await pool.query("select note from town_state")).rows).toEqual([
        { note: "keep this" },
      ]);
    } finally {
      await pool.end();
      await admin.query(`DROP DATABASE ${other}`);
    }
  });
});
