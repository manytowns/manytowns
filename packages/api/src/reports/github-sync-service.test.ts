import { describe, expect, it } from "vitest";
import {
  createGitHubSyncProcessor,
  type FeedbackAuditInsert,
  type FeedbackItemSyncPatch,
  type FeedbackNotificationInsert,
  type GitHubDeliveryInsert,
  type GitHubSyncStore,
  type GitHubSyncTransaction,
  type StoredFeedbackItem,
  type StoredGitHubDelivery,
  type StoredGitHubIssueState,
} from "./github-sync-service.ts";
import type { SafeGitHubIssueWebhookProjection } from "./github-webhook.ts";
import { mapGitHubIssueStatus, recognizeGitHubLabels } from "./github-status-map.ts";

class FakeStore implements GitHubSyncStore, GitHubSyncTransaction {
  readonly deliveries = new Map<string, GitHubDeliveryInsert>();
  readonly issues = new Map<string, StoredGitHubIssueState>();
  readonly items: StoredFeedbackItem[] = [];
  readonly subscriptions = new Map<string, string[]>();
  readonly notifications: FeedbackNotificationInsert[] = [];
  readonly audits: FeedbackAuditInsert[] = [];
  readonly locks: string[] = [];

  transaction<T>(work: (tx: GitHubSyncTransaction) => Promise<T>): Promise<T> {
    return work(this);
  }

  async lock(key: string): Promise<void> {
    this.locks.push(key);
  }

  async findDelivery(deliveryId: string): Promise<StoredGitHubDelivery | null> {
    const row = this.deliveries.get(deliveryId);
    return row ? { deliveryId: row.deliveryId, payloadSha256: row.payloadSha256 } : null;
  }

  async findIssueState(
    repositoryId: string,
    issueNumber: number,
  ): Promise<StoredGitHubIssueState | null> {
    return this.issues.get(`${repositoryId}:${issueNumber}`) ?? null;
  }

  async findIssueStateByNode(
    repositoryId: string,
    issueNodeId: string,
  ): Promise<StoredGitHubIssueState | null> {
    return (
      [...this.issues.values()].find(
        (row) => row.repositoryId === repositoryId && row.issueNodeId === issueNodeId,
      ) ?? null
    );
  }

  async listIssueItems(issueNumber: number): Promise<StoredFeedbackItem[]> {
    return this.items
      .filter((item) => item.linkedIssueNumber === issueNumber)
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  async saveIssueState(state: StoredGitHubIssueState): Promise<void> {
    this.issues.set(`${state.repositoryId}:${state.issueNumber}`, {
      ...state,
      id: state.id ?? `state-${state.issueNumber}`,
      reservedLabels: [...state.reservedLabels],
    });
  }

  async updateItem(itemId: string, patch: FeedbackItemSyncPatch): Promise<void> {
    const item = this.items.find((candidate) => candidate.id === itemId);
    if (!item) throw new Error("missing fake item");
    Object.assign(item, patch);
  }

  async listSubscriberSubs(itemId: string): Promise<string[]> {
    return [...(this.subscriptions.get(itemId) ?? [])];
  }

  async insertNotifications(rows: FeedbackNotificationInsert[]): Promise<void> {
    this.notifications.push(...rows);
  }

  async insertAudit(row: FeedbackAuditInsert): Promise<void> {
    this.audits.push(row);
  }

  async insertDelivery(row: GitHubDeliveryInsert): Promise<void> {
    if (this.deliveries.has(row.deliveryId)) throw new Error("duplicate fake delivery");
    this.deliveries.set(row.deliveryId, row);
  }
}

interface ProjectionOptions {
  deliveryId?: string;
  payloadSha256?: string;
  issueNumber?: number;
  issueNodeId?: string;
  state?: "open" | "closed";
  stateReason?: "completed" | "not_planned" | "unknown" | null;
  updatedAt?: string;
  labels?: string[];
}

function projection(options: ProjectionOptions = {}): SafeGitHubIssueWebhookProjection {
  const issueState = options.state ?? "open";
  const issueStateReason = options.stateReason ?? null;
  const recognizedLabels = recognizeGitHubLabels(options.labels ?? []);
  return {
    deliveryId: options.deliveryId ?? "delivery-1",
    payloadSha256: options.payloadSha256 ?? "a".repeat(64),
    event: "issues",
    action: issueState === "open" ? "reopened" : "closed",
    installationId: "67890",
    repositoryId: "123456",
    issueNumber: options.issueNumber ?? 42,
    issueNodeId: options.issueNodeId ?? "I_kwDOPlayerReport42",
    issueState,
    issueStateReason,
    issueUpdatedAt: options.updatedAt ?? "2026-07-18T20:00:00.000Z",
    recognizedLabels,
    mapping: mapGitHubIssueStatus({
      state: issueState,
      stateReason: issueStateReason,
      recognizedLabels,
    }),
  };
}

function item(id: string, values: Partial<StoredFeedbackItem> = {}): StoredFeedbackItem {
  return {
    id,
    status: "linked",
    linkedIssueNumber: 42,
    linkedIssueNodeId: "I_kwDOPlayerReport42",
    githubSyncMode: "follow",
    statusSource: "platform",
    declineReason: null,
    shippedAt: null,
    updatedAt: new Date("2026-07-18T19:00:00.000Z"),
    ...values,
  };
}

function service(store: FakeStore) {
  return createGitHubSyncProcessor(store, {
    repositoryFullName: "example/game",
    now: () => new Date("2026-07-18T21:00:00.000Z"),
  });
}

describe("GitHub issue synchronization", () => {
  it("treats an exact delivery replay as a duplicate and a changed hash as a security conflict", async () => {
    const store = new FakeStore();
    const sync = service(store);
    const event = projection();

    await expect(sync.process(event)).resolves.toMatchObject({
      outcome: "processed",
      code: "projection_stored",
    });
    expect(store.locks).toEqual([
      "github-delivery:delivery-1",
      "github-issue:123456:42",
      "github-issue-node:123456:I_kwDOPlayerReport42",
    ]);
    await expect(sync.process(event)).resolves.toEqual({
      outcome: "duplicate",
      code: "delivery_replay",
      updatedItems: 0,
      notifiedRecipients: 0,
      manualItems: 0,
      securityConflict: false,
    });
    await expect(sync.process({ ...event, payloadSha256: "b".repeat(64) })).resolves.toMatchObject({
      outcome: "conflict",
      code: "delivery_payload_mismatch",
      securityConflict: true,
    });
    expect(store.deliveries).toHaveLength(1);
  });

  it("records older, equal-identical, and equal-conflicting snapshots without regressing state", async () => {
    const store = new FakeStore();
    const sync = service(store);
    await sync.process(projection());

    await expect(
      sync.process(
        projection({
          deliveryId: "delivery-stale",
          payloadSha256: "b".repeat(64),
          updatedAt: "2026-07-18T19:59:59.000Z",
        }),
      ),
    ).resolves.toMatchObject({ outcome: "stale", code: "stale_issue_snapshot" });
    await expect(
      sync.process(projection({ deliveryId: "delivery-equal", payloadSha256: "c".repeat(64) })),
    ).resolves.toMatchObject({ outcome: "duplicate", code: "issue_snapshot_duplicate" });
    await expect(
      sync.process(
        projection({
          deliveryId: "delivery-conflict",
          payloadSha256: "d".repeat(64),
          labels: ["player:shipped"],
        }),
      ),
    ).resolves.toMatchObject({ outcome: "conflict", code: "equal_timestamp_conflict" });

    expect(store.issues.get("123456:42")).toMatchObject({
      issueState: "open",
      reservedLabels: [],
      lastDeliveryId: "delivery-1",
    });
    expect([...store.deliveries.values()].map((row) => row.result)).toEqual([
      "processed",
      "stale",
      "duplicate",
      "conflict",
    ]);
  });

  it("fans a shipped status and notices to followers while preserving manual rows", async () => {
    const store = new FakeStore();
    store.items.push(item("follow"), item("manual", { githubSyncMode: "manual" }));
    store.subscriptions.set("follow", ["sub-a", "sub-a", "sub-b"]);
    store.subscriptions.set("manual", ["sub-c"]);

    const result = await service(store).process(
      projection({
        state: "closed",
        stateReason: "completed",
        updatedAt: "2026-07-18T20:30:00.000Z",
      }),
    );

    expect(result).toMatchObject({
      outcome: "processed",
      code: "status_applied",
      updatedItems: 1,
      notifiedRecipients: 2,
      manualItems: 1,
    });
    expect(store.items.find(({ id }) => id === "follow")).toMatchObject({
      status: "shipped",
      statusSource: "github",
      declineReason: null,
      shippedAt: new Date("2026-07-18T20:30:00.000Z"),
    });
    expect(store.items.find(({ id }) => id === "manual")).toMatchObject({
      status: "linked",
      statusSource: "platform",
    });
    expect(store.notifications).toHaveLength(2);
    expect(store.notifications.every(({ kind }) => kind === "shipped")).toBe(true);
    expect(store.audits).toHaveLength(1);
    expect(JSON.stringify(store.audits)).not.toContain("private");
  });

  it("reopens a terminal follower, clears shipped state, and notifies once", async () => {
    const store = new FakeStore();
    store.items.push(
      item("follow", {
        status: "shipped",
        statusSource: "github",
        shippedAt: new Date("2026-07-18T19:30:00.000Z"),
      }),
    );
    store.subscriptions.set("follow", ["sub-a"]);

    await expect(
      service(store).process(
        projection({
          state: "open",
          updatedAt: "2026-07-18T20:30:00.000Z",
        }),
      ),
    ).resolves.toMatchObject({ updatedItems: 1, notifiedRecipients: 1 });
    expect(store.items[0]).toMatchObject({
      status: "linked",
      statusSource: "github",
      declineReason: null,
      shippedAt: null,
    });
    expect(store.notifications).toEqual([
      expect.objectContaining({ kind: "reopened", recipientAuthentikSub: "sub-a" }),
    ]);
  });

  it("stores an ambiguous projection but does not mutate any linked report", async () => {
    const store = new FakeStore();
    store.items.push(item("follow"));
    const result = await service(store).process(
      projection({
        state: "closed",
        stateReason: null,
        labels: ["player:shipped", "player:declined"],
      }),
    );
    expect(result).toMatchObject({
      outcome: "conflict",
      code: "conflicting_status_labels",
      updatedItems: 0,
    });
    expect(store.items[0]?.status).toBe("linked");
    expect(store.issues.get("123456:42")).toMatchObject({
      mappedStatus: null,
      reservedLabels: ["player:shipped", "player:declined"],
    });
    expect(store.audits).toHaveLength(0);
    expect(store.notifications).toHaveLength(0);
  });

  it("fails closed when a linked row disagrees with the signed issue node identity", async () => {
    const store = new FakeStore();
    store.items.push(item("corrupt", { linkedIssueNodeId: "I_kwDODifferentIssue" }));
    await expect(service(store).process(projection())).resolves.toMatchObject({
      outcome: "conflict",
      code: "linked_issue_identity_conflict",
      updatedItems: 0,
    });
    expect(store.items[0]).toMatchObject({ status: "linked", statusSource: "platform" });
    expect(store.audits).toHaveLength(0);
    expect(store.notifications).toHaveLength(0);
  });
});
