import { and, asc, desc, eq, inArray, ne, schema, sql, type Db } from "@manytowns/db";

export type ReportItem = typeof schema.feedbackItems.$inferSelect;
export type ReportComment = typeof schema.feedbackComments.$inferSelect;
export type ReportAuditEntry = typeof schema.feedbackAudit.$inferSelect;
export type ReportStatus = ReportItem["status"];
export type ReportType = ReportItem["type"];
export type ReportNotificationKind = typeof schema.feedbackNotifications.$inferInsert.kind;

export type ReportInboxStatusFilter = ReportStatus | "active" | "all";

/** Whitelisted inbox orderings; anything else falls back to `newest`. */
export type ReportListSort = "newest" | "votes" | "occurrences";

export interface ReportListOptions {
  status?: ReportInboxStatusFilter;
  type?: ReportType | null;
  sort?: ReportListSort;
  limit?: number;
  offset?: number;
}

export interface LinkedIssueClusterSummary {
  reportCount: number;
  occurrenceCount: number;
}

export type ReportInboxItem = ReportItem & {
  linkedIssueCluster: LinkedIssueClusterSummary | null;
};

export interface ReportListResult {
  items: ReportInboxItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface ReportMergeCandidate {
  item: ReportItem;
  reason: "Same fingerprint" | "Same title" | "Similar title" | "Same category" | "Same type";
}

type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface ReportDetail {
  item: ReportItem;
  linkedIssueCluster: LinkedIssueClusterSummary | null;
  mergeCandidates: ReportMergeCandidate[];
  mergeSurvivor: ReportItem | null;
  comments: ReportComment[];
  reporters: Array<typeof schema.feedbackReporters.$inferSelect>;
  audit: ReportAuditEntry[];
  captures: Array<typeof schema.feedbackCaptures.$inferSelect>;
  attachments: Array<typeof schema.feedbackAttachments.$inferSelect>;
  roadmap: typeof schema.feedbackRoadmapEntries.$inferSelect | null;
  assetRequest: typeof schema.feedbackAssetRequests.$inferSelect | null;
  assetReviews: Array<typeof schema.feedbackAssetLicenseReviews.$inferSelect>;
  assetHandoffs: Array<typeof schema.feedbackAssetHandoffs.$inferSelect>;
}

export interface LinkedIssueInput {
  number: number;
  nodeId: string;
  linkKind?: "created" | "existing";
  backlinkPosted?: boolean;
}

export type GitHubLinkIntent =
  { linkKind: "created" } | { linkKind: "existing"; issueNumber: number };

export interface ReportMutationSuccess {
  ok: true;
  item: ReportItem;
  auditId: bigint;
}

export interface ReportMutationFailure {
  ok: false;
  statusCode: 400 | 404 | 409;
  title: string;
  message: string;
}

export type ReportMutationResult = ReportMutationSuccess | ReportMutationFailure;

export interface ReportTriageService {
  listReports(options?: ReportListOptions): Promise<ReportListResult>;
  getReport(id: string): Promise<ReportDetail | null>;
  approve(id: string, actorPlayerId: string): Promise<ReportMutationResult>;
  needsInfo(id: string, actorPlayerId: string, reason: string): Promise<ReportMutationResult>;
  dismiss(id: string, actorPlayerId: string, reason: string): Promise<ReportMutationResult>;
  setStatus(
    id: string,
    actorPlayerId: string,
    status: "shipped" | "declined",
    reason: string,
  ): Promise<ReportMutationResult>;
  resumeGitHubSync(id: string, actorPlayerId: string): Promise<ReportMutationResult>;
  linkGitHub(
    id: string,
    actorPlayerId: string,
    issue: LinkedIssueInput,
  ): Promise<ReportMutationResult>;
  linkGitHubWith(
    id: string,
    actorPlayerId: string,
    intent: GitHubLinkIntent,
    resolveIssue: (item: ReportItem) => Promise<LinkedIssueInput>,
  ): Promise<ReportMutationResult>;
  repairGitHubBacklinkWith(
    id: string,
    actorPlayerId: string,
    issueNumber: number,
    repair: () => Promise<void>,
  ): Promise<ReportMutationResult>;
  mergeDuplicate(
    duplicateId: string,
    survivorId: string,
    actorPlayerId: string,
    reason: string,
  ): Promise<ReportMutationResult>;
  undo(itemId: string, auditId: bigint, actorPlayerId: string): Promise<ReportMutationResult>;
}

interface ItemSnapshot {
  id: string;
  status: ReportStatus;
  visibility: ReportItem["visibility"];
  linkedIssueNumber: number | null;
  linkedIssueNodeId: string | null;
  mergedIntoId: string | null;
  occurrenceCount: number;
  voteCount: number;
  weightedSignal: number;
  declineReason: string | null;
  githubSyncMode: ReportItem["githubSyncMode"];
  statusSource: ReportItem["statusSource"];
  shippedAt: string | null;
  updatedAt: string;
}

interface ItemAuditState extends Record<string, unknown> {
  kind: "item";
  item: ItemSnapshot;
  notificationIds?: string[];
  github?: GitHubAuditState;
}

interface GitHubAuditState {
  linkKind: "created" | "existing";
  issueNumber: number;
  nodeId: string;
  backlinkPosted: boolean;
}

interface MergeAuditState extends Record<string, unknown> {
  kind: "merge";
  source: ItemSnapshot;
  survivor: ItemSnapshot;
  allSourceVoteSubs?: string[];
  allSourceVotes?: Array<{
    authentikSub: string;
    segmentKey: string;
    weightMilli: number;
    policyVersion: string;
    createdAt: string;
  }>;
  copiedTargetVoteSubs?: string[];
  allSourceSubscriptionSubs?: string[];
  allSourceSubscriptions?: Array<{
    authentikSub: string;
    createdAt: string;
  }>;
  copiedTargetSubscriptionSubs?: string[];
  copiedTargetReporterSubs?: string[];
  movedCommentIds?: string[];
  movedCaptureIds?: string[];
  insertedCommentId?: string | null;
}

const ACTIVE_STATUS_VALUES: ReportStatus[] = ["new", "triaged", "linked"];
const ACTIVE_STATUSES = new Set<ReportStatus>(ACTIVE_STATUS_VALUES);
const DEFAULT_REPORT_LIST_LIMIT = 25;
const MAX_REPORT_LIST_LIMIT = 100;
const MAX_MERGE_CANDIDATES = 12;
const MAX_GITHUB_ISSUE_NUMBER = 2_147_483_647;
const GITHUB_ISSUE_LOCK_NAMESPACE = 1_145_595_988;
const UNDOABLE_ACTIONS = new Set([
  "approve",
  "needs_info",
  "dismiss",
  "status_shipped",
  "status_declined",
  "link_github_created",
  "link_github_existing",
  "github_sync_resumed",
  "merge_duplicate",
]);

function failure(
  statusCode: ReportMutationFailure["statusCode"],
  title: string,
  message: string,
): ReportMutationFailure {
  return { ok: false, statusCode, title, message };
}

function cleanReason(value: string): string {
  return value.trim().slice(0, 2_000);
}

function boundedInteger(value: number | undefined, fallback: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value ?? 0) < 0) return fallback;
  return Math.min(value!, maximum);
}

function normalizedWords(value: string): Set<string> {
  return new Set(
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(/\s+/u)
      .filter((word) => word.length > 1),
  );
}

function titleSimilarity(left: string, right: string): number {
  const leftWords = normalizedWords(left);
  const rightWords = normalizedWords(right);
  if (!leftWords.size || !rightWords.size) return 0;
  let overlap = 0;
  for (const word of leftWords) if (rightWords.has(word)) overlap += 1;
  return (2 * overlap) / (leftWords.size + rightWords.size);
}

function mergeCandidate(
  source: ReportItem,
  candidate: ReportItem,
): {
  candidate: ReportMergeCandidate;
  score: number;
} {
  if (source.fingerprint && source.fingerprint === candidate.fingerprint) {
    return { candidate: { item: candidate, reason: "Same fingerprint" }, score: 1_000 };
  }
  if (source.title.trim().toLowerCase() === candidate.title.trim().toLowerCase()) {
    return { candidate: { item: candidate, reason: "Same title" }, score: 800 };
  }
  const similarity = titleSimilarity(source.title, candidate.title);
  if (similarity >= 0.4) {
    return {
      candidate: { item: candidate, reason: "Similar title" },
      score: 500 + Math.round(similarity * 100),
    };
  }
  if (source.category.trim().toLowerCase() === candidate.category.trim().toLowerCase()) {
    return { candidate: { item: candidate, reason: "Same category" }, score: 300 };
  }
  return { candidate: { item: candidate, reason: "Same type" }, score: 100 };
}

function clusterSummary(
  rows: Array<{ issueNumber: number | null; reportCount: number; occurrenceCount: number }>,
  issueNumber: number | null,
): LinkedIssueClusterSummary | null {
  if (issueNumber === null) return null;
  const row = rows.find((candidate) => candidate.issueNumber === issueNumber);
  return row ? { reportCount: row.reportCount, occurrenceCount: row.occurrenceCount } : null;
}

function nextMutationTime(...rows: ReportItem[]): Date {
  return new Date(Math.max(Date.now(), ...rows.map((row) => row.updatedAt.getTime() + 1)));
}

function snapshot(row: ReportItem): ItemSnapshot {
  return {
    id: row.id,
    status: row.status,
    visibility: row.visibility,
    linkedIssueNumber: row.linkedIssueNumber,
    linkedIssueNodeId: row.linkedIssueNodeId,
    mergedIntoId: row.mergedIntoId,
    occurrenceCount: row.occurrenceCount,
    voteCount: row.voteCount,
    weightedSignal: row.weightedSignal,
    declineReason: row.declineReason,
    githubSyncMode: row.githubSyncMode,
    statusSource: row.statusSource,
    shippedAt: row.shippedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function hasSnapshotState(
  row: ReportItem,
  expected: ItemSnapshot,
  options: { ignoreSignals?: boolean } = {},
): boolean {
  return (
    row.id === expected.id &&
    row.status === expected.status &&
    row.visibility === expected.visibility &&
    row.linkedIssueNumber === expected.linkedIssueNumber &&
    row.linkedIssueNodeId === expected.linkedIssueNodeId &&
    row.mergedIntoId === expected.mergedIntoId &&
    (options.ignoreSignals || row.occurrenceCount === expected.occurrenceCount) &&
    (options.ignoreSignals || row.voteCount === expected.voteCount) &&
    (options.ignoreSignals || row.weightedSignal === expected.weightedSignal) &&
    row.declineReason === expected.declineReason &&
    row.githubSyncMode === expected.githubSyncMode &&
    row.statusSource === expected.statusSource &&
    row.shippedAt?.toISOString() === (expected.shippedAt ?? undefined)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function itemSnapshot(value: unknown): ItemSnapshot | null {
  if (!isRecord(value)) return null;
  const statuses: ReportStatus[] = ["new", "triaged", "linked", "shipped", "declined", "duplicate"];
  if (
    typeof value.id !== "string" ||
    !statuses.includes(value.status as ReportStatus) ||
    (value.visibility !== "staff" && value.visibility !== "public") ||
    !(value.linkedIssueNumber === null || Number.isSafeInteger(value.linkedIssueNumber)) ||
    !isNullableString(value.linkedIssueNodeId) ||
    !isNullableString(value.mergedIntoId) ||
    !Number.isSafeInteger(value.occurrenceCount) ||
    !Number.isSafeInteger(value.voteCount) ||
    !(value.weightedSignal === undefined || Number.isSafeInteger(value.weightedSignal)) ||
    !isNullableString(value.declineReason) ||
    !(
      value.githubSyncMode === undefined ||
      value.githubSyncMode === "follow" ||
      value.githubSyncMode === "manual"
    ) ||
    !(
      value.statusSource === undefined ||
      value.statusSource === "platform" ||
      value.statusSource === "github"
    ) ||
    !(value.shippedAt === undefined || isNullableString(value.shippedAt)) ||
    typeof value.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(value.updatedAt))
  ) {
    return null;
  }
  return {
    ...(value as unknown as ItemSnapshot),
    weightedSignal:
      typeof value.weightedSignal === "number"
        ? value.weightedSignal
        : Number(value.voteCount) * 1000,
    githubSyncMode: value.githubSyncMode === "manual" ? "manual" : "follow",
    statusSource: value.statusSource === "github" ? "github" : "platform",
    shippedAt:
      typeof value.shippedAt === "string"
        ? value.shippedAt
        : value.status === "shipped"
          ? (value.updatedAt as string)
          : null,
  };
}

function itemAuditState(value: unknown): ItemAuditState | null {
  if (!isRecord(value) || value.kind !== "item") return null;
  const item = itemSnapshot(value.item);
  if (!item) return null;
  const ids = value.notificationIds;
  if (ids !== undefined && (!Array.isArray(ids) || ids.some((id) => typeof id !== "string"))) {
    return null;
  }
  return { kind: "item", item, ...(ids ? { notificationIds: ids as string[] } : {}) };
}

function stringArray(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) return null;
  return value as string[];
}

function voteSnapshots(value: unknown): NonNullable<MergeAuditState["allSourceVotes"]> | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const rows: NonNullable<MergeAuditState["allSourceVotes"]> = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.authentikSub !== "string" ||
      typeof entry.segmentKey !== "string" ||
      !Number.isSafeInteger(entry.weightMilli) ||
      typeof entry.policyVersion !== "string" ||
      typeof entry.createdAt !== "string" ||
      !Number.isFinite(Date.parse(entry.createdAt))
    ) {
      return null;
    }
    rows.push(entry as unknown as (typeof rows)[number]);
  }
  return rows;
}

function subscriptionSnapshots(
  value: unknown,
): NonNullable<MergeAuditState["allSourceSubscriptions"]> | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const rows: NonNullable<MergeAuditState["allSourceSubscriptions"]> = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.authentikSub !== "string" ||
      typeof entry.createdAt !== "string" ||
      !Number.isFinite(Date.parse(entry.createdAt))
    ) {
      return null;
    }
    rows.push(entry as unknown as (typeof rows)[number]);
  }
  return rows;
}

function mergeAuditState(value: unknown): MergeAuditState | null {
  if (!isRecord(value) || value.kind !== "merge") return null;
  const source = itemSnapshot(value.source);
  const survivor = itemSnapshot(value.survivor);
  const allSourceVoteSubs = stringArray(value.allSourceVoteSubs);
  const allSourceVotes = voteSnapshots(value.allSourceVotes);
  const copiedTargetVoteSubs = stringArray(value.copiedTargetVoteSubs);
  const allSourceSubscriptionSubs = stringArray(value.allSourceSubscriptionSubs);
  const allSourceSubscriptions = subscriptionSnapshots(value.allSourceSubscriptions);
  const copiedTargetSubscriptionSubs = stringArray(value.copiedTargetSubscriptionSubs);
  const copiedTargetReporterSubs = stringArray(value.copiedTargetReporterSubs);
  const movedCommentIds = stringArray(value.movedCommentIds);
  const movedCaptureIds = stringArray(value.movedCaptureIds);
  if (
    !source ||
    !survivor ||
    !allSourceVoteSubs ||
    !allSourceVotes ||
    !copiedTargetVoteSubs ||
    !allSourceSubscriptionSubs ||
    !allSourceSubscriptions ||
    !copiedTargetSubscriptionSubs ||
    !copiedTargetReporterSubs ||
    !movedCommentIds ||
    !movedCaptureIds ||
    !(
      value.insertedCommentId === undefined ||
      value.insertedCommentId === null ||
      typeof value.insertedCommentId === "string"
    )
  ) {
    return null;
  }
  return {
    kind: "merge",
    source,
    survivor,
    allSourceVoteSubs,
    allSourceVotes,
    copiedTargetVoteSubs,
    allSourceSubscriptionSubs,
    allSourceSubscriptions,
    copiedTargetSubscriptionSubs,
    copiedTargetReporterSubs,
    movedCommentIds,
    movedCaptureIds,
    insertedCommentId: (value.insertedCommentId as string | null | undefined) ?? null,
  };
}

async function lockItems(tx: DbTransaction, ids: string[]): Promise<ReportItem[]> {
  return tx
    .select()
    .from(schema.feedbackItems)
    .where(inArray(schema.feedbackItems.id, ids))
    .orderBy(asc(schema.feedbackItems.id))
    .for("update");
}

async function appendAudit(
  tx: DbTransaction,
  input: {
    itemId: string;
    actor: string;
    action: string;
    fromState: ItemAuditState | MergeAuditState;
    toState: ItemAuditState | MergeAuditState;
    field: string;
    oldValue?: unknown;
    newValue?: unknown;
    reason?: string | null;
    reversesAuditId?: bigint | null;
  },
): Promise<bigint> {
  const [row] = await tx
    .insert(schema.feedbackAudit)
    .values({
      itemId: input.itemId,
      actor: input.actor,
      action: input.action,
      fromState: input.fromState,
      toState: input.toState,
      field: input.field,
      oldValue: input.oldValue ?? null,
      newValue: input.newValue ?? null,
      reason: input.reason ?? null,
      reversesAuditId: input.reversesAuditId ?? null,
    })
    .returning({ id: schema.feedbackAudit.id });
  if (!row) throw new Error("Feedback audit insert did not return an id.");
  return row.id;
}

async function hasActiveNewerMutation(
  tx: DbTransaction,
  itemIds: string[],
  auditId: bigint,
  ignoredActions: ReadonlySet<string> = new Set(),
): Promise<boolean> {
  const entries = await tx
    .select({
      id: schema.feedbackAudit.id,
      action: schema.feedbackAudit.action,
      reversesAuditId: schema.feedbackAudit.reversesAuditId,
    })
    .from(schema.feedbackAudit)
    .where(
      and(
        inArray(schema.feedbackAudit.itemId, itemIds),
        sql`${schema.feedbackAudit.id} > ${auditId}`,
      ),
    );
  const reversed = new Set(
    entries
      .map((entry) => entry.reversesAuditId)
      .filter((id): id is bigint => id !== null)
      .map(String),
  );
  return entries.some(
    (entry) =>
      entry.reversesAuditId === null &&
      entry.action !== "undo" &&
      entry.action !== "github_backlink_posted" &&
      // Evidence purge destroys attachment metadata, not triage state; it never
      // participates in item snapshots and must not block undoing earlier
      // triage actions.
      entry.action !== "evidence_purged" &&
      !ignoredActions.has(entry.action) &&
      !reversed.has(String(entry.id)),
  );
}

async function notificationAudience(
  tx: DbTransaction,
  itemId: string,
  kind: ReportNotificationKind,
): Promise<string[]> {
  if (kind === "needs_info") {
    const reporters = await tx
      .select({ sub: schema.feedbackReporters.authentikSub })
      .from(schema.feedbackReporters)
      .where(eq(schema.feedbackReporters.itemId, itemId));
    return [...new Set(reporters.map(({ sub }) => sub))];
  }
  const subscriptions = await tx
    .select({ sub: schema.feedbackSubscriptions.authentikSub })
    .from(schema.feedbackSubscriptions)
    .where(eq(schema.feedbackSubscriptions.itemId, itemId));
  return [...new Set(subscriptions.map(({ sub }) => sub))];
}

async function enqueueNotifications(
  tx: DbTransaction,
  itemId: string,
  kind: ReportNotificationKind,
  message: string,
): Promise<string[]> {
  const audience = await notificationAudience(tx, itemId, kind);
  if (audience.length === 0) return [];
  const players = await tx
    .select({ id: schema.players.id, sub: schema.players.authentikSub })
    .from(schema.players)
    .where(inArray(schema.players.authentikSub, audience));
  const playerBySub = new Map(players.map((player) => [player.sub, player.id]));
  const rows = await tx
    .insert(schema.feedbackNotifications)
    .values(
      audience.map((recipientAuthentikSub) => ({
        itemId,
        recipientAuthentikSub,
        recipientPlayerId: playerBySub.get(recipientAuthentikSub) ?? null,
        kind,
        message,
      })),
    )
    .returning({ id: schema.feedbackNotifications.id });
  return rows.map(({ id }) => id);
}

async function removeNotifications(
  tx: DbTransaction,
  itemId: string,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  const now = new Date();
  await tx
    .update(schema.feedbackNotifications)
    .set({ revokedAt: now, revokedReason: "The staff action that created this notice was undone." })
    .where(
      and(
        eq(schema.feedbackNotifications.itemId, itemId),
        inArray(schema.feedbackNotifications.id, ids),
      ),
    );
}

async function restoreItem(
  tx: DbTransaction,
  current: ReportItem,
  before: ItemSnapshot,
  actorPlayerId: string,
  restoreOccurrenceCount = false,
): Promise<ReportItem> {
  const [restored] = await tx
    .update(schema.feedbackItems)
    .set({
      status: before.status,
      visibility: before.visibility,
      linkedIssueNumber: before.linkedIssueNumber,
      linkedIssueNodeId: before.linkedIssueNodeId,
      mergedIntoId: before.mergedIntoId,
      ...(restoreOccurrenceCount ? { occurrenceCount: before.occurrenceCount } : {}),
      // voteCount is trigger-owned. Merge undo restores votes separately; no
      // other admin mutation changes this derived value.
      declineReason: before.declineReason,
      githubSyncMode: before.githubSyncMode,
      statusSource: before.statusSource,
      shippedAt: before.shippedAt ? new Date(before.shippedAt) : null,
      updatedBy: actorPlayerId,
      updatedAt: nextMutationTime(current),
    })
    .where(eq(schema.feedbackItems.id, current.id))
    .returning();
  if (!restored) throw new Error("Feedback item disappeared during undo.");
  return restored;
}

export function createReportTriageService(db: Db): ReportTriageService {
  const transition = async (input: {
    id: string;
    actorPlayerId: string;
    action: "approve" | "needs_info" | "dismiss" | "status_shipped" | "status_declined";
    nextStatus: "triaged" | "shipped" | "declined";
    reason?: string;
    notificationKind?: ReportNotificationKind;
  }): Promise<ReportMutationResult> => {
    const reason = cleanReason(input.reason ?? "");
    if (
      (input.action === "needs_info" ||
        input.action === "dismiss" ||
        input.action === "status_declined") &&
      !reason
    ) {
      return failure(400, "Reason required", "This action requires a reason for the player.");
    }
    return db.transaction(async (tx) => {
      const [row] = await lockItems(tx, [input.id]);
      if (!row) return failure(404, "Report not found", "No such player report.");
      if (!ACTIVE_STATUSES.has(row.status)) {
        return failure(409, "Report changed", `A ${row.status} report cannot take this action.`);
      }
      if (input.action === "approve" && row.status !== "new") {
        return failure(409, "Already triaged", "Only a new report can be approved.");
      }
      const nextStatus =
        input.action === "needs_info" && row.status === "linked" ? "linked" : input.nextStatus;
      const manualOverride =
        input.action === "status_shipped" ||
        input.action === "status_declined" ||
        (input.action === "dismiss" && row.linkedIssueNumber !== null);
      const mutationAt = nextMutationTime(row);
      const before: ItemAuditState = { kind: "item", item: snapshot(row) };
      const [updated] = await tx
        .update(schema.feedbackItems)
        .set({
          status: nextStatus,
          visibility: input.action === "dismiss" ? "staff" : row.visibility,
          declineReason: nextStatus === "declined" ? reason : null,
          githubSyncMode: manualOverride ? "manual" : row.githubSyncMode,
          statusSource: "platform",
          shippedAt: nextStatus === "shipped" ? (row.shippedAt ?? mutationAt) : null,
          updatedBy: input.actorPlayerId,
          updatedAt: mutationAt,
        })
        .where(eq(schema.feedbackItems.id, row.id))
        .returning();
      if (!updated) throw new Error("Feedback item disappeared during transition.");
      const notificationIds = input.notificationKind
        ? await enqueueNotifications(
            tx,
            row.id,
            input.notificationKind,
            reason || "Your report has shipped.",
          )
        : [];
      const after: ItemAuditState = {
        kind: "item",
        item: snapshot(updated),
        notificationIds,
      };
      const auditId = await appendAudit(tx, {
        itemId: row.id,
        actor: input.actorPlayerId,
        action: input.action,
        fromState: before,
        toState: after,
        field: "status",
        oldValue: row.status,
        newValue: nextStatus,
        reason: reason || null,
      });
      return { ok: true, item: updated, auditId };
    });
  };

  const linkWith = async (
    id: string,
    actorPlayerId: string,
    intent: GitHubLinkIntent,
    resolveIssue: (item: ReportItem) => Promise<LinkedIssueInput>,
  ): Promise<ReportMutationResult> => {
    return db.transaction(async (tx) => {
      const [row] = await lockItems(tx, [id]);
      if (!row) return failure(404, "Report not found", "No such player report.");
      if (row.status !== "new" && row.status !== "triaged") {
        return failure(409, "Report changed", `A ${row.status} report cannot be linked.`);
      }
      if (
        intent.linkKind === "existing" &&
        (!Number.isSafeInteger(intent.issueNumber) ||
          intent.issueNumber < 1 ||
          intent.issueNumber > MAX_GITHUB_ISSUE_NUMBER)
      ) {
        return failure(400, "Invalid issue", "Choose a valid positive GitHub issue number.");
      }

      if (intent.linkKind === "existing") {
        // Different report rows do not conflict, so serialize their idempotent
        // comment check with a transaction-scoped issue lock shared by all API
        // replicas. This makes the first link add one marker and N:1 links add 0.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(${GITHUB_ISSUE_LOCK_NAMESPACE}, ${intent.issueNumber})`,
        );
      }

      const createdAudits = await tx
        .select({ newValue: schema.feedbackAudit.newValue })
        .from(schema.feedbackAudit)
        .where(
          and(
            eq(schema.feedbackAudit.itemId, row.id),
            eq(schema.feedbackAudit.action, "link_github_created"),
          ),
        );
      const retainedNumbers = createdAudits
        .map(({ newValue }) =>
          isRecord(newValue) && Number.isSafeInteger(newValue.issueNumber)
            ? (newValue.issueNumber as number)
            : null,
        )
        .filter((number): number is number => number !== null);
      if (createdAudits.length > 0 && retainedNumbers.length !== createdAudits.length) {
        return failure(
          409,
          "Canonical issue history invalid",
          "The retained issue cannot be proven from the append-only audit history.",
        );
      }
      const retainedIssueNumber = retainedNumbers[0] ?? null;
      if (intent.linkKind === "created" && retainedIssueNumber !== null) {
        return failure(
          409,
          "Canonical issue already exists",
          `Undo retained GitHub issue #${retainedIssueNumber}. Relink it instead of creating another.`,
        );
      }
      if (
        intent.linkKind === "existing" &&
        retainedIssueNumber !== null &&
        intent.issueNumber !== retainedIssueNumber
      ) {
        return failure(
          409,
          "Canonical issue already exists",
          `Undo retained GitHub issue #${retainedIssueNumber}. Relink that exact issue instead.`,
        );
      }

      // Keep the row lock while the staff-only bridge resolves/creates the
      // canonical issue. A double-click or concurrent status change waits and
      // then observes `linked`, so it cannot create a second issue first.
      const issue = await resolveIssue(row);
      if (
        !Number.isSafeInteger(issue.number) ||
        issue.number < 1 ||
        issue.number > MAX_GITHUB_ISSUE_NUMBER ||
        !issue.nodeId.trim()
      ) {
        return failure(400, "Invalid issue", "GitHub returned an invalid issue identity.");
      }
      if (
        (issue.linkKind ?? "existing") !== intent.linkKind ||
        (intent.linkKind === "existing" && issue.number !== intent.issueNumber)
      ) {
        return failure(409, "Issue changed", "GitHub did not return the intended canonical issue.");
      }
      const github: GitHubAuditState = {
        linkKind: issue.linkKind ?? "existing",
        issueNumber: issue.number,
        nodeId: issue.nodeId,
        backlinkPosted:
          issue.linkKind === "created"
            ? issue.backlinkPosted === true
            : issue.backlinkPosted !== false,
      };
      const [storedIssue] = await tx
        .select()
        .from(schema.feedbackGithubIssueStates)
        .where(eq(schema.feedbackGithubIssueStates.issueNumber, issue.number))
        .limit(1)
        .for("update");
      if (storedIssue && storedIssue.issueNodeId !== issue.nodeId) {
        return failure(
          409,
          "Issue identity conflict",
          "The webhook projection and GitHub lookup disagree about this issue identity.",
        );
      }
      const projectedStatus =
        storedIssue?.mappedStatus === "linked" ||
        storedIssue?.mappedStatus === "shipped" ||
        storedIssue?.mappedStatus === "declined"
          ? storedIssue.mappedStatus
          : null;
      const finalStatus = projectedStatus ?? "linked";
      const mutationAt = nextMutationTime(row);
      const before: ItemAuditState = { kind: "item", item: snapshot(row) };
      const [updated] = await tx
        .update(schema.feedbackItems)
        .set({
          status: finalStatus,
          linkedIssueNumber: issue.number,
          linkedIssueNodeId: issue.nodeId,
          githubSyncMode: "follow",
          statusSource: projectedStatus ? "github" : "platform",
          declineReason:
            finalStatus === "declined"
              ? storedIssue?.mappedReason || "Staff marked this request as declined."
              : null,
          shippedAt: finalStatus === "shipped" ? storedIssue?.issueUpdatedAt : null,
          updatedBy: actorPlayerId,
          updatedAt: mutationAt,
        })
        .where(eq(schema.feedbackItems.id, row.id))
        .returning();
      if (!updated) throw new Error("Feedback item disappeared while linking.");
      const notificationIds =
        finalStatus === "shipped" || finalStatus === "declined"
          ? await enqueueNotifications(
              tx,
              row.id,
              finalStatus,
              finalStatus === "shipped"
                ? "A report or request you follow has shipped. Thank you for helping improve the world."
                : storedIssue?.mappedReason || "Staff marked this request as declined.",
            )
          : [];
      const after: ItemAuditState = {
        kind: "item",
        item: snapshot(updated),
        notificationIds,
        github,
      };
      const auditId = await appendAudit(tx, {
        itemId: row.id,
        actor: actorPlayerId,
        action: github.linkKind === "created" ? "link_github_created" : "link_github_existing",
        fromState: before,
        toState: after,
        field: "linkedIssue",
        oldValue: null,
        newValue: github,
      });
      return { ok: true, item: updated, auditId };
    });
  };

  return {
    async listReports(options = {}) {
      const statusFilter = options.status ?? "active";
      const sort: ReportListSort =
        options.sort === "votes" || options.sort === "occurrences" ? options.sort : "newest";
      const requestedLimit = boundedInteger(
        options.limit,
        DEFAULT_REPORT_LIST_LIMIT,
        MAX_REPORT_LIST_LIMIT,
      );
      const limit = requestedLimit === 50 || requestedLimit === 100 ? requestedLimit : 25;
      const requestedOffset = boundedInteger(options.offset, 0, 1_000_000);
      const where = and(
        statusFilter === "active"
          ? inArray(schema.feedbackItems.status, ACTIVE_STATUS_VALUES)
          : statusFilter === "all"
            ? undefined
            : eq(schema.feedbackItems.status, statusFilter),
        options.type ? eq(schema.feedbackItems.type, options.type) : undefined,
      );
      const [totals] = await db
        .select({ total: sql<number>`count(*)::int` })
        .from(schema.feedbackItems)
        .where(where);
      const total = totals?.total ?? 0;
      const lastPageOffset = total === 0 ? 0 : Math.floor((total - 1) / limit) * limit;
      const offset = Math.min(Math.floor(requestedOffset / limit) * limit, lastPageOffset);
      const items = await db
        .select()
        .from(schema.feedbackItems)
        .where(where)
        .orderBy(
          ...(sort === "votes"
            ? [desc(schema.feedbackItems.voteCount)]
            : sort === "occurrences"
              ? [desc(schema.feedbackItems.occurrenceCount)]
              : []),
          desc(schema.feedbackItems.createdAt),
          desc(schema.feedbackItems.id),
        )
        .limit(limit)
        .offset(offset);
      const issueNumbers = [
        ...new Set(
          items
            .map((item) => item.linkedIssueNumber)
            .filter((value): value is number => value !== null),
        ),
      ];
      const clusterRows = issueNumbers.length
        ? await db
            .select({
              issueNumber: schema.feedbackItems.linkedIssueNumber,
              reportCount: sql<number>`count(*)::int`,
              occurrenceCount: sql<number>`sum(${schema.feedbackItems.occurrenceCount})::int`,
            })
            .from(schema.feedbackItems)
            .where(inArray(schema.feedbackItems.linkedIssueNumber, issueNumbers))
            .groupBy(schema.feedbackItems.linkedIssueNumber)
        : [];
      return {
        items: items.map((item) => ({
          ...item,
          linkedIssueCluster:
            clusterSummary(clusterRows, item.linkedIssueNumber) ??
            (item.linkedIssueNumber === null
              ? null
              : { reportCount: 1, occurrenceCount: item.occurrenceCount }),
        })),
        total,
        limit,
        offset,
      };
    },

    async getReport(id) {
      const [item] = await db
        .select()
        .from(schema.feedbackItems)
        .where(eq(schema.feedbackItems.id, id))
        .limit(1);
      if (!item) return null;
      const [
        comments,
        reporters,
        audit,
        captures,
        roadmapRows,
        assetRequestRows,
        assetReviews,
        assetHandoffs,
        clusterRows,
        candidateRows,
        mergeSurvivorRows,
      ] = await Promise.all([
        db
          .select()
          .from(schema.feedbackComments)
          .where(eq(schema.feedbackComments.itemId, id))
          .orderBy(asc(schema.feedbackComments.createdAt)),
        db
          .select()
          .from(schema.feedbackReporters)
          .where(eq(schema.feedbackReporters.itemId, id))
          .orderBy(asc(schema.feedbackReporters.createdAt)),
        db
          .select()
          .from(schema.feedbackAudit)
          .where(eq(schema.feedbackAudit.itemId, id))
          .orderBy(desc(schema.feedbackAudit.createdAt)),
        db
          .select()
          .from(schema.feedbackCaptures)
          .where(eq(schema.feedbackCaptures.itemId, id))
          .orderBy(desc(schema.feedbackCaptures.createdAt)),
        db
          .select()
          .from(schema.feedbackRoadmapEntries)
          .where(eq(schema.feedbackRoadmapEntries.itemId, id))
          .limit(1),
        db
          .select()
          .from(schema.feedbackAssetRequests)
          .where(eq(schema.feedbackAssetRequests.itemId, id))
          .limit(1),
        db
          .select()
          .from(schema.feedbackAssetLicenseReviews)
          .where(eq(schema.feedbackAssetLicenseReviews.itemId, id))
          .orderBy(desc(schema.feedbackAssetLicenseReviews.id)),
        db
          .select()
          .from(schema.feedbackAssetHandoffs)
          .where(eq(schema.feedbackAssetHandoffs.itemId, id))
          .orderBy(desc(schema.feedbackAssetHandoffs.createdAt)),
        item.linkedIssueNumber === null
          ? Promise.resolve([])
          : db
              .select({
                issueNumber: schema.feedbackItems.linkedIssueNumber,
                reportCount: sql<number>`count(*)::int`,
                occurrenceCount: sql<number>`sum(${schema.feedbackItems.occurrenceCount})::int`,
              })
              .from(schema.feedbackItems)
              .where(eq(schema.feedbackItems.linkedIssueNumber, item.linkedIssueNumber))
              .groupBy(schema.feedbackItems.linkedIssueNumber),
        item.status !== "new" && item.status !== "triaged"
          ? Promise.resolve([])
          : db
              .select()
              .from(schema.feedbackItems)
              .where(
                and(
                  ne(schema.feedbackItems.id, item.id),
                  eq(schema.feedbackItems.type, item.type),
                  inArray(schema.feedbackItems.status, ACTIVE_STATUS_VALUES),
                ),
              )
              .orderBy(
                asc(
                  sql<number>`case when ${schema.feedbackItems.fingerprint} = ${item.fingerprint ?? ""} then 0 else 1 end`,
                ),
                desc(schema.feedbackItems.createdAt),
              )
              .limit(100),
        item.mergedIntoId === null
          ? Promise.resolve([])
          : db
              .select()
              .from(schema.feedbackItems)
              .where(eq(schema.feedbackItems.id, item.mergedIntoId))
              .limit(1),
      ]);
      const attachments = captures.length
        ? await db
            .select()
            .from(schema.feedbackAttachments)
            .where(
              inArray(
                schema.feedbackAttachments.captureId,
                captures.map((capture) => capture.id),
              ),
            )
            .orderBy(desc(schema.feedbackAttachments.createdAt))
        : [];
      return {
        item,
        linkedIssueCluster:
          clusterSummary(clusterRows, item.linkedIssueNumber) ??
          (item.linkedIssueNumber === null
            ? null
            : { reportCount: 1, occurrenceCount: item.occurrenceCount }),
        mergeCandidates: candidateRows
          .map((candidate) => ({
            ...mergeCandidate(item, candidate),
            createdAt: candidate.createdAt,
          }))
          .sort((left, right) => right.score - left.score || +right.createdAt - +left.createdAt)
          .slice(0, MAX_MERGE_CANDIDATES)
          .map(({ candidate }) => candidate),
        mergeSurvivor: mergeSurvivorRows[0] ?? null,
        comments,
        reporters,
        audit,
        captures,
        attachments,
        roadmap: roadmapRows[0] ?? null,
        assetRequest: assetRequestRows[0] ?? null,
        assetReviews,
        assetHandoffs,
      };
    },

    approve(id, actorPlayerId) {
      return transition({
        id,
        actorPlayerId,
        action: "approve",
        nextStatus: "triaged",
      });
    },

    needsInfo(id, actorPlayerId, reason) {
      return transition({
        id,
        actorPlayerId,
        action: "needs_info",
        nextStatus: "triaged",
        reason,
        notificationKind: "needs_info",
      });
    },

    dismiss(id, actorPlayerId, reason) {
      return transition({
        id,
        actorPlayerId,
        action: "dismiss",
        nextStatus: "declined",
        reason,
        notificationKind: "declined",
      });
    },

    setStatus(id, actorPlayerId, status, reason) {
      return transition({
        id,
        actorPlayerId,
        action: status === "shipped" ? "status_shipped" : "status_declined",
        nextStatus: status,
        reason,
        notificationKind: status,
      });
    },

    async resumeGitHubSync(id, actorPlayerId) {
      return db.transaction(async (tx) => {
        const [row] = await lockItems(tx, [id]);
        if (!row) return failure(404, "Report not found", "No such player report.");
        if (!row.linkedIssueNumber || !row.linkedIssueNodeId || row.status === "duplicate") {
          return failure(409, "Report not linked", "Only a linked report can resume GitHub sync.");
        }
        if (row.githubSyncMode !== "manual") {
          return failure(
            409,
            "GitHub sync already active",
            "This report is already following its verified GitHub projection.",
          );
        }
        const [projection] = await tx
          .select()
          .from(schema.feedbackGithubIssueStates)
          .where(
            and(
              eq(schema.feedbackGithubIssueStates.issueNumber, row.linkedIssueNumber),
              eq(schema.feedbackGithubIssueStates.issueNodeId, row.linkedIssueNodeId),
            ),
          )
          .limit(1)
          .for("update");
        if (
          !projection ||
          (projection.mappedStatus !== "linked" &&
            projection.mappedStatus !== "shipped" &&
            projection.mappedStatus !== "declined")
        ) {
          return failure(
            409,
            "GitHub state unavailable",
            "A conflict-free webhook projection is required before sync can resume.",
          );
        }
        const before: ItemAuditState = { kind: "item", item: snapshot(row) };
        const mutationAt = nextMutationTime(row);
        const [updated] = await tx
          .update(schema.feedbackItems)
          .set({
            status: projection.mappedStatus,
            githubSyncMode: "follow",
            statusSource: "github",
            declineReason:
              projection.mappedStatus === "declined"
                ? projection.mappedReason || "Staff marked this request as declined."
                : null,
            shippedAt: projection.mappedStatus === "shipped" ? projection.issueUpdatedAt : null,
            updatedBy: actorPlayerId,
            updatedAt: mutationAt,
          })
          .where(eq(schema.feedbackItems.id, row.id))
          .returning();
        if (!updated) throw new Error("Feedback item disappeared while resuming GitHub sync.");
        const notification =
          row.status !== updated.status && updated.status === "shipped"
            ? {
                kind: "shipped" as const,
                message:
                  "A report or request you follow has shipped. Thank you for helping improve the world.",
              }
            : row.status !== updated.status && updated.status === "declined"
              ? {
                  kind: "declined" as const,
                  message: updated.declineReason!,
                }
              : row.status !== updated.status &&
                  updated.status === "linked" &&
                  (row.status === "shipped" || row.status === "declined")
                ? {
                    kind: "reopened" as const,
                    message:
                      "A report or request you follow was reopened and is being tracked again.",
                  }
                : null;
        const notificationIds = notification
          ? await enqueueNotifications(tx, row.id, notification.kind, notification.message)
          : [];
        const after: ItemAuditState = {
          kind: "item",
          item: snapshot(updated),
          notificationIds,
        };
        const auditId = await appendAudit(tx, {
          itemId: row.id,
          actor: actorPlayerId,
          action: "github_sync_resumed",
          fromState: before,
          toState: after,
          field: "githubSyncMode",
          oldValue: row.githubSyncMode,
          newValue: "follow",
          reason: "Applied the latest verified GitHub issue projection.",
        });
        return { ok: true, item: updated, auditId };
      });
    },

    async linkGitHub(id, actorPlayerId, issue) {
      const intent: GitHubLinkIntent =
        issue.linkKind === "created"
          ? { linkKind: "created" }
          : { linkKind: "existing", issueNumber: issue.number };
      return linkWith(id, actorPlayerId, intent, async () => issue);
    },

    linkGitHubWith(id, actorPlayerId, intent, resolveIssue) {
      return linkWith(id, actorPlayerId, intent, resolveIssue);
    },

    async repairGitHubBacklinkWith(id, actorPlayerId, issueNumber, repair) {
      return db.transaction(async (tx) => {
        const [row] = await lockItems(tx, [id]);
        if (!row) return failure(404, "Report not found", "No such player report.");
        if (row.linkedIssueNumber !== issueNumber || !row.linkedIssueNodeId) {
          return failure(409, "Report changed", "The report is no longer linked to that issue.");
        }
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(${GITHUB_ISSUE_LOCK_NAMESPACE}, ${issueNumber})`,
        );
        const completedAudits = await tx
          .select()
          .from(schema.feedbackAudit)
          .where(
            and(
              eq(schema.feedbackAudit.itemId, row.id),
              eq(schema.feedbackAudit.action, "github_backlink_posted"),
            ),
          );
        const completed = completedAudits.find(
          (entry) => isRecord(entry.newValue) && entry.newValue.issueNumber === issueNumber,
        );
        if (completed) return { ok: true, item: row, auditId: completed.id };

        const linkAudits = await tx
          .select({ action: schema.feedbackAudit.action, newValue: schema.feedbackAudit.newValue })
          .from(schema.feedbackAudit)
          .where(
            and(
              eq(schema.feedbackAudit.itemId, row.id),
              inArray(schema.feedbackAudit.action, ["link_github_created", "link_github_existing"]),
            ),
          );
        const backlinkKnownPresent = linkAudits.some(
          (entry) =>
            isRecord(entry.newValue) &&
            entry.newValue.issueNumber === issueNumber &&
            entry.newValue.backlinkPosted === true,
        );
        if (backlinkKnownPresent) {
          return failure(409, "No repair pending", "The canonical issue backlink is not pending.");
        }
        const pendingLink = linkAudits.find(
          (entry) =>
            isRecord(entry.newValue) &&
            entry.newValue.issueNumber === issueNumber &&
            entry.newValue.backlinkPosted === false,
        );
        if (!pendingLink) {
          return failure(409, "No repair pending", "The canonical issue backlink is not pending.");
        }

        // Serialize the GET-then-POST repair under the report row lock. This lock
        // is shared across API replicas, so concurrent staff retries cannot both
        // observe an absent marker and create duplicate bot comments.
        await repair();
        const state: ItemAuditState = {
          kind: "item",
          item: snapshot(row),
          github: {
            linkKind: pendingLink.action === "link_github_existing" ? "existing" : "created",
            issueNumber,
            nodeId: row.linkedIssueNodeId,
            backlinkPosted: true,
          },
        };
        const auditId = await appendAudit(tx, {
          itemId: row.id,
          actor: actorPlayerId,
          action: "github_backlink_posted",
          fromState: state,
          toState: state,
          field: "githubBacklink",
          oldValue: { issueNumber, posted: false },
          newValue: { issueNumber, posted: true },
        });
        return { ok: true, item: row, auditId };
      });
    },

    async mergeDuplicate(duplicateId, survivorId, actorPlayerId, rawReason) {
      const reason = cleanReason(rawReason);
      if (!reason) return failure(400, "Reason required", "A merge reason is required.");
      if (!survivorId || duplicateId === survivorId) {
        return failure(400, "Invalid survivor", "Choose a different surviving report.");
      }
      return db.transaction(async (tx) => {
        const rows = await lockItems(tx, [duplicateId, survivorId].sort());
        const source = rows.find((row) => row.id === duplicateId);
        const survivor = rows.find((row) => row.id === survivorId);
        if (!source || !survivor) {
          return failure(404, "Report not found", "The duplicate or survivor no longer exists.");
        }
        if (source.status !== "new" && source.status !== "triaged") {
          return failure(409, "Duplicate changed", `A ${source.status} report cannot be merged.`);
        }
        if (!ACTIVE_STATUSES.has(survivor.status)) {
          return failure(
            409,
            "Survivor changed",
            `A ${survivor.status} report cannot survive a merge.`,
          );
        }
        if (source.type !== survivor.type) {
          return failure(409, "Type mismatch", "Only reports of the same type can be merged.");
        }
        if (source.type === "asset") {
          const [reviewed] = await tx
            .select({ itemId: schema.feedbackAssetLicenseReviews.itemId })
            .from(schema.feedbackAssetLicenseReviews)
            .where(inArray(schema.feedbackAssetLicenseReviews.itemId, [source.id, survivor.id]))
            .limit(1);
          const [linkedOutput] = await tx
            .select({ itemId: schema.feedbackAssetOutputs.itemId })
            .from(schema.feedbackAssetOutputs)
            .where(inArray(schema.feedbackAssetOutputs.itemId, [source.id, survivor.id]))
            .limit(1);
          if (reviewed || linkedOutput) {
            return failure(
              409,
              "Asset lifecycle already started",
              "Supersede or finish the existing asset handoff before merging this request.",
            );
          }
        }

        const before: MergeAuditState = {
          kind: "merge",
          source: snapshot(source),
          survivor: snapshot(survivor),
        };

        const [
          sourceVotes,
          targetVotes,
          sourceSubscriptions,
          targetSubscriptions,
          sourceReporters,
          targetReporters,
          sourceComments,
          sourceCaptures,
        ] = await Promise.all([
          tx.select().from(schema.feedbackVotes).where(eq(schema.feedbackVotes.itemId, source.id)),
          tx
            .select({ sub: schema.feedbackVotes.authentikSub })
            .from(schema.feedbackVotes)
            .where(eq(schema.feedbackVotes.itemId, survivor.id)),
          tx
            .select()
            .from(schema.feedbackSubscriptions)
            .where(eq(schema.feedbackSubscriptions.itemId, source.id)),
          tx
            .select({ sub: schema.feedbackSubscriptions.authentikSub })
            .from(schema.feedbackSubscriptions)
            .where(eq(schema.feedbackSubscriptions.itemId, survivor.id)),
          tx
            .select()
            .from(schema.feedbackReporters)
            .where(eq(schema.feedbackReporters.itemId, source.id)),
          tx
            .select({ sub: schema.feedbackReporters.authentikSub })
            .from(schema.feedbackReporters)
            .where(eq(schema.feedbackReporters.itemId, survivor.id)),
          tx
            .select({ id: schema.feedbackComments.id })
            .from(schema.feedbackComments)
            .where(eq(schema.feedbackComments.itemId, source.id)),
          tx
            .select({ id: schema.feedbackCaptures.id })
            .from(schema.feedbackCaptures)
            .where(eq(schema.feedbackCaptures.itemId, source.id)),
        ]);

        const allSourceVoteSubs = sourceVotes.map(({ authentikSub }) => authentikSub);
        const allSourceVotes = sourceVotes.map((vote) => ({
          authentikSub: vote.authentikSub,
          segmentKey: vote.segmentKey,
          weightMilli: vote.weightMilli,
          policyVersion: vote.policyVersion,
          createdAt: vote.createdAt.toISOString(),
        }));
        const targetVoteSet = new Set(targetVotes.map(({ sub }) => sub));
        const copiedTargetVoteSubs = allSourceVoteSubs.filter((sub) => !targetVoteSet.has(sub));
        if (allSourceVoteSubs.length > 0) {
          await tx
            .insert(schema.feedbackVotes)
            .values(
              sourceVotes.map((vote) => ({
                itemId: survivor.id,
                authentikSub: vote.authentikSub,
                segmentKey: vote.segmentKey,
                weightMilli: vote.weightMilli,
                policyVersion: vote.policyVersion,
                createdAt: vote.createdAt,
              })),
            )
            .onConflictDoNothing();
          await tx.delete(schema.feedbackVotes).where(eq(schema.feedbackVotes.itemId, source.id));
        }

        const sourceSubscriptionSet = new Set(
          sourceSubscriptions.map(({ authentikSub }) => authentikSub),
        );
        for (const { authentikSub } of sourceVotes) sourceSubscriptionSet.add(authentikSub);
        for (const reporter of sourceReporters) sourceSubscriptionSet.add(reporter.authentikSub);
        sourceSubscriptionSet.add(source.reporterAuthentikSub);
        const allSourceSubscriptionSubs = [...sourceSubscriptionSet];
        const sourceSubscriptionBySub = new Map(
          sourceSubscriptions.map((subscription) => [subscription.authentikSub, subscription]),
        );
        const allSourceSubscriptions = allSourceSubscriptionSubs.map((authentikSub) => {
          const existing = sourceSubscriptionBySub.get(authentikSub);
          return {
            authentikSub,
            createdAt: (existing?.createdAt ?? source.createdAt).toISOString(),
          };
        });
        const targetSubscriptionSet = new Set(targetSubscriptions.map(({ sub }) => sub));
        const copiedTargetSubscriptionSubs = allSourceSubscriptionSubs.filter(
          (sub) => !targetSubscriptionSet.has(sub),
        );
        if (allSourceSubscriptionSubs.length > 0) {
          await tx
            .insert(schema.feedbackSubscriptions)
            .values(
              allSourceSubscriptions.map((subscription) => ({
                itemId: survivor.id,
                authentikSub: subscription.authentikSub,
                createdAt: new Date(subscription.createdAt),
              })),
            )
            .onConflictDoNothing();
          await tx
            .delete(schema.feedbackSubscriptions)
            .where(eq(schema.feedbackSubscriptions.itemId, source.id));
        }

        const reporterBySub = new Map(
          sourceReporters.map((reporter) => [reporter.authentikSub, reporter]),
        );
        if (!reporterBySub.has(source.reporterAuthentikSub)) {
          reporterBySub.set(source.reporterAuthentikSub, {
            itemId: source.id,
            authentikSub: source.reporterAuthentikSub,
            persona: source.persona,
            createdAt: source.createdAt,
          });
        }
        const targetReporterSet = new Set(targetReporters.map(({ sub }) => sub));
        const copiedTargetReporterSubs = [...reporterBySub.keys()].filter(
          (sub) => !targetReporterSet.has(sub),
        );
        if (reporterBySub.size > 0) {
          await tx
            .insert(schema.feedbackReporters)
            .values(
              [...reporterBySub.values()].map((reporter) => ({
                itemId: survivor.id,
                authentikSub: reporter.authentikSub,
                persona: reporter.persona,
                createdAt: reporter.createdAt,
              })),
            )
            .onConflictDoNothing();
        }

        const movedCommentIds = sourceComments.map(({ id }) => id);
        if (movedCommentIds.length > 0) {
          await tx
            .update(schema.feedbackComments)
            .set({ itemId: survivor.id })
            .where(inArray(schema.feedbackComments.id, movedCommentIds));
        }
        const movedCaptureIds = sourceCaptures.map(({ id }) => id);
        if (movedCaptureIds.length > 0) {
          await tx
            .update(schema.feedbackCaptures)
            .set({ itemId: survivor.id })
            .where(inArray(schema.feedbackCaptures.id, movedCaptureIds));
        }
        const [insertedComment] = await tx
          .insert(schema.feedbackComments)
          .values({
            itemId: survivor.id,
            sourceItemId: source.id,
            authorAuthentikSub: source.reporterAuthentikSub,
            persona: source.persona,
            body: `${source.title}\n\n${source.body}`,
          })
          .returning({ id: schema.feedbackComments.id });
        if (!insertedComment) throw new Error("Merge wording was not retained.");

        const mutationAt = nextMutationTime(source, survivor);
        await tx
          .update(schema.feedbackItems)
          .set({
            status: "duplicate",
            mergedIntoId: survivor.id,
            declineReason: null,
            updatedBy: actorPlayerId,
            updatedAt: mutationAt,
          })
          .where(eq(schema.feedbackItems.id, source.id));
        await tx
          .update(schema.feedbackItems)
          .set({
            occurrenceCount: survivor.occurrenceCount + source.occurrenceCount,
            updatedBy: actorPlayerId,
            updatedAt: mutationAt,
          })
          .where(eq(schema.feedbackItems.id, survivor.id));
        const afterRows = await tx
          .select()
          .from(schema.feedbackItems)
          .where(inArray(schema.feedbackItems.id, [source.id, survivor.id]));
        const afterSource = afterRows.find((row) => row.id === source.id);
        const afterSurvivor = afterRows.find((row) => row.id === survivor.id);
        if (!afterSource || !afterSurvivor) throw new Error("Merged feedback rows disappeared.");
        const after: MergeAuditState = {
          kind: "merge",
          source: snapshot(afterSource),
          survivor: snapshot(afterSurvivor),
          allSourceVoteSubs,
          allSourceVotes,
          copiedTargetVoteSubs,
          allSourceSubscriptionSubs,
          allSourceSubscriptions,
          copiedTargetSubscriptionSubs,
          copiedTargetReporterSubs,
          movedCommentIds,
          movedCaptureIds,
          insertedCommentId: insertedComment.id,
        };
        const auditId = await appendAudit(tx, {
          itemId: source.id,
          actor: actorPlayerId,
          action: "merge_duplicate",
          fromState: before,
          toState: after,
          field: "mergedIntoId",
          oldValue: null,
          newValue: survivor.id,
          reason,
        });
        return { ok: true, item: afterSource, auditId };
      });
    },

    async undo(itemId, auditId, actorPlayerId) {
      return db.transaction(async (tx) => {
        const [audit] = await tx
          .select()
          .from(schema.feedbackAudit)
          .where(and(eq(schema.feedbackAudit.id, auditId), eq(schema.feedbackAudit.itemId, itemId)))
          .limit(1);
        if (!audit) return failure(404, "Audit event not found", "No such report action.");
        if (!UNDOABLE_ACTIONS.has(audit.action) || audit.reversesAuditId !== null) {
          return failure(409, "Cannot undo", "This audit event is not an undoable staff action.");
        }

        const mergeBefore = mergeAuditState(audit.fromState);
        const mergeAfter = mergeAuditState(audit.toState);
        if (audit.action === "merge_duplicate") {
          if (!mergeBefore || !mergeAfter) {
            return failure(409, "Cannot undo", "The merge audit snapshot is incomplete.");
          }
          const rows = await lockItems(tx, [mergeAfter.source.id, mergeAfter.survivor.id].sort());
          const source = rows.find((row) => row.id === mergeAfter.source.id);
          const survivor = rows.find((row) => row.id === mergeAfter.survivor.id);
          if (!source || !survivor) {
            return failure(409, "Cannot undo", "A merged report no longer exists.");
          }
          const [existingReversal] = await tx
            .select({ id: schema.feedbackAudit.id })
            .from(schema.feedbackAudit)
            .where(eq(schema.feedbackAudit.reversesAuditId, audit.id))
            .limit(1);
          if (existingReversal)
            return failure(409, "Already undone", "That action was already undone.");
          if (
            await hasActiveNewerMutation(
              tx,
              [mergeAfter.source.id, mergeAfter.survivor.id],
              audit.id,
            )
          ) {
            return failure(
              409,
              "Newer changes exist",
              "Undo the newer report changes before undoing this merge.",
            );
          }
          if (
            !hasSnapshotState(source, mergeAfter.source) ||
            !hasSnapshotState(survivor, mergeAfter.survivor)
          ) {
            return failure(
              409,
              "Newer changes exist",
              "Undo the newer report changes before undoing this merge.",
            );
          }

          // Reactivate the source before restoring its votes. The database
          // trigger rejects votes on a hidden duplicate, and the item locks
          // keep this intermediate state invisible until the transaction ends.
          await restoreItem(tx, source, mergeBefore.source, actorPlayerId, true);

          const allSourceVoteSubs = mergeAfter.allSourceVoteSubs ?? [];
          const allSourceVotes = mergeAfter.allSourceVotes ?? [];
          if (allSourceVotes.length > 0 || allSourceVoteSubs.length > 0) {
            await tx
              .insert(schema.feedbackVotes)
              .values(
                allSourceVotes.length > 0
                  ? allSourceVotes.map((vote) => ({
                      itemId: source.id,
                      authentikSub: vote.authentikSub,
                      segmentKey: vote.segmentKey,
                      weightMilli: vote.weightMilli,
                      policyVersion: vote.policyVersion,
                      createdAt: new Date(vote.createdAt),
                    }))
                  : allSourceVoteSubs.map((authentikSub) => ({
                      itemId: source.id,
                      authentikSub,
                      segmentKey: "community",
                      weightMilli: 1000,
                      policyVersion: "segment-v1",
                    })),
              )
              .onConflictDoNothing();
          }
          const copiedTargetVoteSubs = mergeAfter.copiedTargetVoteSubs ?? [];
          if (copiedTargetVoteSubs.length > 0) {
            await tx
              .delete(schema.feedbackVotes)
              .where(
                and(
                  eq(schema.feedbackVotes.itemId, survivor.id),
                  inArray(schema.feedbackVotes.authentikSub, copiedTargetVoteSubs),
                ),
              );
          }

          const allSourceSubscriptionSubs = mergeAfter.allSourceSubscriptionSubs ?? [];
          const allSourceSubscriptions = mergeAfter.allSourceSubscriptions ?? [];
          if (allSourceSubscriptions.length > 0 || allSourceSubscriptionSubs.length > 0) {
            await tx
              .insert(schema.feedbackSubscriptions)
              .values(
                allSourceSubscriptions.length > 0
                  ? allSourceSubscriptions.map((subscription) => ({
                      itemId: source.id,
                      authentikSub: subscription.authentikSub,
                      createdAt: new Date(subscription.createdAt),
                    }))
                  : allSourceSubscriptionSubs.map((authentikSub) => ({
                      itemId: source.id,
                      authentikSub,
                    })),
              )
              .onConflictDoNothing();
          }
          const copiedTargetSubscriptionSubs = mergeAfter.copiedTargetSubscriptionSubs ?? [];
          if (copiedTargetSubscriptionSubs.length > 0) {
            await tx
              .delete(schema.feedbackSubscriptions)
              .where(
                and(
                  eq(schema.feedbackSubscriptions.itemId, survivor.id),
                  inArray(schema.feedbackSubscriptions.authentikSub, copiedTargetSubscriptionSubs),
                ),
              );
          }
          const copiedTargetReporterSubs = mergeAfter.copiedTargetReporterSubs ?? [];
          if (copiedTargetReporterSubs.length > 0) {
            await tx
              .delete(schema.feedbackReporters)
              .where(
                and(
                  eq(schema.feedbackReporters.itemId, survivor.id),
                  inArray(schema.feedbackReporters.authentikSub, copiedTargetReporterSubs),
                ),
              );
          }
          const movedCommentIds = mergeAfter.movedCommentIds ?? [];
          if (movedCommentIds.length > 0) {
            await tx
              .update(schema.feedbackComments)
              .set({ itemId: source.id })
              .where(inArray(schema.feedbackComments.id, movedCommentIds));
          }
          const movedCaptureIds = mergeAfter.movedCaptureIds ?? [];
          if (movedCaptureIds.length > 0) {
            await tx
              .update(schema.feedbackCaptures)
              .set({ itemId: source.id })
              .where(inArray(schema.feedbackCaptures.id, movedCaptureIds));
          }
          if (mergeAfter.insertedCommentId) {
            await tx
              .delete(schema.feedbackComments)
              .where(eq(schema.feedbackComments.id, mergeAfter.insertedCommentId));
          }

          const restoredSurvivor = await restoreItem(
            tx,
            survivor,
            mergeBefore.survivor,
            actorPlayerId,
            true,
          );
          const [restoredSource] = await tx
            .select()
            .from(schema.feedbackItems)
            .where(eq(schema.feedbackItems.id, source.id))
            .limit(1);
          if (!restoredSource) throw new Error("Feedback source disappeared during merge undo.");
          const compensated: MergeAuditState = {
            kind: "merge",
            source: snapshot(restoredSource),
            survivor: snapshot(restoredSurvivor),
          };
          const reversalId = await appendAudit(tx, {
            itemId: source.id,
            actor: actorPlayerId,
            action: "undo",
            fromState: mergeAfter,
            toState: compensated,
            field: audit.field ?? "mergedIntoId",
            oldValue: audit.newValue,
            newValue: audit.oldValue,
            reason: `Undo ${audit.action}`,
            reversesAuditId: audit.id,
          });
          return { ok: true, item: restoredSource, auditId: reversalId };
        }

        const before = itemAuditState(audit.fromState);
        const after = itemAuditState(audit.toState);
        if (!before || !after || before.item.id !== itemId || after.item.id !== itemId) {
          return failure(409, "Cannot undo", "The action audit snapshot is incomplete.");
        }
        const [current] = await lockItems(tx, [itemId]);
        if (!current) return failure(404, "Report not found", "The report no longer exists.");
        const [existingReversal] = await tx
          .select({ id: schema.feedbackAudit.id })
          .from(schema.feedbackAudit)
          .where(eq(schema.feedbackAudit.reversesAuditId, audit.id))
          .limit(1);
        if (existingReversal)
          return failure(409, "Already undone", "That action was already undone.");
        if (
          await hasActiveNewerMutation(tx, [itemId], audit.id, new Set(["occurrence_reported"]))
        ) {
          return failure(
            409,
            "Newer changes exist",
            "Undo the newer report changes before undoing this action.",
          );
        }
        if (!hasSnapshotState(current, after.item, { ignoreSignals: true })) {
          return failure(
            409,
            "Newer changes exist",
            "Undo the newer report changes before undoing this action.",
          );
        }
        await removeNotifications(tx, itemId, after.notificationIds ?? []);
        // A webhook received during a manual override updates the issue projection
        // without appending an item audit. Restoring `follow` here could therefore
        // strand this pre-override snapshot behind a newer GitHub state forever.
        // Keep linked overrides paused until the explicit Resume action applies the
        // latest verified projection and records that reconciliation.
        const restoreSnapshot =
          after.item.githubSyncMode === "manual" &&
          before.item.linkedIssueNumber !== null &&
          before.item.linkedIssueNodeId !== null
            ? { ...before.item, githubSyncMode: "manual" as const }
            : before.item;
        const restored = await restoreItem(tx, current, restoreSnapshot, actorPlayerId);
        const compensated: ItemAuditState = { kind: "item", item: snapshot(restored) };
        const reversalId = await appendAudit(tx, {
          itemId,
          actor: actorPlayerId,
          action: "undo",
          fromState: after,
          toState: compensated,
          field: audit.field ?? "state",
          oldValue: audit.newValue,
          newValue: audit.oldValue,
          reason: `Undo ${audit.action}`,
          reversesAuditId: audit.id,
        });
        return { ok: true, item: restored, auditId: reversalId };
      });
    },
  };
}
