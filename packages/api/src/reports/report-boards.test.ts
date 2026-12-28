import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, schema } from "@manytowns/db";
import {
  listDispatches,
  listRoadmap,
  reporterReputation,
  setRoadmapEntry,
  undoRoadmapChange,
} from "./report-boards.ts";

const TEST_DB = "platform_test_report_boards";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;

function itemValues(type: "bug" | "feature" | "asset", sub = `reporter-${crypto.randomUUID()}`) {
  return {
    type,
    visibility: type === "bug" ? ("staff" as const) : ("public" as const),
    reporterAuthentikSub: sub,
    persona: "Board Tester",
    title: `Board item ${crypto.randomUUID()}`,
    body: "Public player-authored wording only.",
    category: "test",
  } satisfies typeof schema.feedbackItems.$inferInsert;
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
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("player report public projections", () => {
  it("combines shipped items with the allowlisted repository-bound dispatch tag", async () => {
    const [tagged, shipped] = await Promise.all([
      db
        .insert(schema.feedbackItems)
        .values({
          ...itemValues("feature"),
          status: "linked",
          linkedIssueNumber: 41,
          linkedIssueNodeId: "I_dispatch_41",
        })
        .returning(),
      db
        .insert(schema.feedbackItems)
        .values({ ...itemValues("asset"), status: "shipped", shippedAt: new Date() })
        .returning(),
    ]);
    await db.insert(schema.feedbackItems).values({
      ...itemValues("bug"),
      status: "shipped",
      shippedAt: new Date(),
    });
    await db.insert(schema.feedbackGithubIssueStates).values({
      repositoryId: "repo-123",
      repositoryFullName: "owner/private-repo",
      issueNumber: 41,
      issueNodeId: "I_dispatch_41",
      issueState: "open",
      reservedLabels: ["player:dispatch"],
      mappedStatus: "linked",
      mapVersion: "1",
      issueUpdatedAt: new Date(),
      lastDeliveryId: "dispatch-delivery-1",
    });

    const rows = await listDispatches(db, 50, "repo-123");
    expect(rows.map(({ id, kind }) => ({ id, kind }))).toEqual(
      expect.arrayContaining([
        { id: tagged[0]?.id, kind: "github_dispatch" },
        { id: shipped[0]?.id, kind: "shipped" },
      ]),
    );
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain("I_dispatch_41");
    expect(JSON.stringify(rows)).not.toContain("owner/private-repo");
    expect((await listDispatches(db, 50, "different-repo")).map((row) => row.id)).toEqual([
      shipped[0]?.id,
    ]);
  });

  it("keeps roadmap projection separate and enforces exact audited undo order", async () => {
    const [staff] = await db
      .insert(schema.players)
      .values({
        authentikSub: `staff-${crypto.randomUUID()}`,
        email: `staff-${crypto.randomUUID()}@example.test`,
        displayName: "Roadmap Staff",
        isStaff: true,
      })
      .returning();
    const [item] = await db.insert(schema.feedbackItems).values(itemValues("feature")).returning();
    if (!staff || !item) throw new Error("roadmap fixture insert failed");

    const first = await setRoadmapEntry(db, {
      itemId: item.id,
      lane: "planned",
      rank: 3,
      publicNote: "Planned after the current milestone.",
      published: true,
      actorId: staff.id,
      actor: staff.authentikSub,
    });
    const second = await setRoadmapEntry(db, {
      itemId: item.id,
      lane: "in_progress",
      rank: 1,
      publicNote: "Implementation is underway.",
      published: true,
      actorId: staff.id,
      actor: staff.authentikSub,
    });
    if (!first.ok || !second.ok) throw new Error("roadmap mutation failed");
    expect(await undoRoadmapChange(db, item.id, first.auditId, staff.authentikSub)).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect((await listRoadmap(db))[0]).toMatchObject({
      id: item.id,
      lane: "in_progress",
      rank: 1,
    });
    expect((await undoRoadmapChange(db, item.id, second.auditId, staff.authentikSub)).ok).toBe(
      true,
    );
    expect((await listRoadmap(db))[0]).toMatchObject({ id: item.id, lane: "planned", rank: 3 });
    expect((await undoRoadmapChange(db, item.id, first.auditId, staff.authentikSub)).ok).toBe(true);
    expect(await listRoadmap(db)).toEqual([]);
  });

  it("derives the informational dismiss ratio from real, non-reversed action names", async () => {
    const reporter = `reputation-${crypto.randomUUID()}`;
    const actions = [
      "dismiss",
      "status_declined",
      "approve",
      "link_github_existing",
      "status_shipped",
    ] as const;
    for (let index = 0; index < 5; index += 1) {
      const [item] = await db
        .insert(schema.feedbackItems)
        .values(itemValues("feature", reporter))
        .returning();
      if (!item) throw new Error("reputation item insert failed");
      await db.insert(schema.feedbackReporters).values({
        itemId: item.id,
        authentikSub: reporter,
        persona: item.persona,
      });
      await db.insert(schema.feedbackAudit).values({
        itemId: item.id,
        actor: "staff-test",
        action: actions[index]!,
      });
    }
    expect(await reporterReputation(db, reporter)).toEqual({
      authentikSub: reporter,
      accepted: 3,
      dismissed: 2,
      total: 5,
      dismissRatio: 0.4,
    });
  });
});
