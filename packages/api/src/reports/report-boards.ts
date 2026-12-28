import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  schema,
  sql,
  type Db,
} from "@manytowns/db";

export interface DispatchView {
  id: string;
  type: "feature" | "asset";
  title: string;
  body: string;
  category: string;
  voteCount: number;
  kind: "shipped" | "github_dispatch";
  publishedAt: Date;
}

export interface RoadmapView {
  id: string;
  type: "feature" | "asset";
  title: string;
  category: string;
  voteCount: number;
  lane: "considering" | "planned" | "in_progress";
  rank: number;
  publicNote: string | null;
  publishedAt: Date;
}

const ACTIVE_STATUSES = ["new", "triaged", "linked"] as const;

/** Public shipped/reverse-push projection. GitHub prose and identifiers never cross it. */
export async function listDispatches(
  db: Db,
  limit = 50,
  repositoryId?: string,
): Promise<DispatchView[]> {
  const reversePush = repositoryId
    ? and(
        inArray(schema.feedbackItems.status, [...ACTIVE_STATUSES]),
        eq(schema.feedbackGithubIssueStates.repositoryId, repositoryId),
        sql`${schema.feedbackGithubIssueStates.reservedLabels} @> '["player:dispatch"]'::jsonb`,
      )
    : sql<boolean>`false`;
  const repositoryJoin = repositoryId
    ? eq(schema.feedbackGithubIssueStates.repositoryId, repositoryId)
    : sql<boolean>`false`;
  const rows = await db
    .select({
      id: schema.feedbackItems.id,
      type: schema.feedbackItems.type,
      title: schema.feedbackItems.title,
      body: schema.feedbackItems.body,
      category: schema.feedbackItems.category,
      voteCount: schema.feedbackItems.voteCount,
      status: schema.feedbackItems.status,
      shippedAt: schema.feedbackItems.shippedAt,
      githubDispatchAt: schema.feedbackGithubIssueStates.issueUpdatedAt,
      updatedAt: schema.feedbackItems.updatedAt,
    })
    .from(schema.feedbackItems)
    .leftJoin(
      schema.feedbackGithubIssueStates,
      and(
        repositoryJoin,
        eq(schema.feedbackGithubIssueStates.issueNumber, schema.feedbackItems.linkedIssueNumber),
        eq(schema.feedbackGithubIssueStates.issueNodeId, schema.feedbackItems.linkedIssueNodeId),
      ),
    )
    .where(
      and(
        eq(schema.feedbackItems.visibility, "public"),
        inArray(schema.feedbackItems.type, ["feature", "asset"]),
        or(eq(schema.feedbackItems.status, "shipped"), reversePush),
        isNull(schema.feedbackItems.mergedIntoId),
      ),
    )
    .orderBy(
      desc(
        sql`COALESCE(${schema.feedbackItems.shippedAt}, ${schema.feedbackGithubIssueStates.issueUpdatedAt}, ${schema.feedbackItems.updatedAt})`,
      ),
      desc(schema.feedbackItems.updatedAt),
    )
    .limit(Math.min(100, Math.max(1, Math.trunc(limit))));
  return rows
    .filter(
      (
        row,
      ): row is typeof row & {
        type: "feature" | "asset";
        status: "shipped" | (typeof ACTIVE_STATUSES)[number];
      } =>
        (row.type === "feature" || row.type === "asset") &&
        (row.status === "shipped" || row.githubDispatchAt !== null),
    )
    .map((row) => ({
      id: row.id,
      type: row.type,
      title: row.title,
      body: row.body,
      category: row.category,
      voteCount: row.voteCount,
      kind: row.status === "shipped" ? ("shipped" as const) : ("github_dispatch" as const),
      publishedAt:
        row.status === "shipped"
          ? (row.shippedAt ?? row.updatedAt)
          : (row.githubDispatchAt ?? row.updatedAt),
    }));
}

/** Staff-curated roadmap projection; weighted signals remain staff-only. */
export async function listRoadmap(db: Db, limit = 100): Promise<RoadmapView[]> {
  const rows = await db
    .select({
      id: schema.feedbackItems.id,
      type: schema.feedbackItems.type,
      title: schema.feedbackItems.title,
      category: schema.feedbackItems.category,
      voteCount: schema.feedbackItems.voteCount,
      lane: schema.feedbackRoadmapEntries.lane,
      rank: schema.feedbackRoadmapEntries.rank,
      publicNote: schema.feedbackRoadmapEntries.publicNote,
      publishedAt: schema.feedbackRoadmapEntries.publishedAt,
    })
    .from(schema.feedbackRoadmapEntries)
    .innerJoin(
      schema.feedbackItems,
      eq(schema.feedbackItems.id, schema.feedbackRoadmapEntries.itemId),
    )
    .where(
      and(
        isNotNull(schema.feedbackRoadmapEntries.publishedAt),
        eq(schema.feedbackItems.visibility, "public"),
        inArray(schema.feedbackItems.type, ["feature", "asset"]),
        inArray(schema.feedbackItems.status, [...ACTIVE_STATUSES]),
        isNull(schema.feedbackItems.mergedIntoId),
      ),
    )
    .orderBy(
      sql`CASE ${schema.feedbackRoadmapEntries.lane}
        WHEN 'in_progress' THEN 0 WHEN 'planned' THEN 1 ELSE 2 END`,
      asc(schema.feedbackRoadmapEntries.rank),
      asc(schema.feedbackItems.title),
    )
    .limit(Math.min(200, Math.max(1, Math.trunc(limit))));
  return rows.filter(
    (row): row is RoadmapView =>
      (row.type === "feature" || row.type === "asset") && row.publishedAt !== null,
  );
}

export interface RoadmapMutationInput {
  itemId: string;
  lane: "considering" | "planned" | "in_progress";
  rank: number;
  publicNote: string | null;
  published: boolean;
  actorId: string;
  actor: string;
}

export type RoadmapMutationResult =
  { ok: true; auditId: bigint } | { ok: false; reason: "not_found" | "not_eligible" };

interface RoadmapSnapshot {
  exists: boolean;
  lane?: "considering" | "planned" | "in_progress";
  rank?: number;
  publicNote?: string | null;
  publishedAt?: string | null;
  publishedBy?: string | null;
  updatedAt?: string;
  updatedBy?: string | null;
}

function snapshot(
  row: typeof schema.feedbackRoadmapEntries.$inferSelect | undefined,
): RoadmapSnapshot {
  return row
    ? {
        exists: true,
        lane: row.lane,
        rank: row.rank,
        publicNote: row.publicNote,
        publishedAt: row.publishedAt?.toISOString() ?? null,
        publishedBy: row.publishedBy,
        updatedAt: row.updatedAt.toISOString(),
        updatedBy: row.updatedBy,
      }
    : { exists: false };
}

function parseSnapshot(value: unknown): RoadmapSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (row.exists === false) return { exists: false };
  if (
    row.exists !== true ||
    (row.lane !== "considering" && row.lane !== "planned" && row.lane !== "in_progress") ||
    typeof row.rank !== "number" ||
    !Number.isSafeInteger(row.rank) ||
    (row.publicNote !== null && typeof row.publicNote !== "string") ||
    (row.publishedAt !== null && typeof row.publishedAt !== "string") ||
    (row.publishedBy !== null && typeof row.publishedBy !== "string") ||
    typeof row.updatedAt !== "string" ||
    (row.updatedBy !== null && typeof row.updatedBy !== "string")
  ) {
    return null;
  }
  return row as unknown as RoadmapSnapshot;
}

function sameSnapshot(left: RoadmapSnapshot, right: RoadmapSnapshot): boolean {
  if (left.exists !== right.exists) return false;
  if (!left.exists) return true;
  return (
    left.lane === right.lane &&
    left.rank === right.rank &&
    left.publicNote === right.publicNote &&
    left.publishedAt === right.publishedAt &&
    left.publishedBy === right.publishedBy &&
    left.updatedAt === right.updatedAt &&
    left.updatedBy === right.updatedBy
  );
}

export async function setRoadmapEntry(
  db: Db,
  input: RoadmapMutationInput,
): Promise<RoadmapMutationResult> {
  const note = input.publicNote?.trim() || null;
  if (!Number.isSafeInteger(input.rank) || input.rank < 0 || (note?.length ?? 0) > 500) {
    return { ok: false, reason: "not_eligible" };
  }
  return db.transaction(async (tx) => {
    const [item] = await tx
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, input.itemId))
      .limit(1)
      .for("update");
    if (!item) return { ok: false, reason: "not_found" } as const;
    if (
      item.visibility !== "public" ||
      (item.type !== "feature" && item.type !== "asset") ||
      !ACTIVE_STATUSES.includes(item.status as (typeof ACTIVE_STATUSES)[number]) ||
      item.mergedIntoId
    ) {
      return { ok: false, reason: "not_eligible" } as const;
    }
    const [before] = await tx
      .select()
      .from(schema.feedbackRoadmapEntries)
      .where(eq(schema.feedbackRoadmapEntries.itemId, item.id))
      .limit(1)
      .for("update");
    const now = new Date();
    const publishedAt = input.published ? (before?.publishedAt ?? now) : null;
    const publishedBy = input.published ? (before?.publishedBy ?? input.actorId) : null;
    const [after] = await tx
      .insert(schema.feedbackRoadmapEntries)
      .values({
        itemId: item.id,
        lane: input.lane,
        rank: input.rank,
        publicNote: note,
        publishedAt,
        publishedBy,
        updatedAt: now,
        updatedBy: input.actorId,
      })
      .onConflictDoUpdate({
        target: schema.feedbackRoadmapEntries.itemId,
        set: {
          lane: input.lane,
          rank: input.rank,
          publicNote: note,
          publishedAt,
          publishedBy,
          updatedAt: now,
          updatedBy: input.actorId,
        },
      })
      .returning();
    if (!after) throw new Error("roadmap entry upsert failed");
    const [audit] = await tx
      .insert(schema.feedbackAudit)
      .values({
        itemId: item.id,
        actor: input.actor,
        action: input.published ? "roadmap_published" : "roadmap_unpublished",
        fromState: { roadmap: snapshot(before) },
        toState: { roadmap: snapshot(after) },
      })
      .returning({ id: schema.feedbackAudit.id });
    if (!audit) throw new Error("roadmap audit insert failed");
    return { ok: true, auditId: audit.id } as const;
  });
}

export type UndoRoadmapResult =
  | { ok: true; auditId: bigint }
  | { ok: false; reason: "not_found" | "not_roadmap" | "already_undone" | "conflict" };

export async function undoRoadmapChange(
  db: Db,
  itemId: string,
  auditId: bigint,
  actor: string,
): Promise<UndoRoadmapResult> {
  return db.transaction(async (tx) => {
    const [audit] = await tx
      .select()
      .from(schema.feedbackAudit)
      .where(and(eq(schema.feedbackAudit.id, auditId), eq(schema.feedbackAudit.itemId, itemId)))
      .limit(1)
      .for("update");
    if (!audit) return { ok: false, reason: "not_found" } as const;
    if (audit.action !== "roadmap_published" && audit.action !== "roadmap_unpublished") {
      return { ok: false, reason: "not_roadmap" } as const;
    }
    const [reversal] = await tx
      .select({ id: schema.feedbackAudit.id })
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.reversesAuditId, audit.id))
      .limit(1);
    if (reversal) return { ok: false, reason: "already_undone" } as const;
    const fromState = audit.fromState as Record<string, unknown> | null;
    const toState = audit.toState as Record<string, unknown> | null;
    const before = parseSnapshot(fromState?.roadmap);
    const expected = parseSnapshot(toState?.roadmap);
    if (!before || !expected) return { ok: false, reason: "not_roadmap" } as const;
    const [current] = await tx
      .select()
      .from(schema.feedbackRoadmapEntries)
      .where(eq(schema.feedbackRoadmapEntries.itemId, audit.itemId))
      .limit(1)
      .for("update");
    if (!sameSnapshot(snapshot(current), expected)) {
      return { ok: false, reason: "conflict" } as const;
    }
    if (!before.exists) {
      await tx
        .delete(schema.feedbackRoadmapEntries)
        .where(eq(schema.feedbackRoadmapEntries.itemId, audit.itemId));
    } else {
      await tx
        .update(schema.feedbackRoadmapEntries)
        .set({
          lane: before.lane!,
          rank: before.rank!,
          publicNote: before.publicNote ?? null,
          publishedAt: before.publishedAt ? new Date(before.publishedAt) : null,
          publishedBy: before.publishedBy ?? null,
          updatedAt: new Date(before.updatedAt!),
          updatedBy: before.updatedBy ?? null,
        })
        .where(eq(schema.feedbackRoadmapEntries.itemId, audit.itemId));
    }
    const [undo] = await tx
      .insert(schema.feedbackAudit)
      .values({
        itemId: audit.itemId,
        actor,
        action: "undo",
        fromState: audit.toState,
        toState: audit.fromState,
        reversesAuditId: audit.id,
      })
      .returning({ id: schema.feedbackAudit.id });
    if (!undo) throw new Error("roadmap undo audit insert failed");
    return { ok: true, auditId: undo.id } as const;
  });
}

export interface ReporterReputation {
  authentikSub: string;
  accepted: number;
  dismissed: number;
  total: number;
  dismissRatio: number | null;
}

/** Staff-only informational signal; it never changes visibility, limits, or vote weight. */
export async function reporterReputation(
  db: Db,
  authentikSub: string,
): Promise<ReporterReputation> {
  const since = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
  const rows = await db
    .select({
      itemId: schema.feedbackItems.id,
      status: schema.feedbackItems.status,
      action: schema.feedbackAudit.action,
      auditId: schema.feedbackAudit.id,
      reversed: sql<boolean>`EXISTS (
        SELECT 1 FROM ${schema.feedbackAudit} AS undo
        WHERE undo.reverses_audit_id = ${schema.feedbackAudit.id}
      )`,
    })
    .from(schema.feedbackItems)
    .innerJoin(
      schema.feedbackReporters,
      and(
        eq(schema.feedbackReporters.itemId, schema.feedbackItems.id),
        eq(schema.feedbackReporters.authentikSub, authentikSub),
      ),
    )
    .innerJoin(schema.feedbackAudit, eq(schema.feedbackAudit.itemId, schema.feedbackItems.id))
    .where(
      and(
        isNull(schema.feedbackItems.mergedIntoId),
        ne(schema.feedbackItems.status, "duplicate"),
        sql`${schema.feedbackItems.createdAt} >= ${since}`,
        inArray(schema.feedbackAudit.action, [
          "dismiss",
          "approve",
          "link_github_created",
          "link_github_existing",
          "status_shipped",
          "status_declined",
        ]),
      ),
    );
  const byItem = new Map<string, { accepted: boolean; dismissed: boolean }>();
  for (const row of rows) {
    if (row.reversed) continue;
    const state = byItem.get(row.itemId) ?? { accepted: false, dismissed: false };
    if (row.action === "dismiss" || row.action === "status_declined") {
      state.dismissed = true;
    } else if (
      row.action === "status_shipped" ||
      row.action === "approve" ||
      row.action === "link_github_created" ||
      row.action === "link_github_existing"
    ) {
      state.accepted = true;
    }
    byItem.set(row.itemId, state);
  }
  let accepted = 0;
  let dismissed = 0;
  for (const state of byItem.values()) {
    if (state.dismissed) dismissed += 1;
    else if (state.accepted) accepted += 1;
  }
  const total = accepted + dismissed;
  return {
    authentikSub,
    accepted,
    dismissed,
    total,
    dismissRatio: total >= 5 ? dismissed / total : null,
  };
}
