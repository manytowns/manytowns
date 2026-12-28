import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import {
  classifyAssetRequest,
  prepareAssetHandoff,
  recordAssetLicenseReview,
  transitionAssetHandoff,
} from "./asset-handoff-service.ts";
import { createReportTriageService } from "./triage-service.ts";

const TEST_DB = "platform_test_asset_handoff_service";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let staff: typeof schema.players.$inferSelect;

function itemValues() {
  return {
    type: "asset" as const,
    visibility: "public" as const,
    reporterAuthentikSub: `asset-reporter-${crypto.randomUUID()}`,
    persona: "Asset Tester",
    title: `Asset request ${crypto.randomUUID()}`,
    body: "Player-authored request wording.",
    category: "legacy asset request",
  } satisfies typeof schema.feedbackItems.$inferInsert;
}

async function legacyAssetRequest() {
  const [item] = await db.insert(schema.feedbackItems).values(itemValues()).returning();
  if (!item) throw new Error("asset fixture insert failed");
  await db.insert(schema.feedbackAssetRequests).values({ itemId: item.id });
  return item;
}

function approvedReview(curatorBrief: string) {
  return {
    approval: "approved",
    route: "world_prop",
    curatorBrief,
    provenance: {
      sourceLane: "reference_only",
      sourceUrls: ["https://example.test/vetted-source"],
      offeredLicenseIds: ["CC-BY-4.0"],
      electedLicenseId: "CC-BY-4.0",
      licenseEvidenceUrls: ["https://creativecommons.org/licenses/by/4.0/"],
      authors: ["Verified Artist"],
      attributionUrls: ["https://example.test/vetted-credit"],
    },
  };
}

async function waitForFeedbackItemLockWaiters(atLeast: number): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await pool.query<{ waiting: number }>(`
      SELECT count(*)::integer AS waiting
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND state = 'active'
        AND wait_event_type = 'Lock'
        AND query LIKE '%feedback_items%'
    `);
    if ((result.rows[0]?.waiting ?? 0) >= atLeast) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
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
    migrationsFolder: fileURLToPath(new URL("../../../db/migrations/engine", import.meta.url)),
  });
  const [createdStaff] = await db
    .insert(schema.players)
    .values({
      authentikSub: `asset-staff-${crypto.randomUUID()}`,
      email: `asset-staff-${crypto.randomUUID()}@example.test`,
      displayName: "Asset Staff",
      isStaff: true,
    })
    .returning();
  if (!createdStaff) throw new Error("staff fixture insert failed");
  staff = createdStaff;
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("asset request lifecycle", () => {
  it("requires an explicit audited staff classification for fail-closed legacy rows", async () => {
    const item = await legacyAssetRequest();
    const actor = { playerId: staff.id, actor: staff.authentikSub };

    await expect(
      classifyAssetRequest(db, {
        itemId: item.id,
        route: "world_prop",
        placementUse: "A walkable-room market stall prop.",
        reason: "Legacy wording clearly describes a world prop.",
        actor,
      }),
    ).resolves.toMatchObject({
      ok: true,
      request: {
        route: "world_prop",
        placementUse: "A walkable-room market stall prop.",
        classificationState: "classified",
        classifiedBy: staff.id,
      },
    });
    await expect(
      classifyAssetRequest(db, {
        itemId: item.id,
        route: "avatar_layer",
        placementUse: "Should not replace the audited classification.",
        reason: "Retry.",
        actor,
      }),
    ).resolves.toEqual({ ok: false, reason: "already_classified" });

    const audits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "asset_request_classified",
      actor: staff.authentikSub,
      reason: "Legacy wording clearly describes a world prop.",
    });
  });

  it("accepts the 4,000-character contract bound and supersedes stale handoffs", async () => {
    const item = await legacyAssetRequest();
    const actor = { playerId: staff.id, actor: staff.authentikSub };
    const classified = await classifyAssetRequest(db, {
      itemId: item.id,
      route: "world_prop",
      placementUse: "A room decoration.",
      reason: "Classified from legacy wording.",
      actor,
    });
    if (!classified.ok) throw new Error("classification fixture failed");

    const firstReview = await recordAssetLicenseReview(db, {
      itemId: item.id,
      decision: "approved",
      review: approvedReview("x".repeat(4_000)),
      reason: "Vetted against the source and license evidence.",
      actor,
    });
    expect(firstReview).toMatchObject({
      ok: true,
      review: { curatorBrief: "x".repeat(4_000) },
    });
    const prepared = await prepareAssetHandoff(db, item.id, actor);
    if (!prepared.ok) throw new Error("handoff fixture failed");
    await expect(
      transitionAssetHandoff(
        db,
        item.id,
        prepared.handoff.id,
        "claimed",
        staff.authentikSub,
        "Curator claimed the packet.",
      ),
    ).resolves.toMatchObject({ ok: true, handoff: { state: "claimed" } });

    await expect(
      recordAssetLicenseReview(db, {
        itemId: item.id,
        decision: "approved",
        review: approvedReview("Corrected curator instructions."),
        reason: "New evidence required a corrected append-only review.",
        actor,
      }),
    ).resolves.toMatchObject({ ok: true });

    const [stale] = await db
      .select()
      .from(schema.feedbackAssetHandoffs)
      .where(eq(schema.feedbackAssetHandoffs.id, prepared.handoff.id));
    expect(stale).toMatchObject({ state: "superseded", claimedBy: staff.authentikSub });
    await expect(
      transitionAssetHandoff(
        db,
        item.id,
        prepared.handoff.id,
        "accepted",
        staff.authentikSub,
        "This stale packet must not be accepted.",
      ),
    ).resolves.toEqual({ ok: false, reason: "superseded" });
    const events = await db
      .select()
      .from(schema.feedbackAssetHandoffEvents)
      .where(eq(schema.feedbackAssetHandoffEvents.handoffId, prepared.handoff.id));
    expect(events.map(({ action }) => action)).toEqual(["prepared", "claimed", "superseded"]);
  });

  it("allows review and preparation only while a public asset remains active", async () => {
    const actor = { playerId: staff.id, actor: staff.authentikSub };
    for (const status of ["new", "triaged", "linked"] as const) {
      const item = await legacyAssetRequest();
      const classified = await classifyAssetRequest(db, {
        itemId: item.id,
        route: "world_prop",
        placementUse: `A ${status} room decoration.`,
        reason: "Classified from legacy wording.",
        actor,
      });
      if (!classified.ok) throw new Error("classification fixture failed");
      if (status !== "new") {
        await db
          .update(schema.feedbackItems)
          .set(
            status === "linked"
              ? {
                  status,
                  linkedIssueNumber: 900,
                  linkedIssueNodeId: `I_asset_${crypto.randomUUID()}`,
                }
              : { status },
          )
          .where(eq(schema.feedbackItems.id, item.id));
      }

      await expect(
        recordAssetLicenseReview(db, {
          itemId: item.id,
          decision: "approved",
          review: approvedReview(`Create the ${status} room decoration.`),
          reason: "Vetted source.",
          actor,
        }),
      ).resolves.toMatchObject({ ok: true });
      await expect(prepareAssetHandoff(db, item.id, actor)).resolves.toMatchObject({
        ok: true,
        created: true,
      });
    }
  });

  it("rejects lifecycle advancement for nonpublic or terminal assets", async () => {
    const actor = { playerId: staff.id, actor: staff.authentikSub };
    const duplicateTarget = await legacyAssetRequest();
    const cases: Array<{
      name: string;
      update: Partial<typeof schema.feedbackItems.$inferInsert>;
    }> = [
      { name: "nonpublic", update: { visibility: "staff" } },
      { name: "shipped", update: { status: "shipped", shippedAt: new Date() } },
      {
        name: "declined",
        update: { status: "declined", declineReason: "Outside the asset roadmap." },
      },
      {
        name: "duplicate and merged",
        update: { status: "duplicate", mergedIntoId: duplicateTarget.id },
      },
    ];

    for (const testCase of cases) {
      const unclassifiedItem = await legacyAssetRequest();
      await db
        .update(schema.feedbackItems)
        .set(testCase.update)
        .where(eq(schema.feedbackItems.id, unclassifiedItem.id));
      await expect(
        classifyAssetRequest(db, {
          itemId: unclassifiedItem.id,
          route: "world_prop",
          placementUse: "This inactive request must not enter the lifecycle.",
          reason: "Attempted inactive classification.",
          actor,
        }),
        testCase.name,
      ).resolves.toEqual({ ok: false, reason: "invalid_transition" });

      const item = await legacyAssetRequest();
      const classified = await classifyAssetRequest(db, {
        itemId: item.id,
        route: "world_prop",
        placementUse: `A room decoration later marked ${testCase.name}.`,
        reason: "Classified from legacy wording.",
        actor,
      });
      if (!classified.ok) throw new Error("classification fixture failed");
      const initialReview = await recordAssetLicenseReview(db, {
        itemId: item.id,
        decision: "approved",
        review: approvedReview("Create the room decoration if it remains active."),
        reason: "Vetted while the request was active.",
        actor,
      });
      if (!initialReview.ok) throw new Error("review fixture failed");
      const prepared = await prepareAssetHandoff(db, item.id, actor);
      if (!prepared.ok) throw new Error("handoff fixture failed");
      const claimed = await transitionAssetHandoff(
        db,
        item.id,
        prepared.handoff.id,
        "claimed",
        staff.authentikSub,
        "Claimed while the request remained active.",
      );
      if (!claimed.ok) throw new Error("claim fixture failed");
      await db
        .update(schema.feedbackItems)
        .set(testCase.update)
        .where(eq(schema.feedbackItems.id, item.id));

      await expect(
        recordAssetLicenseReview(db, {
          itemId: item.id,
          decision: "approved",
          review: approvedReview("This terminal request must not be re-approved."),
          reason: "Attempted terminal approval.",
          actor,
        }),
        testCase.name,
      ).resolves.toEqual({ ok: false, reason: "invalid_transition" });
      await expect(
        recordAssetLicenseReview(db, {
          itemId: item.id,
          decision: "rejected",
          curatorBrief: "This terminal request must not receive another provenance review.",
          reason: "Attempted terminal rejection.",
          actor,
        }),
        testCase.name,
      ).resolves.toEqual({ ok: false, reason: "invalid_transition" });
      await expect(prepareAssetHandoff(db, item.id, actor), testCase.name).resolves.toEqual({
        ok: false,
        reason: "invalid_transition",
      });
      await expect(
        transitionAssetHandoff(
          db,
          item.id,
          prepared.handoff.id,
          "accepted",
          staff.authentikSub,
          "A terminal request must not advance.",
        ),
        testCase.name,
      ).resolves.toEqual({ ok: false, reason: "invalid_transition" });
      await expect(
        transitionAssetHandoff(
          db,
          item.id,
          prepared.handoff.id,
          "superseded",
          staff.authentikSub,
          "Close the inactive handoff.",
        ),
        testCase.name,
      ).resolves.toMatchObject({ ok: true, handoff: { state: "superseded" } });
      const [preservedHandoff] = await db
        .select()
        .from(schema.feedbackAssetHandoffs)
        .where(eq(schema.feedbackAssetHandoffs.id, prepared.handoff.id));
      expect(preservedHandoff, testCase.name).toMatchObject({ state: "superseded" });
    }
  });

  it("serializes a queued review ahead of a stale handoff acceptance", async () => {
    const item = await legacyAssetRequest();
    const actor = { playerId: staff.id, actor: staff.authentikSub };
    const classified = await classifyAssetRequest(db, {
      itemId: item.id,
      route: "world_prop",
      placementUse: "A room decoration.",
      reason: "Classified from legacy wording.",
      actor,
    });
    if (!classified.ok) throw new Error("classification fixture failed");
    const firstReview = await recordAssetLicenseReview(db, {
      itemId: item.id,
      decision: "approved",
      review: approvedReview("Create the first reviewed decoration."),
      reason: "Initial vetted source.",
      actor,
    });
    if (!firstReview.ok) throw new Error("review fixture failed");
    const prepared = await prepareAssetHandoff(db, item.id, actor);
    if (!prepared.ok) throw new Error("handoff fixture failed");
    const claimed = await transitionAssetHandoff(
      db,
      item.id,
      prepared.handoff.id,
      "claimed",
      staff.authentikSub,
      "Curator claimed the packet.",
    );
    if (!claimed.ok) throw new Error("claim fixture failed");

    const blocker = await pool.connect();
    let blockerOpen = false;
    let queuedReview: ReturnType<typeof recordAssetLicenseReview> | undefined;
    let queuedAcceptance: ReturnType<typeof transitionAssetHandoff> | undefined;
    try {
      await blocker.query("BEGIN");
      blockerOpen = true;
      await blocker.query("SELECT id FROM feedback_items WHERE id = $1 FOR UPDATE", [item.id]);

      queuedReview = recordAssetLicenseReview(db, {
        itemId: item.id,
        decision: "approved",
        review: approvedReview("Use the corrected provenance packet."),
        reason: "New evidence supersedes the first review.",
        actor,
      });
      const reviewIsQueued = await waitForFeedbackItemLockWaiters(1);
      queuedAcceptance = transitionAssetHandoff(
        db,
        item.id,
        prepared.handoff.id,
        "accepted",
        staff.authentikSub,
        "Must recheck the latest review after acquiring the item lock.",
      );
      const acceptanceIsQueued = await waitForFeedbackItemLockWaiters(2);

      await blocker.query("COMMIT");
      blockerOpen = false;
      const [reviewResult, acceptanceResult] = await Promise.all([queuedReview, queuedAcceptance]);
      expect(reviewIsQueued).toBe(true);
      expect(acceptanceIsQueued).toBe(true);
      expect(reviewResult).toMatchObject({ ok: true });
      expect(acceptanceResult).toEqual({ ok: false, reason: "superseded" });

      const [finalHandoff] = await db
        .select()
        .from(schema.feedbackAssetHandoffs)
        .where(eq(schema.feedbackAssetHandoffs.id, prepared.handoff.id));
      expect(finalHandoff).toMatchObject({ state: "superseded" });
    } finally {
      if (blockerOpen) await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([queuedReview, queuedAcceptance].filter(Boolean));
    }
  });

  it("prepares separate reviews whose canonical packets have identical content", async () => {
    const actor = { playerId: staff.id, actor: staff.authentikSub };
    const prepare = async () => {
      const item = await legacyAssetRequest();
      const classified = await classifyAssetRequest(db, {
        itemId: item.id,
        route: "world_prop",
        placementUse: "A room decoration.",
        reason: "Classified from legacy wording.",
        actor,
      });
      if (!classified.ok) throw new Error("classification fixture failed");
      const review = await recordAssetLicenseReview(db, {
        itemId: item.id,
        decision: "approved",
        review: approvedReview("Create the vetted room decoration."),
        reason: "Vetted source.",
        actor,
      });
      if (!review.ok) throw new Error("review fixture failed");
      const handoff = await prepareAssetHandoff(db, item.id, actor);
      if (!handoff.ok) throw new Error("handoff fixture failed");
      return handoff.handoff;
    };

    const first = await prepare();
    const second = await prepare();
    expect(second.id).not.toBe(first.id);
    expect(second.reviewId).not.toBe(first.reviewId);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.payloadSha256).toBe(first.payloadSha256);
  });

  it("refuses to merge an asset request after its reviewed lifecycle has started", async () => {
    const reviewedItem = await legacyAssetRequest();
    const survivor = await legacyAssetRequest();
    const actor = { playerId: staff.id, actor: staff.authentikSub };
    await classifyAssetRequest(db, {
      itemId: reviewedItem.id,
      route: "world_prop",
      placementUse: "A room decoration.",
      reason: "Classified from legacy wording.",
      actor,
    });
    const review = await recordAssetLicenseReview(db, {
      itemId: reviewedItem.id,
      decision: "approved",
      review: approvedReview("Create the reviewed room decoration."),
      reason: "Vetted source.",
      actor,
    });
    if (!review.ok) throw new Error("review fixture failed");

    await expect(
      createReportTriageService(db).mergeDuplicate(
        reviewedItem.id,
        survivor.id,
        staff.id,
        "These requests appear similar.",
      ),
    ).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
      title: "Asset lifecycle already started",
    });
    const [preserved] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, reviewedItem.id));
    expect(preserved).toMatchObject({ status: "new", mergedIntoId: null });
  });
});
