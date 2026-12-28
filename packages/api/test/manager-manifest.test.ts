/**
 * Compiler-manifest parsing, activation, and the staff ingest route. Activation
 * creates fail-closed drafts and reports compiler orphans without retiring them.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, databaseUrl, eq, inArray, isNull, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import {
  activateRoomManifest,
  MAX_ROOM_MANIFEST_ROOMS,
  parseRoomManifest,
  parseRoomManifestDocument,
  planRoomManifestActivation,
  TAKEN_OFF_ITS_MAP,
  type ManifestRegistryRoom,
  type RoomManifest,
} from "../src/registry/manifest-activation.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";
import { fillTestWorld } from "./support/test-world.ts";

// ── parser + pure activation plan ─────────────────────────────────────────────────
function dbRoom(
  path: string,
  source: ManifestRegistryRoom["source"],
  retired = false,
): ManifestRegistryRoom {
  return {
    id: `id-${path}`,
    path,
    name: path,
    source,
    retiredAt: retired ? new Date() : null,
  };
}

describe("room-manifest@1 parser", () => {
  it("accepts and normalizes the strict compiler contract", () => {
    const parsed = parseRoomManifest(
      JSON.stringify({
        schemaVersion: "room-manifest@1",
        rooms: [{ path: "maps/test/spatial-bot.wam", name: "  Spatial Bot  " }],
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      manifest: {
        schemaVersion: "room-manifest@1",
        rooms: [{ path: "maps/test/spatial-bot.wam", name: "Spatial Bot" }],
      },
    });
  });

  it("accepts safe dotted, uppercase, spaced, and Unicode path segments", () => {
    const parsed = parseRoomManifestDocument({
      schemaVersion: "room-manifest@1",
      rooms: [{ path: "maps/Modules/Wave 1-雪.v2.wam" }],
    });
    expect(parsed).toEqual({
      ok: true,
      manifest: {
        schemaVersion: "room-manifest@1",
        rooms: [{ path: "maps/Modules/Wave 1-雪.v2.wam" }],
      },
    });
  });

  it.each([
    "maps/../escape.wam",
    "maps/test/../../escape.wam",
    "maps\\test\\room.wam",
    "maps/test/room.wam?download=1",
    "maps/test/room.wam#fragment",
    "maps/test/%2e%2e/room.wam",
    "maps//room.wam",
    "maps/C:/outside.wam",
    "maps/test/.wam",
    "maps/test/..wam",
    "maps/test/...wam",
    "maps/test/room.tmj",
    " maps/test/room.wam",
    "maps/test/room.wam\u0000",
  ])("rejects non-canonical path %s", (path) => {
    expect(
      parseRoomManifestDocument({
        schemaVersion: "room-manifest@1",
        rooms: [{ path }],
      }).ok,
    ).toBe(false);
  });

  it("rejects duplicate paths, unknown fields, wrong versions, and bounded-field violations", () => {
    const invalidDocuments = [
      {
        schemaVersion: "room-manifest@1",
        rooms: [{ path: "maps/a.wam" }, { path: "maps/a.wam" }],
      },
      { schemaVersion: "room-manifest@1", rooms: [{ path: "maps/a.wam", extra: true }] },
      { schemaVersion: "room-manifest@1", rooms: [{ path: "maps/a.wam" }], extra: true },
      { schemaVersion: "room-manifest@2", rooms: [{ path: "maps/a.wam" }] },
      {
        schemaVersion: "room-manifest@1",
        rooms: [{ path: `maps/${"a".repeat(513)}.wam` }],
      },
      {
        schemaVersion: "room-manifest@1",
        rooms: [{ path: "maps/a.wam", name: "x".repeat(201) }],
      },
      {
        schemaVersion: "room-manifest@1",
        rooms: Array.from({ length: MAX_ROOM_MANIFEST_ROOMS + 1 }, (_, index) => ({
          path: `maps/room-${index}.wam`,
        })),
      },
    ];
    for (const document of invalidDocuments) {
      expect(parseRoomManifestDocument(document).ok).toBe(false);
    }
  });
});

describe("planRoomManifestActivation (pure, already world-scoped)", () => {
  it("creates manifest paths that have no registry row", () => {
    const r = planRoomManifestActivation(
      [dbRoom("maps/a.wam", "compiler")],
      [{ path: "maps/a.wam" }, { path: "maps/b.wam", name: "Bee" }],
    );
    expect(r.toCreate.map((e) => e.path)).toEqual(["maps/b.wam"]);
    expect(r.matched.map((room) => room.path)).toEqual(["maps/a.wam"]);
    expect(r.orphaned).toEqual([]);
  });

  it("flags LIVE compiler rooms missing from the manifest as orphaned; ignores retired", () => {
    const db = [
      dbRoom("maps/a.wam", "compiler"),
      dbRoom("maps/gone.wam", "compiler"),
      dbRoom("maps/old.wam", "compiler", true),
    ];
    const r = planRoomManifestActivation(db, [{ path: "maps/a.wam" }]);
    expect(r.orphaned.map((o) => o.path)).toEqual(["maps/gone.wam"]);
    expect(r.retiredCollisions).toEqual([]);
  });

  it("never claims or orphans staff/module rooms", () => {
    const db = [dbRoom("maps/s.wam", "staff"), dbRoom("maps/m.wam", "module")];
    const r = planRoomManifestActivation(db, [{ path: "maps/s.wam" }]);
    expect(r.toCreate).toEqual([]); // a path on a staff room is matched, not duplicated
    expect(r.matched).toHaveLength(1);
    expect(r.orphaned).toEqual([]); // the module room absent from the manifest is NOT orphaned
  });

  it("classifies a retired path as a blocking collision, not a match", () => {
    const r = planRoomManifestActivation(
      [dbRoom("maps/retired.wam", "compiler", true)],
      [{ path: "maps/retired.wam" }],
    );
    expect(r.matched).toEqual([]);
    expect(r.toCreate).toEqual([]);
    expect(r.retiredCollisions.map((room) => room.path)).toEqual(["maps/retired.wam"]);
  });

  it("leaves a room staff took off its map retired, without blocking the release", () => {
    const path = "maps/interiors/millbrook/shop-12.wam";
    const gone = { ...dbRoom(path, "compiler", true), retiredReason: TAKEN_OFF_ITS_MAP };
    const nothing = { toCreate: [], matched: [], retiredCollisions: [], orphaned: [] };
    expect(planRoomManifestActivation([gone], [{ path }])).toEqual(nothing);
  });
});

// ── ingest route ───────────────────────────────────────────────────────────────────
const TEST_DB = "platform_test_manifest";
const STAFF_EMAIL = "staff@manifest.test";
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  PUBLIC_MAP_STORAGE_URL: "http://play.manytowns.localhost/map-storage",
  INTERNAL_MAP_STORAGE_URL: "http://map-storage.invalid:3000",
  PLAY_URL: "http://play.manytowns.localhost",
  PLATFORM_ADMIN_EMAILS: STAFF_EMAIL,
} as NodeJS.ProcessEnv);

const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "staff-sub",
  "x-authentik-email": STAFF_EMAIL,
  "x-authentik-username": "staffy",
  origin: config.appExternalUrl,
};
const playerHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "player-sub",
  "x-authentik-email": "nobody@manifest.test",
  "x-authentik-username": "nobody",
  origin: config.appExternalUrl,
};

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;

const postManifest = (manifest: string, headers = staffHeaders) =>
  app.inject({
    method: "POST",
    url: "/manager/manifest",
    headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ manifest }).toString(),
  });

function mutationResponse(url: string, requestId: string, begin: boolean): Response {
  const response = new Response(
    JSON.stringify({
      schemaVersion: "release-staff-mutation-result@2",
      environment: "preview",
      scope: "world-state",
      holder: "api",
      holderEpoch: config.releaseFreeze.holderEpoch,
      requestId,
      leaseId: "f98708a7-7ff9-446a-8eb7-2abf627c1737",
      disposition: begin ? "created" : "released",
      acquiredAt: "2026-08-01T12:00:00.000Z",
      releasedAt: begin ? null : "2026-08-01T12:00:01.000Z",
    }),
    { status: begin ? 201 : 200, headers: { "content-type": "application/json" } },
  );
  Object.defineProperty(response, "url", { value: url });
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
  app = buildApp({ config, db });
  await app.ready();
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/internal/mutations/begin") || url.endsWith("/internal/mutations/end")) {
        const body = JSON.parse(String(init?.body)) as { requestId: string };
        return mutationResponse(url, body.requestId, url.endsWith("/begin"));
      }
      throw new Error("unexpected external request");
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

const SEEDED_COMPILER_PATHS = [
  "maps/demo/mainstreet.wam",
  "maps/demo/spatial-audio.wam",
  "maps/demo/crossroads.wam",
  "maps/interiors/tenement-48.wam",
  "maps/interiors/shelter.wam",
  "maps/interiors/old-gatehouse.wam",
  "maps/lobby/module-lobby.wam",
  "maps/sandbox/build-sandbox.wam",
  "maps/test/generator-test.wam",
  "maps/zoo/buildings.wam",
  "maps/zoo/composition.wam",
  "maps/zoo/depth.wam",
  "maps/zoo/elevation.wam",
  "maps/zoo/fences.wam",
  "maps/zoo/lobby.wam",
  "maps/zoo/props.wam",
  "maps/zoo/terrain.wam",
] as const;
const CLEAN_SEED_OMISSIONS = [
  "maps/test/spatial-bot.wam",
  "maps/zoo/roads.wam",
  "maps/zoo/semantic.wam",
] as const;

const manifestFor = (paths: readonly string[]): RoomManifest => ({
  schemaVersion: "room-manifest@1",
  rooms: paths.map((path) => ({ path, name: path.split("/").at(-1)!.replace(".wam", "") })),
});

async function activeDefaultWorld() {
  const worlds = await db
    .select()
    .from(schema.worlds)
    .where(and(eq(schema.worlds.isDefault, true), isNull(schema.worlds.retiredAt)));
  expect(worlds).toHaveLength(1);
  return worlds[0]!;
}

describe("activateRoomManifest (transactional DB service)", () => {
  it("activates exactly the three compiler omissions from a clean seed with fail-closed defaults", async () => {
    const world = await activeDefaultWorld();
    const seeded = await db
      .select({ path: schema.rooms.path })
      .from(schema.rooms)
      .where(eq(schema.rooms.worldId, world.id));
    expect(seeded.map((row) => row.path).sort()).toEqual([...SEEDED_COMPILER_PATHS].sort());

    try {
      const result = await activateRoomManifest(
        db,
        manifestFor([...SEEDED_COMPILER_PATHS, ...CLEAN_SEED_OMISSIONS]),
      );
      expect(result.matchedCount).toBe(SEEDED_COMPILER_PATHS.length);
      expect(result.created.map((entry) => entry.path).sort()).toEqual(
        [...CLEAN_SEED_OMISSIONS].sort(),
      );
      expect(result.orphaned).toEqual([]);

      const created = await db
        .select()
        .from(schema.rooms)
        .where(
          and(
            eq(schema.rooms.worldId, world.id),
            inArray(schema.rooms.path, [...CLEAN_SEED_OMISSIONS]),
          ),
        );
      expect(created).toHaveLength(3);
      for (const room of created) {
        expect(room).toMatchObject({
          hubId: null,
          moduleId: null,
          visibility: "staff",
          isEntry: false,
          isListed: false,
          editorVisible: true,
          overlayPolicy: "merge",
          source: "compiler",
          retiredAt: null,
        });
      }
    } finally {
      await db
        .delete(schema.rooms)
        .where(
          and(
            eq(schema.rooms.worldId, world.id),
            inArray(schema.rooms.path, [...CLEAN_SEED_OMISSIONS]),
          ),
        );
    }
  });

  it("is idempotent under concurrent activation", async () => {
    const world = await activeDefaultWorld();
    const path = "maps/test/concurrent-activation.wam";
    const manifest = manifestFor([path]);
    try {
      const results = await Promise.all([
        activateRoomManifest(db, manifest),
        activateRoomManifest(db, manifest),
      ]);
      expect(results.map((result) => result.created.length).sort()).toEqual([0, 1]);
      expect(results.map((result) => result.matchedCount).sort()).toEqual([0, 1]);
      const rows = await db
        .select()
        .from(schema.rooms)
        .where(and(eq(schema.rooms.worldId, world.id), eq(schema.rooms.path, path)));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.retiredAt).toBeNull();
    } finally {
      await db
        .delete(schema.rooms)
        .where(and(eq(schema.rooms.worldId, world.id), eq(schema.rooms.path, path)));
    }
  });

  it("does not false-match the same path in a non-default world", async () => {
    const world = await activeDefaultWorld();
    const path = "maps/test/world-scoped.wam";
    const [otherWorld] = await db
      .insert(schema.worlds)
      .values({ slug: `other-${crypto.randomUUID()}`, name: "Other", isDefault: false })
      .returning();
    await db.insert(schema.rooms).values({
      worldId: otherWorld!.id,
      path,
      name: "Other-world room",
      source: "staff",
    });
    try {
      const result = await activateRoomManifest(db, manifestFor([path]));
      expect(result.created.map((entry) => entry.path)).toEqual([path]);
      expect(result.matchedCount).toBe(0);
      const rows = await db.select().from(schema.rooms).where(eq(schema.rooms.path, path));
      expect(rows.map((row) => row.worldId).sort()).toEqual([otherWorld!.id, world.id].sort());
    } finally {
      await db.delete(schema.rooms).where(eq(schema.rooms.path, path));
      await db.delete(schema.worlds).where(eq(schema.worlds.id, otherWorld!.id));
    }
  });

  it("preserves an active staff-triaged row byte-for-byte at the activation boundary", async () => {
    const world = await activeDefaultWorld();
    const path = "maps/staff/triaged-room.wam";
    const [before] = await db
      .insert(schema.rooms)
      .values({
        worldId: world.id,
        path,
        name: "Staff-chosen name",
        description: "Staff-chosen description",
        visibility: "public",
        isEntry: true,
        isListed: true,
        editorVisible: false,
        sortOrder: 77,
        overlayPolicy: "frozen",
        source: "staff",
      })
      .returning();
    try {
      const result = await activateRoomManifest(db, {
        schemaVersion: "room-manifest@1",
        rooms: [{ path, name: "Compiler replacement name" }],
      });
      expect(result.created).toEqual([]);
      expect(result.matchedCount).toBe(1);
      const [after] = await db
        .select()
        .from(schema.rooms)
        .where(and(eq(schema.rooms.worldId, world.id), eq(schema.rooms.path, path)));
      // 3C: activation stamps manifest presence on EVERY listed path — the
      // one deliberate divergence from byte-for-byte preservation.
      expect(after!.lastSeenInManifestAt).toBeInstanceOf(Date);
      expect({ ...after, lastSeenInManifestAt: null }).toEqual({
        ...before,
        lastSeenInManifestAt: null,
      });
    } finally {
      await db
        .delete(schema.rooms)
        .where(and(eq(schema.rooms.worldId, world.id), eq(schema.rooms.path, path)));
    }
  });

  it("blocks retired collisions and rolls back every would-be insert", async () => {
    const world = await activeDefaultWorld();
    const retiredPath = "maps/test/retired-collision.wam";
    const missingPath = "maps/test/must-roll-back.wam";
    await db.insert(schema.rooms).values({
      worldId: world.id,
      path: retiredPath,
      name: "Retired",
      source: "compiler",
      retiredAt: new Date(),
    });
    try {
      await expect(
        activateRoomManifest(db, manifestFor([missingPath, retiredPath])),
      ).rejects.toMatchObject({
        code: "retired-collision",
        count: 1,
      });
      const rolledBack = await db
        .select()
        .from(schema.rooms)
        .where(and(eq(schema.rooms.worldId, world.id), eq(schema.rooms.path, missingPath)));
      expect(rolledBack).toEqual([]);
    } finally {
      await db
        .delete(schema.rooms)
        .where(
          and(
            eq(schema.rooms.worldId, world.id),
            inArray(schema.rooms.path, [retiredPath, missingPath]),
          ),
        );
    }
  });

  it("requires one active default world", async () => {
    const world = await activeDefaultWorld();
    try {
      await db
        .update(schema.worlds)
        .set({ retiredAt: new Date() })
        .where(eq(schema.worlds.id, world.id));
      await expect(
        activateRoomManifest(db, manifestFor(["maps/test/no-default.wam"])),
      ).rejects.toMatchObject({
        code: "default-world-state",
        count: 0,
      });
    } finally {
      await db.update(schema.worlds).set({ retiredAt: null }).where(eq(schema.worlds.id, world.id));
    }
  });
});

describe("POST /manager/manifest (ingest)", () => {
  it("403s a signed-in non-staff player", async () => {
    const res = await postManifest('{"schemaVersion":"room-manifest@1","rooms":[]}', playerHeaders);
    expect(res.statusCode).toBe(403);
  });

  it("400s invalid JSON and re-renders the form with the pasted manifest preserved", async () => {
    const res = await postManifest("not json");
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain(
      '<p class="err-note" role="alert">The manifest is not valid JSON.</p>',
    );
    expect(res.body).toContain("required>not json</textarea>");
    expect(res.body).toContain('action="/manager/manifest"');
  });

  it("creates a built-not-registered room as a staff-only draft, idempotently", async () => {
    const path = "maps/test/route-draft.wam";
    const manifest = JSON.stringify({
      schemaVersion: "room-manifest@1",
      rooms: [
        { path, name: "Route Draft" }, // built, not seeded
        { path: "maps/demo/mainstreet.wam", name: "Main Street" }, // seeded → matched
      ],
    });
    // PRG: the POST parks the activation report and redirects; a refresh of the
    // report URL can never re-run the activation.
    const res = await postManifest(manifest);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toMatch(/^\/manager\/manifest\?report=[0-9a-f-]{36}$/u);
    const report = await app.inject({
      method: "GET",
      url: res.headers.location as string,
      headers: staffHeaders,
    });
    expect(report.statusCode).toBe(200);
    expect(report.body).toContain("1 created");

    const [row] = await db.select().from(schema.rooms).where(eq(schema.rooms.path, path));
    expect(row?.source).toBe("compiler");
    expect(row?.visibility).toBe("staff"); // fail-closed draft
    expect(row?.isListed).toBe(false);
    expect(row?.isEntry).toBe(false);
    expect(row?.hubId).toBeNull();
    expect(row?.editorVisible).toBe(true);
    expect(row?.overlayPolicy).toBe("merge");

    // The stored report survives a refresh within its TTL.
    const refreshed = await app.inject({
      method: "GET",
      url: res.headers.location as string,
      headers: staffHeaders,
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.body).toContain("1 created");

    // Re-ingesting the same manifest creates nothing.
    const again = await postManifest(manifest);
    expect(again.statusCode).toBe(302);
    const againReport = await app.inject({
      method: "GET",
      url: again.headers.location as string,
      headers: staffHeaders,
    });
    expect(againReport.body).toContain("0 created");
  });

  it("reports an orphaned compiler room with a lifecycle link but does NOT retire it", async () => {
    // A manifest that omits seeded compiler rooms flags them as retire candidates.
    const manifest = JSON.stringify({
      schemaVersion: "room-manifest@1",
      rooms: [{ path: "maps/demo/mainstreet.wam" }],
    });
    const res = await postManifest(manifest);
    expect(res.statusCode).toBe(302);
    const report = await app.inject({
      method: "GET",
      url: res.headers.location as string,
      headers: staffHeaders,
    });
    expect(report.body).toContain("maps/test/generator-test.wam"); // listed as an orphan
    const [gen] = await db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.path, "maps/test/generator-test.wam"));
    expect(gen?.retiredAt).toBeNull(); // never auto-retired
    // The orphan row links to the room's lifecycle panel instead of embedding a
    // retire form inside the report.
    expect(report.body).toContain(`href="/manager/rooms/${gen!.id}/edit#lifecycle"`);
  });

  it("renders the form with a dim expiry note for an unknown or expired report id", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/manager/manifest?report=${crypto.randomUUID()}`,
      headers: staffHeaders,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(
      '<p class="dim">That report has expired — re-ingest to see details.</p>',
    );
    expect(res.body).toContain('action="/manager/manifest"');
  });
});
