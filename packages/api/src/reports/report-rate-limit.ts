import { createHmac } from "node:crypto";
import { and, asc, eq, inArray, schema, type Db } from "@manytowns/db";

const MILLI_TOKENS_PER_ACTION = 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface ReportRateBucketPolicy {
  /** Stable, versioned database identity for this bucket. */
  bucket: string;
  /** Whole actions available when the bucket is full. */
  capacity: number;
  /** Time required to refill the bucket from empty to capacity. */
  refillDurationMs: number;
}

export interface ReportRateLimitPolicy {
  buckets: readonly ReportRateBucketPolicy[];
}

/**
 * Default mutation limits. Each action consumes one token from every listed
 * bucket atomically; actions with multiple buckets combine their ceilings.
 */
export const DEFAULT_REPORT_RATE_LIMIT_POLICIES = {
  ooc: {
    buckets: [{ bucket: "ooc:10s:v1", capacity: 5, refillDurationMs: 10_000 }],
  },
  ic: {
    // Relayed say/yell (PR-IC-1): roomier than OOC — speech is the game.
    buckets: [{ bucket: "ic:10s:v1", capacity: 10, refillDurationMs: 10_000 }],
  },
  conduct: {
    buckets: [
      { bucket: "conduct:hour:v1", capacity: 5, refillDurationMs: HOUR_MS },
      { bucket: "conduct:day:v1", capacity: 15, refillDurationMs: DAY_MS },
    ],
  },
  reports: {
    buckets: [
      { bucket: "reports:15m:v1", capacity: 5, refillDurationMs: 15 * MINUTE_MS },
      { bucket: "reports:day:v1", capacity: 20, refillDurationMs: DAY_MS },
    ],
  },
  screenshots: {
    buckets: [
      { bucket: "screenshots:hour:v1", capacity: 3, refillDurationMs: HOUR_MS },
      { bucket: "screenshots:day:v1", capacity: 10, refillDurationMs: DAY_MS },
    ],
  },
  votes: {
    buckets: [
      { bucket: "votes:minute:v1", capacity: 30, refillDurationMs: MINUTE_MS },
      { bucket: "votes:day:v1", capacity: 300, refillDurationMs: DAY_MS },
    ],
  },
} as const satisfies Record<string, ReportRateLimitPolicy>;

export type ReportRateLimitAction = keyof typeof DEFAULT_REPORT_RATE_LIMIT_POLICIES;

export type ReportRateLimitResult =
  { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface ReportRateLimitService {
  consume(action: ReportRateLimitAction, authentikSubject: string): Promise<ReportRateLimitResult>;
}

export interface ReportRateLimitOptions {
  actorKeySecret: string;
  /** Test seam. Production should leave this at the wall clock default. */
  now?: () => Date;
}

interface CompiledBucketPolicy {
  bucket: string;
  capacityMilli: number;
  millisecondsPerMilliToken: number;
}

interface RefilledBucket {
  policy: CompiledBucketPolicy;
  tokensMilli: number;
  refilledAtMs: number;
  effectiveNowMs: number;
}

type RateBucketRow = typeof schema.feedbackRateBuckets.$inferSelect;

const BUCKET_NAME = /^[a-z][a-z0-9:_-]{0,79}$/u;

function validSecret(secret: string): boolean {
  return secret.length >= 32 && secret === secret.trim();
}

function validSubject(subject: string): boolean {
  return subject.length > 0 && subject.length <= 4096;
}

/** Stable pseudonymous database key; the raw Authentik subject is never stored. */
export function reportRateLimitActorKey(authentikSubject: string, secret: string): string {
  if (!validSecret(secret)) {
    throw new Error("Report rate-limit actor key secret must be at least 32 characters.");
  }
  if (!validSubject(authentikSubject)) {
    throw new Error("Report rate-limit actor subject is invalid.");
  }
  return createHmac("sha256", secret).update(authentikSubject, "utf8").digest("hex");
}

function compilePolicy(policy: ReportRateBucketPolicy): CompiledBucketPolicy {
  if (!BUCKET_NAME.test(policy.bucket)) {
    throw new Error("Report rate-limit bucket name is invalid.");
  }
  if (!Number.isSafeInteger(policy.capacity) || policy.capacity <= 0) {
    throw new Error("Report rate-limit bucket capacity is invalid.");
  }
  if (!Number.isSafeInteger(policy.refillDurationMs) || policy.refillDurationMs <= 0) {
    throw new Error("Report rate-limit refill duration is invalid.");
  }
  const capacityMilli = policy.capacity * MILLI_TOKENS_PER_ACTION;
  if (!Number.isSafeInteger(capacityMilli) || policy.refillDurationMs % capacityMilli !== 0) {
    throw new Error("Report rate-limit refill must resolve to integral millisecond units.");
  }
  return {
    bucket: policy.bucket,
    capacityMilli,
    millisecondsPerMilliToken: policy.refillDurationMs / capacityMilli,
  };
}

function compiledDefaults(): Record<ReportRateLimitAction, readonly CompiledBucketPolicy[]> {
  const result = {} as Record<ReportRateLimitAction, readonly CompiledBucketPolicy[]>;
  for (const action of Object.keys(DEFAULT_REPORT_RATE_LIMIT_POLICIES) as ReportRateLimitAction[]) {
    const buckets = DEFAULT_REPORT_RATE_LIMIT_POLICIES[action].buckets
      .map(compilePolicy)
      .sort((left, right) => left.bucket.localeCompare(right.bucket));
    if (new Set(buckets.map(({ bucket }) => bucket)).size !== buckets.length) {
      throw new Error("Report rate-limit bucket names must be unique within an action.");
    }
    result[action] = buckets;
  }
  return result;
}

const COMPILED_DEFAULTS = compiledDefaults();

function checkedNow(now: () => Date): Date {
  const value = now();
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("Report rate-limit clock returned an invalid date.");
  }
  return value;
}

function refillBucket(
  row: RateBucketRow,
  policy: CompiledBucketPolicy,
  requestedNowMs: number,
): RefilledBucket {
  const storedAtMs = row.refilledAt.getTime();
  if (
    !Number.isSafeInteger(row.tokensMilli) ||
    row.tokensMilli < 0 ||
    !Number.isFinite(storedAtMs)
  ) {
    throw new Error("Report rate-limit bucket state is invalid.");
  }

  // A backwards-moving application clock must not mint tokens or violate the
  // database's updated_at >= refilled_at invariant.
  const effectiveNowMs = Math.max(requestedNowMs, storedAtMs);
  const elapsedMs = effectiveNowMs - storedAtMs;
  const storedTokens = Math.min(row.tokensMilli, policy.capacityMilli);
  const space = policy.capacityMilli - storedTokens;
  const generated = Math.min(space, Math.floor(elapsedMs / policy.millisecondsPerMilliToken));
  const tokensMilli = storedTokens + generated;
  // Time while already full never carries through the capacity ceiling. When
  // still below capacity, advance by only the minted integral milli-tokens so
  // the sub-unit elapsed remainder survives for the next request.
  const refilledAtMs =
    tokensMilli === policy.capacityMilli
      ? effectiveNowMs
      : storedAtMs + generated * policy.millisecondsPerMilliToken;
  return { policy, tokensMilli, refilledAtMs, effectiveNowMs };
}

function retryMilliseconds(bucket: RefilledBucket): number {
  const neededMilli = MILLI_TOKENS_PER_ACTION - bucket.tokensMilli;
  if (neededMilli <= 0) return 0;
  const elapsedRemainder = bucket.effectiveNowMs - bucket.refilledAtMs;
  return Math.max(0, neededMilli * bucket.policy.millisecondsPerMilliToken - elapsedRemainder);
}

export function createReportRateLimitService(
  db: Db,
  options: ReportRateLimitOptions,
): ReportRateLimitService {
  if (!validSecret(options.actorKeySecret)) {
    throw new Error("Report rate-limit actor key secret must be at least 32 characters.");
  }
  const now = options.now ?? (() => new Date());

  return {
    async consume(action, authentikSubject) {
      const policies = COMPILED_DEFAULTS[action];
      if (!policies) throw new Error("Unknown report rate-limit action.");
      const actorKey = reportRateLimitActorKey(authentikSubject, options.actorKeySecret);
      const requestedAt = checkedNow(now);

      return db.transaction(async (tx) => {
        // Initialize all rows before taking locks. The sorted multi-row insert
        // gives concurrent first-use transactions the same unique-lock order.
        await tx
          .insert(schema.feedbackRateBuckets)
          .values(
            policies.map((policy) => ({
              actorKey,
              action: policy.bucket,
              tokensMilli: policy.capacityMilli,
              refilledAt: requestedAt,
              updatedAt: requestedAt,
            })),
          )
          .onConflictDoNothing({
            target: [schema.feedbackRateBuckets.actorKey, schema.feedbackRateBuckets.action],
          });

        const rows = await tx
          .select()
          .from(schema.feedbackRateBuckets)
          .where(
            and(
              eq(schema.feedbackRateBuckets.actorKey, actorKey),
              inArray(
                schema.feedbackRateBuckets.action,
                policies.map(({ bucket }) => bucket),
              ),
            ),
          )
          .orderBy(asc(schema.feedbackRateBuckets.action))
          .for("update");
        if (rows.length !== policies.length) {
          throw new Error("Report rate-limit bucket initialization was incomplete.");
        }

        const rowByAction = new Map(rows.map((row) => [row.action, row]));
        const refilled = policies.map((policy) => {
          const row = rowByAction.get(policy.bucket);
          if (!row) throw new Error("Report rate-limit bucket disappeared while locked.");
          return refillBucket(row, policy, requestedAt.getTime());
        });
        const denied = refilled.filter(({ tokensMilli }) => tokensMilli < MILLI_TOKENS_PER_ACTION);
        if (denied.length > 0) {
          // Do not update any bucket on denial. Refills are recomputed from the
          // old timestamp next time, so this preserves both elapsed credit and
          // all-or-nothing consumption across the policy pair.
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil(Math.max(...denied.map(retryMilliseconds)) / 1000),
          );
          return { allowed: false, retryAfterSeconds } as const;
        }

        for (const bucket of refilled) {
          const changed = await tx
            .update(schema.feedbackRateBuckets)
            .set({
              tokensMilli: bucket.tokensMilli - MILLI_TOKENS_PER_ACTION,
              refilledAt: new Date(bucket.refilledAtMs),
              updatedAt: new Date(bucket.effectiveNowMs),
            })
            .where(
              and(
                eq(schema.feedbackRateBuckets.actorKey, actorKey),
                eq(schema.feedbackRateBuckets.action, bucket.policy.bucket),
              ),
            )
            .returning({ actorKey: schema.feedbackRateBuckets.actorKey });
          if (changed.length !== 1) {
            throw new Error("Report rate-limit bucket disappeared during consumption.");
          }
        }
        return { allowed: true } as const;
      });
    },
  };
}
