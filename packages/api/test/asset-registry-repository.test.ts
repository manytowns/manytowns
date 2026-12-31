import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import {
  activateAvatarManifest,
  createAvatarAssetAdminService,
  loadAvatarRegistryRecords,
} from "../src/asset-registry/repository.ts";
import { loadWorldPropManifest } from "../src/asset-registry/prop-manifest.ts";
import { loadPropPresentationTaxonomy } from "../src/asset-registry/prop-taxonomy.ts";
import {
  activateWorldPropManifest,
  createWorldPropAssetAdminService,
  loadWorldPropRegistryRows,
} from "../src/asset-registry/prop-repository.ts";
import { getCatalog, useGameCharacters } from "../src/lpc-catalog.ts";

const TEST_DB = "platform_test_asset_repository";
const OLD_VERSION = new Date("2026-01-01T00:00:00.000Z");
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let staff: typeof schema.players.$inferSelect;
let player: typeof schema.players.$inferSelect;

const catalog = getCatalog();
const productionWorldPropManifest = () =>
  loadWorldPropManifest(
    new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
  );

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
        authentikSub: "asset-repository-staff",
        email: "asset-repository-staff@example.test",
        displayName: "Asset Repository Staff",
        isStaff: true,
      },
      {
        authentikSub: "asset-repository-player",
        email: "asset-repository-player@example.test",
        displayName: "Asset Repository Player",
      },
    ])
    .returning();
  staff = actors[0]!;
  player = actors[1]!;
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

type AssetInsert = typeof schema.assetRegistry.$inferInsert;

async function insertStaffAsset(overrides: Partial<AssetInsert> = {}) {
  const manifestKey = overrides.manifestKey ?? `repository-${crypto.randomUUID()}`;
  const [row] = await db
    .insert(schema.assetRegistry)
    .values({
      assetType: "avatar_layer",
      manifestKey,
      source: "staff",
      displayName: "Repository fixture",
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
      typeName: `repository_slot_${crypto.randomUUID()}`,
      zPositions: [100],
      supportedBodyTypes: ["male", "female"],
      sourceTags: ["fixture"],
      requiredTags: [],
      variants: ["black", "blue"],
      matchBodyColor: false,
      aliases: [],
      createdAt: OLD_VERSION,
      updatedAt: OLD_VERSION,
      ...overrides,
    })
    .returning();
  return row!;
}

const versionOf = (row: typeof schema.assetRegistry.$inferSelect): string =>
  row.updatedAt.toISOString();

async function rowById(id: string) {
  const [row] = await db.select().from(schema.assetRegistry).where(eq(schema.assetRegistry.id, id));
  return row;
}

async function auditsFor(assetId: string) {
  return db
    .select()
    .from(schema.assetRegistryAudit)
    .where(eq(schema.assetRegistryAudit.assetId, assetId))
    .orderBy(schema.assetRegistryAudit.id);
}

describe("avatar asset registry repository", () => {
  it("preserves the historical live baseline and discovers later catalog identities as drafts", async () => {
    const before = await loadAvatarRegistryRecords(db);
    const beforeAudits = await db.select().from(schema.assetRegistryAudit);
    expect(before).toHaveLength(600);
    expect(
      before.every(
        (record) =>
          record.source === "compiler" &&
          record.availabilityState === "live" &&
          record.moderationState === "live" &&
          record.healthStatus === "healthy" &&
          record.tier === "public",
      ),
    ).toBe(true);
    const beforeKeys = new Set(before.map((record) => record.manifestKey));
    const expectedCreated = Object.keys(catalog.items).filter((key) => !beforeKeys.has(key));

    const first = await activateAvatarManifest(catalog, db);
    const second = await activateAvatarManifest(catalog, db);

    expect(first).toMatchObject({
      mode: "incremental",
      manifestCount: Object.keys(catalog.items).length,
      createdCount: expectedCreated.length,
      matchedCount: Object.keys(catalog.items).length - expectedCreated.length,
    });
    expect(second).toMatchObject({
      mode: "incremental",
      manifestCount: Object.keys(catalog.items).length,
      createdCount: 0,
      matchedCount: Object.keys(catalog.items).length,
    });

    const records = await loadAvatarRegistryRecords(db);
    expect(records).toHaveLength(before.length + expectedCreated.length);
    for (const manifestKey of expectedCreated) {
      expect(records.find((record) => record.manifestKey === manifestKey)).toMatchObject({
        source: "compiler",
        availabilityState: "draft",
        moderationState: "draft",
        healthStatus: "healthy",
        tier: "public",
      });
    }
    expect(await db.select().from(schema.assetRegistryAudit)).toHaveLength(
      beforeAudits.length + expectedCreated.length,
    );
  });

  it("discovers future catalog identities as drafts and audits orphan/recovery without deleting", async () => {
    const manifestKey = `future-catalog-${crypto.randomUUID()}`;
    const futureCatalog = {
      ...catalog,
      items: {
        ...catalog.items,
        [manifestKey]: {
          typeName: `future_slot_${crypto.randomUUID()}`,
          name: "Future catalog layer",
          variants: ["black"],
          matchBodyColor: false,
          tags: [],
          requiredTags: [],
          path: [],
          region: "accessories",
          supportedBodyTypes: ["male"],
          forcesShareAlike: false,
          zBands: [100],
        },
      },
    };

    const discovered = await activateAvatarManifest(futureCatalog, db);
    expect(discovered.createdCount).toBe(1);
    let [row] = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.manifestKey, manifestKey));
    expect(row).toMatchObject({
      source: "compiler",
      availabilityState: "draft",
      moderationState: "draft",
      healthStatus: "healthy",
    });
    expect((await auditsFor(row!.id)).map((audit) => audit.action)).toEqual([
      "manifest_discovered",
    ]);

    expect((await activateAvatarManifest(futureCatalog, db)).createdCount).toBe(0);
    expect(await auditsFor(row!.id)).toHaveLength(1);

    await activateAvatarManifest(catalog, db);
    [row] = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.manifestKey, manifestKey));
    expect(row).toMatchObject({ availabilityState: "draft", healthStatus: "orphaned" });

    await activateAvatarManifest(futureCatalog, db);
    [row] = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.manifestKey, manifestKey));
    expect(row).toMatchObject({ availabilityState: "draft", healthStatus: "healthy" });
    expect((await auditsFor(row!.id)).map((audit) => audit.action)).toEqual([
      "manifest_discovered",
      "manifest_health",
      "manifest_health",
    ]);
  });

  it("updates metadata atomically, records actor/state audit, and rejects a stale version", async () => {
    const asset = await insertStaffAsset({
      displayName: "Old display name",
      sourceTags: ["immutable-provider"],
    });
    const service = createAvatarAssetAdminService(db, catalog);
    const input = {
      id: asset.id,
      actorPlayerId: staff.id,
      expectedVersion: versionOf(asset),
      displayName: "New display name",
      presentationCategory: "accessories" as const,
      tags: ["searchable", "winter"],
      tier: "staff" as const,
    };

    expect(await service.updateAvatarMetadata(input)).toEqual({ ok: true });
    const updated = (await rowById(asset.id))!;
    expect(updated).toMatchObject({
      displayName: "New display name",
      presentationCategory: "accessories",
      tags: ["searchable", "winter"],
      tier: "staff",
      aliases: ["Old display name"],
      sourceTags: ["immutable-provider"],
      updatedBy: staff.id,
    });
    expect(versionOf(updated)).not.toBe(versionOf(asset));
    expect(await service.getAvatarDetail(asset.id)).toMatchObject({
      displayName: "New display name",
      aliases: ["Old display name"],
    });

    const audit = await auditsFor(asset.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorKind: "staff",
      actorPlayerId: staff.id,
      action: "metadata_update",
      fromState: expect.objectContaining({ displayName: "Old display name" }),
      toState: expect.objectContaining({ displayName: "New display name" }),
    });

    expect(
      await service.updateAvatarMetadata({
        ...input,
        displayName: "Stale overwrite",
      }),
    ).toMatchObject({ ok: false, statusCode: 409, title: "Asset changed" });
    expect((await rowById(asset.id))!.displayName).toBe("New display name");
    expect(await auditsFor(asset.id)).toHaveLength(1);
  });

  it("can narrow an already non-public asset from staff to GM without inventing a public fallback loss", async () => {
    const slot = `repository-tier-${crypto.randomUUID()}`;
    const manifestKey = `repository-tier-${crypto.randomUUID()}`;
    const tierCatalog = {
      ...catalog,
      items: {
        ...catalog.items,
        [manifestKey]: {
          typeName: slot,
          name: "Tiered repository fixture",
          variants: ["black"],
          matchBodyColor: false,
          tags: [],
          requiredTags: [],
          path: [],
          region: "headwear",
          supportedBodyTypes: ["male"],
          forcesShareAlike: false,
          zBands: [100],
        },
      },
    };
    const asset = await insertStaffAsset({
      manifestKey,
      typeName: slot,
      displayName: "Tiered repository fixture",
      presentationCategory: "headwear",
      sourceTags: [],
      requiredTags: [],
      variants: ["black"],
      supportedBodyTypes: ["male"],
      tier: "staff",
      availabilityState: "live",
      moderationState: "live",
      publishedAt: new Date("2026-02-01T00:00:00.000Z"),
    });
    const service = createAvatarAssetAdminService(db, tierCatalog);

    expect(
      await service.updateAvatarMetadata({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(asset),
        displayName: asset.displayName,
        presentationCategory: "headwear",
        tags: [],
        tier: "gm",
      }),
    ).toEqual({ ok: true });
    expect((await rowById(asset.id))!.tier).toBe("gm");
  });

  it("appends normalized license metadata, audits each append, and rejects duplicates", async () => {
    const asset = await insertStaffAsset();
    const service = createAvatarAssetAdminService(db, catalog);
    expect(
      await service.addAvatarLicense({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(asset),
        addition: { kind: "author", value: "  Example Artist  " },
      }),
    ).toEqual({ ok: true });

    const afterAuthor = (await rowById(asset.id))!;
    expect(
      await service.addAvatarLicense({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(afterAuthor),
        addition: { kind: "url", value: "https://example.test/avatar" },
      }),
    ).toEqual({ ok: true });
    const afterUrl = (await rowById(asset.id))!;
    expect(afterUrl.licenseAddl).toEqual([
      { kind: "author", value: "Example Artist" },
      { kind: "url", value: "https://example.test/avatar" },
    ]);

    expect(
      await service.addAvatarLicense({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(afterUrl),
        addition: { kind: "author", value: "Example Artist" },
      }),
    ).toMatchObject({ ok: false, statusCode: 409, title: "Already recorded" });
    const audits = await auditsFor(asset.id);
    expect(audits.map((audit) => audit.action)).toEqual(["license_append", "license_append"]);
    expect(audits.map((audit) => audit.actorPlayerId)).toEqual([staff.id, staff.id]);
    expect((await rowById(asset.id))!.licenseAddl).toEqual(afterUrl.licenseAddl);
  });

  it("re-checks license URL, per-kind length, controls, and entry caps in the repository", async () => {
    const asset = await insertStaffAsset();
    const service = createAvatarAssetAdminService(db, catalog);
    for (const addition of [
      { kind: "url" as const, value: "https://user:secret@example.test/source" },
      { kind: "author" as const, value: "x".repeat(201) },
      { kind: "license" as const, value: "unsafe\u0000value" },
    ]) {
      expect(
        await service.addAvatarLicense({
          id: asset.id,
          actorPlayerId: staff.id,
          expectedVersion: versionOf(asset),
          addition,
        }),
      ).toMatchObject({ ok: false, statusCode: 400, title: "Invalid license metadata" });
    }
    expect((await rowById(asset.id))!.licenseAddl).toEqual([]);
    expect(await auditsFor(asset.id)).toEqual([]);

    const licenseAddl = Array.from({ length: 64 }, (_, index) => ({
      kind: "note" as const,
      value: `Existing note ${index}`,
    }));
    const capped = await insertStaffAsset({ licenseAddl });
    expect(
      await service.addAvatarLicense({
        id: capped.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(capped),
        addition: { kind: "note", value: "one more entry" },
      }),
    ).toMatchObject({ ok: false, statusCode: 400, title: "Invalid license metadata" });
    expect((await rowById(capped.id))!.licenseAddl).toEqual(licenseAddl);
    expect(await auditsFor(capped.id)).toEqual([]);
  });

  it("blocks removal of the last public fallback, then supports the audited lifecycle", async () => {
    const slot = `repository_fallback_${crypto.randomUUID()}`;
    const manifestKey = `repository-primary-${crypto.randomUUID()}`;
    const fallbackManifestKey = `repository-fallback-${crypto.randomUUID()}`;
    const catalogItem = {
      typeName: slot,
      name: "Repository lifecycle layer",
      variants: ["black", "blue"],
      matchBodyColor: false,
      tags: ["fixture"],
      requiredTags: [],
      path: [],
      region: "headwear",
      supportedBodyTypes: ["male", "female"],
      forcesShareAlike: false,
      zBands: [100],
    };
    const lifecycleCatalog = {
      ...catalog,
      items: {
        ...catalog.items,
        [manifestKey]: catalogItem,
        [fallbackManifestKey]: {
          ...catalogItem,
          name: "Public fallback",
          tags: ["fallback-provider"],
          requiredTags: ["fallback-provider"],
        },
      },
    };
    const publishedAt = new Date("2026-02-01T00:00:00.000Z");
    const asset = await insertStaffAsset({
      manifestKey,
      typeName: slot,
      availabilityState: "live",
      moderationState: "live",
      healthStatus: "healthy",
      publishedAt,
      updatedAt: OLD_VERSION,
    });
    const service = createAvatarAssetAdminService(db, lifecycleCatalog);

    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(asset),
        action: "disable",
      }),
    ).toMatchObject({ ok: false, statusCode: 422, title: "Fallback required" });
    expect((await rowById(asset.id))!.availabilityState).toBe("live");
    expect(await auditsFor(asset.id)).toEqual([]);

    await insertStaffAsset({
      manifestKey: fallbackManifestKey,
      typeName: slot,
      displayName: "Public fallback",
      availabilityState: "live",
      moderationState: "live",
      healthStatus: "healthy",
      tier: "public",
      publishedAt,
      sourceTags: ["fallback-provider"],
      requiredTags: ["fallback-provider"],
    });
    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(asset),
        action: "disable",
      }),
    ).toEqual({ ok: true });
    let current = (await rowById(asset.id))!;
    expect(current.availabilityState).toBe("disabled");

    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(current),
        action: "enable",
      }),
    ).toEqual({ ok: true });
    current = (await rowById(asset.id))!;
    expect(current.availabilityState).toBe("live");

    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(current),
        action: "retire",
        reason: "  superseded artwork  ",
      }),
    ).toEqual({ ok: true });
    current = (await rowById(asset.id))!;
    expect(current).toMatchObject({
      availabilityState: "retired",
      retiredReason: "superseded artwork",
      retiredBy: staff.id,
    });
    expect(current.retiredAt).not.toBeNull();

    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(current),
        action: "restore",
      }),
    ).toEqual({ ok: true });
    current = (await rowById(asset.id))!;
    expect(current).toMatchObject({
      availabilityState: "disabled",
      retiredAt: null,
      retiredBy: null,
      retiredReason: null,
    });
    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(current),
        action: "revoke",
        reason: "moderation review",
      }),
    ).toEqual({ ok: true });
    current = (await rowById(asset.id))!;
    expect(current).toMatchObject({ availabilityState: "draft", moderationState: "draft" });
    expect(current.publishedAt).toEqual(publishedAt);

    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(current),
        action: "publish",
      }),
    ).toEqual({ ok: true });
    current = (await rowById(asset.id))!;
    expect(current).toMatchObject({ availabilityState: "live", moderationState: "live" });
    expect(current.publishedAt).toEqual(publishedAt);
    expect((await auditsFor(asset.id)).map((audit) => audit.action)).toEqual([
      "disable",
      "enable",
      "retire",
      "restore",
      "revoke",
      "publish",
    ]);
  });

  it("retires and restores an unpublished compiler draft without publishing it", async () => {
    const asset = await insertStaffAsset({ source: "compiler" });
    const service = createAvatarAssetAdminService(db, catalog);
    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(asset),
        action: "retire",
        reason: "not ready for publication",
      }),
    ).toEqual({ ok: true });
    let current = (await rowById(asset.id))!;
    expect(current).toMatchObject({ availabilityState: "retired", moderationState: "draft" });
    expect(current.publishedAt).toBeNull();

    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(current),
        action: "restore",
      }),
    ).toEqual({ ok: true });
    current = (await rowById(asset.id))!;
    expect(current).toMatchObject({ availabilityState: "draft", moderationState: "draft" });
    expect(current.publishedAt).toBeNull();
  });

  it("records the immutable first-publication time and actor", async () => {
    const asset = await insertStaffAsset();
    const service = createAvatarAssetAdminService(db, catalog);

    expect(
      await service.transitionAvatar({
        id: asset.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(asset),
        action: "publish",
      }),
    ).toEqual({ ok: true });

    const published = (await rowById(asset.id))!;
    expect(published).toMatchObject({
      availabilityState: "live",
      moderationState: "live",
      publishedBy: staff.id,
    });
    expect(published.publishedAt).not.toBeNull();
    expect((await auditsFor(asset.id)).map((audit) => audit.action)).toEqual(["publish"]);
  });

  it("serializes concurrent policy changes so one public fallback always survives", async () => {
    const slot = `repository_concurrent_${crypto.randomUUID()}`;
    const leftKey = `repository-left-${crypto.randomUUID()}`;
    const rightKey = `repository-right-${crypto.randomUUID()}`;
    const item = {
      typeName: slot,
      name: "Concurrent fallback",
      variants: ["black"],
      matchBodyColor: false,
      tags: [],
      requiredTags: [],
      path: [],
      region: "headwear",
      supportedBodyTypes: ["male"],
      forcesShareAlike: false,
      zBands: [100],
    };
    const concurrentCatalog = {
      ...catalog,
      items: {
        ...catalog.items,
        [leftKey]: { ...item, name: "Left fallback" },
        [rightKey]: { ...item, name: "Right fallback" },
      },
    };
    const publishedAt = new Date("2026-02-01T00:00:00.000Z");
    const left = await insertStaffAsset({
      manifestKey: leftKey,
      typeName: slot,
      sourceTags: [],
      variants: ["black"],
      supportedBodyTypes: ["male"],
      availabilityState: "live",
      moderationState: "live",
      publishedAt,
    });
    const right = await insertStaffAsset({
      manifestKey: rightKey,
      typeName: slot,
      sourceTags: [],
      variants: ["black"],
      supportedBodyTypes: ["male"],
      availabilityState: "live",
      moderationState: "live",
      publishedAt,
    });
    const service = createAvatarAssetAdminService(db, concurrentCatalog);
    const results = await Promise.all([
      service.transitionAvatar({
        id: left.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(left),
        action: "disable",
      }),
      service.transitionAvatar({
        id: right.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(right),
        action: "disable",
      }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([
      expect.objectContaining({ statusCode: 422, title: "Fallback required" }),
    ]);
    const finalRows = (await Promise.all([rowById(left.id), rowById(right.id)])) as Array<
      typeof schema.assetRegistry.$inferSelect
    >;
    expect(finalRows.filter((row) => row.availabilityState === "live")).toHaveLength(1);
    expect(finalRows.filter((row) => row.availabilityState === "disabled")).toHaveLength(1);
  });

  it("requires current staff authority and deletes only a never-published staff draft while retaining audit", async () => {
    const asset = await insertStaffAsset();
    await db.insert(schema.assetRegistryAudit).values({
      assetId: asset.id,
      actorKind: "system",
      action: "fixture_created",
    });
    const service = createAvatarAssetAdminService(db, catalog);
    const mutation = {
      id: asset.id,
      expectedVersion: versionOf(asset),
      reason: "test fixture cleanup",
    };

    expect(
      await service.deleteAvatarDraft({ ...mutation, actorPlayerId: player.id }),
    ).toMatchObject({ ok: false, statusCode: 403, title: "Staff access changed" });
    expect(await rowById(asset.id)).toBeDefined();

    const [compiler] = await db
      .select()
      .from(schema.assetRegistry)
      .where(eq(schema.assetRegistry.manifestKey, "hair_afro"));
    expect(
      await service.deleteAvatarDraft({
        id: compiler!.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(compiler!),
        reason: "must not delete compiler identity",
      }),
    ).toMatchObject({ ok: false, statusCode: 422, title: "Cannot delete" });

    expect(await service.deleteAvatarDraft({ ...mutation, actorPlayerId: staff.id })).toEqual({
      ok: true,
    });
    expect(await rowById(asset.id)).toBeUndefined();
    const retained = await auditsFor(asset.id);
    expect(retained.map((audit) => audit.action)).toEqual(["fixture_created", "delete_draft"]);
    expect(retained[1]).toMatchObject({
      actorKind: "staff",
      actorPlayerId: staff.id,
      reason: "test fixture cleanup",
      fromState: expect.objectContaining({
        manifestKey: asset.manifestKey,
        availabilityState: "draft",
        moderationState: "draft",
      }),
    });
  });

  it("counts distinct players wearing each saved avatar stem in one grouped query", async () => {
    const stem = `repository-wearers-${crypto.randomUUID()}`;
    const asset = await insertStaffAsset({ manifestKey: stem });
    const characters = await db
      .insert(schema.characters)
      .values([
        { playerId: player.id, name: `Wearer A ${crypto.randomUUID()}` },
        { playerId: player.id, name: `Wearer B ${crypto.randomUUID()}` },
        { playerId: staff.id, name: `Wearer C ${crypto.randomUUID()}` },
      ])
      .returning();
    await db.insert(schema.characterAppearance).values([
      {
        characterId: characters[0]!.id,
        bodyType: "male",
        skinTint: "light",
        layers: {
          clothes: { stem, color: "black" },
          legacyTorso: { stem, color: "blue" },
          wounds: ["scar"],
        },
      },
      {
        characterId: characters[1]!.id,
        bodyType: "female",
        skinTint: "olive",
        layers: { clothes: { stem, color: "black" } },
      },
      {
        characterId: characters[2]!.id,
        bodyType: "male",
        skinTint: "amber",
        layers: { clothes: { stem, color: "blue" } },
      },
    ]);

    const service = createAvatarAssetAdminService(db, catalog);
    expect(await service.getAvatarDetail(asset.id)).toMatchObject({ wearerCount: 2 });
    expect(await service.getAvatarsForBulk([asset.id])).toEqual([
      expect.objectContaining({ id: asset.id, wearerCount: 2 }),
    ]);
    const listed = await service.listAvatars({ q: stem, page: 1, pageSize: 10 });
    expect(listed.items).toEqual([expect.objectContaining({ id: asset.id, wearerCount: 2 })]);
  });

  it("narrows listAvatars by health status", async () => {
    const service = createAvatarAssetAdminService(db, catalog);
    const all = await service.listAvatars({ q: "", page: 1, pageSize: 10_000 });
    const healthy = await service.listAvatars({
      q: "",
      page: 1,
      pageSize: 10_000,
      health: "healthy",
    });
    expect(healthy.total).toBe(all.items.filter((item) => item.healthStatus === "healthy").length);
    expect(healthy.items.every((item) => item.healthStatus === "healthy")).toBe(true);
    const orphaned = await service.listAvatars({
      q: "",
      page: 1,
      pageSize: 10_000,
      health: "orphaned",
    });
    expect(orphaned.total).toBe(
      all.items.filter((item) => item.healthStatus === "orphaned").length,
    );
    expect(healthy.total + orphaned.total).toBeLessThanOrEqual(all.total);
  });
});

describe("a game's own character parts", () => {
  const item = (name: string, variants: string[]) => ({
    ...{ typeName: "build", name, variants, matchBodyColor: true, tags: [], requiredTags: [] },
    ...{ path: ["body", "build", name], region: "body", supportedBodyTypes: ["male"] },
    ...{ forcesShareAlike: false, zBands: [0] },
  });
  const activate = async (items: Record<string, ReturnType<typeof item>>) => {
    useGameCharacters({
      ...{ kinds: {}, items, swatches: {}, skins: {}, builds: {}, digests: {}, definitions: {} },
    });
    await activateAvatarManifest(getCatalog(), db);
    const records = await loadAvatarRegistryRecords(db);
    return records.find(({ manifestKey }) => manifestKey === "mytown_tall")!;
  };
  afterAll(() => useGameCharacters(undefined));

  it("are there at once, change with the game, and stay down where staff took them down", async () => {
    const first = await activate({ mytown_tall: item("Tall", ["light"]) });
    expect(first).toMatchObject({ availabilityState: "live", healthStatus: "healthy" });
    await db
      .update(schema.assetRegistry)
      .set({ availabilityState: "disabled" })
      .where(eq(schema.assetRegistry.manifestKey, "mytown_tall"));

    const changed = await activate({ mytown_tall: item("Tall", ["dark", "light"]) });
    expect(changed.variants).toEqual(["dark", "light"]);
    expect(changed).toMatchObject({ availabilityState: "disabled", healthStatus: "healthy" });

    expect((await activate({})).healthStatus).toBe("orphaned");
    expect((await activate({ mytown_tall: item("Tall", ["light"]) })).healthStatus).toBe("healthy");
  });

  it("can be thousands at once", async () => {
    const items = Object.fromEntries(
      Array.from({ length: 3_500 }, (_, i) => [`many_${i}`, item(`Many ${i}`, ["light"])]),
    );
    await activate({ mytown_tall: item("Tall", ["light"]), ...items });
    const made = (await loadAvatarRegistryRecords(db)).filter(({ manifestKey }) =>
      manifestKey.startsWith("many_"),
    );
    expect(made).toHaveLength(3_500);
    expect(new Set(made.map(({ healthStatus }) => healthStatus))).toEqual(new Set(["healthy"]));
  }, 60_000);
});

describe("world-prop asset registry repository", () => {
  it("baselines per type, discovers drafts, quarantines drift/orphans, and records explicit review", async () => {
    const source = productionWorldPropManifest();
    const baseline = { ...source, itemCount: 2, items: source.items.slice(0, 2) };
    const baselineResult = await activateWorldPropManifest(baseline, db);
    expect(baselineResult).toMatchObject({
      mode: "baseline",
      createdCount: 2,
      matchedCount: 0,
    });
    let rows = await loadWorldPropRegistryRows(db);
    expect(rows).toHaveLength(2);
    expect(
      rows.every(
        (row) =>
          row.availabilityState === "live" &&
          row.moderationState === "live" &&
          row.healthStatus === "healthy" &&
          row.tags.length === 0,
      ),
    ).toBe(true);
    const baselineAudits = await db
      .select()
      .from(schema.assetRegistryAudit)
      .where(eq(schema.assetRegistryAudit.action, "manifest_baseline"));
    expect(baselineAudits).toHaveLength(2);

    const changed = structuredClone(source.items[0]!);
    changed.sourceDigest = "b".repeat(64);
    const incremental = {
      ...source,
      itemCount: 2,
      items: [changed, source.items[2]!],
    };
    const incrementalResult = await activateWorldPropManifest(incremental, db);
    expect(incrementalResult).toMatchObject({
      mode: "incremental",
      createdCount: 1,
      orphanedCount: 1,
      pendingReviewCount: 1,
    });
    rows = await loadWorldPropRegistryRows(db);
    const drifted = rows.find((row) => row.manifestKey === changed.manifestKey)!;
    const orphan = rows.find((row) => row.manifestKey === source.items[1]!.manifestKey)!;
    const discovered = rows.find((row) => row.manifestKey === source.items[2]!.manifestKey)!;
    expect(drifted).toMatchObject({
      currentSourceSpineSha256: "b".repeat(64),
      reviewedSourceSpineSha256: source.items[0]!.sourceDigest,
      healthStatus: "pending",
    });
    expect(orphan).toMatchObject({ healthStatus: "orphaned" });
    expect(discovered).toMatchObject({
      availabilityState: "draft",
      moderationState: "draft",
      healthStatus: "healthy",
      tags: [],
    });

    const service = createWorldPropAssetAdminService(db, incremental, "https://maps.example.test");
    expect(
      await service.reviewPropSpine({
        id: drifted.id,
        actorPlayerId: player.id,
        expectedVersion: versionOf(drifted),
        reason: "not staff",
      }),
    ).toMatchObject({ ok: false, statusCode: 403 });
    expect(
      await service.reviewPropSpine({
        id: drifted.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(drifted),
        reason: "Reviewed compiler geometry and collision changes.",
      }),
    ).toEqual({ ok: true });
    const reviewed = (await rowById(drifted.id))!;
    expect(reviewed).toMatchObject({
      currentSourceSpineSha256: "b".repeat(64),
      reviewedSourceSpineSha256: "b".repeat(64),
      healthStatus: "healthy",
      healthReasons: [],
    });
    expect((await auditsFor(drifted.id)).at(-1)).toMatchObject({
      actorKind: "staff",
      actorPlayerId: staff.id,
      action: "source_spine_review",
      reason: "Reviewed compiler geometry and collision changes.",
    });

    const auditsBeforeIdempotent = await db.select().from(schema.assetRegistryAudit);
    await activateWorldPropManifest(incremental, db);
    expect(await db.select().from(schema.assetRegistryAudit)).toHaveLength(
      auditsBeforeIdempotent.length,
    );

    const orphanDetail = await service.getPropDetail(orphan.id);
    expect(orphanDetail).toMatchObject({
      id: orphan.id,
      packName: "unavailable",
      imagePath: "unavailable: missing from compiler manifest",
    });
    expect(orphanDetail?.imageUrl).toMatch(/^data:image\/svg\+xml/u);
  });

  it("takes a prop's new name at the next start, unless staff gave it one", async () => {
    const source = productionWorldPropManifest();
    const [rock, renamed] = source.items.filter(({ prefabName }) => /^ROCK_R/u.test(prefabName));
    const called = (first: string, second: string) => ({
      ...source,
      itemCount: 2,
      items: [
        { ...rock!, displayName: first },
        { ...renamed!, displayName: second },
      ],
    });
    const before = [rock!, renamed!].map(({ prefabName }) => prefabName.replace("ROCK_", "Rock "));
    await activateWorldPropManifest(called(before[0]!, before[1]!), db);
    await db
      .update(schema.assetRegistry)
      .set({ displayName: "Old Tom" })
      .where(eq(schema.assetRegistry.manifestKey, renamed!.manifestKey));

    const after = called("Pale Boulder", "Pale Rock Arch");
    await activateWorldPropManifest(after, db);
    const rows = await loadWorldPropRegistryRows(db);
    const named = (key: string) => rows.find(({ manifestKey }) => manifestKey === key)!;
    expect(named(rock!.manifestKey)).toMatchObject({
      displayName: "Pale Boulder",
      aliases: [before[0]],
      healthStatus: "healthy",
    });
    expect(named(renamed!.manifestKey)).toMatchObject({ displayName: "Old Tom", aliases: [] });

    await activateWorldPropManifest(after, db);
    const audits = await auditsFor(named(rock!.manifestKey).id);
    expect(audits.map(({ action }) => action)).toEqual(["manifest_discovered", "manifest_renamed"]);
  });

  it("enriches prop detail with the same origin, inclusion and policy as the full family", async () => {
    const template = productionWorldPropManifest();
    const mark = `detail-fixture-${crypto.randomUUID()}`;
    const source = {
      ...template,
      itemCount: 3,
      items: ["FRONT", "BACK", "COPY"].map((name) => ({
        ...template.items[0]!,
        prefabName: `FIXTURE_DETAIL_${name}`,
        manifestKey: `mt:fixture-detail:FIXTURE_DETAIL_${name}`,
        namespace: "fixture-detail",
        displayName: `Detail seat ${name.toLowerCase()}`,
        sourceAtlas: {
          ...template.items[0]!.sourceAtlas,
          path: "assets/detail.png",
          packName: "props-detail",
        },
      })),
    };
    const values: Array<typeof schema.assetRegistry.$inferInsert> = source.items.map((item) => ({
      assetType: "world_prop",
      manifestKey: item.manifestKey,
      source: "staff",
      displayName: item.displayName,
      presentationCategory: "mt-fixtures",
      tags: [mark],
      availabilityState: "draft",
      moderationState: "draft",
      tier: "public",
      healthStatus: "healthy",
      healthReasons: [],
      licenseShareAlike: item.licenseShareAlike,
      licenseAddl: [],
      currentSourceSpineSha256: item.sourceDigest,
      reviewedSourceSpineSha256: item.sourceDigest,
      aliases: [],
      createdAt: OLD_VERSION,
      updatedAt: OLD_VERSION,
    }));
    const rows = await db.insert(schema.assetRegistry).values(values).returning();
    const rowFor = (name: string) => rows.find((row) => row.manifestKey.endsWith(`_${name}`))!;
    const service = createWorldPropAssetAdminService(
      db,
      source,
      "https://maps.example.test",
      undefined,
      undefined,
      {
        groupOf: (item) => ({
          name: "Detail seat",
          engine: true,
          kind: "Seats",
          look: "Plain",
          facing: item.prefabName.endsWith("BACK") ? "back" : "front",
          ...(item.prefabName.endsWith("COPY") ? { like: source.items[0]!.prefabName } : {}),
        }),
        get availableCollections(): never {
          throw new Error("Detail must not read preparation inventory");
        },
      },
    );
    try {
      const detail = await service.getPropDetail(rowFor("COPY").id);
      expect(detail).toMatchObject({
        id: rowFor("COPY").id,
        manifestKey: source.items[2]!.manifestKey,
        displayName: source.items[2]!.displayName,
        origin: { id: "core", pack: { id: "core:props-detail" } },
        inclusion: { state: "included", included: true },
        group: { name: "Detail seat", aliasOf: source.items[0]!.manifestKey },
        effectiveUse: {
          player: { allowed: false, reason: "availability-draft" },
          staff: { allowed: false, reason: "availability-draft" },
          gm: { allowed: false, reason: "availability-draft" },
          authoring: { allowed: true, reason: null },
        },
      });
      expect(detail!.effectiveUse!.authoring.explanation).toContain("map maker");
      expect(detail!.group).not.toHaveProperty("variantCount");
      await db
        .update(schema.assetRegistry)
        .set({ displayName: "Custom seat" })
        .where(eq(schema.assetRegistry.id, rowFor("BACK").id));
      expect(await service.getPropDetail(rowFor("BACK").id)).toMatchObject({
        id: rowFor("BACK").id,
        displayName: "Custom seat",
        tags: [mark],
        group: null,
      });
    } finally {
      for (const row of rows)
        await db.delete(schema.assetRegistry).where(eq(schema.assetRegistry.id, row.id));
    }
  });

  it("returns stored display-name aliases on prop detail records", async () => {
    const manifest = productionWorldPropManifest();
    const service = createWorldPropAssetAdminService(db, manifest, "https://maps.example.test");
    const rowCountBefore = (await loadWorldPropRegistryRows(db)).length;
    const [row] = await db
      .insert(schema.assetRegistry)
      .values({
        assetType: "world_prop",
        manifestKey: `alias-prop-${crypto.randomUUID()}`,
        source: "staff",
        displayName: "Alias prop renamed",
        presentationCategory: "mt-fixtures",
        tags: [],
        availabilityState: "draft",
        moderationState: "draft",
        tier: "public",
        healthStatus: "healthy",
        healthReasons: [],
        licenseShareAlike: false,
        licenseAddl: [],
        currentSourceSpineSha256: "a".repeat(64),
        reviewedSourceSpineSha256: "a".repeat(64),
        aliases: ["Alias prop fixture"],
        createdAt: OLD_VERSION,
        updatedAt: OLD_VERSION,
      })
      .returning();
    if (!row) throw new Error("world-prop fixture insert failed");
    try {
      expect(await service.getPropDetail(row.id)).toMatchObject({
        displayName: "Alias prop renamed",
        aliases: ["Alias prop fixture"],
      });
    } finally {
      await db.delete(schema.assetRegistry).where(eq(schema.assetRegistry.id, row.id));
    }
    expect(await loadWorldPropRegistryRows(db)).toHaveLength(rowCountBefore);
  });

  it("finds props by words in any order, shows the last page past the end, and counts unpublished props", async () => {
    const manifest = productionWorldPropManifest();
    const service = createWorldPropAssetAdminService(db, manifest, "https://maps.example.test");
    const mark = `zq${crypto.randomUUID().slice(0, 8)}`;
    // Never-published drafts: a prop that was ever published can't be deleted again.
    const fixture = (displayName: string, tags: string[] = []) => ({
      assetType: "world_prop" as const,
      manifestKey: `search-prop-${crypto.randomUUID()}`,
      source: "staff" as const,
      displayName,
      presentationCategory: "mt-fixtures",
      tags,
      availabilityState: "draft" as const,
      moderationState: "draft" as const,
      tier: "public" as const,
      healthStatus: "healthy" as const,
      healthReasons: [],
      licenseShareAlike: false,
      licenseAddl: [],
      currentSourceSpineSha256: "a".repeat(64),
      reviewedSourceSpineSha256: "a".repeat(64),
      aliases: [],
      createdAt: OLD_VERSION,
      updatedAt: OLD_VERSION,
    });
    const draftsBefore = (await loadWorldPropRegistryRows(db)).filter(
      (row) => row.availabilityState === "draft",
    ).length;
    const inserted = await db
      .insert(schema.assetRegistry)
      .values([
        fixture(`Barrel Darkoak ${mark}`),
        fixture(`Barrel Pine ${mark}`),
        fixture(`Crate ${mark}`, ["darkoak"]),
      ])
      .returning();
    const filter = { q: "", page: 1, pageSize: 2 };
    try {
      // "darkoak barrel" is not a run of letters in "Barrel Darkoak": each word is looked for.
      const reordered = await service.listProps({ ...filter, q: `${mark}  darkoak BARREL` });
      expect(reordered.items.map((item) => item.displayName)).toEqual([`Barrel Darkoak ${mark}`]);
      // A word may be matched by a search tag as well as the name.
      const byTag = await service.listProps({ ...filter, q: `darkoak ${mark}` });
      expect(byTag.items.map((item) => item.displayName)).toEqual([
        `Barrel Darkoak ${mark}`,
        `Crate ${mark}`,
      ]);
      expect((await service.listProps({ ...filter, q: `${mark} walnut` })).total).toBe(0);

      // Page 9 of a two-page result is its last page, and says so.
      const pastTheEnd = await service.listProps({ ...filter, q: mark, page: 9 });
      expect(pastTheEnd).toMatchObject({ total: 3, page: 2, pageSize: 2 });
      expect(pastTheEnd.items.map((item) => item.displayName)).toEqual([`Crate ${mark}`]);
      // An empty result is page 1, not page 0.
      expect((await service.listProps({ ...filter, q: `${mark} walnut`, page: 4 })).page).toBe(1);

      // The count of unpublished props covers the whole catalog, whatever the filter shows.
      expect(pastTheEnd.unpublishedCount).toBe(draftsBefore + 3);
      const liveOnly = await service.listProps({ ...filter, status: "live" });
      expect(liveOnly.items.every((item) => item.availabilityState === "live")).toBe(true);
      expect(liveOnly.unpublishedCount).toBe(draftsBefore + 3);
    } finally {
      for (const row of inserted)
        await db.delete(schema.assetRegistry).where(eq(schema.assetRegistry.id, row.id));
    }
  });

  it("publishes what updates brought in one go, but not what staff took back", async () => {
    const source = productionWorldPropManifest();
    const known = new Set((await loadWorldPropRegistryRows(db)).map((row) => row.manifestKey));
    const added = source.items.filter((item) => !known.has(item.manifestKey)).slice(0, 3);
    const items = [...source.items.filter((item) => known.has(item.manifestKey)), ...added];
    const manifest = { ...source, itemCount: items.length, items };
    await activateWorldPropManifest(manifest, db);
    const service = createWorldPropAssetAdminService(db, manifest, "https://maps.example.test");
    const rowOf = async (index: number) =>
      (await loadWorldPropRegistryRows(db)).find(
        (row) => row.manifestKey === added[index]!.manifestKey,
      )!;
    const change = async (action: "publish" | "revoke") =>
      expect(
        await service.transitionProp({
          id: (await rowOf(0)).id,
          actorPlayerId: staff.id,
          expectedVersion: versionOf(await rowOf(0)),
          action,
          reason: action === "revoke" ? "not here" : undefined,
        }),
      ).toEqual({ ok: true });
    await change("publish");
    await change("revoke");

    const newCount = async () =>
      (await service.listProps({ q: "", page: 1, pageSize: 1 })).newCount!;
    const waiting = await newCount();
    expect(waiting).toBeGreaterThanOrEqual(2);
    expect(await service.publishNewProps({ actorPlayerId: player.id })).toMatchObject({
      ok: false,
      statusCode: 403,
    });
    expect(await service.publishNewProps({ actorPlayerId: staff.id })).toEqual({
      ok: true,
      published: waiting,
    });
    expect(await rowOf(0)).toMatchObject({ availabilityState: "draft" });
    expect(await rowOf(1)).toMatchObject({ availabilityState: "live", publishedBy: staff.id });
    expect((await auditsFor((await rowOf(2)).id)).at(-1)).toMatchObject({
      actorPlayerId: staff.id,
      action: "publish",
      newValue: "live",
    });
    expect(await newCount()).toBe(0);
  });

  it("answers not found for an id that is not an id, without asking the database", async () => {
    const manifest = productionWorldPropManifest();
    const service = createWorldPropAssetAdminService(db, manifest, "https://maps.example.test");
    // These used to reach Postgres as a uuid and come back as a raw 500 with SQL in it.
    for (const id of ["nope", "'; drop table asset_registry; --", "123", ""]) {
      expect(await service.getPropDetail(id)).toBeNull();
      expect(
        await service.transitionProp({
          id,
          actorPlayerId: staff.id,
          expectedVersion: OLD_VERSION.toISOString(),
          action: "disable",
        }),
      ).toMatchObject({ ok: false, statusCode: 404 });
    }
  });

  it("caps audit detail and additive licenses while validating credential-free HTTP(S) URLs", async () => {
    const manifest = productionWorldPropManifest();
    const service = createWorldPropAssetAdminService(db, manifest, "https://maps.example.test");
    const rows = await loadWorldPropRegistryRows(db);
    const row = rows.find((candidate) => candidate.manifestKey === manifest.items[2]!.manifestKey)!;

    await db.insert(schema.assetRegistryAudit).values(
      Array.from({ length: 205 }, (_, index) => ({
        assetId: row.id,
        actorKind: "system" as const,
        action: `audit_cap_${index}`,
      })),
    );
    expect((await service.getPropDetail(row.id))?.auditHistory).toHaveLength(200);

    expect(
      await service.addPropLicense({
        id: row.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(row),
        addition: { kind: "url", value: "https://user:secret@example.test/license" },
      }),
    ).toMatchObject({ ok: false, statusCode: 400 });

    expect(
      await service.addPropLicense({
        id: row.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(row),
        addition: { kind: "url", value: "http://example.test/license" },
      }),
    ).toEqual({ ok: true });
    const afterUrl = (await rowById(row.id))!;
    await db
      .update(schema.assetRegistry)
      .set({
        licenseAddl: [
          ...afterUrl.licenseAddl,
          ...Array.from({ length: 63 }, (_, index) => ({
            kind: "note" as const,
            value: `license note ${index}`,
          })),
        ],
        updatedAt: new Date(afterUrl.updatedAt.getTime() + 1),
      })
      .where(eq(schema.assetRegistry.id, row.id));
    const capped = (await rowById(row.id))!;
    expect(
      await service.addPropLicense({
        id: row.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(capped),
        addition: { kind: "note", value: "one too many" },
      }),
    ).toMatchObject({ ok: false, statusCode: 422, title: "License limit reached" });
  });

  it("seeds new identities from the generated taxonomy without reopening free-form categories", async () => {
    const manifest = productionWorldPropManifest();
    const taxonomy = loadPropPresentationTaxonomy(
      manifest,
      new URL("../../wa-maps/generated/prop-presentation-taxonomy.json", import.meta.url),
    );
    const taxonomyByKey = new Map(taxonomy.items.map((item) => [item.manifestKey, item]));
    const existingKeys = new Set(
      (await loadWorldPropRegistryRows(db)).map((row) => row.manifestKey),
    );

    expect(await activateWorldPropManifest(manifest, db, taxonomy)).toMatchObject({
      mode: "incremental",
      createdCount: manifest.itemCount - existingKeys.size,
    });
    const rows = await loadWorldPropRegistryRows(db);
    const newlySeeded = rows.filter((row) => !existingKeys.has(row.manifestKey));
    expect(rows).toHaveLength(manifest.itemCount);
    expect(
      newlySeeded.every((row) => {
        const assignment = taxonomyByKey.get(row.manifestKey);
        return (
          assignment?.presentationCategory === row.presentationCategory &&
          JSON.stringify(assignment.tags) === JSON.stringify(row.tags)
        );
      }),
    ).toBe(true);

    const blacksmith = rows.find((row) => row.manifestKey.includes("BLACKSMITH_TOOL"));
    expect(blacksmith).toMatchObject({ presentationCategory: "mt-workshop" });
    expect(blacksmith?.tags).not.toContain("agriculture");
    expect(blacksmith?.tags).not.toContain("farm");

    const service = createWorldPropAssetAdminService(
      db,
      manifest,
      "https://maps.example.test",
      undefined,
      taxonomy,
    );
    expect(
      await service.updatePropMetadata({
        id: blacksmith!.id,
        actorPlayerId: staff.id,
        expectedVersion: versionOf(blacksmith!),
        displayName: blacksmith!.displayName,
        presentationCategory: "mt-made-up",
        tags: [...blacksmith!.tags],
        tier: blacksmith!.tier,
      }),
    ).toMatchObject({
      ok: false,
      statusCode: 400,
      message: "Category must be selected from the configured prop taxonomy.",
    });

    await db
      .update(schema.assetRegistry)
      .set({ presentationCategory: "mt-ruins", tags: ["staff-curated"] })
      .where(eq(schema.assetRegistry.id, blacksmith!.id));
    await activateWorldPropManifest(manifest, db, taxonomy);
    expect(await rowById(blacksmith!.id)).toMatchObject({
      presentationCategory: "mt-ruins",
      tags: ["staff-curated"],
    });
  });

  it("takes in thousands of new props at once, each with its line in the history", async () => {
    const source = productionWorldPropManifest();
    const model = source.items[0]!;
    const many = Array.from({ length: 7_000 }, (_, i) => ({
      ...model,
      manifestKey: `many:${i}`,
      displayName: `Many ${i}`,
    }));
    const items = [...source.items, ...many];
    const manifest = { ...source, itemCount: items.length, items };
    expect(await activateWorldPropManifest(manifest, db)).toMatchObject({
      mode: "incremental",
      createdCount: 7_000,
      matchedCount: source.items.length,
    });
    const made = (await loadWorldPropRegistryRows(db)).filter(({ manifestKey }) =>
      manifestKey.startsWith("many:"),
    );
    expect(new Set(made.map(({ manifestKey }) => manifestKey)).size).toBe(7_000);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS lines, count(DISTINCT asset_id)::int AS props FROM asset_registry_audit
       WHERE action = 'manifest_discovered' AND to_state->>'manifestKey' LIKE 'many:%'`,
    );
    expect(rows).toEqual([{ lines: 7_000, props: 7_000 }]);
    expect(await activateWorldPropManifest(manifest, db)).toMatchObject({ createdCount: 0 });
  }, 60_000);
});
