import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, databaseUrl, eq, schema, sql } from "@manytowns/db";
import { createGitHubSyncService } from "../src/reports/github-sync-service.ts";
import { createReportTriageService } from "../src/reports/triage-service.ts";

const TEST_DB = "platform_test_report_triage";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let staffId: string;

async function seedReport(input: {
  sub: string;
  persona: string;
  title?: string;
  type?: "bug" | "feature" | "asset";
}) {
  const type = input.type ?? "feature";
  const [item] = await db
    .insert(schema.feedbackItems)
    .values({
      type,
      visibility: type === "bug" ? "staff" : "public",
      reporterAuthentikSub: input.sub,
      persona: input.persona,
      title: input.title ?? `Report from ${input.persona}`,
      body: "Player supplied wording that must remain durable.",
      category: "world",
      roomId: "main-street",
      buildId: "preview-test",
    })
    .returning();
  if (!item) throw new Error("test report insert failed");
  await db.insert(schema.feedbackReporters).values({
    itemId: item.id,
    authentikSub: input.sub,
    persona: input.persona,
  });
  await db.insert(schema.feedbackSubscriptions).values({
    itemId: item.id,
    authentikSub: input.sub,
  });
  return item;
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
  const [staff] = await db
    .insert(schema.players)
    .values({
      authentikSub: "triage-staff-sub",
      email: "triage-staff@example.test",
      displayName: "Triage Staff",
      isStaff: true,
      isGm: false,
    })
    .returning();
  if (!staff) throw new Error("test staff insert failed");
  staffId = staff.id;
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("report triage service", () => {
  it("allows shipped without a reason, queues the default notice, and compensates on undo", async () => {
    const item = await seedReport({ sub: "ship-reporter", persona: "Ship Reporter" });
    const service = createReportTriageService(db);

    const shipped = await service.setStatus(item.id, staffId, "shipped", "");
    expect(shipped.ok).toBe(true);
    if (!shipped.ok) return;
    expect(shipped.item.status).toBe("shipped");
    const [notification] = await db
      .select()
      .from(schema.feedbackNotifications)
      .where(eq(schema.feedbackNotifications.itemId, item.id));
    expect(notification).toMatchObject({
      recipientAuthentikSub: "ship-reporter",
      kind: "shipped",
      message: "Your report has shipped.",
    });

    const undone = await service.undo(item.id, shipped.auditId, staffId);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.item.status).toBe("new");
    const retainedNotices = await db
      .select()
      .from(schema.feedbackNotifications)
      .where(eq(schema.feedbackNotifications.itemId, item.id));
    expect(retainedNotices).toHaveLength(1);
    expect(retainedNotices[0]).toMatchObject({
      id: notification?.id,
      revokedReason: "The staff action that created this notice was undone.",
    });
    expect(retainedNotices[0]?.revokedAt).toBeInstanceOf(Date);
    const [reversal] = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.reversesAuditId, shipped.auditId));
    expect(reversal?.action).toBe("undo");
  });

  it("requires a decline reason and supports N:1 links to one canonical issue", async () => {
    const first = await seedReport({ sub: "link-reporter-a", persona: "Link A" });
    const second = await seedReport({ sub: "link-reporter-b", persona: "Link B" });
    const service = createReportTriageService(db);

    await expect(service.setStatus(first.id, staffId, "declined", "")).resolves.toMatchObject({
      ok: false,
      statusCode: 400,
    });
    const issue = { number: 321, nodeId: "I_kwDOCanonical" };
    expect((await service.linkGitHub(first.id, staffId, issue)).ok).toBe(true);
    expect((await service.linkGitHub(second.id, staffId, issue)).ok).toBe(true);
    const linked = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.linkedIssueNumber, 321));
    expect(linked).toHaveLength(2);
    expect(linked.every((row) => row.status === "linked")).toBe(true);
  });

  it("keeps an undone manual override paused until resume applies the latest projection", async () => {
    const item = await seedReport({ sub: "manual-sync-reporter", persona: "Manual Sync" });
    const service = createReportTriageService(db);
    const issue = { number: 880, nodeId: "I_manual_override_880" };
    const linked = await service.linkGitHub(item.id, staffId, issue);
    expect(linked.ok).toBe(true);
    if (!linked.ok) return;

    const shipped = await service.setStatus(item.id, staffId, "shipped", "");
    expect(shipped).toMatchObject({
      ok: true,
      item: { status: "shipped", githubSyncMode: "manual", statusSource: "platform" },
    });
    if (!shipped.ok) return;

    const webhookAt = "2026-07-19T02:00:00.000Z";
    const webhook = await createGitHubSyncService(db, {
      repositoryFullName: "example/game",
    }).process({
      deliveryId: `manual-override-${crypto.randomUUID()}`,
      payloadSha256: "d".repeat(64),
      event: "issues",
      action: "closed",
      installationId: "67890",
      repositoryId: "123456",
      issueNumber: issue.number,
      issueNodeId: issue.nodeId,
      issueState: "closed",
      issueStateReason: "not_planned",
      issueUpdatedAt: webhookAt,
      recognizedLabels: { statusLabels: ["player:declined"], dispatch: false },
      mapping: {
        ok: true,
        version: 1,
        status: "declined",
        declineReason: "Staff marked this request as declined.",
        basis: "reserved_label",
      },
    });
    expect(webhook).toMatchObject({ updatedItems: 0, manualItems: 1 });

    const undone = await service.undo(item.id, shipped.auditId, staffId);
    expect(undone).toMatchObject({
      ok: true,
      item: { status: "linked", githubSyncMode: "manual", statusSource: "platform" },
    });
    if (!undone.ok) return;

    const resumed = await service.resumeGitHubSync(item.id, staffId);
    expect(resumed).toMatchObject({
      ok: true,
      item: {
        status: "declined",
        githubSyncMode: "follow",
        statusSource: "github",
        declineReason: "Staff marked this request as declined.",
      },
    });
    await expect(service.resumeGitHubSync(item.id, staffId)).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
      title: "GitHub sync already active",
    });
  });

  it("hides dismissed requests, restores visibility on undo, and keeps needs-info links", async () => {
    const dismissedItem = await seedReport({
      sub: "dismiss-reporter",
      persona: "Dismiss Reporter",
    });
    const linkedItem = await seedReport({ sub: "info-reporter", persona: "Info Reporter" });
    const service = createReportTriageService(db);

    const dismissed = await service.dismiss(
      dismissedItem.id,
      staffId,
      "Off-topic community request",
    );
    expect(dismissed.ok).toBe(true);
    if (!dismissed.ok) return;
    expect(dismissed.item).toMatchObject({ status: "declined", visibility: "staff" });
    const reopened = await service.undo(dismissedItem.id, dismissed.auditId, staffId);
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) return;
    expect(reopened.item).toMatchObject({ status: "new", visibility: "public" });

    const issue = { number: 654, nodeId: "I_kwDOStillLinked" };
    expect((await service.linkGitHub(linkedItem.id, staffId, issue)).ok).toBe(true);
    const needsInfo = await service.needsInfo(linkedItem.id, staffId, "Which doorway did you use?");
    expect(needsInfo.ok).toBe(true);
    if (!needsInfo.ok) return;
    expect(needsInfo.item).toMatchObject({
      status: "linked",
      linkedIssueNumber: 654,
      linkedIssueNodeId: "I_kwDOStillLinked",
    });
  });

  it("unwinds stacked actions in reverse order despite compensating timestamps", async () => {
    const item = await seedReport({ sub: "stacked-reporter", persona: "Stacked Reporter" });
    const service = createReportTriageService(db);

    const approved = await service.approve(item.id, staffId);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    const needsInfo = await service.needsInfo(item.id, staffId, "Which route did you take?");
    expect(needsInfo.ok).toBe(true);
    if (!needsInfo.ok) return;
    await expect(service.undo(item.id, approved.auditId, staffId)).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
    });
    expect((await service.undo(item.id, needsInfo.auditId, staffId)).ok).toBe(true);
    const approvalUndone = await service.undo(item.id, approved.auditId, staffId);
    expect(approvalUndone.ok).toBe(true);
    if (!approvalUndone.ok) return;
    expect(approvalUndone.item.status).toBe("new");

    const linked = await service.linkGitHub(item.id, staffId, {
      number: 655,
      nodeId: "I_stacked",
    });
    expect(linked.ok).toBe(true);
    if (!linked.ok) return;
    const linkedNeedsInfo = await service.needsInfo(item.id, staffId, "Can you reproduce this?");
    expect(linkedNeedsInfo.ok).toBe(true);
    if (!linkedNeedsInfo.ok) return;
    await expect(service.undo(item.id, linked.auditId, staffId)).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
    });
    expect((await service.undo(item.id, linkedNeedsInfo.auditId, staffId)).ok).toBe(true);
    const linkUndone = await service.undo(item.id, linked.auditId, staffId);
    expect(linkUndone.ok).toBe(true);
    if (!linkUndone.ok) return;
    expect(linkUndone.item).toMatchObject({
      status: "new",
      linkedIssueNumber: null,
      linkedIssueNodeId: null,
    });
  });

  it("preserves later player votes and bug occurrences while undoing staff-owned fields", async () => {
    const request = await seedReport({ sub: "signal-voter", persona: "Signal Voter" });
    const bug = await seedReport({
      sub: "occurrence-reporter",
      persona: "Occurrence Reporter",
      type: "bug",
    });
    const service = createReportTriageService(db);

    const approved = await service.approve(request.id, staffId);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    await db.insert(schema.feedbackVotes).values({
      itemId: request.id,
      authentikSub: "later-voter",
    });
    const approvalUndone = await service.undo(request.id, approved.auditId, staffId);
    expect(approvalUndone.ok).toBe(true);
    if (!approvalUndone.ok) return;
    expect(approvalUndone.item).toMatchObject({ status: "new", voteCount: 1 });

    const linked = await service.linkGitHub(bug.id, staffId, {
      number: 656,
      nodeId: "I_occurrence",
    });
    expect(linked.ok).toBe(true);
    if (!linked.ok) return;
    const [occurred] = await db
      .update(schema.feedbackItems)
      .set({
        occurrenceCount: sql`${schema.feedbackItems.occurrenceCount} + 1`,
        updatedAt: new Date(linked.item.updatedAt.getTime() + 1),
      })
      .where(eq(schema.feedbackItems.id, bug.id))
      .returning();
    expect(occurred?.occurrenceCount).toBe(2);
    await db.insert(schema.feedbackAudit).values({
      itemId: bug.id,
      actor: "later-occurrence",
      action: "occurrence_reported",
      field: "occurrenceCount",
      oldValue: 1,
      newValue: 2,
    });
    const linkUndone = await service.undo(bug.id, linked.auditId, staffId);
    expect(linkUndone.ok).toBe(true);
    if (!linkUndone.ok) return;
    expect(linkUndone.item).toMatchObject({
      status: "new",
      occurrenceCount: 2,
      linkedIssueNumber: null,
      linkedIssueNodeId: null,
    });
  });

  it("serializes GitHub creation under the item lock so a double-click resolves only once", async () => {
    const item = await seedReport({ sub: "race-reporter", persona: "Race Reporter" });
    const service = createReportTriageService(db);
    let enteredFirst!: () => void;
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    const firstHold = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstResolver = vi.fn(async () => {
      enteredFirst();
      await firstHold;
      return { number: 700, nodeId: "I_first", linkKind: "created" as const };
    });
    const secondResolver = vi.fn(async () => ({
      number: 701,
      nodeId: "I_second",
      linkKind: "created" as const,
    }));

    const first = service.linkGitHubWith(item.id, staffId, { linkKind: "created" }, firstResolver);
    await firstEntered;
    const second = service.linkGitHubWith(
      item.id,
      staffId,
      { linkKind: "created" },
      secondResolver,
    );
    releaseFirst();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.ok).toBe(true);
    expect(secondResult).toMatchObject({ ok: false, statusCode: 409 });
    expect(firstResolver).toHaveBeenCalledOnce();
    expect(secondResolver).not.toHaveBeenCalled();
    const [linked] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, item.id));
    expect(linked).toMatchObject({ linkedIssueNumber: 700, linkedIssueNodeId: "I_first" });
  });

  it("serializes the single backlink check across N:1 links to an existing issue", async () => {
    const firstItem = await seedReport({ sub: "anchor-reporter", persona: "Anchor Reporter" });
    const secondItem = await seedReport({ sub: "follower-reporter", persona: "Follower Reporter" });
    const service = createReportTriageService(db);
    let enteredFirst!: () => void;
    let releaseFirst!: () => void;
    let enteredSecond!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    const firstHold = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondEntered = new Promise<void>((resolve) => {
      enteredSecond = resolve;
    });
    const firstResolver = vi.fn(async () => {
      enteredFirst();
      await firstHold;
      return {
        number: 704,
        nodeId: "I_shared",
        linkKind: "existing" as const,
        backlinkPosted: true,
      };
    });
    const secondResolver = vi.fn(async () => {
      enteredSecond();
      return {
        number: 704,
        nodeId: "I_shared",
        linkKind: "existing" as const,
        backlinkPosted: true,
      };
    });

    const first = service.linkGitHubWith(
      firstItem.id,
      staffId,
      { linkKind: "existing", issueNumber: 704 },
      firstResolver,
    );
    await firstEntered;
    const second = service.linkGitHubWith(
      secondItem.id,
      staffId,
      { linkKind: "existing", issueNumber: 704 },
      secondResolver,
    );
    const enteredBeforeRelease = await Promise.race([
      secondEntered.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(enteredBeforeRelease).toBe(false);
    releaseFirst();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);
    expect(firstResolver).toHaveBeenCalledOnce();
    expect(secondResolver).toHaveBeenCalledOnce();
  });

  it("enforces the retained created issue inside the row-locked link transaction", async () => {
    const item = await seedReport({ sub: "retained-reporter", persona: "Retained Reporter" });
    const service = createReportTriageService(db);
    const created = await service.linkGitHub(item.id, staffId, {
      number: 701,
      nodeId: "I_retained",
      linkKind: "created",
      backlinkPosted: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect((await service.undo(item.id, created.auditId, staffId)).ok).toBe(true);

    const staleCreate = vi.fn(async () => ({
      number: 702,
      nodeId: "I_duplicate",
      linkKind: "created" as const,
    }));
    await expect(
      service.linkGitHubWith(item.id, staffId, { linkKind: "created" }, staleCreate),
    ).resolves.toMatchObject({ ok: false, statusCode: 409 });
    expect(staleCreate).not.toHaveBeenCalled();

    const wrongRelink = vi.fn(async () => ({
      number: 703,
      nodeId: "I_wrong",
      linkKind: "existing" as const,
    }));
    await expect(
      service.linkGitHubWith(
        item.id,
        staffId,
        { linkKind: "existing", issueNumber: 703 },
        wrongRelink,
      ),
    ).resolves.toMatchObject({ ok: false, statusCode: 409 });
    expect(wrongRelink).not.toHaveBeenCalled();

    const retainedRelink = vi.fn(async () => ({
      number: 701,
      nodeId: "I_retained",
      linkKind: "existing" as const,
    }));
    await expect(
      service.linkGitHubWith(
        item.id,
        staffId,
        { linkKind: "existing", issueNumber: 701 },
        retainedRelink,
      ),
    ).resolves.toMatchObject({ ok: true, item: { linkedIssueNumber: 701 } });
    expect(retainedRelink).toHaveBeenCalledOnce();
  });

  it("serializes backlink repair and records only one durable completion", async () => {
    const item = await seedReport({ sub: "repair-reporter", persona: "Repair Reporter" });
    const service = createReportTriageService(db);
    const linked = await service.linkGitHub(item.id, staffId, {
      number: 702,
      nodeId: "I_repair",
      linkKind: "created",
      backlinkPosted: false,
    });
    expect(linked.ok).toBe(true);

    let enteredFirst!: () => void;
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    const firstHold = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstRepair = vi.fn(async () => {
      enteredFirst();
      await firstHold;
    });
    const secondRepair = vi.fn(async () => undefined);

    const first = service.repairGitHubBacklinkWith(item.id, staffId, 702, firstRepair);
    await firstEntered;
    const second = service.repairGitHubBacklinkWith(item.id, staffId, 702, secondRepair);
    releaseFirst();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);
    expect(firstRepair).toHaveBeenCalledOnce();
    expect(secondRepair).not.toHaveBeenCalled();
    const completionAudits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(
        and(
          eq(schema.feedbackAudit.itemId, item.id),
          eq(schema.feedbackAudit.action, "github_backlink_posted"),
        ),
      );
    expect(completionAudits).toHaveLength(1);
    expect(completionAudits[0]?.newValue).toEqual({ issueNumber: 702, posted: true });
  });

  it("serializes backlink repair across two pending reports on one issue", async () => {
    const firstItem = await seedReport({ sub: "repair-anchor", persona: "Repair Anchor" });
    const secondItem = await seedReport({ sub: "repair-follower", persona: "Repair Follower" });
    const service = createReportTriageService(db);
    for (const item of [firstItem, secondItem]) {
      expect(
        (
          await service.linkGitHub(item.id, staffId, {
            number: 705,
            nodeId: "I_shared_repair",
            linkKind: "existing",
            backlinkPosted: false,
          })
        ).ok,
      ).toBe(true);
    }

    let enteredFirst!: () => void;
    let releaseFirst!: () => void;
    let enteredSecond!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      enteredFirst = resolve;
    });
    const firstHold = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondEntered = new Promise<void>((resolve) => {
      enteredSecond = resolve;
    });
    let markerPresent = false;
    let postedComments = 0;
    const firstRepair = async () => {
      enteredFirst();
      await firstHold;
      if (!markerPresent) {
        markerPresent = true;
        postedComments += 1;
      }
    };
    const secondRepair = async () => {
      enteredSecond();
      if (!markerPresent) {
        markerPresent = true;
        postedComments += 1;
      }
    };

    const first = service.repairGitHubBacklinkWith(firstItem.id, staffId, 705, firstRepair);
    await firstEntered;
    const second = service.repairGitHubBacklinkWith(secondItem.id, staffId, 705, secondRepair);
    const enteredBeforeRelease = await Promise.race([
      secondEntered.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 50)),
    ]);
    expect(enteredBeforeRelease).toBe(false);
    releaseFirst();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult.ok).toBe(true);
    expect(secondResult.ok).toBe(true);
    expect(postedComments).toBe(1);
  });

  it("merges votes, subscriptions, reporters, occurrences, and wording, then undoes exactly", async () => {
    const survivor = await seedReport({
      sub: "merge-survivor-reporter",
      persona: "Survivor Reporter",
      title: "Canonical request",
    });
    const duplicate = await seedReport({
      sub: "merge-duplicate-reporter",
      persona: "Duplicate Reporter",
      title: "Duplicate wording",
    });
    await db.insert(schema.feedbackVotes).values([
      { itemId: survivor.id, authentikSub: "common-voter" },
      { itemId: duplicate.id, authentikSub: "common-voter" },
      { itemId: duplicate.id, authentikSub: "duplicate-only-voter" },
    ]);
    await db
      .insert(schema.feedbackSubscriptions)
      .values([
        { itemId: survivor.id, authentikSub: "common-voter" },
        { itemId: duplicate.id, authentikSub: "common-voter" },
        { itemId: duplicate.id, authentikSub: "duplicate-only-voter" },
      ])
      .onConflictDoNothing();
    const [oldComment] = await db
      .insert(schema.feedbackComments)
      .values({
        itemId: duplicate.id,
        authorAuthentikSub: "earlier-reporter",
        persona: "Earlier Reporter",
        body: "Earlier wording already retained on the duplicate.",
      })
      .returning();
    const service = createReportTriageService(db);

    const merged = await service.mergeDuplicate(
      duplicate.id,
      survivor.id,
      staffId,
      "Same player story",
    );
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    const [mergedSource] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, duplicate.id));
    const [mergedTarget] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, survivor.id));
    expect(mergedSource).toMatchObject({
      status: "duplicate",
      mergedIntoId: survivor.id,
      voteCount: 0,
    });
    expect(mergedTarget).toMatchObject({ occurrenceCount: 2, voteCount: 2 });
    expect(
      await db
        .select()
        .from(schema.feedbackVotes)
        .where(eq(schema.feedbackVotes.itemId, survivor.id)),
    ).toHaveLength(2);
    const targetSubscriptions = await db
      .select()
      .from(schema.feedbackSubscriptions)
      .where(eq(schema.feedbackSubscriptions.itemId, survivor.id));
    expect(targetSubscriptions.map((row) => row.authentikSub)).toEqual(
      expect.arrayContaining([
        "merge-survivor-reporter",
        "merge-duplicate-reporter",
        "common-voter",
        "duplicate-only-voter",
      ]),
    );
    const targetComments = await db
      .select()
      .from(schema.feedbackComments)
      .where(eq(schema.feedbackComments.itemId, survivor.id));
    expect(targetComments.map((row) => row.body)).toEqual(
      expect.arrayContaining([
        "Earlier wording already retained on the duplicate.",
        "Duplicate wording\n\nPlayer supplied wording that must remain durable.",
      ]),
    );

    const shippedSurvivor = await service.setStatus(survivor.id, staffId, "shipped", "");
    expect(shippedSurvivor.ok).toBe(true);
    if (!shippedSurvivor.ok) return;
    await expect(service.undo(duplicate.id, merged.auditId, staffId)).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
    });
    expect((await service.undo(survivor.id, shippedSurvivor.auditId, staffId)).ok).toBe(true);

    const undone = await service.undo(duplicate.id, merged.auditId, staffId);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    const [restoredSource] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, duplicate.id));
    const [restoredTarget] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, survivor.id));
    expect(restoredSource).toMatchObject({ status: "new", mergedIntoId: null, voteCount: 2 });
    expect(restoredTarget).toMatchObject({ occurrenceCount: 1, voteCount: 1 });
    expect(
      await db
        .select()
        .from(schema.feedbackComments)
        .where(eq(schema.feedbackComments.id, oldComment!.id)),
    ).toMatchObject([{ itemId: duplicate.id }]);
    expect(
      await db
        .select()
        .from(schema.feedbackComments)
        .where(eq(schema.feedbackComments.sourceItemId, duplicate.id)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.feedbackSubscriptions)
        .where(
          and(
            eq(schema.feedbackSubscriptions.itemId, survivor.id),
            eq(schema.feedbackSubscriptions.authentikSub, "duplicate-only-voter"),
          ),
        ),
    ).toHaveLength(0);
    await expect(service.undo(duplicate.id, merged.auditId, staffId)).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
    });
  });

  it("revalidates stale and forged merge survivors under the item locks", async () => {
    const source = await seedReport({
      sub: `merge-source-${crypto.randomUUID()}`,
      persona: "Merge Source",
      title: "Merge source needing a reviewed survivor",
    });
    const staleSurvivor = await seedReport({
      sub: `merge-stale-${crypto.randomUUID()}`,
      persona: "Stale Survivor",
      title: "Candidate that became terminal",
    });
    const wrongType = await seedReport({
      sub: `merge-wrong-type-${crypto.randomUUID()}`,
      persona: "Wrong Type Survivor",
      title: "Candidate from another report type",
      type: "asset",
    });
    const service = createReportTriageService(db);
    const shipped = await service.setStatus(staleSurvivor.id, staffId, "shipped", "");
    expect(shipped.ok).toBe(true);

    await expect(
      service.mergeDuplicate(source.id, staleSurvivor.id, staffId, "Stale browser choice"),
    ).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
      title: "Survivor changed",
    });
    await expect(
      service.mergeDuplicate(source.id, wrongType.id, staffId, "Forged survivor choice"),
    ).resolves.toMatchObject({
      ok: false,
      statusCode: 409,
      title: "Type mismatch",
    });
    const [unchanged] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, source.id));
    expect(unchanged).toMatchObject({ status: "new", mergedIntoId: null, occurrenceCount: 1 });
  });

  it("ignores evidence purges when guarding undo against newer mutations", async () => {
    const item = await seedReport({
      sub: `purge-undo-${crypto.randomUUID()}`,
      persona: "Purge Undo",
    });
    const service = createReportTriageService(db);
    const approved = await service.approve(item.id, staffId);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    // Purging evidence is metadata destruction on the attachment, not a triage
    // mutation: it must not block undoing the earlier approve.
    await db.insert(schema.feedbackAudit).values({
      itemId: item.id,
      actor: "staff-purger",
      action: "evidence_purged",
      field: "evidence",
      oldValue: { attachmentId: "attachment-a", state: "ready" },
      newValue: { attachmentId: "attachment-a", outcome: "purged" },
    });
    const undone = await service.undo(item.id, approved.auditId, staffId);
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.item.status).toBe("new");
  });

  it("lists reports by whitelisted vote/occurrence sorts, defaulting hostile input to newest", async () => {
    const service = createReportTriageService(db);
    const votesLeader = await seedReport({
      sub: `sort-votes-${crypto.randomUUID()}`,
      persona: "Sort Votes Leader",
    });
    const occurrenceLeader = await seedReport({
      sub: `sort-occurrences-${crypto.randomUUID()}`,
      persona: "Sort Occurrences Leader",
    });
    await db
      .update(schema.feedbackItems)
      .set({ voteCount: 9_500 })
      .where(eq(schema.feedbackItems.id, votesLeader.id));
    await db
      .update(schema.feedbackItems)
      .set({ occurrenceCount: 9_400 })
      .where(eq(schema.feedbackItems.id, occurrenceLeader.id));

    const byVotes = await service.listReports({ status: "all", sort: "votes", limit: 100 });
    expect(byVotes.items[0]?.id).toBe(votesLeader.id);
    const byOccurrences = await service.listReports({
      status: "all",
      sort: "occurrences",
      limit: 100,
    });
    expect(byOccurrences.items[0]?.id).toBe(occurrenceLeader.id);

    const hostile = await service.listReports({
      status: "all",
      sort: "evil; DROP TABLE feedback_items" as never,
      limit: 100,
    });
    const newest = await service.listReports({ status: "all", limit: 100 });
    expect(hostile.items.map((item) => item.id)).toEqual(newest.items.map((item) => item.id));
  });
});
