import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_REGISTRY_ACTIVATION_TOKEN,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";
import { fillTestWorld } from "./support/test-world.ts";

const TEST_DB = "platform_test_registry_activation_route";
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv);

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;
let defaultWorld: { id: string; slug: string };

const releaseIdentity = {
  approvalId: "7f0af0da-4e6a-4f55-b9ec-fd4c337706f8",
  recordSha256: "a".repeat(64),
  envelopeSha256: "b".repeat(64),
  archiveSha256: "c".repeat(64),
};

function statusResponse(body: unknown): Response {
  const response = new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
  Object.defineProperty(response, "url", { value: config.releaseFreeze.statusUrl });
  return response;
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
  const [world] = await db
    .select({ id: schema.worlds.id, slug: schema.worlds.slug })
    .from(schema.worlds)
    .where(eq(schema.worlds.isDefault, true));
  if (!world) throw new Error("test seed is missing its default world");
  defaultWorld = world;
  app = buildApp({ config, db });
  await app.ready();
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () =>
      statusResponse({
        schemaVersion: "release-freeze-status@1",
        environment: "preview",
        active: true,
        ...releaseIdentity,
        targetSha256: "d".repeat(64),
        targetNamespace: "maps",
        playOrigin: "https://play.example.test",
        appOrigin: "https://app.example.test",
        mapStorageOrigin: "https://maps.example.test",
        databaseHost: "platform-db",
        databasePort: "5432",
        databaseName: "platform",
        worldId: defaultWorld.id,
        worldSlug: defaultWorld.slug,
        acquiredAt: "2026-08-01T12:00:00.000Z",
        latestExecutionPhase: "publication-intent",
        activePublicationOperation: {
          operationId: "9e1322fe-ec7b-4e55-8b69-41004bb61b72",
          requestId: "456647fd-7d7f-48f9-952f-0ca5f1a45dbc",
          approvalId: releaseIdentity.approvalId,
          recordSha256: releaseIdentity.recordSha256,
          acquiredAt: "2026-08-01T12:00:01.000Z",
        },
      }),
    ),
  );
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

const activate = (payload: Record<string, unknown>, token = TEST_REGISTRY_ACTIVATION_TOKEN) =>
  app.inject({
    method: "POST",
    url: "/internal/registry/activate",
    headers: { authorization: `Bearer ${token}` },
    payload,
  });

describe("POST /internal/registry/activate", () => {
  it("rejects missing and wrong dedicated credentials", async () => {
    const payload = { schemaVersion: "room-manifest@1", rooms: [{ path: "maps/a.wam" }] };
    const missing = await app.inject({
      method: "POST",
      url: "/internal/registry/activate",
      payload,
    });
    expect(missing.statusCode).toBe(403);
    expect(missing.json()).toEqual({ error: "forbidden" });

    const wrong = await activate(payload, "wrong-registry-token-000000000000000001");
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json()).toEqual({ error: "forbidden" });
  });

  it("strictly validates the versioned manifest body", async () => {
    const response = await activate({
      schemaVersion: "room-manifest@1",
      rooms: [{ path: "maps/activation/new.wam", unexpected: true }],
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      schemaVersion: "room-manifest-activation@1",
      error: "invalid_manifest",
    });
  });

  it("refuses retired canonical-ceremony identity headers before any mutation", async () => {
    const path = "maps/activation/retired-ceremony.wam";
    const response = await app.inject({
      method: "POST",
      url: "/internal/registry/activate",
      headers: {
        authorization: `Bearer ${TEST_REGISTRY_ACTIVATION_TOKEN}`,
        "x-manytowns-release-approval-id": releaseIdentity.approvalId,
      },
      payload: { schemaVersion: "room-manifest@1", rooms: [{ path }] },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      schemaVersion: "room-manifest-activation@1",
      error: "canonical_publication_retired",
    });
    expect(await db.select().from(schema.rooms).where(eq(schema.rooms.path, path))).toEqual([]);
  });

  it("activates safe missing paths as drafts and returns counts only", async () => {
    const path = "maps/Activation/Wave-1.v2.wam";
    const response = await activate({
      schemaVersion: "room-manifest@1",
      rooms: [{ path, name: "Activation Draft" }],
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      schemaVersion: "room-manifest-activation@1",
      manifestCount: 1,
      matchedCount: 0,
      createdCount: 1,
      orphanedCount: expect.any(Number),
    });
    expect(response.body).not.toContain(path);
    expect(response.body).not.toContain("Activation Draft");

    const [row] = await db.select().from(schema.rooms).where(eq(schema.rooms.path, path));
    expect(row).toMatchObject({
      path,
      name: "Activation Draft",
      source: "compiler",
      visibility: "staff",
      isEntry: false,
      isListed: false,
      editorVisible: true,
      // Doctrine (migration 0037): activation-created rooms land on merge so
      // staff editor work can never be deploy-wiped by default.
      overlayPolicy: "merge",
      retiredAt: null,
    });
    expect(row?.hubId).toBeNull();
    expect(row?.moduleId).toBeNull();
  });

  it("matches the canonical checkpoint interior without rewriting its reviewed policy", async () => {
    const path = "maps/interiors/old-gatehouse.wam";
    const before = await db.select().from(schema.rooms).where(eq(schema.rooms.path, path));
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({
      path,
      name: "Old Gatehouse",
      visibility: "public",
      isEntry: false,
      isListed: false,
      editorVisible: true,
      sortOrder: 31,
      source: "compiler",
      overlayPolicy: "merge",
      retiredAt: null,
    });

    const response = await activate({
      schemaVersion: "room-manifest@1",
      rooms: [{ path, name: "Compiler-supplied name must not overwrite metadata" }],
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      schemaVersion: "room-manifest-activation@1",
      manifestCount: 1,
      matchedCount: 1,
      createdCount: 0,
      orphanedCount: expect.any(Number),
    });
    const after = await db.select().from(schema.rooms).where(eq(schema.rooms.path, path));
    // 3C: the manifest-presence stamp is the one field activation advances on
    // a matched row; everything reviewed stays byte-identical.
    expect(after[0]!.lastSeenInManifestAt).toBeInstanceOf(Date);
    expect(after.map((row) => ({ ...row, lastSeenInManifestAt: null }))).toEqual(
      before.map((row) => ({ ...row, lastSeenInManifestAt: null })),
    );
  });

  it("rolls back every insert when any candidate collides with a retired path", async () => {
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.isDefault, true));
    expect(world).toBeDefined();
    const retiredPath = "maps/activation/retired.wam";
    const newPath = "maps/activation/must-not-commit.wam";
    await db.insert(schema.rooms).values({
      worldId: world!.id,
      path: retiredPath,
      name: "Retired collision",
      source: "compiler",
      retiredAt: new Date(),
    });

    const response = await activate({
      schemaVersion: "room-manifest@1",
      rooms: [{ path: newPath }, { path: retiredPath }],
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      schemaVersion: "room-manifest-activation@1",
      error: "retired-collision",
      count: 1,
    });
    expect(response.body).not.toContain(retiredPath);
    const inserted = await db.select().from(schema.rooms).where(eq(schema.rooms.path, newPath));
    expect(inserted).toEqual([]);
  });

  it("reports unavailable rather than guessing when no active default world exists", async () => {
    const [world] = await db
      .select({ id: schema.worlds.id })
      .from(schema.worlds)
      .where(eq(schema.worlds.isDefault, true));
    expect(world).toBeDefined();
    await db.update(schema.worlds).set({ isDefault: false }).where(eq(schema.worlds.id, world!.id));
    try {
      const response = await activate({
        schemaVersion: "room-manifest@1",
        rooms: [{ path: "maps/activation/no-default.wam" }],
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        schemaVersion: "room-manifest-activation@1",
        error: "default-world-state",
        count: 0,
      });
    } finally {
      await db
        .update(schema.worlds)
        .set({ isDefault: true })
        .where(eq(schema.worlds.id, world!.id));
    }
  });
});
