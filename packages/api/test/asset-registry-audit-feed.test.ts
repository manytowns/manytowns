import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, schema } from "@manytowns/db";
import { createRegistryAuditFeedService } from "../src/asset-registry/audit-feed.ts";

const TEST_DB = "platform_test_registry_audit_feed";
const FILTERED_ACTION = "registry_feed_filter_test";
const OTHER_ACTION = "registry_feed_other_test";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let primaryActorId: string;
let secondaryActorId: string;
let liveAssetId: string;
let retainedAssetId: string;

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

  const actors = await db
    .insert(schema.players)
    .values([
      {
        authentikSub: "registry-audit-feed-primary",
        email: "registry-audit-feed-primary@example.test",
        displayName: "Registry Ada",
        isStaff: true,
      },
      {
        authentikSub: "registry-audit-feed-secondary",
        email: "registry-audit-feed-secondary@example.test",
        displayName: "Registry Grace",
        isStaff: true,
      },
    ])
    .returning({ id: schema.players.id });
  primaryActorId = actors[0]!.id;
  secondaryActorId = actors[1]!.id;

  const [asset] = await db
    .insert(schema.assetRegistry)
    .values({
      assetType: "avatar_layer",
      manifestKey: "registry_audit_feed_hat",
      source: "staff",
      displayName: "Registry audit hat",
      presentationCategory: "headwear",
      tags: [],
      availabilityState: "draft",
      moderationState: "draft",
      tier: "public",
      healthStatus: "healthy",
      healthReasons: [],
      overlayPolicy: "regenerate",
      licenseShareAlike: false,
      licenseAddl: [],
      typeName: "registry_audit_feed_slot",
      zPositions: [100],
      supportedBodyTypes: ["male", "female"],
      sourceTags: ["fixture"],
      requiredTags: [],
      variants: ["brown"],
      matchBodyColor: false,
      aliases: [],
    })
    .returning({ id: schema.assetRegistry.id });
  liveAssetId = asset!.id;
  retainedAssetId = crypto.randomUUID();

  await db.insert(schema.assetRegistryAudit).values([
    {
      assetId: liveAssetId,
      actorKind: "staff",
      actorPlayerId: primaryActorId,
      action: FILTERED_ACTION,
      field: "displayName",
      oldValue: "First",
      newValue: "Second",
      createdAt: new Date("2026-08-01T01:00:00.000Z"),
    },
    {
      assetId: liveAssetId,
      actorKind: "staff",
      actorPlayerId: primaryActorId,
      action: FILTERED_ACTION,
      field: "displayName",
      oldValue: "Second",
      newValue: "Third",
      createdAt: new Date("2026-08-01T12:00:00.000Z"),
    },
    {
      assetId: retainedAssetId,
      actorKind: "staff",
      actorPlayerId: primaryActorId,
      action: FILTERED_ACTION,
      reason: "Retained after draft deletion",
      createdAt: new Date("2026-08-02T06:00:00.000Z"),
    },
    {
      assetId: liveAssetId,
      actorKind: "staff",
      actorPlayerId: primaryActorId,
      action: FILTERED_ACTION,
      createdAt: new Date("2026-08-03T00:00:00.000Z"),
    },
    {
      assetId: liveAssetId,
      actorKind: "staff",
      actorPlayerId: secondaryActorId,
      action: FILTERED_ACTION,
      createdAt: new Date("2026-08-02T07:00:00.000Z"),
    },
    {
      assetId: liveAssetId,
      actorKind: "staff",
      actorPlayerId: primaryActorId,
      action: OTHER_ACTION,
      createdAt: new Date("2026-08-02T08:00:00.000Z"),
    },
    {
      assetId: liveAssetId,
      actorKind: "system",
      action: FILTERED_ACTION,
      createdAt: new Date("2026-08-02T09:00:00.000Z"),
    },
  ]);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("asset registry audit feed", () => {
  it("keeps filtered page numbers stable when an audit is inserted between requests", async () => {
    const service = createRegistryAuditFeedService(db);
    const filter = {
      actorPlayerId: primaryActorId,
      action: FILTERED_ACTION,
      createdFrom: new Date("2026-08-01T00:00:00.000Z"),
      createdBefore: new Date("2026-08-03T00:00:00.000Z"),
      page: 1,
      pageSize: 2,
    };

    const first = await service.listRegistryAudit(filter);
    expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(first.items.map(({ at }) => at.toISOString())).toEqual([
      "2026-08-02T06:00:00.000Z",
      "2026-08-01T12:00:00.000Z",
    ]);
    expect(first.items.every(({ actor }) => actor === "Registry Ada")).toBe(true);
    expect(first.items[0]).toMatchObject({
      assetId: retainedAssetId,
      assetType: null,
      assetDisplayName: null,
      reason: "Retained after draft deletion",
    });
    expect(first.items[1]).toMatchObject({
      assetId: liveAssetId,
      assetType: "avatar_layer",
      assetDisplayName: "Registry audit hat",
      assetManifestKey: "registry_audit_feed_hat",
    });
    expect(first.actors).toEqual(
      expect.arrayContaining([
        { id: primaryActorId, displayName: "Registry Ada" },
        { id: secondaryActorId, displayName: "Registry Grace" },
      ]),
    );
    expect(first.actions).toEqual(expect.arrayContaining([FILTERED_ACTION, OTHER_ACTION]));

    const [insertedBetweenPages] = await db
      .insert(schema.assetRegistryAudit)
      .values({
        assetId: liveAssetId,
        actorKind: "staff",
        actorPlayerId: primaryActorId,
        action: FILTERED_ACTION,
        createdAt: new Date("2026-08-02T10:00:00.000Z"),
      })
      .returning({ id: schema.assetRegistryAudit.id });
    expect(insertedBetweenPages!.id).toBeGreaterThan(BigInt(first.snapshotMaxId));

    const second = await service.listRegistryAudit({
      ...filter,
      maxAuditId: BigInt(first.snapshotMaxId),
      page: 2,
    });
    expect(second).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(second.snapshotMaxId).toBe(first.snapshotMaxId);
    expect(second.items.map(({ at }) => at.toISOString())).toEqual(["2026-08-01T01:00:00.000Z"]);
    expect(second.items.some(({ id }) => id === insertedBetweenPages!.id.toString())).toBe(false);

    const clamped = await service.listRegistryAudit({
      ...filter,
      maxAuditId: BigInt(first.snapshotMaxId),
      page: 999,
    });
    expect(clamped.page).toBe(2);
    expect(clamped.items.map(({ id }) => id)).toEqual(second.items.map(({ id }) => id));
  });

  it("filters system events separately and uses the actor-kind fallback label", async () => {
    const service = createRegistryAuditFeedService(db);
    const result = await service.listRegistryAudit({
      actorKind: "system",
      action: FILTERED_ACTION,
      createdFrom: new Date("2026-08-02T00:00:00.000Z"),
      createdBefore: new Date("2026-08-03T00:00:00.000Z"),
      page: 1,
      pageSize: 50,
    });

    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      actorKind: "system",
      actorPlayerId: null,
      actor: "system",
      action: FILTERED_ACTION,
    });
  });
});
