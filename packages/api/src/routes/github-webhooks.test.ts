import { createHmac } from "node:crypto";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type {
  GitHubIssueSyncProcessor,
  GitHubSyncOutcome,
} from "../reports/github-sync-service.ts";
import type { SafeGitHubIssueWebhookProjection } from "../reports/github-webhook.ts";
import { registerGitHubWebhookRoutes } from "./github-webhooks.ts";

const SECRET = "phase-two-webhook-secret-with-enough-entropy";
const DELIVERY = "72d3162e-cc78-11e3-81ab-4c9367dc0958";
const apps: ReturnType<typeof Fastify>[] = [];

function signature(body: string): string {
  return `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
}

function issueBody(action = "closed"): string {
  return JSON.stringify({
    action,
    installation: { id: 67_890 },
    repository: { id: 123_456, full_name: "example/game" },
    issue: {
      number: 42,
      node_id: "I_kwDOPlayerReport42",
      state: "closed",
      state_reason: "completed",
      updated_at: "2026-07-18T20:21:22.123Z",
      labels: [{ name: "player:shipped" }, { name: "private-label" }],
      title: "private title",
      body: "private body",
    },
    sender: { login: "private-staff-login" },
  });
}

function webhookHeaders(body: string, event = "issues") {
  return {
    "content-type": "application/json",
    "x-hub-signature-256": signature(body),
    "x-github-delivery": DELIVERY,
    "x-github-event": event,
  };
}

async function build(
  outcome: GitHubSyncOutcome = {
    outcome: "processed",
    code: "status_applied",
    updatedItems: 2,
    notifiedRecipients: 3,
    manualItems: 1,
    securityConflict: false,
  },
) {
  const seen: SafeGitHubIssueWebhookProjection[] = [];
  const sync: GitHubIssueSyncProcessor = {
    async process(projection) {
      seen.push(projection);
      return outcome;
    },
  };
  const app = Fastify({ logger: false });
  apps.push(app);
  registerGitHubWebhookRoutes(app, {
    secret: SECRET,
    expected: {
      installationId: "67890",
      repositoryId: "123456",
      repositoryFullName: "example/game",
    },
    sync,
  });
  app.post<{ Body: { value?: unknown } }>("/normal-json", async (request) => ({
    isBuffer: Buffer.isBuffer(request.body),
    value: request.body.value,
  }));
  await app.ready();
  return { app, seen };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("GitHub webhook route", () => {
  it("accepts a signed ping without invoking issue synchronization", async () => {
    const { app, seen } = await build();
    const body = JSON.stringify({ zen: "Keep it logically awesome." });
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/github/player-reports",
      headers: webhookHeaders(body, "ping"),
      payload: body,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ outcome: "pong" });
    expect(seen).toHaveLength(0);
  });

  it("passes only the safe issue projection to the synchronizer", async () => {
    const { app, seen } = await build();
    const body = issueBody();
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/github/player-reports",
      headers: webhookHeaders(body),
      payload: body,
    });
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({
      outcome: "processed",
      code: "status_applied",
      updatedItems: 2,
      notifiedRecipients: 3,
      manualItems: 1,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      issueNumber: 42,
      recognizedLabels: { statusLabels: ["player:shipped"], dispatch: false },
    });
    const serialized = JSON.stringify(seen[0]);
    expect(serialized).not.toContain("private title");
    expect(serialized).not.toContain("private body");
    expect(serialized).not.toContain("private-label");
    expect(serialized).not.toContain("private-staff-login");
  });

  it("returns 409 only for a reused delivery id with different signed bytes", async () => {
    const { app } = await build({
      outcome: "conflict",
      code: "delivery_payload_mismatch",
      updatedItems: 0,
      notifiedRecipients: 0,
      manualItems: 0,
      securityConflict: true,
    });
    const body = issueBody();
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/github/player-reports",
      headers: webhookHeaders(body),
      payload: body,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      outcome: "conflict",
      code: "delivery_payload_mismatch",
    });
  });

  it("rejects a bad signature before exposing the parser or synchronizer", async () => {
    const { app, seen } = await build();
    const body = issueBody();
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/github/player-reports",
      headers: {
        ...webhookHeaders(body),
        "x-hub-signature-256": `sha256=${"0".repeat(64)}`,
      },
      payload: body,
    });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ outcome: "rejected", code: "invalid_signature" });
    expect(seen).toHaveLength(0);
  });

  it("accepts unknown issue actions as ignored and keeps the parser scoped", async () => {
    const { app, seen } = await build();
    const body = issueBody("assigned");
    const ignored = await app.inject({
      method: "POST",
      url: "/webhooks/github/player-reports",
      headers: webhookHeaders(body),
      payload: body,
    });
    expect(ignored.statusCode).toBe(202);
    expect(ignored.json()).toEqual({ outcome: "ignored", code: "unsupported_action" });
    expect(seen).toHaveLength(0);

    const normal = await app.inject({
      method: "POST",
      url: "/normal-json",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ value: "still parsed" }),
    });
    expect(normal.json()).toEqual({ isBuffer: false, value: "still parsed" });
  });

  it("enforces the one-MiB parser limit", async () => {
    const { app, seen } = await build();
    const body = JSON.stringify({ value: "x".repeat(1024 * 1024) });
    const response = await app.inject({
      method: "POST",
      url: "/webhooks/github/player-reports",
      headers: webhookHeaders(body, "ping"),
      payload: body,
    });
    expect(response.statusCode).toBe(413);
    expect(seen).toHaveLength(0);
  });
});
