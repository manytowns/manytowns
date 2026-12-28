/**
 * Conduct reports against a real Postgres (slice 1): the consent path that
 * unseals a whisper, the triage state machine, and the migration-0045 guards.
 *
 * Against the database rather than a mock because these are the paths where a
 * mistake either exposes a private conversation or quietly rewrites what
 * somebody alleged. A guard that is never executed is not a guard.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema, sql } from "@manytowns/db";
import {
  createWhisperEscrowService,
  singleWhisperKeyring,
  whisperThreadKey,
} from "../src/chat/whisper-escrow.ts";
import { recentDate } from "./support/recent-date.ts";
import { ConductReportError, createConductReportService } from "../src/reports/conduct-service.ts";

const TEST_DB = "mt_conduct_reports_test";
const SECRET = "conduct-db-test-secret";
let adminPool: pg.Pool;
let pool: pg.Pool;
let testDatabaseUrl: string;
let db: ReturnType<typeof drizzle>;
let escrow: ReturnType<typeof createWhisperEscrowService>;
let service: ReturnType<typeof createConductReportService>;
let alice: string;
let bob: string;
let carol: string;
let npc: string;
let staff: string;
let gm: string;

const player = async (
  sub: string,
  name: string,
  authority: { isStaff?: boolean; isGm?: boolean; isNpc?: boolean } = {},
): Promise<string> => {
  const [row] = await db
    .insert(schema.players)
    .values({
      authentikSub: sub,
      email: `${sub}@example.test`,
      displayName: name,
      ...authority,
    })
    .returning();
  return row!.id;
};

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  testDatabaseUrl = testUrl.toString();
  // One connection makes the transaction-local-setting test deterministic: a
  // later unattributed mutation necessarily reuses the same pooled session.
  pool = new pg.Pool({ connectionString: testUrl.toString(), max: 1 });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  escrow = createWhisperEscrowService(db as never, singleWhisperKeyring(SECRET));
  // A FACTORY: attachWhisperThread runs the unseal inside its own transaction,
  // so the escrow must bind to that transaction rather than to a separate
  // connection whose commit could survive a rolled-back consent.
  service = createConductReportService(db as never, (scoped) =>
    createWhisperEscrowService(scoped, singleWhisperKeyring(SECRET)),
  );
  alice = await player("conduct-alice", "Alice");
  bob = await player("conduct-bob", "Bob");
  carol = await player("conduct-carol", "Carol");
  npc = await player("conduct-npc", "System Guide", { isNpc: true });
  staff = await player("conduct-staff", "Moderator", { isStaff: true });
  gm = await player("conduct-gm", "Game Master", { isGm: true });
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

/**
 * Assert the DATABASE refused an operation, and refused it for the stated
 * reason. Drizzle wraps the driver error, so the guard's own message lives on
 * `.cause` — matching only the wrapper would let this pass if the query had
 * failed for some unrelated reason, which is exactly the case where a deleted
 * guard would slip through unnoticed.
 */
const expectRefusal = async (query: Promise<unknown>, reason: RegExp): Promise<void> => {
  const error = await query.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error, "the database must refuse this").not.toBeNull();
  const messages: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const shaped = current as { cause?: unknown; message?: unknown };
    if (typeof shaped.message === "string") messages.push(shaped.message);
    current = shaped.cause;
  }
  expect(messages.join(" ")).toMatch(reason);
};

const file = (reporter: string, subject: string, at: Date) =>
  service.create({
    reporterPlayerId: reporter,
    subjectPlayerId: subject,
    category: "harassment",
    body: "They would not stop after I asked.",
    at,
  });

describe("conduct reports — filing", () => {
  it("refuses a self-report", async () => {
    // Not just nonsense: naming yourself as subject would otherwise be a route
    // to unsealing your own whispers through the consent path.
    await expect(file(alice, alice, recentDate("2026-08-12T10:00:00.000Z"))).rejects.toThrow(
      /cannot report themselves/,
    );
  });

  it("refuses an empty body", async () => {
    await expect(
      service.create({
        reporterPlayerId: alice,
        subjectPlayerId: bob,
        category: "other",
        body: "   ",
        at: recentDate("2026-08-12T10:00:00.000Z"),
      }),
    ).rejects.toThrow(/needs a body/);
  });

  it("refuses a system-actor subject and writes no row", async () => {
    const before = await db
      .select({ count: sql<number>`count(*)::integer` })
      .from(schema.conductReports);

    const refusal = await file(alice, npc, recentDate("2026-08-12T10:00:00.000Z")).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(ConductReportError);
    expect(refusal).toMatchObject({
      message: "a system actor cannot be the subject of a conduct report",
    });

    const after = await db
      .select({ count: sql<number>`count(*)::integer` })
      .from(schema.conductReports);
    expect(after[0]?.count).toBe(before[0]?.count);
  });

  it("starts new, with the subject not yet notified", async () => {
    const report = await file(alice, bob, recentDate("2026-08-12T10:00:00.000Z"));
    expect(report.status).toBe("new");
    expect(report.subjectNotifiedAt).toBeNull();
    expect(report.whisperThreadKey).toBeNull();
  });

  it("allows reciprocal reports on two connections without a player-row deadlock", async () => {
    await pool.query(`
      CREATE FUNCTION conduct_report_reciprocal_delay() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(0.2);
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER conduct_report_reciprocal_delay
      BEFORE INSERT ON conduct_reports
      FOR EACH ROW EXECUTE FUNCTION conduct_report_reciprocal_delay();
    `);
    const concurrentPool = new pg.Pool({ connectionString: testDatabaseUrl, max: 2 });
    // Establish both sessions before the delay trigger. The two creates can
    // then reach their FK checks together instead of spending the delay on a
    // first-use connection handshake.
    const warmConnections = await Promise.all([concurrentPool.connect(), concurrentPool.connect()]);
    for (const connection of warmConnections) connection.release();
    const concurrentDb = drizzle(concurrentPool, { schema });
    const concurrentService = createConductReportService(concurrentDb as never);
    try {
      const results = await Promise.allSettled([
        concurrentService.create({
          reporterPlayerId: alice,
          subjectPlayerId: bob,
          category: "harassment",
          body: "Reciprocal report from Alice.",
          at: recentDate("2026-08-12T10:01:00.000Z"),
        }),
        concurrentService.create({
          reporterPlayerId: bob,
          subjectPlayerId: alice,
          category: "harassment",
          body: "Reciprocal report from Bob.",
          at: recentDate("2026-08-12T10:01:00.001Z"),
        }),
      ]);
      expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
    } finally {
      await concurrentPool.end();
      await pool.query(`
        DROP TRIGGER conduct_report_reciprocal_delay ON conduct_reports;
        DROP FUNCTION conduct_report_reciprocal_delay();
      `);
    }
  });

  it("filters the service list to the requested reporter", async () => {
    const at = recentDate("2026-08-12T11:00:00.000Z");
    const mine = await file(alice, bob, at);
    const someoneElses = await file(bob, carol, new Date(at.getTime() + 1_000));

    const listed = await service.list({ reporterPlayerId: alice, limit: 200 });

    expect(listed).toContainEqual(expect.objectContaining({ id: mine.id }));
    expect(listed.every(({ reporterPlayerId }) => reporterPlayerId === alice)).toBe(true);
    expect(listed.some(({ id }) => id === someoneElses.id)).toBe(false);
  });
});

describe("conduct reports — whisper attachment is the reporter's consent", () => {
  it("unseals only the reporter's own thread, and records the attachment", async () => {
    const at = recentDate("2026-08-13T10:00:00.000Z");
    await escrow.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "the message being reported",
      at,
    });
    const report = await file(alice, bob, at);
    const threadKey = whisperThreadKey(alice, bob, at);

    const unsealed = await service.attachWhisperThread({
      reportId: report.id,
      reporterPlayerId: alice,
      threadKey,
      at,
    });
    expect(unsealed).toBe(1);

    const reloaded = await service.get(report.id);
    expect(reloaded?.whisperThreadKey).toBe(threadKey);

    // The escrow row now names this report — the foreign key that did not
    // exist until conduct reports did.
    const [escrowed] = await db
      .select({ unsealReportId: schema.whisperEscrow.unsealReportId })
      .from(schema.whisperEscrow)
      .where(eq(schema.whisperEscrow.threadKey, threadKey));
    expect(escrowed?.unsealReportId).toBe(report.id);
  });

  it("refuses when the caller did not file the report", async () => {
    const at = recentDate("2026-08-14T10:00:00.000Z");
    await escrow.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "not carol's conversation",
      at,
    });
    const report = await file(alice, bob, at);
    await expect(
      service.attachWhisperThread({
        reportId: report.id,
        reporterPlayerId: carol,
        threadKey: whisperThreadKey(alice, bob, at),
        at,
      }),
    ).rejects.toThrow(/only the reporter/);
  });

  it("refuses a thread the reporter was not part of, and attaches nothing", async () => {
    const at = recentDate("2026-08-15T10:00:00.000Z");
    // A conversation between two OTHER people.
    await escrow.record({
      senderPlayerId: bob,
      recipientPlayerId: carol,
      body: "none of alice's business",
      at,
    });
    const report = await file(alice, bob, at);
    const othersThread = whisperThreadKey(bob, carol, at);

    await expect(
      service.attachWhisperThread({
        reportId: report.id,
        reporterPlayerId: alice,
        threadKey: othersThread,
        at,
      }),
    ).rejects.toThrow(/no sealed conversation matched/);

    // Nothing unsealed, and no attachment recorded — a failed consent act must
    // leave no trace of consent.
    expect((await service.get(report.id))?.whisperThreadKey).toBeNull();
    expect(await escrow.readUnsealed(othersThread)).toEqual([]);
  });

  it("refuses duplicate and re-pointed attachments once a conversation is set", async () => {
    const at = recentDate("2026-08-16T10:00:00.000Z");
    await escrow.record({ senderPlayerId: alice, recipientPlayerId: bob, body: "first", at });
    const later = recentDate("2026-08-17T10:00:00.000Z");
    await escrow.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "second",
      at: later,
    });
    const report = await file(alice, bob, at);
    await service.attachWhisperThread({
      reportId: report.id,
      reporterPlayerId: alice,
      threadKey: whisperThreadKey(alice, bob, at),
      at,
    });
    await expect(
      service.attachWhisperThread({
        reportId: report.id,
        reporterPlayerId: alice,
        threadKey: whisperThreadKey(alice, bob, at),
        at,
      }),
    ).rejects.toThrow(/already has a conversation attached/);
    await expect(
      service.attachWhisperThread({
        reportId: report.id,
        reporterPlayerId: alice,
        threadKey: whisperThreadKey(alice, bob, later),
        at: later,
      }),
    ).rejects.toThrow(/already has a conversation attached/);
  });
});

describe("conduct reports — triage", () => {
  it("walks the state machine and records the note with the transition", async () => {
    const at = recentDate("2026-08-18T10:00:00.000Z");
    const report = await file(alice, bob, at);

    const reviewing = await service.transition({
      reportId: report.id,
      to: "reviewing",
      expectedStatus: "new",
      expectedUpdatedAt: report.updatedAt,
      actorPlayerId: staff,
      note: "picked this up",
      at,
    });
    expect(reviewing.status).toBe("reviewing");

    const actioned = await service.transition({
      reportId: report.id,
      to: "actioned",
      expectedStatus: "reviewing",
      expectedUpdatedAt: reviewing.updatedAt,
      actorPlayerId: staff,
      note: "temporary suspension applied",
      notifiedSubject: true,
      at,
    });
    expect(actioned.status).toBe("actioned");
    // The disclosure rule: the subject learns only on action.
    expect(actioned.subjectNotifiedAt).toEqual(at);

    const notes = await service.notes(report.id);
    expect(notes.map((note) => note.body).sort()).toEqual([
      "picked this up",
      "temporary suspension applied",
    ]);
  });

  it("treats actioned and declined as terminal", async () => {
    const at = recentDate("2026-08-19T10:00:00.000Z");
    const report = await file(alice, bob, at);
    const declined = await service.transition({
      reportId: report.id,
      to: "declined",
      expectedStatus: "new",
      expectedUpdatedAt: report.updatedAt,
      actorPlayerId: staff,
      note: "the evidence does not support the report",
      at,
    });
    await expect(
      service.transition({
        reportId: report.id,
        to: "reviewing",
        expectedStatus: "declined",
        expectedUpdatedAt: declined.updatedAt,
        actorPlayerId: staff,
        note: "attempted reopen",
        at,
      }),
    ).rejects.toThrow(/terminal/);
  });

  it("does not notify the subject on filing or on a non-action transition", async () => {
    const at = recentDate("2026-08-20T10:00:00.000Z");
    const report = await file(alice, bob, at);
    expect(report.subjectNotifiedAt).toBeNull();
    const reviewing = await service.transition({
      reportId: report.id,
      to: "reviewing",
      expectedStatus: "new",
      expectedUpdatedAt: report.updatedAt,
      actorPlayerId: staff,
      note: "starting review",
      at,
    });
    expect(reviewing.subjectNotifiedAt).toBeNull();
  });

  it("refuses a transition based on a stale observed status", async () => {
    const at = recentDate("2026-08-20T10:30:00.000Z");
    const report = await file(alice, bob, at);
    await service.transition({
      reportId: report.id,
      to: "reviewing",
      expectedStatus: "new",
      expectedUpdatedAt: report.updatedAt,
      actorPlayerId: staff,
      note: "first decision",
      at,
    });
    await expect(
      service.transition({
        reportId: report.id,
        to: "actioned",
        expectedStatus: "new",
        expectedUpdatedAt: report.updatedAt,
        actorPlayerId: staff,
        note: "stale decision",
        at,
      }),
    ).rejects.toThrow(/changed from new to reviewing/);
    expect((await service.get(report.id))?.status).toBe("reviewing");
    expect((await service.notes(report.id)).map((note) => note.body)).toEqual(["first decision"]);
  });

  it("requires transition reasoning and records notification only for action", async () => {
    const at = recentDate("2026-08-20T11:00:00.000Z");
    const report = await file(alice, bob, at);
    await expect(
      service.transition({
        reportId: report.id,
        to: "reviewing",
        expectedStatus: "new",
        expectedUpdatedAt: report.updatedAt,
        actorPlayerId: staff,
        note: "   ",
        at,
      }),
    ).rejects.toThrow(/needs a note/);
    await expect(
      service.transition({
        reportId: report.id,
        to: "reviewing",
        expectedStatus: "new",
        expectedUpdatedAt: report.updatedAt,
        actorPlayerId: staff,
        note: "starting review",
        notifiedSubject: true,
        at,
      }),
    ).rejects.toThrow(/only when a report is actioned/);
    expect((await service.get(report.id))?.status).toBe("new");
    expect(await service.notes(report.id)).toEqual([]);
  });
});

describe("conduct reports — transaction-scoped actor authority", () => {
  it("refuses an unattributed report transition", async () => {
    const at = recentDate("2026-08-20T12:00:00.000Z");
    const report = await file(alice, bob, at);
    await expectRefusal(
      db
        .update(schema.conductReports)
        .set({ status: "reviewing" })
        .where(eq(schema.conductReports.id, report.id)),
      /requires manytowns\.conduct_actor_player_id/,
    );
    expect((await service.get(report.id))?.status).toBe("new");
  });

  it("refuses a report transition attributed to a non-staff player", async () => {
    const at = recentDate("2026-08-20T13:00:00.000Z");
    const report = await file(alice, bob, at);
    await expectRefusal(
      db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('manytowns.conduct_actor_player_id', ${carol}, true)`,
        );
        await tx
          .update(schema.conductReports)
          .set({ status: "reviewing" })
          .where(eq(schema.conductReports.id, report.id));
      }),
      /must name a current staff or GM player/,
    );
    expect((await service.get(report.id))?.status).toBe("new");
  });

  it("rolls back a service transition attributed to a non-staff player", async () => {
    const at = recentDate("2026-08-20T13:30:00.000Z");
    const report = await file(alice, bob, at);
    await expectRefusal(
      service.transition({
        reportId: report.id,
        to: "reviewing",
        expectedStatus: "new",
        expectedUpdatedAt: report.updatedAt,
        actorPlayerId: carol,
        note: "should never be attributed",
        at,
      }),
      /must name a current staff or GM player/,
    );
    expect((await service.get(report.id))?.status).toBe("new");
    expect(await service.notes(report.id)).toEqual([]);
  });

  it("does not leak one request's actor setting through the connection pool", async () => {
    const at = recentDate("2026-08-20T14:00:00.000Z");
    const report = await file(alice, bob, at);
    await service.transition({
      reportId: report.id,
      to: "reviewing",
      expectedStatus: "new",
      expectedUpdatedAt: report.updatedAt,
      actorPlayerId: staff,
      note: "owned by this transaction only",
      at,
    });

    // The pool has max=1, so this necessarily reuses the session on which the
    // successful transition set its actor. LOCAL must have cleared it.
    await expectRefusal(
      db
        .update(schema.conductReports)
        .set({ status: "needs_info" })
        .where(eq(schema.conductReports.id, report.id)),
      /requires manytowns\.conduct_actor_player_id/,
    );
    expect((await service.get(report.id))?.status).toBe("reviewing");
    expect((await service.notes(report.id)).map((note) => note.body)).toEqual([
      "owned by this transaction only",
    ]);
  });

  it("refuses direct notes without a current staff or GM actor", async () => {
    const at = recentDate("2026-08-20T15:00:00.000Z");
    const report = await file(alice, bob, at);
    await expectRefusal(
      db.insert(schema.conductReportNotes).values({
        reportId: report.id,
        authorPlayerId: staff,
        body: "unattributed direct insert",
      }),
      /requires manytowns\.conduct_actor_player_id/,
    );
    await expectRefusal(
      db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('manytowns.conduct_actor_player_id', ${carol}, true)`,
        );
        await tx.insert(schema.conductReportNotes).values({
          reportId: report.id,
          authorPlayerId: carol,
          body: "non-staff direct insert",
        });
      }),
      /must name a current staff or GM player/,
    );
    expect(await service.notes(report.id)).toEqual([]);
  });

  it("refuses a note whose author does not match its attributed actor", async () => {
    const at = recentDate("2026-08-20T16:00:00.000Z");
    const report = await file(alice, bob, at);
    await expectRefusal(
      db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('manytowns.conduct_actor_player_id', ${staff}, true)`,
        );
        await tx.insert(schema.conductReportNotes).values({
          reportId: report.id,
          authorPlayerId: gm,
          body: "forged GM attribution",
        });
      }),
      /note author must match the attributed actor/,
    );
    expect(await service.notes(report.id)).toEqual([]);
  });

  it("accepts GM-authored service notes", async () => {
    const at = recentDate("2026-08-20T17:00:00.000Z");
    const report = await file(alice, bob, at);
    await service.addNote({
      reportId: report.id,
      authorPlayerId: gm,
      body: "GM context",
      at,
    });
    expect(await service.notes(report.id)).toMatchObject([
      { authorPlayerId: gm, body: "GM context" },
    ]);
  });

  it("preserves the exact unattributed reporter-consent update", async () => {
    const at = recentDate("2026-08-20T18:00:00.000Z");
    const report = await file(alice, bob, at);
    await db
      .update(schema.conductReports)
      .set({ whisperThreadKey: "consent-thread", updatedAt: at })
      .where(eq(schema.conductReports.id, report.id));
    expect((await service.get(report.id))?.whisperThreadKey).toBe("consent-thread");
  });

  it("does not let the consent exception carry a triage change", async () => {
    const at = recentDate("2026-08-20T19:00:00.000Z");
    const report = await file(alice, bob, at);
    await expectRefusal(
      db
        .update(schema.conductReports)
        .set({ whisperThreadKey: "smuggled-thread", status: "reviewing", updatedAt: at })
        .where(eq(schema.conductReports.id, report.id)),
      /requires manytowns\.conduct_actor_player_id/,
    );
    expect(await service.get(report.id)).toMatchObject({
      status: "new",
      whisperThreadKey: null,
    });
  });
});

describe("conduct reports — migration 0045 guards actually refuse", () => {
  it("rejects editing the allegation", async () => {
    const at = recentDate("2026-08-21T10:00:00.000Z");
    const report = await file(alice, bob, at);
    // Straight at the database, bypassing the service: a moderator must not be
    // able to rewrite the complaint they are adjudicating.
    await expectRefusal(
      db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('manytowns.conduct_actor_player_id', ${staff}, true)`,
        );
        await tx
          .update(schema.conductReports)
          .set({ body: "something the reporter never said" })
          .where(eq(schema.conductReports.id, report.id));
      }),
      /allegations are immutable/,
    );
  });

  it("rejects deleting a report", async () => {
    const at = recentDate("2026-08-22T10:00:00.000Z");
    const report = await file(alice, bob, at);
    await expectRefusal(
      db.delete(schema.conductReports).where(eq(schema.conductReports.id, report.id)),
      /not deletable/,
    );
  });

  it("rejects editing or deleting a staff note", async () => {
    const at = recentDate("2026-08-23T10:00:00.000Z");
    const report = await file(alice, bob, at);
    await service.addNote({
      reportId: report.id,
      authorPlayerId: gm,
      body: "an initial read",
      at,
    });
    await expectRefusal(
      db
        .update(schema.conductReportNotes)
        .set({ body: "a tidier read" })
        .where(eq(schema.conductReportNotes.reportId, report.id)),
      /append-only/,
    );
    await expectRefusal(
      db.delete(schema.conductReportNotes).where(eq(schema.conductReportNotes.reportId, report.id)),
      /append-only/,
    );
  });

  it("rejects a self-report at the database too, not only in the service", async () => {
    await expectRefusal(
      db.insert(schema.conductReports).values({
        reporterPlayerId: alice,
        subjectPlayerId: alice,
        category: "other",
        body: "bypassing the service",
      }),
      /conduct_reports_not_self/,
    );
  });
});

describe("conduct reports — migration 0046 consent guards", () => {
  it("refuses to unseal an EXPIRED whisper", async () => {
    // The panel promises 30 days then deletion. The sweep runs hourly, so
    // between expiry and the next tick a report could still unseal — and an
    // unseal is permanent. That window is now closed.
    // Written far enough in the past that its 30-day window has already
    // closed. The row cannot be aged after the fact — 0039 makes expires_at
    // immutable — so it has to be born expired, which is also how the real
    // case arises.
    const at = new Date("2026-06-01T10:00:00.000Z");
    await escrow.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "long past its window",
      at,
    });
    const threadKey = whisperThreadKey(alice, bob, at);
    const report = await file(alice, bob, at);
    await expectRefusal(
      service.attachWhisperThread({
        reportId: report.id,
        reporterPlayerId: alice,
        threadKey,
        at,
      }),
      /expired whisper escrow cannot be unsealed/,
    );
    // And the failed consent rolled back with the transaction.
    expect((await service.get(report.id))?.whisperThreadKey).toBeNull();
  });

  it("refuses an unseal that does not match the report's own consent", async () => {
    const at = recentDate("2026-08-25T10:00:00.000Z");
    await escrow.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "alice and bob",
      at,
    });
    const threadKey = whisperThreadKey(alice, bob, at);
    // A report Alice filed about CAROL — the thread is hers, but the person
    // reported is not the counterparty, so the conversation is not evidence
    // about them. Driven straight at the escrow, bypassing the service.
    const wrongSubject = await service.create({
      reporterPlayerId: alice,
      subjectPlayerId: carol,
      category: "harassment",
      body: "about carol",
      at,
    });
    await db
      .update(schema.conductReports)
      .set({ whisperThreadKey: threadKey, updatedAt: at })
      .where(eq(schema.conductReports.id, wrongSubject.id));

    await expectRefusal(
      db
        .update(schema.whisperEscrow)
        .set({
          unsealedAt: at,
          unsealKind: "report",
          unsealReportId: wrongSubject.id,
          unsealedByPlayerId: alice,
        })
        .where(eq(schema.whisperEscrow.threadKey, threadKey)),
      /does not match conduct-report consent/,
    );
    expect(await escrow.readUnsealed(threadKey)).toEqual([]);
  });

  it("refuses an unseal attributed to someone who did not file the report", async () => {
    const at = recentDate("2026-08-26T10:00:00.000Z");
    await escrow.record({ senderPlayerId: alice, recipientPlayerId: bob, body: "theirs", at });
    const threadKey = whisperThreadKey(alice, bob, at);
    const report = await file(alice, bob, at);
    await db
      .update(schema.conductReports)
      .set({ whisperThreadKey: threadKey, updatedAt: at })
      .where(eq(schema.conductReports.id, report.id));

    await expectRefusal(
      db
        .update(schema.whisperEscrow)
        .set({
          unsealedAt: at,
          unsealKind: "report",
          unsealReportId: report.id,
          // Bob is a participant, but Alice filed the report. The consent on
          // record is hers, so it cannot authorise his unseal.
          unsealedByPlayerId: bob,
        })
        .where(eq(schema.whisperEscrow.threadKey, threadKey)),
      /does not match conduct-report consent/,
    );
  });

  it("still permits the owner's break-glass, which carries no report", async () => {
    const at = recentDate("2026-08-27T10:00:00.000Z");
    await escrow.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "emergency read",
      at,
    });
    const threadKey = whisperThreadKey(alice, bob, at);
    expect(await escrow.breakGlass({ threadKey, actorPlayerId: staff, at })).toBe(1);
    const opened = await escrow.readUnsealed(threadKey);
    expect(opened[0]!.unsealKind).toBe("break_glass");
  });

  it("refuses intake that does not begin at new", async () => {
    // The column default is not a control: a direct insert can name any value,
    // entering a report already closed and never triaged.
    await expectRefusal(
      db.insert(schema.conductReports).values({
        reporterPlayerId: alice,
        subjectPlayerId: bob,
        category: "other",
        body: "pre-closed",
        status: "actioned",
      }),
      /must begin with new status/,
    );
  });

  it("stamps updated_at from the database clock, ignoring what the caller sends", async () => {
    // 0046 originally VALIDATED an app-supplied timestamp against a DB-supplied
    // one, which fails on ordinary clock skew between the api and database
    // containers — green locally, red on CI. 0047 stamps it instead: the same
    // never-moves-backwards property, by construction, on one clock.
    const at = recentDate("2026-08-28T10:00:00.000Z");
    const report = await file(alice, bob, at);
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('manytowns.conduct_actor_player_id', ${staff}, true)`);
      await tx
        .update(schema.conductReports)
        .set({ status: "reviewing", updatedAt: new Date("2020-01-01T00:00:00.000Z") })
        .where(eq(schema.conductReports.id, report.id));
    });
    const after = await service.get(report.id);
    expect(after?.status).toBe("reviewing");
    // Not the 2020 value the caller asked for, and not before the row existed.
    expect(after!.updatedAt.getTime()).toBeGreaterThan(new Date("2020-01-02").getTime());
  });
});
