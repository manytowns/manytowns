import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, databaseUrl, eq, schema } from "@manytowns/db";
import {
  createReportRateLimitService,
  DEFAULT_REPORT_RATE_LIMIT_POLICIES,
  reportRateLimitActorKey,
} from "./report-rate-limit.ts";

const TEST_DB = "platform_test_report_rate_limit";
const ACTOR_KEY_SECRET = "test-report-rate-key-secret-000000000001";
const OTHER_ACTOR_KEY_SECRET = "other-report-rate-key-secret-0000000001";

let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let nowMs = Date.UTC(2026, 6, 18, 12, 0, 0);

function service() {
  return createReportRateLimitService(db, {
    actorKeySecret: ACTOR_KEY_SECRET,
    now: () => new Date(nowMs),
  });
}

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString(), max: 20 });
  db = drizzle(pool, { schema });
  // The schema is being landed independently from this service. Define only its
  // reviewed table contract here so the focused concurrency tests do not depend
  // on an uncommitted migration from another workstream.
  await pool.query(`
    CREATE TABLE feedback_rate_buckets (
      actor_key text NOT NULL,
      action text NOT NULL,
      tokens_milli bigint NOT NULL,
      refilled_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT feedback_rate_buckets_actor_action_pk PRIMARY KEY (actor_key, action),
      CONSTRAINT feedback_rate_buckets_actor_format CHECK (actor_key ~ '^[0-9a-f]{64}$'),
      CONSTRAINT feedback_rate_buckets_action_nonempty CHECK (btrim(action) <> ''),
      CONSTRAINT feedback_rate_buckets_tokens_nonnegative CHECK (tokens_milli >= 0),
      CONSTRAINT feedback_rate_buckets_updated_after_refill CHECK (updated_at >= refilled_at)
    )
  `);
});

afterEach(async () => {
  nowMs = Date.UTC(2026, 6, 18, 12, 0, 0);
  await pool.query("TRUNCATE feedback_rate_buckets");
});

afterAll(async () => {
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("durable report rate limits", () => {
  it("exports the reviewed mutation defaults", () => {
    expect(DEFAULT_REPORT_RATE_LIMIT_POLICIES).toEqual({
      ooc: {
        buckets: [{ bucket: "ooc:10s:v1", capacity: 5, refillDurationMs: 10_000 }],
      },
      ic: {
        buckets: [{ bucket: "ic:10s:v1", capacity: 10, refillDurationMs: 10_000 }],
      },
      conduct: {
        buckets: [
          { bucket: "conduct:hour:v1", capacity: 5, refillDurationMs: 3_600_000 },
          { bucket: "conduct:day:v1", capacity: 15, refillDurationMs: 86_400_000 },
        ],
      },
      reports: {
        buckets: [
          { bucket: "reports:15m:v1", capacity: 5, refillDurationMs: 900_000 },
          { bucket: "reports:day:v1", capacity: 20, refillDurationMs: 86_400_000 },
        ],
      },
      screenshots: {
        buckets: [
          { bucket: "screenshots:hour:v1", capacity: 3, refillDurationMs: 3_600_000 },
          { bucket: "screenshots:day:v1", capacity: 10, refillDurationMs: 86_400_000 },
        ],
      },
      votes: {
        buckets: [
          { bucket: "votes:minute:v1", capacity: 30, refillDurationMs: 60_000 },
          { bucket: "votes:day:v1", capacity: 300, refillDurationMs: 86_400_000 },
        ],
      },
    });
  });

  it("persists only a keyed HMAC and separates subjects and authorities", async () => {
    const subject = "private-player-subject@example.test";
    await expect(service().consume("reports", subject)).resolves.toEqual({ allowed: true });
    const rows = await db.select().from(schema.feedbackRateBuckets);

    expect(rows).toHaveLength(2);
    expect(rows[0]?.actorKey).toBe(reportRateLimitActorKey(subject, ACTOR_KEY_SECRET));
    expect(rows[0]?.actorKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain(subject);
    expect(reportRateLimitActorKey(`${subject}-other`, ACTOR_KEY_SECRET)).not.toBe(
      rows[0]?.actorKey,
    );
    expect(reportRateLimitActorKey(subject, OTHER_ACTOR_KEY_SECRET)).not.toBe(rows[0]?.actorKey);
  });

  it("enforces burst limits and returns exact token-bucket retry times", async () => {
    const limiter = service();
    for (let count = 0; count < 5; count += 1) {
      await expect(limiter.consume("reports", "reporter")).resolves.toEqual({ allowed: true });
    }
    await expect(limiter.consume("reports", "reporter")).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 180,
    });
    nowMs += 3 * 60 * 1000;
    await expect(limiter.consume("reports", "reporter")).resolves.toEqual({ allowed: true });

    for (let count = 0; count < 3; count += 1) {
      await expect(limiter.consume("screenshots", "photographer")).resolves.toEqual({
        allowed: true,
      });
    }
    await expect(limiter.consume("screenshots", "photographer")).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 1200,
    });

    for (let count = 0; count < 30; count += 1) {
      await expect(limiter.consume("votes", "voter")).resolves.toEqual({ allowed: true });
    }
    await expect(limiter.consume("votes", "voter")).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 2,
    });
  });

  it("consumes burst and daily buckets atomically on allow and not at all on deny", async () => {
    const subject = "atomic-player";
    const actorKey = reportRateLimitActorKey(subject, ACTOR_KEY_SECRET);
    const at = new Date(nowMs);
    await db.insert(schema.feedbackRateBuckets).values([
      {
        actorKey,
        action: "reports:15m:v1",
        tokensMilli: 5000,
        refilledAt: at,
        updatedAt: at,
      },
      {
        actorKey,
        action: "reports:day:v1",
        tokensMilli: 999,
        refilledAt: at,
        updatedAt: at,
      },
    ]);

    await expect(service().consume("reports", subject)).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 5,
    });
    let rows = await db
      .select()
      .from(schema.feedbackRateBuckets)
      .where(eq(schema.feedbackRateBuckets.actorKey, actorKey));
    expect(Object.fromEntries(rows.map((row) => [row.action, row.tokensMilli]))).toEqual({
      "reports:15m:v1": 5000,
      "reports:day:v1": 999,
    });

    await db
      .update(schema.feedbackRateBuckets)
      .set({ tokensMilli: 1000 })
      .where(
        and(
          eq(schema.feedbackRateBuckets.actorKey, actorKey),
          eq(schema.feedbackRateBuckets.action, "reports:day:v1"),
        ),
      );
    await expect(service().consume("reports", subject)).resolves.toEqual({ allowed: true });
    rows = await db
      .select()
      .from(schema.feedbackRateBuckets)
      .where(eq(schema.feedbackRateBuckets.actorKey, actorKey));
    expect(Object.fromEntries(rows.map((row) => [row.action, row.tokensMilli]))).toEqual({
      "reports:15m:v1": 4000,
      "reports:day:v1": 0,
    });
  });

  it("serializes concurrent first-use callers with upsert plus row locks", async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => service().consume("reports", "concurrent-player")),
    );

    expect(results.filter((result) => result.allowed)).toHaveLength(5);
    expect(results.filter((result) => !result.allowed)).toHaveLength(7);
    expect(
      results
        .filter(
          (result): result is { allowed: false; retryAfterSeconds: number } => !result.allowed,
        )
        .every(({ retryAfterSeconds }) => retryAfterSeconds === 180),
    ).toBe(true);
    const actorKey = reportRateLimitActorKey("concurrent-player", ACTOR_KEY_SECRET);
    const rows = await db
      .select()
      .from(schema.feedbackRateBuckets)
      .where(eq(schema.feedbackRateBuckets.actorKey, actorKey));
    expect(Object.fromEntries(rows.map((row) => [row.action, row.tokensMilli]))).toEqual({
      "reports:15m:v1": 0,
      "reports:day:v1": 15_000,
    });
  });

  it("preserves refill remainder and refuses to mint tokens when the clock moves backward", async () => {
    const limiter = service();
    for (let count = 0; count < 5; count += 1) {
      await limiter.consume("reports", "clock-player");
    }
    nowMs += 179_500;
    await expect(limiter.consume("reports", "clock-player")).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
    nowMs += 500;
    await expect(limiter.consume("reports", "clock-player")).resolves.toEqual({ allowed: true });
    nowMs -= 60_000;
    await expect(limiter.consume("reports", "clock-player")).resolves.toMatchObject({
      allowed: false,
    });
  });

  it("rejects invalid secrets, subjects, actions, and clocks without exposing subjects", async () => {
    expect(() => createReportRateLimitService(db, { actorKeySecret: "too-short" })).toThrow(
      "actor key secret",
    );
    expect(() => reportRateLimitActorKey("", ACTOR_KEY_SECRET)).toThrow("actor subject");
    const invalidClock = createReportRateLimitService(db, {
      actorKeySecret: ACTOR_KEY_SECRET,
      now: () => new Date(Number.NaN),
    });
    await expect(invalidClock.consume("reports", "private-subject")).rejects.toThrow(
      "clock returned an invalid date",
    );
    await expect(service().consume("unknown" as "reports", "private-subject")).rejects.toThrow(
      "Unknown report rate-limit action",
    );
  });
});
