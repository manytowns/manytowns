import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import { loadPropPresentationTaxonomy } from "../src/asset-registry/prop-taxonomy.ts";
import { loadConfig } from "../src/config.ts";
import { signRoomToken } from "../src/room-token.ts";
import { buildingMaterialCatalog } from "../src/routes/manager/materials.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_REQUIRED_SECRETS,
  TEST_ROOM_TOKEN_SECRET,
} from "./internal-secret-fixture.ts";

const TEST_DB = "platform_test_building_materials";
const manifest = loadWorldPropManifest(
  new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
);
const taxonomy = loadPropPresentationTaxonomy(
  manifest,
  new URL("../../wa-maps/generated/prop-presentation-taxonomy.json", import.meta.url),
);
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv);

const PLAYER_SUB = "building-materials-player";
const ROOM_A_PATH = "maps/test-materials/ashfall/main.wam";
const ROOM_B_PATH = "maps/test-materials/oldtown/main.wam";

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;

interface MaterialFamilyPayload {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
}

function roomHeaders(roomId?: string) {
  return {
    "x-room-token": signRoomToken(
      PLAYER_SUB,
      TEST_ROOM_TOKEN_SECRET,
      Date.now(),
      undefined,
      roomId ? { roomId } : {},
    ),
  };
}

function familyMap(body: { families: MaterialFamilyPayload[] }): Map<string, boolean> {
  return new Map(body.families.map((family) => [family.id, family.enabled]));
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

  await db.insert(schema.players).values({
    authentikSub: PLAYER_SUB,
    email: "materials@example.test",
    displayName: "Materials Player",
  });
  const [worldA] = await db
    .insert(schema.worlds)
    .values({ slug: "materials-ashfall", name: "Ashfall" })
    .returning();
  const [worldB] = await db
    .insert(schema.worlds)
    .values({ slug: "materials-oldtown", name: "Oldtown" })
    .returning();
  await db.insert(schema.rooms).values([
    { worldId: worldA!.id, path: ROOM_A_PATH, name: "Ashfall Main", source: "staff" },
    { worldId: worldB!.id, path: ROOM_B_PATH, name: "Oldtown Main", source: "staff" },
  ]);
  // World A disables a roof family; world B disables a wall family. Neither
  // world has rows for anything else (no row = enabled).
  await db.insert(schema.worldMaterialFamilies).values([
    { worldId: worldA!.id, familyId: "roof:slate-mauve", enabled: false },
    { worldId: worldB!.id, familyId: "wall:brick-red", enabled: false },
    // An explicit enabled=true row must read the same as no row at all.
    { worldId: worldA!.id, familyId: "storefront:storefront-cream", enabled: true },
  ]);

  app = buildApp({ config, db, worldPropManifest: manifest, worldPropTaxonomy: taxonomy });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("building-materials runtime endpoint", () => {
  it("fails closed on missing, invalid, and unknown-identity tokens", async () => {
    const missing = await app.inject({
      method: "GET",
      url: "/editor-assets/building-materials.json",
    });
    expect(missing.statusCode).toBe(401);

    const invalid = await app.inject({
      method: "GET",
      url: "/editor-assets/building-materials.json",
      headers: { "x-room-token": "invalid" },
    });
    expect(invalid.statusCode).toBe(401);

    const before = await db.select().from(schema.players);
    const unknown = await app.inject({
      method: "GET",
      url: "/editor-assets/building-materials.json",
      headers: {
        "x-room-token": signRoomToken(
          "unknown-materials-identity",
          TEST_ROOM_TOKEN_SECRET,
          Date.now(),
        ),
      },
    });
    expect(unknown.statusCode).toBe(401);
    expect(await db.select().from(schema.players)).toHaveLength(before.length);
  });

  it("serves the room's world toggles over the full catalog, private and uncached", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/editor-assets/building-materials.json",
      headers: roomHeaders(ROOM_A_PATH),
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.headers.vary).toContain("x-room-token");
    const body = response.json() as { schemaVersion: string; families: MaterialFamilyPayload[] };
    expect(body.schemaVersion).toBe("building-materials@1");
    // ALL catalog families are present with resolved state, not only rows.
    const catalog = buildingMaterialCatalog();
    expect(body.families.map(({ id }) => id)).toEqual(catalog.map(({ id }) => id));
    expect(body.families.map(({ kind }) => kind)).toEqual(catalog.map(({ kind }) => kind));
    const families = familyMap(body);
    expect(families.get("roof:slate-mauve")).toBe(false);
    expect(families.get("storefront:storefront-cream")).toBe(true);
    // World B's override must not leak into world A.
    expect(families.get("wall:brick-red")).toBe(true);
  });

  it("filters toggles by the token room's world", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/editor-assets/building-materials.json",
      headers: roomHeaders(ROOM_B_PATH),
    });

    expect(response.statusCode).toBe(200);
    const families = familyMap(response.json());
    expect(families.get("wall:brick-red")).toBe(false);
    expect(families.get("roof:slate-mauve")).toBe(true);
  });

  it("serves all-enabled defaults for unregistered rooms and roomless tokens", async () => {
    const unregistered = await app.inject({
      method: "GET",
      url: "/editor-assets/building-materials.json",
      headers: roomHeaders("maps/test-materials/nowhere/main.wam"),
    });
    expect(unregistered.statusCode).toBe(200);
    expect([...familyMap(unregistered.json()).values()].every(Boolean)).toBe(true);

    const roomless = await app.inject({
      method: "GET",
      url: "/editor-assets/building-materials.json",
      headers: roomHeaders(),
    });
    expect(roomless.statusCode).toBe(200);
    const families = familyMap(roomless.json());
    expect(families.size).toBe(buildingMaterialCatalog().length);
    expect([...families.values()].every(Boolean)).toBe(true);
  });
});
