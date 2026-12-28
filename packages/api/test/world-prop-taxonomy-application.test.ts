import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import {
  loadWorldPropManifest,
  type WorldPropManifest,
} from "../src/asset-registry/prop-manifest.ts";
import {
  applyWorldPropPresentationPlan,
  planWorldPropPresentationTaxonomy,
  rollbackWorldPropPresentationPlan,
} from "../src/asset-registry/prop-taxonomy-application.ts";
import type { PropPresentationTaxonomy } from "../src/asset-registry/prop-taxonomy.ts";
import {
  activateWorldPropManifest,
  loadWorldPropRegistryRows,
} from "../src/asset-registry/prop-repository.ts";

const TEST_DB = "platform_test_world_prop_taxonomy_application";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

function sortedRows(rows: Awaited<ReturnType<typeof loadWorldPropRegistryRows>>) {
  return [...rows].sort((left, right) =>
    left.manifestKey < right.manifestKey ? -1 : left.manifestKey > right.manifestKey ? 1 : 0,
  );
}

const productionManifest = loadWorldPropManifest(
  new URL("../../wa-maps/generated/prop-asset-manifest.json", import.meta.url),
);
// Pin to the beach-desert bone props (mt-desert; the "bones"/"desert"/"ribcage"
// assertions below describe them) rather than the two lexically-smallest
// manifest keys — new prop namespaces (e.g. authored-*) can otherwise sort ahead
// of beach-desert and reorder the manifest slice out from under this test.
const beachDesertItems = productionManifest.items.filter((item) =>
  item.manifestKey.startsWith("mt:beach-desert:"),
);
const manifest: WorldPropManifest = {
  ...productionManifest,
  itemCount: 2,
  items: beachDesertItems.slice(0, 2),
};
const taxonomy: PropPresentationTaxonomy = {
  schemaVersion: "prop-presentation-taxonomy@1",
  taxonomyRevision: 1,
  manifestSourceDigest: manifest.sourceDigest,
  classificationInputDigest: "a".repeat(64),
  assignmentDigest: "b".repeat(64),
  itemCount: manifest.itemCount,
  categories: [
    {
      id: "mt-terrain",
      label: "Rocks & Ground Details",
      order: 1,
      description: "Natural ground dressing.",
    },
  ],
  items: manifest.items.map((item, index) => ({
    manifestKey: item.manifestKey,
    sourceDigest: item.sourceDigest,
    semanticInputDigest: String(index + 1).repeat(64),
    presentationCategory: "mt-terrain",
    tags: index === 0 ? ["bones", "desert"] : ["bones", "ribcage"],
    ruleId: "name:bones",
  })),
};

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
  await activateWorldPropManifest(manifest, db);
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("world-prop presentation taxonomy application", () => {
  it("plans without writes, applies atomically, is idempotent, and rolls back guarded", async () => {
    const rowsBeforePlan = sortedRows(await loadWorldPropRegistryRows(db));
    const auditsBeforePlan = await db.select().from(schema.assetRegistryAudit);
    const stalePlan = await planWorldPropPresentationTaxonomy(
      db,
      manifest,
      taxonomy,
      new Date("2026-07-19T12:00:00.000Z"),
    );

    expect(stalePlan).toMatchObject({
      schemaVersion: "world-prop-presentation-plan@1",
      operation: "taxonomy_update",
      counts: { assignments: 2, changed: 2, unchanged: 0, orphanedRegistryRows: 0 },
    });
    expect(stalePlan.entries).toHaveLength(2);
    expect(await loadWorldPropRegistryRows(db)).toEqual(rowsBeforePlan);
    expect(await db.select().from(schema.assetRegistryAudit)).toEqual(auditsBeforePlan);

    await db
      .update(schema.assetRegistry)
      .set({
        displayName: "Concurrent display-name edit",
        updatedAt: new Date("2026-07-19T12:01:00Z"),
      })
      .where(eq(schema.assetRegistry.id, rowsBeforePlan[0]!.id));
    await expect(
      applyWorldPropPresentationPlan(db, manifest, taxonomy, stalePlan),
    ).rejects.toMatchObject({ code: "registry-drift" });
    expect(
      (await loadWorldPropRegistryRows(db)).every(
        (row) => row.presentationCategory !== "mt-terrain" && row.tags.length === 0,
      ),
    ).toBe(true);

    const plan = await planWorldPropPresentationTaxonomy(
      db,
      manifest,
      taxonomy,
      new Date("2026-07-19T12:02:00.000Z"),
    );
    await expect(applyWorldPropPresentationPlan(db, manifest, taxonomy, plan)).resolves.toEqual({
      status: "applied",
      changedCount: 2,
      planDigest: plan.planDigest,
    });
    let appliedRows = sortedRows(await loadWorldPropRegistryRows(db));
    expect(appliedRows.map((row) => row.presentationCategory)).toEqual([
      "mt-terrain",
      "mt-terrain",
    ]);
    expect(appliedRows.map((row) => row.tags)).toEqual([
      ["bones", "desert"],
      ["bones", "ribcage"],
    ]);
    expect(appliedRows[0]!.displayName).toBe("Concurrent display-name edit");
    const updateAudits = await db
      .select()
      .from(schema.assetRegistryAudit)
      .where(eq(schema.assetRegistryAudit.action, "taxonomy_update"));
    expect(updateAudits).toHaveLength(2);
    expect(updateAudits.every((audit) => audit.actorKind === "system")).toBe(true);
    expect(updateAudits[0]).toMatchObject({
      field: "presentation",
      reason: expect.stringContaining(plan.planDigest),
      fromState: expect.objectContaining({ presentationCategory: "mt-desert" }),
      toState: expect.objectContaining({ presentationCategory: "mt-terrain" }),
    });

    await expect(applyWorldPropPresentationPlan(db, manifest, taxonomy, plan)).resolves.toEqual({
      status: "already_applied",
      changedCount: 0,
      planDigest: plan.planDigest,
    });
    expect(
      await db
        .select()
        .from(schema.assetRegistryAudit)
        .where(eq(schema.assetRegistryAudit.action, "taxonomy_update")),
    ).toHaveLength(2);

    await db
      .update(schema.assetRegistry)
      .set({ tier: "staff", updatedAt: new Date("2026-07-19T12:03:00Z") })
      .where(eq(schema.assetRegistry.id, appliedRows[0]!.id));
    await expect(
      rollbackWorldPropPresentationPlan(
        db,
        manifest,
        taxonomy,
        plan,
        new Date("2026-07-19T12:04:00.000Z"),
      ),
    ).resolves.toEqual({
      status: "rolled_back",
      changedCount: 2,
      planDigest: plan.planDigest,
    });
    const rolledBackRows = sortedRows(await loadWorldPropRegistryRows(db));
    expect(rolledBackRows.map((row) => [row.presentationCategory, row.tags])).toEqual(
      plan.entries.map((entry) => [entry.before.presentationCategory, entry.before.tags]),
    );
    expect(rolledBackRows.find((row) => row.id === appliedRows[0]!.id)!.tier).toBe("staff");
    expect(
      await db
        .select()
        .from(schema.assetRegistryAudit)
        .where(eq(schema.assetRegistryAudit.action, "taxonomy_rollback")),
    ).toHaveLength(2);
    await expect(
      rollbackWorldPropPresentationPlan(db, manifest, taxonomy, plan),
    ).resolves.toMatchObject({ status: "already_rolled_back", changedCount: 0 });

    const finalPlan = await planWorldPropPresentationTaxonomy(db, manifest, taxonomy);
    await applyWorldPropPresentationPlan(db, manifest, taxonomy, finalPlan);
    appliedRows = sortedRows(await loadWorldPropRegistryRows(db));
    await expect(
      rollbackWorldPropPresentationPlan(db, manifest, taxonomy, plan),
    ).rejects.toMatchObject({
      code: "rollback-drift",
    });
    const editedRow = appliedRows[0]!;
    await db.transaction(async (tx) => {
      const taxonomyState = {
        presentationCategory: editedRow.presentationCategory,
        tags: editedRow.tags,
      };
      const staffState = { ...taxonomyState, tags: ["staff-edit"] };
      await tx
        .update(schema.assetRegistry)
        .set({ tags: staffState.tags, updatedAt: new Date(Date.now() + 1_000) })
        .where(eq(schema.assetRegistry.id, editedRow.id));
      await tx.insert(schema.assetRegistryAudit).values({
        assetId: editedRow.id,
        actorKind: "staff",
        action: "metadata_update",
        fromState: taxonomyState,
        toState: staffState,
        field: "presentation",
        createdAt: new Date("2000-01-01T00:00:00.000Z"),
      });
      await tx
        .update(schema.assetRegistry)
        .set({ tags: taxonomyState.tags, updatedAt: new Date(Date.now() + 2_000) })
        .where(eq(schema.assetRegistry.id, editedRow.id));
      await tx.insert(schema.assetRegistryAudit).values({
        assetId: editedRow.id,
        actorKind: "staff",
        action: "metadata_update",
        fromState: staffState,
        toState: taxonomyState,
        field: "presentation",
        createdAt: new Date("2000-01-01T00:00:01.000Z"),
      });
    });
    await expect(
      rollbackWorldPropPresentationPlan(db, manifest, taxonomy, finalPlan),
    ).rejects.toMatchObject({
      code: "rollback-drift",
    });
    expect(
      (await loadWorldPropRegistryRows(db)).find((row) => row.id === editedRow.id)!.tags,
    ).toEqual(editedRow.tags);
    expect(
      (await loadWorldPropRegistryRows(db)).find((row) => row.id === appliedRows[1]!.id)!.tags,
    ).toEqual(["bones", "ribcage"]);

    const noChangePlan = await planWorldPropPresentationTaxonomy(db, manifest, taxonomy);
    expect(noChangePlan.counts).toMatchObject({ changed: 0, unchanged: 2 });
    await db
      .update(schema.assetRegistry)
      .set({ tags: ["post-plan-drift"], updatedAt: new Date(Date.now() + 3_000) })
      .where(eq(schema.assetRegistry.id, editedRow.id));
    await expect(
      applyWorldPropPresentationPlan(db, manifest, taxonomy, noChangePlan),
    ).rejects.toMatchObject({ code: "registry-drift" });

    const mixedPlan = await planWorldPropPresentationTaxonomy(db, manifest, taxonomy);
    expect(mixedPlan.counts).toMatchObject({ changed: 1, unchanged: 1 });
    await db
      .update(schema.assetRegistry)
      .set({ tags: ["unchanged-entry-drift"], updatedAt: new Date(Date.now() + 4_000) })
      .where(eq(schema.assetRegistry.id, appliedRows[1]!.id));
    await expect(
      applyWorldPropPresentationPlan(db, manifest, taxonomy, mixedPlan),
    ).rejects.toMatchObject({ code: "registry-drift" });
  });
});
