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
import {
  TEST_ADMIN_API_TOKEN,
  TEST_REQUIRED_SECRETS,
  TEST_ROOM_TOKEN_SECRET,
} from "./internal-secret-fixture.ts";

const TEST_DB = "platform_test_building_placement";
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

const STAFF_SUB = "placement-staff";
const PLAYER_SUB = "placement-player";
// A room the release build stamps buildings into, and one it does not.
const ROOM_PATH = "maps/sandbox/build-sandbox.wam";
const OTHER_PATH = "maps/test-placement/ashfall/main.wam";

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;
let roomId: string;

function tokenFor(sub: string, roomPath?: string) {
  return signRoomToken(
    sub,
    TEST_ROOM_TOKEN_SECRET,
    Date.now(),
    undefined,
    roomPath ? { roomId: roomPath } : {},
  );
}

const validBody = (over: Record<string, unknown> = {}) => ({
  kind: "banded",
  x: 4,
  y: 20,
  width: 5,
  depth: 2,
  roofRecipe: "pyramid-hip",
  roofFamily: "slate-mauve",
  floors: [{ family: "brick-red" }],
  storefront: "storefront-cream",
  ...over,
});

async function post(sub: string, roomPath: string | undefined, body: unknown, query = "") {
  return app.inject({
    method: "POST",
    url: `/editor-assets/building${query}`,
    headers: { "x-room-token": tokenFor(sub, roomPath), "content-type": "application/json" },
    payload: JSON.stringify(body),
  });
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

  await db.insert(schema.players).values([
    { authentikSub: STAFF_SUB, email: "staff@example.test", displayName: "Staff", isStaff: true },
    { authentikSub: PLAYER_SUB, email: "player@example.test", displayName: "Player" },
  ]);
  const [world] = await db
    .insert(schema.worlds)
    .values({ slug: "placement-ashfall", name: "Ashfall" })
    .returning();
  // The migrations seed this path in the default world; the token names a path
  // only, so leave one room holding it.
  await db.delete(schema.rooms).where(eq(schema.rooms.path, ROOM_PATH));
  const [room] = await db
    .insert(schema.rooms)
    .values({ worldId: world!.id, path: ROOM_PATH, name: "Ashfall Main", source: "staff" })
    .returning();
  roomId = room!.id;
  await db
    .insert(schema.rooms)
    .values({ worldId: world!.id, path: OTHER_PATH, name: "Ashfall Main", source: "staff" });
  // This world has disabled the maroon roof family.
  await db
    .insert(schema.worldMaterialFamilies)
    .values({ worldId: world!.id, familyId: "roof:maroon", enabled: false });

  app = buildApp({ config, db, worldPropManifest: manifest, worldPropTaxonomy: taxonomy });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

async function buildingCount(): Promise<number> {
  return (
    await db.select().from(schema.roomBuildings).where(eq(schema.roomBuildings.roomId, roomId))
  ).length;
}

describe("building placement runtime endpoint", () => {
  it("fails closed on missing, invalid, and unknown-identity tokens", async () => {
    const missing = await app.inject({
      method: "POST",
      url: "/editor-assets/building",
      headers: { "content-type": "application/json" },
      payload: "{}",
    });
    expect(missing.statusCode).toBe(401);
    const invalid = await app.inject({
      method: "POST",
      url: "/editor-assets/building",
      headers: { "x-room-token": "nope", "content-type": "application/json" },
      payload: "{}",
    });
    expect(invalid.statusCode).toBe(401);
    const unknown = await post("no-such-identity", ROOM_PATH, validBody());
    expect(unknown.statusCode).toBe(401);
    expect(await buildingCount()).toBe(0);
  });

  it("forbids a non-staff player", async () => {
    const res = await post(PLAYER_SUB, ROOM_PATH, validBody());
    expect(res.statusCode).toBe(403);
    expect(await buildingCount()).toBe(0);
  });

  it("rejects a family the world disabled, and an undersize footprint, without writing", async () => {
    const disabled = await post(STAFF_SUB, ROOM_PATH, validBody({ roofFamily: "maroon" }));
    expect(disabled.statusCode).toBe(400);
    expect(disabled.json().error).toMatch(/disabled in this world/);

    const undersize = await post(STAFF_SUB, ROOM_PATH, validBody({ width: 3 }));
    expect(undersize.statusCode).toBe(400);
    expect(undersize.json().error).toMatch(/width ≥ 4/);

    const malformed = await post(STAFF_SUB, ROOM_PATH, { kind: "banded", x: 1 });
    expect(malformed.statusCode).toBe(400);
    expect(await buildingCount()).toBe(0);
  });

  it("404s a token whose room is not in the registry", async () => {
    const res = await post(STAFF_SUB, "maps/ghost/room.wam", validBody());
    expect(res.statusCode).toBe(404);
    expect(await buildingCount()).toBe(0);
  });

  it("stores a valid building for a staff player and echoes ok", async () => {
    const res = await post(STAFF_SUB, ROOM_PATH, validBody());
    expect(res.statusCode).toBe(201);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.json()).toMatchObject({ ok: true });
    const rows = await db
      .select()
      .from(schema.roomBuildings)
      .where(eq(schema.roomBuildings.roomId, roomId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "banded",
      width: 5,
      roofFamily: "slate-mauve",
      createdBy: `player:${STAFF_SUB}`,
    });
    expect(rows[0]!.floors).toEqual([{ family: "brick-red" }]);
  });

  const send = (method: "GET" | "DELETE", sub: string, roomPath: string, query = "") =>
    app.inject({
      method,
      url: `/editor-assets/building${query}`,
      headers: { "x-room-token": tokenFor(sub, roomPath) },
    });
  const cabin = (over: Record<string, unknown> = {}) => ({
    kind: "timber",
    x: 14,
    y: 20,
    width: 6,
    depth: 1,
    roofRecipe: "low-porch",
    roofFamily: "plank-brown",
    floors: [{ family: "log" }],
    door: { prefab: "DOOR_BOARD_BROWN", col: 2 },
    windows: { prefab: "WINDOW_BLUE_A" },
    ...over,
  });

  it("refuses a room no release build puts buildings in", async () => {
    const res = await post(STAFF_SUB, OTHER_PATH, validBody());
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/no release build consumes buildings/);
    expect((await send("GET", STAFF_SUB, OTHER_PATH)).json().canBuild).toBe(false);
  });

  it("checks a building without saving it", async () => {
    const before = await buildingCount();
    const clear = await post(STAFF_SUB, ROOM_PATH, cabin(), "?check=1");
    expect(clear.statusCode).toBe(200);
    expect(clear.json().reason).toBeNull();
    expect(clear.json().shape.roof.length).toBeGreaterThan(0);
    // The brick building saved above stands at (4,20), five wide.
    const clash = await post(STAFF_SUB, ROOM_PATH, cabin({ x: 6 }), "?check=1");
    expect(clash.json().reason).toMatch(/overlaps the 5×2 building/);
    expect((await post(STAFF_SUB, ROOM_PATH, cabin({ x: 6 }))).statusCode).toBe(400);
    expect(await buildingCount()).toBe(before);
  });

  it("keeps a cabin's shape, door and windows, and lists, replaces and removes it", async () => {
    expect((await post(STAFF_SUB, ROOM_PATH, cabin())).statusCode).toBe(201);
    const listed = (await send("GET", STAFF_SUB, ROOM_PATH)).json();
    expect(listed.canBuild).toBe(true);
    expect(listed.kinds.timber.recipes.length).toBeGreaterThan(5);
    // Switched off in this world, so not on offer.
    expect(listed.kinds.banded.roofs.map((f: { id: string }) => f.id)).not.toContain("maroon");
    const saved = listed.buildings.find(
      (b: { record: { kind: string } }) => b.record.kind === "timber",
    );
    expect(saved.record).toEqual(cabin());
    expect(saved.shape.walls.length).toBeGreaterThan(0);

    const moved = await post(STAFF_SUB, ROOM_PATH, cabin({ x: 16 }), `?id=${saved.id}`);
    expect(moved.statusCode).toBe(200);
    expect(await buildingCount()).toBe(2);
    const missing = "00000000-0000-4000-8000-000000000000";
    expect((await post(STAFF_SUB, ROOM_PATH, cabin(), `?id=${missing}`)).statusCode).toBe(404);

    expect((await send("DELETE", STAFF_SUB, ROOM_PATH, `?id=${missing}`)).statusCode).toBe(404);
    expect((await send("DELETE", STAFF_SUB, OTHER_PATH, `?id=${saved.id}`)).statusCode).toBe(404);
    expect((await send("DELETE", STAFF_SUB, ROOM_PATH, `?id=${saved.id}`)).statusCode).toBe(200);
    expect(await buildingCount()).toBe(1);
  });

  it("keeps the list and removal from players", async () => {
    expect((await send("GET", PLAYER_SUB, ROOM_PATH)).statusCode).toBe(403);
    expect((await send("DELETE", PLAYER_SUB, ROOM_PATH, "?id=x")).statusCode).toBe(403);
    expect(await buildingCount()).toBe(1);
  });
});
