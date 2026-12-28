import { and, asc, eq, inArray, schema, sql, type Db } from "@manytowns/db";
import type { SafeGitHubIssueWebhookProjection } from "./github-webhook.ts";

export type GitHubSyncOutcomeName = "processed" | "duplicate" | "stale" | "conflict";

export interface GitHubSyncOutcome {
  outcome: GitHubSyncOutcomeName;
  code: string;
  updatedItems: number;
  notifiedRecipients: number;
  manualItems: number;
  securityConflict: boolean;
}

export interface GitHubIssueSyncProcessor {
  process(projection: SafeGitHubIssueWebhookProjection): Promise<GitHubSyncOutcome>;
}

export interface GitHubSyncServiceOptions {
  repositoryFullName: string;
  now?: () => Date;
}

export interface StoredGitHubDelivery {
  deliveryId: string;
  payloadSha256: string;
}

export interface StoredGitHubIssueState {
  id: string | null;
  repositoryId: string;
  repositoryFullName: string;
  issueNumber: number;
  issueNodeId: string;
  issueState: "open" | "closed";
  stateReason: string | null;
  reservedLabels: string[];
  mappedStatus: "linked" | "shipped" | "declined" | null;
  mappedReason: string | null;
  mapVersion: string;
  issueUpdatedAt: Date;
  lastDeliveryId: string;
}

export interface StoredFeedbackItem {
  id: string;
  status: "new" | "triaged" | "linked" | "shipped" | "declined" | "duplicate";
  linkedIssueNumber: number | null;
  linkedIssueNodeId: string | null;
  githubSyncMode: "follow" | "manual";
  statusSource: "platform" | "github";
  declineReason: string | null;
  shippedAt: Date | null;
  updatedAt: Date;
}

export interface FeedbackItemSyncPatch {
  status: "linked" | "shipped" | "declined";
  statusSource: "github";
  declineReason: string | null;
  shippedAt: Date | null;
  updatedAt: Date;
  updatedBy: null;
}

export interface FeedbackNotificationInsert {
  itemId: string;
  recipientAuthentikSub: string;
  kind: "shipped" | "declined" | "reopened";
  message: string;
}

export interface FeedbackAuditInsert {
  itemId: string;
  actor: string;
  action: "github_status_sync";
  fromState: Record<string, unknown>;
  toState: Record<string, unknown>;
  field: "status";
  oldValue: Record<string, unknown>;
  newValue: Record<string, unknown>;
  reason: string | null;
}

export interface GitHubDeliveryInsert {
  deliveryId: string;
  payloadSha256: string;
  event: string;
  action: string | null;
  repositoryId: string | null;
  issueNumber: number | null;
  result: "processed" | "duplicate" | "ignored" | "stale" | "conflict";
  resultCode: string;
  receivedAt: Date;
  processedAt: Date;
}

export interface GitHubSyncTransaction {
  lock(key: string): Promise<void>;
  findDelivery(deliveryId: string): Promise<StoredGitHubDelivery | null>;
  findIssueState(repositoryId: string, issueNumber: number): Promise<StoredGitHubIssueState | null>;
  findIssueStateByNode(
    repositoryId: string,
    issueNodeId: string,
  ): Promise<StoredGitHubIssueState | null>;
  listIssueItems(issueNumber: number): Promise<StoredFeedbackItem[]>;
  saveIssueState(state: StoredGitHubIssueState): Promise<void>;
  updateItem(itemId: string, patch: FeedbackItemSyncPatch): Promise<void>;
  listSubscriberSubs(itemId: string): Promise<string[]>;
  insertNotifications(rows: FeedbackNotificationInsert[]): Promise<void>;
  insertAudit(row: FeedbackAuditInsert): Promise<void>;
  insertDelivery(row: GitHubDeliveryInsert): Promise<void>;
}

export interface GitHubSyncStore {
  transaction<T>(work: (tx: GitHubSyncTransaction) => Promise<T>): Promise<T>;
}

interface SafeProjectionState {
  issueState: "open" | "closed";
  stateReason: string | null;
  reservedLabels: string[];
  mappedStatus: "linked" | "shipped" | "declined" | null;
  mappedReason: string | null;
  mapVersion: string;
}

function compactOutcome(
  outcome: GitHubSyncOutcomeName,
  code: string,
  values: Partial<
    Pick<GitHubSyncOutcome, "updatedItems" | "notifiedRecipients" | "manualItems">
  > = {},
  securityConflict = false,
): GitHubSyncOutcome {
  return {
    outcome,
    code,
    updatedItems: values.updatedItems ?? 0,
    notifiedRecipients: values.notifiedRecipients ?? 0,
    manualItems: values.manualItems ?? 0,
    securityConflict,
  };
}

function normalizedReservedLabels(projection: SafeGitHubIssueWebhookProjection): string[] {
  return [
    ...projection.recognizedLabels.statusLabels,
    ...(projection.recognizedLabels.dispatch ? ["player:dispatch"] : []),
  ];
}

function projectionState(projection: SafeGitHubIssueWebhookProjection): SafeProjectionState {
  return {
    issueState: projection.issueState,
    stateReason: projection.issueStateReason,
    reservedLabels: normalizedReservedLabels(projection),
    mappedStatus: projection.mapping.ok ? projection.mapping.status : null,
    mappedReason: projection.mapping.ok ? projection.mapping.declineReason : null,
    mapVersion: String(projection.mapping.version),
  };
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameProjection(left: StoredGitHubIssueState, right: SafeProjectionState): boolean {
  return (
    left.issueState === right.issueState &&
    left.stateReason === right.stateReason &&
    sameStrings(left.reservedLabels, right.reservedLabels) &&
    left.mappedStatus === right.mappedStatus &&
    left.mappedReason === right.mappedReason &&
    left.mapVersion === right.mapVersion
  );
}

function itemState(item: StoredFeedbackItem | (StoredFeedbackItem & FeedbackItemSyncPatch)) {
  return {
    status: item.status,
    githubSyncMode: item.githubSyncMode,
    statusSource: item.statusSource,
    declineReason: item.declineReason,
    shippedAt: item.shippedAt?.toISOString() ?? null,
  };
}

function mutationTime(now: Date, item: StoredFeedbackItem): Date {
  return new Date(Math.max(now.getTime(), item.updatedAt.getTime() + 1));
}

function notificationFor(
  previous: StoredFeedbackItem["status"],
  next: "linked" | "shipped" | "declined",
  declineReason: string | null,
): Pick<FeedbackNotificationInsert, "kind" | "message"> | null {
  if (previous === next) return null;
  if (next === "shipped") {
    return {
      kind: "shipped",
      message:
        "A report or request you follow has shipped. Thank you for helping improve the world.",
    };
  }
  if (next === "declined") {
    return {
      kind: "declined",
      message: declineReason ?? "Staff marked this request as declined.",
    };
  }
  if (previous === "shipped" || previous === "declined") {
    return {
      kind: "reopened",
      message: "A report or request you follow was reopened and is being tracked again.",
    };
  }
  return null;
}

function itemPatch(
  item: StoredFeedbackItem,
  status: "linked" | "shipped" | "declined",
  declineReason: string | null,
  issueUpdatedAt: Date,
  now: Date,
): FeedbackItemSyncPatch {
  return {
    status,
    statusSource: "github",
    declineReason: status === "declined" ? declineReason : null,
    shippedAt:
      status === "shipped"
        ? item.status === "shipped" && item.shippedAt
          ? item.shippedAt
          : issueUpdatedAt
        : null,
    updatedAt: mutationTime(now, item),
    updatedBy: null,
  };
}

function needsItemUpdate(item: StoredFeedbackItem, patch: FeedbackItemSyncPatch): boolean {
  return (
    item.status !== patch.status ||
    item.statusSource !== patch.statusSource ||
    item.declineReason !== patch.declineReason ||
    item.shippedAt?.getTime() !== patch.shippedAt?.getTime()
  );
}

function deliveryRow(
  projection: SafeGitHubIssueWebhookProjection,
  now: Date,
  result: GitHubDeliveryInsert["result"],
  resultCode: string,
): GitHubDeliveryInsert {
  return {
    deliveryId: projection.deliveryId,
    payloadSha256: projection.payloadSha256,
    event: projection.event,
    action: projection.action,
    repositoryId: projection.repositoryId,
    issueNumber: projection.issueNumber,
    result,
    resultCode,
    receivedAt: now,
    processedAt: now,
  };
}

export function createGitHubSyncProcessor(
  store: GitHubSyncStore,
  options: GitHubSyncServiceOptions,
): GitHubIssueSyncProcessor {
  const now = options.now ?? (() => new Date());
  return {
    async process(projection) {
      return store.transaction(async (tx) => {
        await tx.lock(`github-delivery:${projection.deliveryId}`);
        const priorDelivery = await tx.findDelivery(projection.deliveryId);
        if (priorDelivery) {
          return priorDelivery.payloadSha256 === projection.payloadSha256
            ? compactOutcome("duplicate", "delivery_replay")
            : compactOutcome("conflict", "delivery_payload_mismatch", {}, true);
        }

        await tx.lock(`github-issue:${projection.repositoryId}:${projection.issueNumber}`);
        await tx.lock(`github-issue-node:${projection.repositoryId}:${projection.issueNodeId}`);
        const issueItems = await tx.listIssueItems(projection.issueNumber);
        const current = await tx.findIssueState(projection.repositoryId, projection.issueNumber);
        const nodeOwner = await tx.findIssueStateByNode(
          projection.repositoryId,
          projection.issueNodeId,
        );
        const processedAt = now();

        if (
          (current && current.issueNodeId !== projection.issueNodeId) ||
          (nodeOwner && nodeOwner.issueNumber !== projection.issueNumber)
        ) {
          await tx.insertDelivery(
            deliveryRow(projection, processedAt, "conflict", "issue_identity_conflict"),
          );
          return compactOutcome("conflict", "issue_identity_conflict");
        }

        const incomingAt = new Date(projection.issueUpdatedAt);
        const safeState = projectionState(projection);
        if (current) {
          const ordering = incomingAt.getTime() - current.issueUpdatedAt.getTime();
          if (ordering < 0) {
            await tx.insertDelivery(
              deliveryRow(projection, processedAt, "stale", "stale_issue_snapshot"),
            );
            return compactOutcome("stale", "stale_issue_snapshot");
          }
          if (ordering === 0) {
            const duplicate = sameProjection(current, safeState);
            await tx.insertDelivery(
              deliveryRow(
                projection,
                processedAt,
                duplicate ? "duplicate" : "conflict",
                duplicate ? "issue_snapshot_duplicate" : "equal_timestamp_conflict",
              ),
            );
            return duplicate
              ? compactOutcome("duplicate", "issue_snapshot_duplicate")
              : compactOutcome("conflict", "equal_timestamp_conflict");
          }
        }

        if (
          issueItems.some(
            (item) =>
              item.linkedIssueNodeId !== null && item.linkedIssueNodeId !== projection.issueNodeId,
          )
        ) {
          await tx.insertDelivery(
            deliveryRow(projection, processedAt, "conflict", "linked_issue_identity_conflict"),
          );
          return compactOutcome("conflict", "linked_issue_identity_conflict");
        }

        await tx.saveIssueState({
          id: current?.id ?? null,
          repositoryId: projection.repositoryId,
          repositoryFullName: options.repositoryFullName,
          issueNumber: projection.issueNumber,
          issueNodeId: projection.issueNodeId,
          ...safeState,
          issueUpdatedAt: incomingAt,
          lastDeliveryId: projection.deliveryId,
        });

        if (!projection.mapping.ok) {
          await tx.insertDelivery(
            deliveryRow(projection, processedAt, "conflict", projection.mapping.code),
          );
          return compactOutcome("conflict", projection.mapping.code);
        }

        const nodeMatched = issueItems.filter(
          (item) => item.linkedIssueNodeId === projection.issueNodeId,
        );
        const manualItems = nodeMatched.filter((item) => item.githubSyncMode === "manual").length;
        let updatedItems = 0;
        let notifiedRecipients = 0;
        for (const item of nodeMatched) {
          if (item.githubSyncMode !== "follow" || item.status === "duplicate") continue;
          const patch = itemPatch(
            item,
            projection.mapping.status,
            projection.mapping.declineReason,
            incomingAt,
            processedAt,
          );
          if (!needsItemUpdate(item, patch)) continue;

          const notification = notificationFor(item.status, patch.status, patch.declineReason);
          await tx.updateItem(item.id, patch);
          const after = { ...item, ...patch };
          await tx.insertAudit({
            itemId: item.id,
            actor: `github-webhook:${projection.deliveryId}`,
            action: "github_status_sync",
            fromState: { kind: "item", item: itemState(item) },
            toState: { kind: "item", item: itemState(after) },
            field: "status",
            oldValue: itemState(item),
            newValue: itemState(after),
            reason: patch.declineReason,
          });
          updatedItems += 1;

          if (notification) {
            const subscribers = [...new Set(await tx.listSubscriberSubs(item.id))];
            if (subscribers.length > 0) {
              await tx.insertNotifications(
                subscribers.map((recipientAuthentikSub) => ({
                  itemId: item.id,
                  recipientAuthentikSub,
                  ...notification,
                })),
              );
              notifiedRecipients += subscribers.length;
            }
          }
        }

        const resultCode = updatedItems > 0 ? "status_applied" : "projection_stored";
        await tx.insertDelivery(deliveryRow(projection, processedAt, "processed", resultCode));
        return compactOutcome("processed", resultCode, {
          updatedItems,
          notifiedRecipients,
          manualItems,
        });
      });
    },
  };
}

type DbTransaction = Parameters<Parameters<Db["transaction"]>[0]>[0];

function drizzleTransaction(tx: DbTransaction): GitHubSyncTransaction {
  return {
    async lock(key) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 27022026))`);
    },

    async findDelivery(deliveryId) {
      const [row] = await tx
        .select({
          deliveryId: schema.feedbackGithubDeliveries.deliveryId,
          payloadSha256: schema.feedbackGithubDeliveries.payloadSha256,
        })
        .from(schema.feedbackGithubDeliveries)
        .where(eq(schema.feedbackGithubDeliveries.deliveryId, deliveryId))
        .limit(1);
      return row ?? null;
    },

    async findIssueState(repositoryId, issueNumber) {
      const [row] = await tx
        .select()
        .from(schema.feedbackGithubIssueStates)
        .where(
          and(
            eq(schema.feedbackGithubIssueStates.repositoryId, repositoryId),
            eq(schema.feedbackGithubIssueStates.issueNumber, issueNumber),
          ),
        )
        .limit(1)
        .for("update");
      if (!row) return null;
      return {
        id: row.id,
        repositoryId: row.repositoryId,
        repositoryFullName: row.repositoryFullName,
        issueNumber: row.issueNumber,
        issueNodeId: row.issueNodeId,
        issueState: row.issueState as "open" | "closed",
        stateReason: row.stateReason,
        reservedLabels: row.reservedLabels,
        mappedStatus:
          row.mappedStatus === "linked" ||
          row.mappedStatus === "shipped" ||
          row.mappedStatus === "declined"
            ? row.mappedStatus
            : null,
        mappedReason: row.mappedReason,
        mapVersion: row.mapVersion,
        issueUpdatedAt: row.issueUpdatedAt,
        lastDeliveryId: row.lastDeliveryId,
      };
    },

    async findIssueStateByNode(repositoryId, issueNodeId) {
      const [row] = await tx
        .select()
        .from(schema.feedbackGithubIssueStates)
        .where(
          and(
            eq(schema.feedbackGithubIssueStates.repositoryId, repositoryId),
            eq(schema.feedbackGithubIssueStates.issueNodeId, issueNodeId),
          ),
        )
        .limit(1)
        .for("update");
      if (!row) return null;
      return {
        id: row.id,
        repositoryId: row.repositoryId,
        repositoryFullName: row.repositoryFullName,
        issueNumber: row.issueNumber,
        issueNodeId: row.issueNodeId,
        issueState: row.issueState as "open" | "closed",
        stateReason: row.stateReason,
        reservedLabels: row.reservedLabels,
        mappedStatus:
          row.mappedStatus === "linked" ||
          row.mappedStatus === "shipped" ||
          row.mappedStatus === "declined"
            ? row.mappedStatus
            : null,
        mappedReason: row.mappedReason,
        mapVersion: row.mapVersion,
        issueUpdatedAt: row.issueUpdatedAt,
        lastDeliveryId: row.lastDeliveryId,
      };
    },

    async listIssueItems(issueNumber) {
      return tx
        .select({
          id: schema.feedbackItems.id,
          status: schema.feedbackItems.status,
          linkedIssueNumber: schema.feedbackItems.linkedIssueNumber,
          linkedIssueNodeId: schema.feedbackItems.linkedIssueNodeId,
          githubSyncMode: schema.feedbackItems.githubSyncMode,
          statusSource: schema.feedbackItems.statusSource,
          declineReason: schema.feedbackItems.declineReason,
          shippedAt: schema.feedbackItems.shippedAt,
          updatedAt: schema.feedbackItems.updatedAt,
        })
        .from(schema.feedbackItems)
        .where(eq(schema.feedbackItems.linkedIssueNumber, issueNumber))
        .orderBy(asc(schema.feedbackItems.id))
        .for("update");
    },

    async saveIssueState(state) {
      const values = {
        repositoryId: state.repositoryId,
        repositoryFullName: state.repositoryFullName,
        issueNumber: state.issueNumber,
        issueNodeId: state.issueNodeId,
        issueState: state.issueState,
        stateReason: state.stateReason,
        reservedLabels: state.reservedLabels,
        mappedStatus: state.mappedStatus,
        mappedReason: state.mappedReason,
        mapVersion: state.mapVersion,
        issueUpdatedAt: state.issueUpdatedAt,
        lastDeliveryId: state.lastDeliveryId,
      };
      if (state.id) {
        await tx
          .update(schema.feedbackGithubIssueStates)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(schema.feedbackGithubIssueStates.id, state.id));
      } else {
        await tx.insert(schema.feedbackGithubIssueStates).values(values);
      }
    },

    async updateItem(itemId, patch) {
      await tx.update(schema.feedbackItems).set(patch).where(eq(schema.feedbackItems.id, itemId));
    },

    async listSubscriberSubs(itemId) {
      const rows = await tx
        .select({ sub: schema.feedbackSubscriptions.authentikSub })
        .from(schema.feedbackSubscriptions)
        .where(eq(schema.feedbackSubscriptions.itemId, itemId));
      return rows.map(({ sub }) => sub);
    },

    async insertNotifications(rows) {
      if (rows.length === 0) return;
      const players = await tx
        .select({ id: schema.players.id, sub: schema.players.authentikSub })
        .from(schema.players)
        .where(
          inArray(schema.players.authentikSub, [
            ...new Set(rows.map((row) => row.recipientAuthentikSub)),
          ]),
        );
      const playerBySub = new Map(players.map((player) => [player.sub, player.id]));
      await tx.insert(schema.feedbackNotifications).values(
        rows.map((row) => ({
          ...row,
          recipientPlayerId: playerBySub.get(row.recipientAuthentikSub) ?? null,
        })),
      );
    },

    async insertAudit(row) {
      await tx.insert(schema.feedbackAudit).values(row);
    },

    async insertDelivery(row) {
      await tx.insert(schema.feedbackGithubDeliveries).values(row);
    },
  };
}

export function createGitHubSyncService(
  db: Db,
  options: GitHubSyncServiceOptions,
): GitHubIssueSyncProcessor {
  return createGitHubSyncProcessor(
    {
      transaction: (work) => db.transaction((tx) => work(drizzleTransaction(tx))),
    },
    options,
  );
}
