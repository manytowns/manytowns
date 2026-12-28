import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, ne, or, schema, sql, type Db } from "@manytowns/db";
import { outsideIdentity } from "../outside-identity.ts";
import {
  sanitizeReportPanelDiagnostics,
  type ReportPanelDiagnosticsPayloadV1,
} from "./panel-diagnostics.ts";

export type ReportType = "bug" | "feature" | "asset";
export type PublicReportType = Exclude<ReportType, "bug">;
export type FeedbackNotificationKind = "needs_info" | "shipped" | "declined" | "reopened";

type FeedbackRow = typeof schema.feedbackItems.$inferSelect;
export type FeedbackTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface PlayerReportInput {
  type: ReportType;
  title: string;
  body: string;
  category: string;
  confirmedDistinct: boolean;
  referenceImageRef: string | null;
  licenseNote: string | null;
  assetRoute: "avatar_layer" | "world_prop" | null;
  placementUse: string | null;
  /** Client SDK capture: attributable but not server-trusted. */
  clientCoords: { x: number; y: number } | null;
  /** Explicitly opted-in, report-panel-only diagnostics; never GitHub/public. */
  diagnostics: ReportPanelDiagnosticsPayloadV1 | null;
}

export interface PlayerReportActor {
  authentikSub: string;
  persona: string;
}

export interface TrustedReportContext {
  /** Signed at the room-access seam; null when authoritative capture fails. */
  roomId: string | null;
  /** Read from the WAM map storage is serving; never copied from request JSON. */
  buildId: string | null;
  /** Derived from the HTTP request header, not request JSON. */
  userAgent: string | null;
}

export interface PublicReportView {
  id: string;
  type: PublicReportType;
  title: string;
  body: string;
  category: string;
  status: FeedbackRow["status"];
  voteCount: number;
  votedByMe: boolean;
  createdAt: Date;
}

export interface MyReportView {
  id: string;
  type: ReportType;
  title: string;
  status: FeedbackRow["status"];
  occurrenceCount: number;
  voteCount: number;
  declineReason: string | null;
  updatedAt: Date;
}

export interface PlayerNotificationView {
  id: string;
  itemId: string;
  kind: FeedbackNotificationKind;
  title: string;
  message: string;
  createdAt: Date;
  readAt: Date | null;
}

export type CreatePlayerReportResult =
  | { kind: "created"; item: FeedbackRow; captureId: string; deduplicated: false }
  | { kind: "occurrence"; item: FeedbackRow; captureId: string; deduplicated: true }
  | { kind: "similar"; suggestions: PublicReportView[] };

const TITLE_CONTROLS = /[\u0000-\u001f\u007f]/;
const BODY_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function boundedLine(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().replace(/\s+/g, " ");
  if (normalized.length < min || normalized.length > max || TITLE_CONTROLS.test(normalized)) {
    return null;
  }
  return normalized;
}

function boundedBody(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\r\n?/g, "\n").trim();
  if (normalized.length < min || normalized.length > max || BODY_CONTROLS.test(normalized)) {
    return null;
  }
  return normalized;
}

function optionalLine(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null || value === "") return null;
  return boundedLine(value, 1, max) ?? undefined;
}

function clientCoordinates(value: unknown): { x: number; y: number } | null {
  const candidate = record(value);
  const x = candidate.x;
  const y = candidate.y;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > 10_000_000 ||
    Math.abs(y) > 10_000_000
  ) {
    return null;
  }
  return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
}

function referenceUrl(value: unknown): string | null | undefined {
  const text = optionalLine(value, 500);
  if (text === undefined || text === null) return text;
  try {
    const parsed = new URL(text);
    if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export type ParsePlayerReportResult =
  { ok: true; value: PlayerReportInput } | { ok: false; error: string };

/**
 * Parse only the explicit player fields. Context-looking top-level keys and all
 * nested room/build/identity fields are intentionally invisible here.
 */
export function parsePlayerReportInput(value: unknown): ParsePlayerReportResult {
  const body = record(value);
  const type = body.type;
  if (type !== "bug" && type !== "feature" && type !== "asset") {
    return { ok: false, error: "type must be bug, feature, or asset" };
  }
  const title = boundedLine(body.title, 3, 120);
  if (!title) return { ok: false, error: "title must be 3 to 120 characters" };
  const description = boundedBody(body.body, 10, 4000);
  if (!description) return { ok: false, error: "details must be 10 to 4000 characters" };
  const categoryMissing =
    body.category === undefined ||
    body.category === null ||
    (typeof body.category === "string" && body.category.trim() === "");
  const category =
    type === "asset"
      ? "general"
      : type === "bug" && categoryMissing
        ? "general"
        : boundedLine(body.category, 2, 80);
  if (!category) return { ok: false, error: "category must be 2 to 80 characters" };

  let storedBody = description;
  let storedCategory = category;
  let assetRoute: PlayerReportInput["assetRoute"] = null;
  let placementUse: string | null = null;
  let referenceImageRef: string | null = null;
  let licenseNote: string | null = null;
  if (type === "asset") {
    const parsedReference = referenceUrl(body.referenceImageRef);
    if (parsedReference === undefined) {
      return { ok: false, error: "reference image must be an http(s) URL without credentials" };
    }
    referenceImageRef = parsedReference;
    // Provenance is curator-reviewed staff input, not a trusted player claim.
    // Ignore legacy/direct-client license fields just as the current UI does.
    licenseNote = null;
    const placement = optionalLine(body.placement, 500);
    if (placement === undefined) return { ok: false, error: "placement is invalid" };
    if (body.assetKind !== "prop" && body.assetKind !== "sprite" && body.assetKind !== "unsure") {
      return {
        ok: false,
        error: "asset requests must choose world object, character art, or unsure",
      };
    }
    if (!placement || placement.length < 3) {
      return { ok: false, error: "asset requests need a placement/use note" };
    }
    assetRoute =
      body.assetKind === "prop"
        ? "world_prop"
        : body.assetKind === "sprite"
          ? "avatar_layer"
          : null;
    placementUse = placement;
    storedBody = `${description}\n\nPlacement / use: ${placement}`;
    if (storedBody.length > 4000) {
      return { ok: false, error: "details plus placement must be at most 4000 characters" };
    }
    storedCategory = `${body.assetKind} / ${category}`;
    if (storedCategory.length > 80) {
      return { ok: false, error: "asset category must be at most 71 characters" };
    }
  }

  // Only this namespaced SDK capture is accepted. Direct `coords` is ignored,
  // as are capture.roomId/capture.buildId and every identity/context lookalike.
  const capture = record(body.capture);
  const diagnostics =
    type === "bug" && body.includeDiagnostics === true
      ? sanitizeReportPanelDiagnostics(capture.diagnostics)
      : null;
  return {
    ok: true,
    value: {
      type,
      title,
      body: storedBody,
      category: storedCategory,
      confirmedDistinct: body.confirmedDistinct === true,
      referenceImageRef,
      licenseNote,
      assetRoute,
      placementUse,
      clientCoords: clientCoordinates(capture.coords),
      diagnostics,
    },
  };
}

export function reportUserAgent(value: unknown): string | null {
  const candidate = Array.isArray(value) ? value[0] : value;
  return optionalLine(candidate, 500) ?? null;
}

/** Exact-content normalization for conservative automatic bug aggregation. */
export function normalizeReportText(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Automatic aggregation requires both signed room and served-build identity.
 * If either capture fails, intake still persists the bug with a null fingerprint
 * for staff-assisted merging instead of collapsing reports across releases.
 */
export function bugFingerprint(
  input: Pick<PlayerReportInput, "type" | "title" | "body" | "category">,
  context: Pick<TrustedReportContext, "buildId" | "roomId">,
): string | null {
  if (input.type !== "bug" || !context.buildId || !context.roomId) return null;
  const exactSignal = [input.category, input.title, input.body]
    .map(normalizeReportText)
    .join("\u0000");
  return createHash("sha256")
    .update(
      `server-build:${context.buildId}\u0000server-room:${context.roomId}\u0000${exactSignal}`,
    )
    .digest("hex");
}

function tokenSet(value: string): Set<string> {
  return new Set(
    normalizeReportText(value)
      .split(" ")
      .filter((token) => token.length > 1),
  );
}

function dice(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (!left.size || !right.size) return 0;
  let overlap = 0;
  for (const value of left) if (right.has(value)) overlap += 1;
  return (2 * overlap) / (left.size + right.size);
}

function trigrams(value: string): Set<string> {
  const normalized = `  ${normalizeReportText(value)}  `;
  const result = new Set<string>();
  for (let index = 0; index <= normalized.length - 3; index += 1) {
    result.add(normalized.slice(index, index + 3));
  }
  return result;
}

/** Pure bounded similarity heuristic; it suggests but never merges. */
export function reportSimilarity(query: string, title: string, body: string): number {
  const tokens = dice(tokenSet(query), tokenSet(`${title} ${body}`));
  const chars = dice(trigrams(query), trigrams(title));
  return tokens * 0.7 + chars * 0.3;
}

function publicView(row: FeedbackRow, votedByMe: boolean): PublicReportView | null {
  if (row.type !== "feature" && row.type !== "asset") return null;
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    body: row.body,
    category: row.category,
    status: row.status,
    voteCount: row.voteCount,
    votedByMe,
    createdAt: row.createdAt,
  };
}

export async function listPublicReports(
  db: Db,
  authentikSub: string,
  limit = 50,
): Promise<PublicReportView[]> {
  const boundedLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  const rows = await db
    .select()
    .from(schema.feedbackItems)
    .where(
      and(
        eq(schema.feedbackItems.visibility, "public"),
        inArray(schema.feedbackItems.type, ["feature", "asset"]),
        ne(schema.feedbackItems.status, "duplicate"),
        isNull(schema.feedbackItems.mergedIntoId),
      ),
    )
    .orderBy(desc(schema.feedbackItems.createdAt))
    .limit(boundedLimit);
  if (!rows.length) return [];
  const votes = await db
    .select({ itemId: schema.feedbackVotes.itemId })
    .from(schema.feedbackVotes)
    .where(
      and(
        eq(schema.feedbackVotes.authentikSub, authentikSub),
        inArray(
          schema.feedbackVotes.itemId,
          rows.map((row) => row.id),
        ),
      ),
    );
  const voted = new Set(votes.map((vote) => vote.itemId));
  return rows
    .map((row) => publicView(row, voted.has(row.id)))
    .filter((row): row is PublicReportView => row !== null);
}

/**
 * A private player projection. Staff-only bugs are visible only through direct
 * reporter ownership; subscriptions can add public requests but can never grant
 * access to another player's private bug.
 */
export async function listMyReports(
  db: Db,
  authentikSub: string,
  limit = 50,
): Promise<MyReportView[]> {
  const boundedLimit = Math.min(100, Math.max(1, Math.trunc(limit)));
  return db
    .selectDistinct({
      id: schema.feedbackItems.id,
      type: schema.feedbackItems.type,
      title: sql<string>`CASE
        WHEN ${schema.feedbackItems.visibility} = 'public' OR
          ${schema.feedbackItems.reporterAuthentikSub} = ${authentikSub}
        THEN ${schema.feedbackItems.title}
        ELSE 'Bug report ' || left(${schema.feedbackItems.id}::text, 8)
      END`,
      status: schema.feedbackItems.status,
      occurrenceCount: schema.feedbackItems.occurrenceCount,
      voteCount: schema.feedbackItems.voteCount,
      declineReason: sql<string | null>`CASE
        WHEN ${schema.feedbackItems.visibility} = 'public' OR
          ${schema.feedbackItems.reporterAuthentikSub} = ${authentikSub}
        THEN ${schema.feedbackItems.declineReason}
        ELSE NULL
      END`,
      updatedAt: schema.feedbackItems.updatedAt,
    })
    .from(schema.feedbackItems)
    .leftJoin(
      schema.feedbackReporters,
      eq(schema.feedbackReporters.itemId, schema.feedbackItems.id),
    )
    .leftJoin(
      schema.feedbackSubscriptions,
      eq(schema.feedbackSubscriptions.itemId, schema.feedbackItems.id),
    )
    .where(
      and(
        ne(schema.feedbackItems.status, "duplicate"),
        isNull(schema.feedbackItems.mergedIntoId),
        or(
          eq(schema.feedbackReporters.authentikSub, authentikSub),
          and(
            eq(schema.feedbackItems.visibility, "public"),
            eq(schema.feedbackSubscriptions.authentikSub, authentikSub),
          ),
        ),
      ),
    )
    .orderBy(desc(schema.feedbackItems.updatedAt))
    .limit(boundedLimit);
}

export async function findSimilarPublicReports(
  db: Db,
  authentikSub: string,
  type: PublicReportType,
  query: string,
  limit = 5,
): Promise<PublicReportView[]> {
  const boundedQuery = query.trim().slice(0, 1000);
  if (boundedQuery.length < 8) return [];
  const candidates = (await listPublicReports(db, authentikSub, 100)).filter(
    (item) =>
      item.type === type &&
      (item.status === "new" || item.status === "triaged" || item.status === "linked"),
  );
  return candidates
    .map((item) => ({ item, score: reportSimilarity(boundedQuery, item.title, item.body) }))
    .filter(({ score }) => score >= 0.38)
    .sort(
      (left, right) =>
        right.score - left.score || right.item.createdAt.getTime() - left.item.createdAt.getTime(),
    )
    .slice(0, Math.min(10, Math.max(1, limit)))
    .map(({ item }) => item);
}

async function subscribe(
  tx: FeedbackTransaction,
  itemId: string,
  authentikSub: string,
): Promise<void> {
  await tx
    .insert(schema.feedbackSubscriptions)
    .values({
      itemId,
      authentikSub,
    })
    .onConflictDoNothing({
      target: [schema.feedbackSubscriptions.itemId, schema.feedbackSubscriptions.authentikSub],
    });
}

async function recordReporter(
  tx: FeedbackTransaction,
  itemId: string,
  actor: PlayerReportActor,
): Promise<void> {
  await tx
    .insert(schema.feedbackReporters)
    .values({ itemId, authentikSub: actor.authentikSub, persona: actor.persona })
    .onConflictDoNothing({
      target: [schema.feedbackReporters.itemId, schema.feedbackReporters.authentikSub],
    });
  await subscribe(tx, itemId, actor.authentikSub);
}

async function recordCapture(
  tx: FeedbackTransaction,
  itemId: string,
  actor: PlayerReportActor,
  input: PlayerReportInput,
  context: TrustedReportContext,
): Promise<string> {
  const now = new Date();
  const [capture] = await tx
    .insert(schema.feedbackCaptures)
    .values({
      itemId,
      reporterAuthentikSub: actor.authentikSub,
      roomId: context.roomId,
      buildId: context.buildId,
      coords: input.clientCoords,
      userAgent: context.userAgent,
      diagnostics: input.type === "bug" ? input.diagnostics : null,
      createdAt: now,
      screenshotUploadExpiresAt: new Date(now.getTime() + 15 * 60 * 1000),
    })
    .returning({ id: schema.feedbackCaptures.id });
  if (!capture) throw new Error("feedback capture insert failed");
  return capture.id;
}

async function recordStructuredAssetRequest(
  tx: FeedbackTransaction,
  itemId: string,
  input: PlayerReportInput,
): Promise<void> {
  if (input.type !== "asset") return;
  if (!input.placementUse) {
    throw new Error("structured asset request is incomplete");
  }
  await tx.insert(schema.feedbackAssetRequests).values({
    itemId,
    route: input.assetRoute,
    placementUse: input.placementUse,
    playerReferenceUrl: input.referenceImageRef,
    playerLicenseClaim: input.licenseNote,
    classificationState: input.assetRoute ? "classified" : "needs_manual_classification",
  });
}

export async function createPlayerReport(
  db: Db,
  actor: PlayerReportActor,
  input: PlayerReportInput,
  context: TrustedReportContext,
): Promise<CreatePlayerReportResult> {
  if (input.type !== "bug" && !input.confirmedDistinct) {
    const suggestions = await findSimilarPublicReports(
      db,
      actor.authentikSub,
      input.type,
      `${input.title} ${input.body}`,
    );
    if (suggestions.length) return { kind: "similar", suggestions };
  }

  const fingerprint = bugFingerprint(input, context);
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(schema.feedbackItems)
      .values({
        type: input.type,
        status: "new",
        visibility: input.type === "bug" ? "staff" : "public",
        reporterAuthentikSub: actor.authentikSub,
        persona: actor.persona,
        title: input.title,
        body: input.body,
        category: input.category,
        fingerprint,
        // Both values come from the signed room-access token, never request JSON.
        roomId: context.roomId,
        buildId: context.buildId,
        // SDK coordinates are stored only in this explicitly documented,
        // untrusted-but-attributable slot; direct JSON coords never reach here.
        coords: input.clientCoords,
        userAgent: context.userAgent,
        referenceImageRef: input.referenceImageRef,
        licenseNote: input.licenseNote,
      })
      .onConflictDoNothing({ target: schema.feedbackItems.fingerprint })
      .returning();

    if (created) {
      await recordReporter(tx, created.id, actor);
      const captureId = await recordCapture(tx, created.id, actor, input, context);
      await recordStructuredAssetRequest(tx, created.id, input);
      await tx.insert(schema.feedbackAudit).values({
        itemId: created.id,
        actor: actor.authentikSub,
        action: "submitted",
        toState: {
          type: created.type,
          status: created.status,
          visibility: created.visibility,
          occurrenceCount: created.occurrenceCount,
        },
      });
      return { kind: "created", item: created, captureId, deduplicated: false };
    }

    // Only fully-contextualized bugs carry a fingerprint. A conflict therefore
    // means an exact, same trusted build+room occurrence. Lock the
    // fingerprint owner so a concurrent staff merge either includes this count,
    // or commits first and exposes the duplicate chain below.
    if (!fingerprint) throw new Error("feedback insert lost without a fingerprint conflict");
    const [fingerprintOwner] = await tx
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.fingerprint, fingerprint))
      .limit(1)
      .for("update");
    if (!fingerprintOwner) throw new Error("feedback fingerprint conflict row disappeared");

    let survivor = fingerprintOwner;
    const seen = new Set([survivor.id]);
    // Triage intentionally leaves the loser's fingerprint in place, so later
    // exact occurrences can follow it to the surviving story. Bound and
    // cycle-check this defensive traversal even though triage creates a DAG.
    for (let depth = 0; survivor.status === "duplicate" && survivor.mergedIntoId; depth += 1) {
      if (depth >= 16 || seen.has(survivor.mergedIntoId)) {
        throw new Error("feedback duplicate chain is cyclic or too deep");
      }
      seen.add(survivor.mergedIntoId);
      const [target] = await tx
        .select()
        .from(schema.feedbackItems)
        .where(eq(schema.feedbackItems.id, survivor.mergedIntoId))
        .limit(1)
        .for("update");
      if (!target) throw new Error("feedback duplicate survivor disappeared");
      survivor = target;
    }
    const [existing] = await tx
      .update(schema.feedbackItems)
      .set({
        occurrenceCount: sql`${schema.feedbackItems.occurrenceCount} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(schema.feedbackItems.id, survivor.id))
      .returning();
    if (!existing) throw new Error("feedback fingerprint conflict row disappeared");
    await recordReporter(tx, existing.id, actor);
    const captureId = await recordCapture(tx, existing.id, actor, input, context);
    await tx.insert(schema.feedbackAudit).values({
      itemId: existing.id,
      actor: actor.authentikSub,
      action: "occurrence_reported",
      field: "occurrenceCount",
      oldValue: existing.occurrenceCount - 1,
      newValue: existing.occurrenceCount,
      toState: {
        persona: actor.persona,
        title: input.title,
        body: input.body,
        category: input.category,
      },
    });
    return { kind: "occurrence", item: existing, captureId, deduplicated: true };
  });
}

export type VoteForReportResult =
  | { ok: true; inserted: boolean; voteCount: number }
  | { ok: false; reason: "not_found" | "not_votable" | "already_voted"; voteCount?: number };

export async function voteForReport(
  db: Db,
  itemId: string,
  authentikSub: string,
): Promise<VoteForReportResult> {
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, itemId))
      .limit(1)
      .for("update");
    if (!item) return { ok: false, reason: "not_found" };
    if (
      item.visibility !== "public" ||
      (item.type !== "feature" && item.type !== "asset") ||
      item.status === "shipped" ||
      item.status === "declined" ||
      item.status === "duplicate" ||
      item.mergedIntoId !== null
    ) {
      return { ok: false, reason: "not_votable" };
    }
    // V1 keeps this deliberately modest and immutable at vote time. An
    // account in the game's own database is an established-playtester signal, not staff authority.
    const [player] = await tx
      .select()
      .from(schema.players)
      .where(eq(schema.players.authentikSub, authentikSub))
      .limit(1);
    const outside = outsideIdentity();
    const established = player && outside && outside.of(player) !== null;
    const inserted = await tx
      .insert(schema.feedbackVotes)
      .values({
        itemId,
        authentikSub,
        segmentKey: established ? outside.voters : "community",
        weightMilli: established ? 1250 : 1000,
        policyVersion: "segment-v1",
      })
      .onConflictDoNothing({
        target: [schema.feedbackVotes.itemId, schema.feedbackVotes.authentikSub],
      })
      .returning({ itemId: schema.feedbackVotes.itemId });
    await subscribe(tx, itemId, authentikSub);
    // The DB vote trigger is the sole vote-count writer.
    const [current] = await tx
      .select({ voteCount: schema.feedbackItems.voteCount })
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, itemId))
      .limit(1);
    const voteCount = current?.voteCount ?? 0;
    return inserted.length > 0
      ? { ok: true, inserted: true, voteCount }
      : { ok: false, reason: "already_voted", voteCount };
  });
}

export interface EnqueueFeedbackNotificationInput {
  itemId: string;
  kind: FeedbackNotificationKind;
  message?: string | null;
}

/** Call inside the staff mutation transaction so status and notices commit together. */
export async function enqueueFeedbackNotifications(
  tx: FeedbackTransaction,
  input: EnqueueFeedbackNotificationInput,
): Promise<number> {
  const message = input.message?.trim() || null;
  if (input.kind !== "shipped" && input.kind !== "reopened" && !message) {
    throw new Error(`${input.kind} notifications require a message`);
  }
  const subscriptions = await tx
    .select({
      authentikSub: schema.feedbackSubscriptions.authentikSub,
      playerId: schema.players.id,
    })
    .from(schema.feedbackSubscriptions)
    .leftJoin(
      schema.players,
      eq(schema.players.authentikSub, schema.feedbackSubscriptions.authentikSub),
    )
    .where(eq(schema.feedbackSubscriptions.itemId, input.itemId));
  if (!subscriptions.length) return 0;
  await tx.insert(schema.feedbackNotifications).values(
    subscriptions.map(({ authentikSub, playerId }) => ({
      itemId: input.itemId,
      recipientAuthentikSub: authentikSub,
      recipientPlayerId: playerId,
      kind: input.kind,
      message,
    })),
  );
  return subscriptions.length;
}

/** Convenience wrapper when the caller has no larger staff mutation transaction. */
export async function notifyFeedbackSubscribers(
  db: Db,
  input: EnqueueFeedbackNotificationInput,
): Promise<number> {
  return db.transaction((tx) => enqueueFeedbackNotifications(tx, input));
}

export async function listPlayerNotifications(
  db: Db,
  authentikSub: string,
  limit = 50,
): Promise<PlayerNotificationView[]> {
  const rows = await db
    .select({
      id: schema.feedbackNotifications.id,
      itemId: schema.feedbackNotifications.itemId,
      kind: schema.feedbackNotifications.kind,
      message: sql<string | null>`CASE
        WHEN ${schema.feedbackItems.visibility} = 'public' OR
          ${schema.feedbackItems.reporterAuthentikSub} = ${authentikSub}
        THEN ${schema.feedbackNotifications.message}
        ELSE NULL
      END`,
      createdAt: schema.feedbackNotifications.createdAt,
      readAt: schema.feedbackNotifications.readAt,
      title: sql<string>`CASE
        WHEN ${schema.feedbackItems.visibility} = 'public' OR
          ${schema.feedbackItems.reporterAuthentikSub} = ${authentikSub}
        THEN ${schema.feedbackItems.title}
        ELSE 'Bug report ' || left(${schema.feedbackItems.id}::text, 8)
      END`,
    })
    .from(schema.feedbackNotifications)
    .innerJoin(
      schema.feedbackItems,
      eq(schema.feedbackItems.id, schema.feedbackNotifications.itemId),
    )
    .where(
      and(
        eq(schema.feedbackNotifications.recipientAuthentikSub, authentikSub),
        isNull(schema.feedbackNotifications.readAt),
        isNull(schema.feedbackNotifications.revokedAt),
      ),
    )
    .orderBy(desc(schema.feedbackNotifications.createdAt))
    .limit(Math.min(100, Math.max(1, Math.trunc(limit))));
  return rows.map((row) => ({
    ...row,
    message:
      row.message ??
      (row.kind === "shipped"
        ? "A report or request you follow has shipped. Thank you for helping improve the world."
        : row.kind === "reopened"
          ? "A report or request you follow was reopened and is being worked again."
          : "A report or request you follow has an update."),
  }));
}

export async function markPlayerNotificationRead(
  db: Db,
  id: string,
  authentikSub: string,
): Promise<boolean> {
  const rows = await db
    .update(schema.feedbackNotifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(schema.feedbackNotifications.id, id),
        eq(schema.feedbackNotifications.recipientAuthentikSub, authentikSub),
        isNull(schema.feedbackNotifications.readAt),
        isNull(schema.feedbackNotifications.revokedAt),
      ),
    )
    .returning({ id: schema.feedbackNotifications.id });
  return rows.length > 0;
}
