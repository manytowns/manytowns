import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { buildApp } from "../src/app.ts";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import { loadPropPresentationTaxonomy } from "../src/asset-registry/prop-taxonomy.ts";
import { loadConfig } from "../src/config.ts";
import { signRoomToken } from "../src/room-token.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_ASSET_POLICY_INTERNAL_TOKEN,
  TEST_REGISTRY_ACTIVATION_TOKEN,
  TEST_REQUIRED_SECRETS,
  TEST_ROOM_TOKEN_SECRET,
  TEST_PROXY_ASSERTION_HEADERS,
} from "./internal-secret-fixture.ts";

const TEST_DB = "platform_test_world_prop_policy_routes";
const manifest = loadWorldPropManifest(
  new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
);
const taxonomy = loadPropPresentationTaxonomy(
  manifest,
  new URL("../../wa-maps/generated/prop-presentation-taxonomy.json", import.meta.url),
);
const [publicItem, staffItem, gmItem] = manifest.items;
const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
} as NodeJS.ProcessEnv);

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof buildApp>;

const players = {
  public: {
    sub: "prop-policy-public-canonical-sub",
    gameUserUuid: "mt:81001",
    isStaff: false,
    isGm: false,
  },
  staff: {
    sub: "prop-policy-staff-canonical-sub",
    gameUserUuid: "mt:81002",
    isStaff: true,
    isGm: false,
  },
  gm: {
    sub: "prop-policy-gm-canonical-sub",
    gameUserUuid: "mt:81003",
    isStaff: false,
    isGm: true,
  },
} as const;

function roomHeaders(sub: string) {
  return {
    "x-room-token": signRoomToken(sub, TEST_ROOM_TOKEN_SECRET, Date.now()),
  };
}

function internalHeaders(token = TEST_ASSET_POLICY_INTERNAL_TOKEN) {
  return { authorization: `Bearer ${token}` };
}

function lexical(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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
  await db.insert(schema.players).values(
    Object.entries(players).map(([name, player]) => ({
      authentikSub: player.sub,
      gameUserUuid: player.gameUserUuid,
      email: `${name}@prop-policy.example.test`,
      displayName: `Prop policy ${name}`,
      isStaff: player.isStaff,
      isGm: player.isGm,
    })),
  );
  app = buildApp({
    config,
    db,
    game: { name: "moved", open: () => ({ formerPropCollection: "Props of old" }) },
    worldPropManifest: manifest,
    worldPropTaxonomy: taxonomy,
  });
  await app.ready();
  await db
    .update(schema.assetRegistry)
    .set({ tier: "staff" })
    .where(eq(schema.assetRegistry.manifestKey, staffItem!.manifestKey));
  await db
    .update(schema.assetRegistry)
    .set({ tier: "gm" })
    .where(eq(schema.assetRegistry.manifestKey, gmItem!.manifestKey));
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("world-prop policy routes", () => {
  it("runs a production-manifest baseline with generated presentation defaults", async () => {
    const rows = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.assetType, "world_prop"));
    const assignments = new Map(taxonomy.items.map((item) => [item.manifestKey, item]));
    expect(rows).toHaveLength(manifest.itemCount);
    expect(
      rows.every((row) => {
        const assignment = assignments.get(row.manifestKey);
        return (
          row.presentationCategory === assignment?.presentationCategory &&
          JSON.stringify(row.tags) === JSON.stringify(assignment.tags)
        );
      }),
    ).toBe(true);
    expect(rows.every((row) => row.availabilityState === "live")).toBe(true);
  });

  it("renders the real staff manager inventory and compiler-backed detail", async () => {
    const servedCollection = {
      collectionName: manifest.collectionName,
      tags: [],
      version: "1",
      collection: manifest.items
        .map((item) => ({
          id: item.manifestKey,
          name: item.displayName,
          tags: [...item.tags],
          imagePath: item.imagePath,
          direction: "Down",
          color: "default",
          ...(item.collisionGrid
            ? { collisionGrid: item.collisionGrid.map((row) => [...row]) }
            : {}),
        }))
        .sort(
          (left, right) =>
            lexical(left.tags[0] ?? "", right.tags[0] ?? "") ||
            lexical(left.name, right.name) ||
            lexical(left.id, right.id),
        ),
    };
    const mapStorageFetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify(servedCollection), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const headers = {
      ...TEST_PROXY_ASSERTION_HEADERS,
      "x-authentik-uid": players.staff.sub,
      "x-authentik-email": "staff@prop-policy.example.test",
      "x-authentik-username": "prop-policy-staff",
    };
    const list = await app.inject({
      method: "GET",
      url: "/manager/assets/props?view=records",
      headers,
    });
    expect(list.statusCode).toBe(200);
    expect(list.headers["cache-control"]).toBe("no-store");
    expect(list.body).toContain("Prop catalog");
    expect(list.body).toContain(`<b>${manifest.itemCount.toLocaleString("en-US")}</b> props`);
    // The catalog lists by display name, so page one opens with the first name in that order;
    // an item picked by manifest order drops off the page whenever earlier names are added.
    const firstListed = [...manifest.items].sort(
      (left, right) =>
        lexical(left.displayName, right.displayName) ||
        lexical(left.manifestKey, right.manifestKey),
    )[0]!;
    // Rows name the prop as builders see it; its manifest key is on the prop's own page.
    expect(list.body).toContain(`aria-label="Select ${firstListed.displayName}"`);
    expect(list.body).not.toContain(firstListed.manifestKey);
    expect(list.body).toContain(">in sync<");
    expect(mapStorageFetch).toHaveBeenCalledWith(
      "http://map-storage:3000/maps/collections/props/PropCollection.json",
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
    mapStorageFetch.mockRestore();

    const row = await db.query.assetRegistry.findFirst({
      where: eq(schema.assetRegistry.manifestKey, publicItem!.manifestKey),
    });
    const detail = await app.inject({
      method: "GET",
      url: `/manager/assets/props/${row!.id}`,
      headers,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain(publicItem!.displayName);
    expect(detail.body).toContain(publicItem!.manifestKey);
    expect(detail.body).toContain(publicItem!.sourceAtlas.packName);
    expect(detail.body).toContain(publicItem!.sourceDigest);
    expect(detail.body).toContain("Where this art can be used");
    expect(detail.body).toContain("Can place this prop during play.");
    expect(detail.body).toContain("Staff can arrange this prop in the map maker");
    try {
      await db
        .update(schema.assetRegistry)
        .set({ availabilityState: "draft", moderationState: "draft" })
        .where(eq(schema.assetRegistry.id, row!.id));
      const draft = await app.inject({
        method: "GET",
        url: `/manager/assets/props/${row!.id}`,
        headers,
      });
      expect(draft.statusCode).toBe(200);
      expect(draft.body).toContain("Where this art can be used");
      expect(draft.body).toContain("This prop has not been published.");
      expect(draft.body).toContain("Staff can arrange this prop in the map maker");
      expect(draft.body).not.toContain("before builders can use it");
    } finally {
      await db
        .update(schema.assetRegistry)
        .set({ availabilityState: row!.availabilityState, moderationState: row!.moderationState })
        .where(eq(schema.assetRegistry.id, row!.id));
    }
  });

  it("keeps the integrated art intake behind the manager role and origin guards", async () => {
    const staffHeaders = {
      ...TEST_PROXY_ASSERTION_HEADERS,
      "x-authentik-uid": players.staff.sub,
      "x-authentik-email": "staff@prop-policy.example.test",
      "x-authentik-username": "prop-policy-staff",
    };
    for (const path of ["/assets/add", "/assets/add/prop", "/assets/add/pack"]) {
      const page = await app.inject({
        method: "GET",
        url: `/manager${path}`,
        headers: staffHeaders,
      });
      expect(page.statusCode).toBe(200);
      expect(page.headers["cache-control"]).toContain("no-store");
      const anonymous = await app.inject({ method: "GET", url: `/manager${path}` });
      expect(anonymous.statusCode).toBe(401);
      const player = await app.inject({
        method: "GET",
        url: `/manager${path}`,
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": players.public.sub,
          "x-authentik-email": "public@prop-policy.example.test",
          "x-authentik-username": "prop-policy-public",
        },
      });
      expect(player.statusCode).toBe(403);
    }
    const rejectedWrite = await app.inject({
      method: "POST",
      url: "/manager/assets/add/prop/send",
      headers: { ...staffHeaders, origin: "https://other.example.com" },
      payload: {},
    });
    expect(rejectedWrite.statusCode).toBe(403);
    expect(rejectedWrite.body).toBe("Forbidden");
  });

  it("serves a private/no-store room-token policy from current player authority", async () => {
    const normal = await app.inject({
      method: "GET",
      url: "/editor-assets/prop-policy.json",
      headers: roomHeaders(players.public.sub),
    });
    expect(normal.statusCode).toBe(200);
    expect(normal.headers["cache-control"]).toBe("private, no-store");
    expect(normal.headers.vary).toContain("x-room-token");
    expect(Object.keys(normal.json()).sort()).toEqual(["assets", "digest", "schemaVersion"]);
    expect(normal.json().schemaVersion).toBe("prop-placement-policy@1");
    const normalKeys = new Set(
      normal.json().assets.map((asset: { manifestKey: string }) => asset.manifestKey),
    );
    expect(normalKeys.has(publicItem!.manifestKey)).toBe(true);
    expect(normalKeys.has(staffItem!.manifestKey)).toBe(false);
    expect(normalKeys.has(gmItem!.manifestKey)).toBe(false);

    const staff = await app.inject({
      method: "GET",
      url: "/editor-assets/prop-policy.json",
      headers: roomHeaders(players.staff.sub),
    });
    const staffKeys = new Set(
      staff.json().assets.map((asset: { manifestKey: string }) => asset.manifestKey),
    );
    expect(staffKeys.has(publicItem!.manifestKey)).toBe(true);
    expect(staffKeys.has(staffItem!.manifestKey)).toBe(true);
    expect(staffKeys.has(gmItem!.manifestKey)).toBe(false);

    const v2 = await app.inject({
      method: "GET",
      url: "/editor-assets/prop-policy.v2.json",
      headers: roomHeaders(players.staff.sub),
    });
    expect(v2.statusCode).toBe(200);
    expect(v2.headers["cache-control"]).toBe("private, no-store");
    expect(v2.json()).toMatchObject({
      schemaVersion: "prop-placement-policy@2",
      categories: taxonomy.categories.map(({ id, label, order }) => ({ id, label, order })),
    });
    expect(Object.keys(v2.json()).sort()).toEqual([
      "assets",
      "categories",
      "digest",
      "schemaVersion",
    ]);
    const categoryIds = new Set(taxonomy.categories.map(({ id }) => id));
    expect(
      v2
        .json()
        .assets.every((asset: { presentationCategory: string }) =>
          categoryIds.has(asset.presentationCategory),
        ),
    ).toBe(true);

    const gm = await app.inject({
      method: "GET",
      url: "/editor-assets/prop-policy.json",
      headers: roomHeaders(players.gm.sub),
    });
    const gmKeys = new Set(
      gm.json().assets.map((asset: { manifestKey: string }) => asset.manifestKey),
    );
    expect(gmKeys.has(publicItem!.manifestKey)).toBe(true);
    expect(gmKeys.has(staffItem!.manifestKey)).toBe(true);
    expect(gmKeys.has(gmItem!.manifestKey)).toBe(true);
  });

  it("rejects invalid and unknown room-token identities without provisioning rows", async () => {
    const before = await db.select().from(schema.players);
    const invalid = await app.inject({
      method: "GET",
      url: "/editor-assets/prop-policy.json",
      headers: { "x-room-token": "invalid" },
    });
    expect(invalid.statusCode).toBe(401);
    const unknown = await app.inject({
      method: "GET",
      url: "/editor-assets/prop-policy.json",
      headers: roomHeaders("unknown-policy-identity"),
    });
    expect(unknown.statusCode).toBe(401);
    expect(await db.select().from(schema.players)).toHaveLength(before.length);
  });

  it("enforces the exact dedicated-token placement contract and fails closed", async () => {
    const validBody = {
      collectionName: "World Props",
      manifestKey: publicItem!.manifestKey,
      playerIdentifier: players.public.gameUserUuid,
    };
    const allowed = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: validBody,
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual({ schemaVersion: "prop-placement-decision@1", allowed: true });

    const oidcSubjectIsNotTheWaCommandIdentity = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: { ...validBody, playerIdentifier: players.public.sub },
    });
    expect(oidcSubjectIsNotTheWaCommandIdentity.statusCode).toBe(403);

    for (const response of [
      await app.inject({
        method: "POST",
        url: "/internal/assets/props/placement-decision",
        headers: internalHeaders(TEST_REGISTRY_ACTIVATION_TOKEN),
        payload: validBody,
      }),
      await app.inject({
        method: "POST",
        url: "/internal/assets/props/placement-decision",
        payload: validBody,
      }),
    ]) {
      expect(response.statusCode).toBe(403);
    }

    const underItsFormerName = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: { ...validBody, collectionName: "Props of old" },
    });
    expect(underItsFormerName.statusCode).toBe(200);

    const wrongCollection = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: { ...validBody, collectionName: "somebody else's props" },
    });
    expect(wrongCollection.statusCode).toBe(400);
    const extraField = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: { ...validBody, unexpected: true },
    });
    expect(extraField.statusCode).toBe(400);
    const absentId = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: { ...validBody, manifestKey: "mt:not-real:MISSING_PROP" },
    });
    expect(absentId.statusCode).toBe(403);
  });

  it("reads current tiers and denies unknown internal identities without creating them", async () => {
    const before = await db.select().from(schema.players);
    const normalDenied = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: {
        collectionName: "World Props",
        manifestKey: staffItem!.manifestKey,
        playerIdentifier: players.public.gameUserUuid,
      },
    });
    expect(normalDenied.statusCode).toBe(403);
    const staffAllowed = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: {
        collectionName: "World Props",
        manifestKey: staffItem!.manifestKey,
        playerIdentifier: players.staff.gameUserUuid,
      },
    });
    expect(staffAllowed.statusCode).toBe(200);
    const unknown = await app.inject({
      method: "POST",
      url: "/internal/assets/props/placement-decision",
      headers: internalHeaders(),
      payload: {
        collectionName: "World Props",
        manifestKey: publicItem!.manifestKey,
        playerIdentifier: "unknown-internal-identity",
      },
    });
    expect(unknown.statusCode).toBe(403);
    expect(await db.select().from(schema.players)).toHaveLength(before.length);
  });

  it("denies furnishing for deactivated and reauthentication-held game identities", async () => {
    const decision = (manifestKey: string, playerIdentifier: string) =>
      app.inject({
        method: "POST",
        url: "/internal/assets/props/placement-decision",
        headers: internalHeaders(),
        payload: {
          collectionName: "World Props",
          manifestKey,
          playerIdentifier,
        },
      });

    try {
      await db
        .update(schema.players)
        .set({ identityActive: false })
        .where(eq(schema.players.gameUserUuid, players.public.gameUserUuid));
      expect(
        (await decision(publicItem!.manifestKey, players.public.gameUserUuid)).statusCode,
      ).toBe(403);

      await db
        .update(schema.players)
        .set({
          roomTokenReauthRequired: true,
          roomTokenReauthAfter: new Date("2026-08-13T12:00:00.000Z"),
        })
        .where(eq(schema.players.gameUserUuid, players.staff.gameUserUuid));
      expect((await decision(staffItem!.manifestKey, players.staff.gameUserUuid)).statusCode).toBe(
        403,
      );
    } finally {
      await db
        .update(schema.players)
        .set({ identityActive: true })
        .where(eq(schema.players.gameUserUuid, players.public.gameUserUuid));
      await db
        .update(schema.players)
        .set({ roomTokenReauthRequired: false, roomTokenReauthAfter: null })
        .where(eq(schema.players.gameUserUuid, players.staff.gameUserUuid));
    }
  });
});
