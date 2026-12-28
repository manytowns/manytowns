import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { FastifyRequest } from "fastify";
import { and, eq, or, schema, sql, type Db } from "@manytowns/db";
import {
  applyPlatformAdminFlags,
  platformAdminFlagsForEmail,
  type PlatformPermissionOptions,
} from "./platform-permissions.ts";
import { outsideIdentity, type DbLike } from "./outside-identity.ts";
import { matchesSecret } from "./secret-equality.ts";

/**
 * Identity arrives as X-authentik-* headers injected by Traefik's forward-auth
 * middleware (Authentik embedded outpost) — the reverse-proxy
 * auth pattern. The proxy assertion is overwritten by Traefik after forward-auth;
 * direct/internal callers cannot make Authentik headers authoritative by merely
 * supplying the same header names.
 */
export interface Identity {
  sub: string;
  email: string;
  username: string;
  /** Their id in the game's own database, asserted by Authentik's trusted source mapping. */
  outsideId: string | null;
  /** Authentik ID-token `auth_time`, copied only through the trusted proxy boundary. */
  authenticatedAt?: Date | null;
}

/**
 * How somebody is known who came in with a pass from another world (crossing/guests.ts). The sign-in
 * server never gives out a name like it.
 */
export const GUEST = "guest:";

/** The world somebody is a guest from, or null for one of our own players. */
export function homeOf(authentikSub: string): string | null {
  if (!authentikSub.startsWith(GUEST)) return null;
  return authentikSub.slice(GUEST.length, authentikSub.lastIndexOf(":"));
}

/** How somebody is known who came in without an account (visitors/visitors.ts). */
export const VISITOR = "visitor:";
export const isVisitor = (player: { authentikSub: string }): boolean =>
  player.authentikSub.startsWith(VISITOR);

export class IdentityReconciliationError extends Error {
  constructor(message = "Trusted identity keys resolve to conflicting player rows") {
    super(message);
    this.name = "IdentityReconciliationError";
  }
}

function normalizeEmail(value: string | null | undefined): string {
  return value?.trim().toLowerCase() ?? "";
}

function authenticatedAtFromProxyJwt(
  value: string | string[] | undefined,
  expectedSub: string,
): Date | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 32_768) return null;
  const parts = value.split(".");
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/u.test(parts[1]!)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as unknown;
    const claims = record(payload);
    if (!claims || claims.sub !== expectedSub) return null;
    const authTime = claims.auth_time;
    if (
      typeof authTime !== "number" ||
      !Number.isSafeInteger(authTime) ||
      authTime <= 0 ||
      authTime > 8_640_000_000_000
    ) {
      return null;
    }
    const authenticatedAt = new Date(authTime * 1_000);
    return Number.isFinite(authenticatedAt.getTime()) ? authenticatedAt : null;
  } catch {
    return null;
  }
}

export function identityFromHeaders(
  request: FastifyRequest,
  proxyAssertionToken: string,
): Identity | null {
  if (!matchesSecret(request.headers["x-manytowns-proxy-assertion"], proxyAssertionToken)) {
    return null;
  }
  const sub = request.headers["x-authentik-uid"];
  const email = request.headers["x-authentik-email"];
  const username = request.headers["x-authentik-username"];
  if (typeof sub !== "string" || sub.trim().length === 0) return null;
  if (sub.trim().startsWith(GUEST) || sub.trim().startsWith(VISITOR)) return null;
  return {
    sub: sub.trim(),
    email: typeof email === "string" ? normalizeEmail(email) : "",
    username: typeof username === "string" ? username : "",
    outsideId: outsideIdentity()?.fromHeaders(request.headers) ?? null,
    // The ID token was already verified by Authentik's outpost. Traefik strips
    // client-supplied X-Authentik-* headers and copies this value only from that
    // trusted response; parsing it here supplies freshness, not a second trust root.
    authenticatedAt: authenticatedAtFromProxyJwt(request.headers["x-authentik-jwt"], sub.trim()),
  };
}

type Player = typeof schema.players.$inferSelect;

interface IdentityReconciliationOptions extends PlatformPermissionOptions {
  releaseFlags?: { freezeFlagPath: string };
}

const AUTHENTIK_IDENTITY_LOCK_NAMESPACE = 22_072_026;
export const AUTHENTIK_SUB_RECONCILIATION_PROTOCOL_SETTING =
  "manytowns.authentik_sub_reconciliation_protocol";
export const AUTHENTIK_SUB_RECONCILIATION_PROTOCOL = "preserve-game-user-uuid@1";

function authentikIdentityLockKeys(input: {
  authentikSub?: string | null;
  email?: string | null;
}): string[] {
  const sub = input.authentikSub?.trim();
  const email = normalizeEmail(input.email);
  return [sub ? `sub:${sub}` : "", email ? `email:${email}` : ""].filter(Boolean).sort();
}

/**
 * Serialize identity anchors across API processes. Callers must supply every
 * stable UID and canonical email that the operation reads or writes.
 */
export async function lockAuthentikIdentityKeys(
  db: DbLike,
  inputs: readonly { authentikSub?: string | null; email?: string | null }[],
): Promise<void> {
  const keys = [...new Set(inputs.flatMap(authentikIdentityLockKeys))].sort();
  for (const key of keys) {
    await db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, ${AUTHENTIK_IDENTITY_LOCK_NAMESPACE}))`,
    );
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * `player_admin_audit` is append-only, so its requested/succeeded rows are a
 * durable fail-closed tombstone even if the API process dies after an upstream
 * delete. A terminal failed row releases only that correlation's pending guard.
 */
async function assertIdentityNotAdministrativelyDeleted(
  db: DbLike,
  input: { authentikSub?: string | null; email?: string | null },
): Promise<void> {
  const authentikSub = input.authentikSub?.trim() ?? "";
  const email = normalizeEmail(input.email);
  if (!authentikSub && !email) return;

  const rows = await db.query.playerAdminAudit.findMany({
    where: and(
      or(
        eq(schema.playerAdminAudit.action, "authentik.user.delete"),
        eq(schema.playerAdminAudit.action, "authentik.user.merge_duplicate"),
      ),
      or(
        authentikSub ? eq(schema.playerAdminAudit.targetAuthentikSub, authentikSub) : sql`false`,
        email
          ? sql`lower(coalesce(${schema.playerAdminAudit.before} ->> 'email', '')) = ${email}`
          : sql`false`,
        email
          ? sql`lower(coalesce(${schema.playerAdminAudit.before} -> 'duplicate' ->> 'email', '')) = ${email}`
          : sql`false`,
      ),
    ),
    orderBy: (row, { desc }) => [desc(row.createdAt), desc(row.id)],
  });

  const latestByCorrelation = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (!latestByCorrelation.has(row.correlationId)) {
      latestByCorrelation.set(row.correlationId, row);
    }
  }

  for (const row of latestByCorrelation.values()) {
    const after = record(row.after);
    const appliedSteps = Array.isArray(after?.appliedSteps)
      ? after.appliedSteps.filter((step): step is string => typeof step === "string")
      : [];
    if (
      row.outcome === "failed" &&
      !appliedSteps.includes("duplicate-user-deleted") &&
      !appliedSteps.includes("authentik-user-deleted") &&
      !appliedSteps.includes("delete-user-outcome-unconfirmed") &&
      !appliedSteps.includes("authentik-mutation-outcome-unconfirmed")
    ) {
      continue;
    }
    const before = record(row.before);
    const duplicate = record(before?.duplicate);
    const targetSubMatches = Boolean(authentikSub && row.targetAuthentikSub === authentikSub);
    const deletedEmail = normalizeEmail(
      row.action === "authentik.user.delete"
        ? typeof before?.email === "string"
          ? before.email
          : ""
        : typeof duplicate?.email === "string"
          ? duplicate.email
          : "",
    );
    const canonicalEmail = normalizeEmail(
      typeof before?.canonicalEmail === "string" ? before.canonicalEmail : "",
    );
    const emailMatches = Boolean(
      email &&
      deletedEmail === email &&
      (row.action === "authentik.user.delete" || canonicalEmail !== email),
    );
    if (targetSubMatches || emailMatches) {
      throw new IdentityReconciliationError(
        "Identity is blocked by a pending or completed administrative deletion",
      );
    }
  }
}

function auditAppliedSteps(value: unknown): string[] {
  const after = record(value);
  return Array.isArray(after?.appliedSteps)
    ? after.appliedSteps.filter((step): step is string => typeof step === "string")
    : [];
}

/**
 * Prevent identifier-only JIT from recreating authority after a console
 * deactivation/revoke. A trusted request clears the revoke boundary only when
 * its Authentik `auth_time` is newer than the terminal audit event.
 */
async function assertAdministrativeSessionAuthority(
  db: DbLike,
  input: { authentikSub?: string | null; email?: string | null },
  reauthenticatedAt: Date | null,
): Promise<void> {
  const authentikSub = input.authentikSub?.trim() ?? "";
  const email = normalizeEmail(input.email);
  if (!authentikSub && !email) return;
  // Once a platform row resolves the identifier to a stable Authentik UID,
  // that UID is authoritative. Matching the audit by email as well would let
  // an action against a different same-email Authentik duplicate disable the
  // surviving platform identity. Email remains the necessary fallback for a
  // source-only identity that has not been JIT-provisioned yet.
  const targetWhere = authentikSub
    ? eq(schema.playerAdminAudit.targetAuthentikSub, authentikSub)
    : email
      ? sql`lower(coalesce(${schema.playerAdminAudit.before} ->> 'email', '')) = ${email}`
      : sql`false`;
  const rows = await db.query.playerAdminAudit.findMany({
    where: and(
      or(
        eq(schema.playerAdminAudit.action, "authentik.user.deactivate"),
        eq(schema.playerAdminAudit.action, "authentik.user.activate"),
        eq(schema.playerAdminAudit.action, "authentik.sessions.revoke"),
      ),
      targetWhere,
    ),
    orderBy: (row, { asc }) => [asc(row.id)],
  });
  type AuditRow = (typeof rows)[number];
  interface AuthorityCorrelation {
    action: string;
    marker: AuditRow | null;
    latestTerminal: AuditRow | null;
    successfulTerminal: AuditRow | null;
    requested: AuditRow | null;
  }
  const byCorrelation = new Map<string, AuthorityCorrelation>();
  for (const row of rows) {
    const current = byCorrelation.get(row.correlationId) ?? {
      action: row.action,
      marker: null,
      latestTerminal: null,
      successfulTerminal: null,
      requested: null,
    };
    if (row.outcome === "requested") {
      const after = record(row.after);
      if (after?.authorityLinearized === true) current.marker = row;
      else current.requested = row;
    } else {
      current.latestTerminal = row;
      if (row.outcome === "succeeded") current.successfulTerminal = row;
    }
    byCorrelation.set(row.correlationId, current);
  }
  const events: Array<{ order: AuditRow; effective: AuditRow }> = [];
  let unresolvedAuthority = false;
  for (const correlation of byCorrelation.values()) {
    const terminalSteps = auditAppliedSteps(correlation.latestTerminal?.after);
    if (
      terminalSteps.includes("authentik-mutation-outcome-unconfirmed") ||
      terminalSteps.includes("platform-session-authority-outcome-unconfirmed")
    ) {
      unresolvedAuthority = true;
    }
    if (correlation.marker) {
      // The marker is the linearization point: a later activation must stay
      // later even when this operation's terminal row is delayed. For a
      // successful revoke, however, authentication freshness starts only once
      // the upstream revoke has completed, so retain the terminal separately.
      events.push({
        order: correlation.marker,
        effective: correlation.successfulTerminal ?? correlation.marker,
      });
      continue;
    }
    if (!correlation.latestTerminal) {
      if (
        correlation.action === "authentik.user.deactivate" ||
        correlation.action === "authentik.sessions.revoke"
      ) {
        unresolvedAuthority = true;
      }
      continue;
    }
    if (correlation.successfulTerminal) {
      events.push({
        order: correlation.successfulTerminal,
        effective: correlation.successfulTerminal,
      });
      continue;
    }
    if (
      (correlation.action === "authentik.user.deactivate" &&
        terminalSteps.includes("authentik-user-deactivated")) ||
      (correlation.action === "authentik.sessions.revoke" &&
        terminalSteps.includes("authentik-sessions-revoked"))
    ) {
      // The upstream mutation was confirmed, but its in-lock terminal audit
      // was not. Without a platform linearization marker, a later action may
      // have overtaken this failure row; keep source-only JIT fail closed.
      unresolvedAuthority = true;
    }
  }
  events.sort((left, right) =>
    left.order.id < right.order.id ? -1 : left.order.id > right.order.id ? 1 : 0,
  );
  let deactivated = false;
  let latestRevokeAt: Date | null = null;
  for (const event of events) {
    const row = event.order;
    if (row.action === "authentik.user.activate") {
      deactivated = false;
      continue;
    }
    if (row.action === "authentik.user.deactivate") {
      deactivated = true;
      continue;
    }
    if (row.action === "authentik.sessions.revoke") {
      const effectiveAfter = record(event.effective.after);
      const explicitCutoff =
        typeof effectiveAfter?.reauthAfter === "string"
          ? new Date(effectiveAfter.reauthAfter)
          : null;
      latestRevokeAt =
        explicitCutoff && Number.isFinite(explicitCutoff.getTime())
          ? explicitCutoff
          : event.effective.createdAt;
    }
  }
  if (unresolvedAuthority) {
    throw new IdentityReconciliationError(
      "Identity is blocked by an unresolved administrative session-authority change",
    );
  }
  if (deactivated) {
    throw new IdentityReconciliationError("Identity is blocked by an administrative deactivation");
  }
  if (latestRevokeAt && (!reauthenticatedAt || reauthenticatedAt <= latestRevokeAt)) {
    throw new IdentityReconciliationError(
      "Identity requires authentication newer than the administrative session revocation",
    );
  }
}

async function playersWithNormalizedEmail(db: DbLike, email: string): Promise<Player[]> {
  if (!email) return [];
  return db.query.players.findMany({
    // The DB check guarantees trimmed lowercase storage. Match the functional
    // index expression and its partial predicate exactly so a login cannot
    // devolve into a table scan.
    where: sql`lower(${schema.players.email}) = ${email} AND btrim(${schema.players.email}) <> ''`,
    limit: 2,
  });
}

async function playerForIdentity(db: DbLike, identity: Identity): Promise<Player | undefined> {
  // This also runs on a single PostgreSQL transaction client. Keep its queries
  // sequential; node-postgres 9 removes concurrent `client.query()` support.
  const bySub = await db.query.players.findFirst({
    where: eq(schema.players.authentikSub, identity.sub),
  });
  const { linked, unlinked } =
    identity.outsideId === null
      ? {}
      : ((await outsideIdentity()?.find(db, identity.outsideId)) ?? {});
  const byEmail = await playersWithNormalizedEmail(db, identity.email);

  // An unlink is a deliberate tombstone. A surviving Authentik source header
  // cannot silently reactivate it; only the credential-provision transaction
  // may move the reserved id back to the active column.
  if (unlinked) {
    throw new IdentityReconciliationError(
      "Outside identity was explicitly unlinked; credential provisioning is required to relink it",
    );
  }
  if (byEmail.length > 1) throw new IdentityReconciliationError();
  const candidates = new Map<string, Player>();
  for (const player of [bySub, linked, byEmail[0]]) {
    if (player) candidates.set(player.id, player);
  }
  if (candidates.size > 1) throw new IdentityReconciliationError();
  return candidates.values().next().value;
}

async function playerForIdentifier(db: DbLike, identifier: string): Promise<Player | undefined> {
  const normalizedEmail = identifier.includes("@") ? normalizeEmail(identifier) : "";
  const bySub = await db.query.players.findFirst({
    where: eq(schema.players.authentikSub, identifier),
  });
  const byEmail = await playersWithNormalizedEmail(db, normalizedEmail);

  if (byEmail.length > 1) throw new IdentityReconciliationError();
  if (bySub && byEmail[0] && bySub.id !== byEmail[0].id) {
    throw new IdentityReconciliationError();
  }
  return bySub ?? byEmail[0];
}

/** A player the game made from an outside id, who has not signed in here yet. */
function isMadeByTheGame(player: Player, outsideId: string | null): boolean {
  const outside = outsideIdentity();
  return (
    outside !== undefined &&
    outsideId !== null &&
    outside.of(player) === outsideId &&
    player.authentikSub === outside.subject(outsideId)
  );
}

function hasProvisionalAuthentikSub(player: Player, identity: Identity): boolean {
  if (identity.outsideId !== null && isMadeByTheGame(player, identity.outsideId)) return true;

  const email = normalizeEmail(player.email);
  return email.length > 0 && normalizeEmail(player.authentikSub) === email;
}

async function reconcilePlayer(
  db: DbLike,
  player: Player,
  identity: Identity,
  options: IdentityReconciliationOptions,
): Promise<Player> {
  const authentikSubWouldChange = player.authentikSub !== identity.sub;
  if (authentikSubWouldChange && !hasProvisionalAuthentikSub(player, identity)) {
    throw new IdentityReconciliationError("Refusing to replace a non-provisional Authentik UID");
  }
  if (
    authentikSubWouldChange &&
    options.releaseFlags?.freezeFlagPath &&
    existsSync(options.releaseFlags.freezeFlagPath)
  ) {
    throw new IdentityReconciliationError(
      "Refusing to converge an Authentik UID during the deploy freeze",
    );
  }
  const outside = outsideIdentity();
  const outsideId = outside?.of(player) ?? null;
  if (identity.outsideId !== null && outsideId !== null && outsideId !== identity.outsideId) {
    throw new IdentityReconciliationError("Authentik and platform outside ids disagree");
  }

  const updates: Partial<typeof schema.players.$inferInsert> = {};
  if (player.authentikSub !== identity.sub) updates.authentikSub = identity.sub;
  if (identity.email && player.email !== identity.email) updates.email = identity.email;
  if (outside && identity.outsideId !== null && outsideId === null) {
    Object.assign(updates, outside.link(player, identity.outsideId));
  }
  // Only a fresh request carrying the proxy-overwritten Authentik headers may
  // clear a session-revocation hold. Game identifier and room-token paths never
  // call this reconciler, and an explicitly deactivated identity stays blocked.
  if (
    player.identityActive &&
    player.roomTokenReauthRequired &&
    player.roomTokenReauthAfter &&
    identity.authenticatedAt &&
    identity.authenticatedAt > player.roomTokenReauthAfter
  ) {
    updates.roomTokenReauthRequired = false;
    updates.roomTokenReauthAfter = null;
  }

  if (Object.keys(updates).length === 0) {
    return applyPlatformAdminFlags(db as Db, player, identity.email, options);
  }

  updates.updatedAt = new Date();
  Object.assign(updates, platformAdminFlagsForEmail(identity.email, options));
  const conditions = [
    eq(schema.players.id, player.id),
    eq(schema.players.authentikSub, player.authentikSub),
    eq(schema.players.email, player.email),
    ...(outside?.unchanged(player) ?? []),
  ];
  if (authentikSubWouldChange) {
    // The database refuses a new subject from an older API that doesn't know a
    // player keeps their game UUID. Mark this transaction as one that does;
    // the setting is transaction-local and is not an authorization boundary.
    await db.execute(
      sql`SELECT set_config(
        ${AUTHENTIK_SUB_RECONCILIATION_PROTOCOL_SETTING},
        ${AUTHENTIK_SUB_RECONCILIATION_PROTOCOL},
        true
      )`,
    );
  }
  const [updated] = await db
    .update(schema.players)
    .set(updates)
    .where(and(...conditions))
    .returning();
  if (!updated) throw new IdentityReconciliationError("Player identity changed concurrently");
  return updated;
}

/**
 * On a new site, the first member of staff has a row that waits for them under their address. Up to
 * version 0.1.1, signing in to the game before opening any page gave them a second one, under their
 * account, and then neither could be used. Takes that second row away while nothing hangs on it.
 */
async function dropEmptySecondRow(tx: DbLike, { sub, email }: Identity): Promise<void> {
  if (!email) return;
  const second = await tx.query.players.findFirst({
    where: and(
      eq(schema.players.authentikSub, sub),
      eq(schema.players.email, ""),
      eq(schema.players.isNpc, false),
    ),
  });
  if (!second?.identityActive || second.roomTokenReauthRequired) return;
  const [waiting] = await playersWithNormalizedEmail(tx, email);
  if (!waiting || normalizeEmail(waiting.authentikSub) !== email) return;
  try {
    // Characters, bans, homes and whatever staff did hold on to their row, and it stays.
    await tx.transaction((inner) =>
      inner.delete(schema.players).where(eq(schema.players.id, second.id)),
    );
  } catch (error) {
    if (!isHeldByAnotherRow(error)) throw error;
  }
}

/** Whether a row could not be deleted because others point at it. */
export function isHeldByAnotherRow(error: unknown): boolean {
  const { code } = ((error as Error).cause ?? error) as { code?: string };
  return code === "23001" || code === "23503";
}

/** JIT-provision: first authenticated request creates the player row. */
export async function findOrCreatePlayer(
  db: Db,
  identity: Identity,
  options: IdentityReconciliationOptions = {},
) {
  const normalizedIdentity: Identity = {
    ...identity,
    sub: identity.sub.trim(),
    email: normalizeEmail(identity.email),
  };
  return db.transaction(async (tx) => {
    await lockAuthentikIdentityKeys(tx, [normalizedIdentity]);
    await dropEmptySecondRow(tx, normalizedIdentity);
    const existing = await playerForIdentity(tx, normalizedIdentity);
    await assertAdministrativeSessionAuthority(
      tx,
      { authentikSub: normalizedIdentity.sub },
      normalizedIdentity.authenticatedAt ?? null,
    );
    if (existing?.authentikSub === normalizedIdentity.sub) {
      return reconcilePlayer(tx, existing, normalizedIdentity, options);
    }
    await assertIdentityNotAdministrativelyDeleted(tx, {
      // A full trusted forward-auth identity is guarded by its stable UID. Its
      // email may legitimately have been reassigned by a completed merge.
      authentikSub: normalizedIdentity.sub,
    });
    if (existing) return reconcilePlayer(tx, existing, normalizedIdentity, options);

    const [created] = await tx
      .insert(schema.players)
      .values({
        authentikSub: normalizedIdentity.sub,
        email: normalizedIdentity.email,
        displayName: normalizedIdentity.email || normalizedIdentity.username || "Somebody",
        ...(normalizedIdentity.outsideId === null
          ? {}
          : outsideIdentity()?.link(null, normalizedIdentity.outsideId)),
        ...platformAdminFlagsForEmail(normalizedIdentity.email, options),
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;

    // Lost a concurrent-create race on authentik_sub, email, or an outside id.
    // Resolve all trusted keys again instead of assuming the row is safe.
    const raced = await playerForIdentity(tx, normalizedIdentity);
    if (!raced) {
      throw new IdentityReconciliationError("Concurrent identity create was not visible");
    }
    return reconcilePlayer(tx, raced, normalizedIdentity, options);
  });
}

/**
 * Resolve (or JIT-provision) a player from the game's `userIdentifier` — email if the
 * OIDC user has one, else the sub. Used by the game admin API and by the room-token
 * auth path (the token's `uid` is this same identifier). Matches on email OR
 * authentikSub so a header-provisioned and an identifier-provisioned lookup land
 * on the same row.
 */
export async function findOrCreatePlayerByIdentifier(
  db: DbLike,
  identifier: string,
  options: PlatformPermissionOptions = {},
) {
  const normalizedIdentifier = identifier.includes("@") ? normalizeEmail(identifier) : identifier;
  return db.transaction(async (tx) => {
    await lockAuthentikIdentityKeys(tx, [
      normalizedIdentifier.includes("@")
        ? { email: normalizedIdentifier }
        : { authentikSub: normalizedIdentifier },
    ]);
    const existing = await playerForIdentifier(tx, normalizedIdentifier);
    const existingAuthentikSub = existing?.authentikSub.trim() ?? "";
    const resolvedAuthentikSub =
      existing &&
      normalizedIdentifier.includes("@") &&
      existingAuthentikSub !== normalizedIdentifier &&
      !isMadeByTheGame(existing, outsideIdentity()?.of(existing) ?? null)
        ? existingAuthentikSub
        : null;
    await assertAdministrativeSessionAuthority(
      tx,
      normalizedIdentifier.includes("@")
        ? { authentikSub: resolvedAuthentikSub, email: normalizedIdentifier }
        : { authentikSub: normalizedIdentifier },
      existing?.identityActive &&
        !existing.roomTokenReauthRequired &&
        existing.roomTokenReauthAfter == null
        ? existing.updatedAt
        : null,
    );
    // A later trusted forward-auth request may legitimately provision a new
    // stable UID after an old account using this email was deleted. Once that
    // stable row exists, the game's email identifier may resolve it. A provisional
    // email-keyed row still has to pass the durable deletion guard.
    if (existing && existing.authentikSub !== normalizedIdentifier) {
      return applyPlatformAdminFlags(tx as unknown as Db, existing, normalizedIdentifier, options);
    }
    await assertIdentityNotAdministrativelyDeleted(
      tx,
      normalizedIdentifier.includes("@")
        ? { email: normalizedIdentifier }
        : { authentikSub: normalizedIdentifier },
    );
    if (existing) {
      return applyPlatformAdminFlags(tx as unknown as Db, existing, normalizedIdentifier, options);
    }
    // An old browser must not bring back a visitor who was deleted.
    if (normalizedIdentifier.startsWith(VISITOR)) {
      throw new IdentityReconciliationError("This visit is over");
    }
    const [created] = await tx
      .insert(schema.players)
      .values({
        authentikSub: normalizedIdentifier,
        email: normalizedIdentifier.includes("@") ? normalizedIdentifier : "",
        // Everybody in a room is told this id, and it never changes: it can't be an address.
        // Nor where a guest is from, with what they are known by there.
        ...((normalizedIdentifier.includes("@") || normalizedIdentifier.startsWith(GUEST)) && {
          gameUserUuid: randomUUID(),
        }),
        displayName: normalizedIdentifier.split("@")[0] || "Somebody",
        ...platformAdminFlagsForEmail(normalizedIdentifier, options),
      })
      .onConflictDoNothing()
      .returning();
    if (created) return created;
    const raced = await playerForIdentifier(tx, normalizedIdentifier);
    if (!raced) {
      throw new IdentityReconciliationError("Concurrent identifier create was not visible");
    }
    return applyPlatformAdminFlags(tx as unknown as Db, raced, normalizedIdentifier, options);
  });
}

/**
 * What a browser is told somebody is known by. The lasting id was their email address for whoever
 * was first known by it, and that id never changes, so others get the row's own id in its place.
 */
export const idForOthers = ({
  id,
  gameUserUuid: uuid,
}: Pick<Player, "id" | "gameUserUuid">): string => (uuid.includes("@") ? id : uuid);

/**
 * An account's name, or null when all it has is its email address or the first half of that: an
 * account with no name on file was given those instead, and nobody else is shown them.
 */
export function nameForOthers({
  displayName,
  email,
}: Pick<Player, "displayName" | "email">): string | null {
  const name = displayName.trim();
  const isAddress =
    name.includes("@") || name.toLowerCase() === email.split("@")[0]!.trim().toLowerCase();
  return !name || isAddress ? null : name;
}

/** Lookup-only counterpart for policy checks that must never provision from request data. */
export async function findPlayerByIdentifier(db: Db, identifier: string) {
  return playerForIdentifier(
    db,
    identifier.includes("@") ? normalizeEmail(identifier) : identifier,
  );
}

/**
 * Resolve the opaque identity the game places on its command bus.
 *
 * This is deliberately separate from findPlayerByIdentifier: the latter is an
 * Authentik/email seam used by room-token authentication, while this value is
 * durable across a provisional subject converging onto canonical OIDC.
 */
export async function findPlayerByGameUserUuid(db: Db, userUuid: string) {
  return db.query.players.findFirst({
    where: eq(schema.players.gameUserUuid, userUuid),
  });
}
