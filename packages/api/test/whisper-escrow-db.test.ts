/**
 * Whisper escrow against a real Postgres (PR-IC-3): unseal SCOPING, one-shot
 * semantics, break-glass, retention, and the migration-0039 guard triggers.
 * These are the paths where a mistake exposes private conversations, so they
 * are proven against the database rather than a mock.
 */
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import {
  createWhisperEscrowService,
  singleWhisperKeyring,
  whisperThreadKey,
} from "../src/chat/whisper-escrow.ts";
import { recentDate } from "./support/recent-date.ts";

const TEST_DB = "mt_whisper_escrow_test";
const SECRET = "whisper-db-test-secret";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle>;
let service: ReturnType<typeof createWhisperEscrowService>;
let alice: string;
let bob: string;
let carol: string;

/**
 * A real conduct report to unseal against. `unseal_report_id` gained a foreign
 * key when conduct reports landed, so the synthetic ids these tests used before
 * are now correctly rejected: an unseal must name a report that exists.
 */
const report = async (reporter: string, subject: string, threadKey: string): Promise<string> => {
  const [row] = await db
    .insert(schema.conductReports)
    .values({
      reporterPlayerId: reporter,
      subjectPlayerId: subject,
      category: "harassment",
      body: "escrow test report",
    })
    .returning({ id: schema.conductReports.id });
  // The report must NAME the conversation before it can authorise unsealing
  // it: migration 0046 checks the unseal against the report's own reporter,
  // thread, and counterparty pair. In production the service writes this and
  // the unseal in one transaction.
  await db
    .update(schema.conductReports)
    .set({ whisperThreadKey: threadKey })
    .where(eq(schema.conductReports.id, row!.id));
  return row!.id;
};

const player = async (sub: string, name: string): Promise<string> => {
  const [row] = await db
    .insert(schema.players)
    .values({ authentikSub: sub, email: `${sub}@example.test`, displayName: name })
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
  pool = new pg.Pool({ connectionString: testUrl.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  service = createWhisperEscrowService(db as never, singleWhisperKeyring(SECRET));
  alice = await player("whisper-alice", "Alice");
  bob = await player("whisper-bob", "Bob");
  carol = await player("whisper-carol", "Carol");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("whisper escrow — consent-gated unseal", () => {
  it("stores ciphertext only; a report unseals ONLY the reported thread", async () => {
    const at = recentDate("2026-08-12T10:00:00.000Z");
    // Same pair, a DIFFERENT day: the counterparty never consented to expose
    // this one, and unseals are permanent — it must stay sealed.
    const otherDay = recentDate("2026-08-13T10:00:00.000Z");
    await service.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "the reported line",
      at,
    });
    await service.record({
      senderPlayerId: bob,
      recipientPlayerId: alice,
      body: "an earlier private day",
      at: otherDay,
    });
    await service.record({
      senderPlayerId: alice,
      recipientPlayerId: carol,
      body: "an unrelated private line",
      at,
    });

    // At rest: no plaintext anywhere.
    const stored = await db.select().from(schema.whisperEscrow);
    expect(stored).toHaveLength(3);
    for (const row of stored) {
      expect(row.ciphertext).not.toContain("reported");
      expect(row.ciphertext).not.toContain("unrelated");
      expect(row.unsealedAt).toBeNull();
    }

    const reportedThread = whisperThreadKey(alice, bob, at);
    const unsealed = await service.unsealForReport({
      reporterPlayerId: alice,
      threadKey: reportedThread,
      reportId: await report(alice, bob, reportedThread),
      at: recentDate("2026-08-12T11:00:00.000Z"),
    });
    expect(unsealed).toBe(1);

    // The reported conversation is readable…
    const opened = await service.readUnsealed(reportedThread);
    expect(opened.map((r) => r.body)).toEqual(["the reported line"]);
    expect(opened[0]!.unsealKind).toBe("report");

    // …the SAME PAIR on another day stays sealed. A one-line complaint must
    // not expose the counterparty's other days, and unseals are permanent.
    expect(await service.readUnsealed(whisperThreadKey(alice, bob, otherDay))).toEqual([]);

    // …and Alice's conversation with a third party is untouched.
    expect(await service.readUnsealed(whisperThreadKey(alice, carol, at))).toEqual([]);

    // A non-participant cannot unseal a thread even by naming it exactly.
    expect(
      await service.unsealForReport({
        reporterPlayerId: carol,
        threadKey: whisperThreadKey(alice, bob, otherDay),
        reportId: await report(carol, bob, whisperThreadKey(alice, bob, otherDay)),
        at: recentDate("2026-08-12T11:30:00.000Z"),
      }),
    ).toBe(0);
    expect(await service.readUnsealed(whisperThreadKey(alice, bob, otherDay))).toEqual([]);
  });

  it("break-glass unseals one thread and the trigger makes unseals one-shot", async () => {
    const at = recentDate("2026-08-12T12:00:00.000Z");
    await service.record({
      senderPlayerId: bob,
      recipientPlayerId: carol,
      body: "emergency context",
      at,
    });
    const row = (await db.select().from(schema.whisperEscrow)).find(
      (r) => r.senderPlayerId === bob && r.recipientPlayerId === carol,
    )!;

    const count = await service.breakGlass({
      threadKey: row.threadKey,
      actorPlayerId: alice,
      at: recentDate("2026-08-12T12:30:00.000Z"),
    });
    expect(count).toBe(1);
    const opened = await service.readUnsealed(row.threadKey);
    expect(opened[0]).toMatchObject({ body: "emergency context", unsealKind: "break_glass" });

    // A second unseal of the same row changes nothing (already unsealed), and
    // the DB trigger refuses to rewrite an unsealed row's unseal columns.
    expect(
      await service.breakGlass({
        threadKey: row.threadKey,
        actorPlayerId: alice,
        at: recentDate("2026-08-12T13:00:00.000Z"),
      }),
    ).toBe(0);
    await expect(
      db
        .update(schema.whisperEscrow)
        .set({ unsealKind: "report" })
        .where(eq(schema.whisperEscrow.id, row.id)),
    ).rejects.toThrow();
  });

  it("refuses content mutation, refuses unexpired deletes, and sweeps expired rows", async () => {
    const row = (await db.select().from(schema.whisperEscrow))[0]!;
    // Content is immutable from the moment of escrow.
    await expect(
      db
        .update(schema.whisperEscrow)
        .set({ ciphertext: "rewritten" })
        .where(eq(schema.whisperEscrow.id, row.id)),
    ).rejects.toThrow();
    // A live row cannot be deleted — only the retention path may remove rows.
    await expect(
      db.delete(schema.whisperEscrow).where(eq(schema.whisperEscrow.id, row.id)),
    ).rejects.toThrow();

    // Nothing is due yet, so the sweep is a no-op (expiry is the DB's clock,
    // matching the delete guard — a caller cannot force an early delete).
    expect(await service.sweepExpired()).toBe(0);

    // Seed a row whose window has genuinely passed, then sweep it unread.
    await db.insert(schema.whisperEscrow).values({
      threadKey: "expired|thread|2026-01-01",
      senderPlayerId: alice,
      recipientPlayerId: bob,
      ciphertext: "AAAA",
      nonce: "AAAA",
      keySalt: "AAAA",
      expiresAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect(await service.sweepExpired()).toBe(1);
    expect(
      (await db.select().from(schema.whisperEscrow)).some(
        (r) => r.threadKey === "expired|thread|2026-01-01",
      ),
    ).toBe(false);
  });
});

describe("whisper escrow — key rotation", () => {
  it("keeps pre-rotation whispers readable and seals new ones under the new key", async () => {
    const at = recentDate("2026-09-01T10:00:00.000Z");
    const OLD = SECRET;
    const NEW = "whisper-db-test-secret-rotated";

    // Sealed before the rotation, under version 1.
    await service.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "sealed before the rotation",
      at,
    });

    // The rotated service: new rows seal under 2, version 1 retained for reads.
    const rotated = createWhisperEscrowService(db as never, {
      current: 2,
      secrets: new Map([
        [1, OLD],
        [2, NEW],
      ]),
    });
    await rotated.record({
      senderPlayerId: alice,
      recipientPlayerId: bob,
      body: "sealed after the rotation",
      at,
    });

    const threadKey = whisperThreadKey(alice, bob, at);
    expect(
      await rotated.unsealForReport({
        reporterPlayerId: alice,
        threadKey,
        reportId: await report(alice, bob, threadKey),
        at,
      }),
    ).toBe(2);

    const rows = await rotated.readUnsealed(threadKey);
    const bodies = rows.map((row) => row.body).sort();
    // BOTH readable. Without the version column the pre-rotation line would be
    // permanently lost — at exactly the moment someone reported it.
    expect(bodies).toEqual(["sealed after the rotation", "sealed before the rotation"]);

    const stored = await db
      .select({ keyVersion: schema.whisperEscrow.keyVersion })
      .from(schema.whisperEscrow)
      .where(eq(schema.whisperEscrow.threadKey, threadKey));
    expect(stored.map((row) => row.keyVersion).sort()).toEqual([1, 2]);
  });

  it("names a dropped key rather than pretending nothing was said", async () => {
    const at = recentDate("2026-09-02T10:00:00.000Z");
    await service.record({
      senderPlayerId: alice,
      recipientPlayerId: carol,
      body: "written under version 1",
      at,
    });
    const threadKey = whisperThreadKey(alice, carol, at);
    // An operator who retires version 1 too early: the row must not read as
    // empty, and the message must say which version is missing.
    const missingV1 = createWhisperEscrowService(db as never, {
      current: 2,
      secrets: new Map([[2, "whisper-db-test-secret-rotated"]]),
    });
    await missingV1.unsealForReport({
      reporterPlayerId: alice,
      threadKey,
      reportId: await report(alice, carol, threadKey),
      at,
    });
    const rows = await missingV1.readUnsealed(threadKey);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.body).toBe("[unreadable: no escrow key for version 1]");
  });

  it("refuses a keyring that cannot seal", () => {
    expect(() =>
      createWhisperEscrowService(db as never, { current: 3, secrets: new Map([[1, SECRET]]) }),
    ).toThrow(/no secret for its current version 3/);
  });
});
