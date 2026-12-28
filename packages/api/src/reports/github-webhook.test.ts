import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  MAX_GITHUB_WEBHOOK_BYTES,
  verifyAndParseGitHubIssueWebhook,
  verifyGitHubWebhookSignature,
  type ExpectedGitHubWebhookAuthority,
  type GitHubWebhookHeaders,
} from "./github-webhook.ts";

const SECRET = "phase-two-webhook-secret-with-enough-entropy";
const EXPECTED = {
  installationId: "67890",
  repositoryId: "123456",
  repositoryFullName: "example/game",
} satisfies ExpectedGitHubWebhookAuthority;

interface IssueFixture {
  number: number;
  node_id: string;
  state: "open" | "closed";
  state_reason: string | null;
  updated_at: string;
  labels: Array<{ name: string }>;
  title: string;
  body: string;
  pull_request?: Record<string, unknown>;
}

interface PayloadFixture {
  action: string;
  installation: { id: number | string };
  repository: { id: number | string; full_name: string };
  issue: IssueFixture;
  sender: { login: string; id: number };
}

function payload(mutator?: (value: PayloadFixture) => void): Uint8Array {
  const value: PayloadFixture = {
    action: "labeled",
    installation: { id: 67_890 },
    repository: { id: 123_456, full_name: "example/Game" },
    issue: {
      number: 42,
      node_id: "I_kwDOPlayerReport42",
      state: "closed",
      state_reason: "completed",
      updated_at: "2026-07-18T20:21:22.123Z",
      labels: [
        { name: "private-security-triage" },
        { name: "PLAYER:SHIPPED" },
        { name: "player:dispatch" },
      ],
      title: "Private repository title must not cross the boundary",
      body: "Private issue prose must not cross the boundary",
    },
    sender: { login: "private-staff-login", id: 99 },
  };
  mutator?.(value);
  return Buffer.from(JSON.stringify(value));
}

function signature(body: Uint8Array, secret = SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function headers(body: Uint8Array, overrides: GitHubWebhookHeaders = {}): GitHubWebhookHeaders {
  return {
    "x-hub-signature-256": signature(body),
    "x-github-delivery": "72d3162e-cc78-11e3-81ab-4c9367dc0958",
    "x-github-event": "issues",
    ...overrides,
  };
}

function parse(
  body: Uint8Array,
  overrides: {
    headers?: GitHubWebhookHeaders;
    expected?: ExpectedGitHubWebhookAuthority;
    secret?: string;
  } = {},
) {
  return verifyAndParseGitHubIssueWebhook({
    rawBody: body,
    headers: overrides.headers ?? headers(body),
    secret: overrides.secret ?? SECRET,
    expected: overrides.expected ?? EXPECTED,
  });
}

describe("GitHub webhook signature verification", () => {
  it("matches GitHub's published HMAC-SHA256 test vector", () => {
    const result = verifyGitHubWebhookSignature({
      rawBody: Buffer.from("Hello, World!", "utf8"),
      signature: "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17",
      secret: "It's a Secret to Everybody",
    });
    expect(result).toEqual({
      ok: true,
      payloadSha256: "dffd6021bb2bd5b0af676290809ec3a53191dd81c7f70a4b28688a362182986f",
    });
  });

  it("verifies exact Unicode bytes without normalization", () => {
    const composed = Buffer.from('{"message":"café 🌍"}', "utf8");
    const decomposed = Buffer.from('{"message":"café 🌍"}', "utf8");
    const composedSignature = signature(composed);
    expect(
      verifyGitHubWebhookSignature({
        rawBody: composed,
        signature: composedSignature,
        secret: SECRET,
      }).ok,
    ).toBe(true);
    expect(
      verifyGitHubWebhookSignature({
        rawBody: decomposed,
        signature: composedSignature,
        secret: SECRET,
      }),
    ).toMatchObject({ ok: false, code: "invalid_signature" });
  });

  it("rejects malformed signatures and oversized bodies before parsing", () => {
    expect(
      verifyGitHubWebhookSignature({
        rawBody: Buffer.from("{}"),
        signature: [signature(Buffer.from("{}"))],
        secret: SECRET,
      }),
    ).toMatchObject({ ok: false, code: "invalid_signature" });

    const oversized = Buffer.alloc(MAX_GITHUB_WEBHOOK_BYTES + 1, 0x61);
    expect(
      verifyGitHubWebhookSignature({
        rawBody: oversized,
        signature: signature(oversized),
        secret: SECRET,
      }),
    ).toMatchObject({ ok: false, code: "body_too_large" });
  });
});

describe("GitHub issue webhook projection", () => {
  it("returns only authority, issue state, recognized labels, and the mapped status", () => {
    const result = parse(payload());
    expect(result).toMatchObject({
      ok: true,
      projection: {
        deliveryId: "72d3162e-cc78-11e3-81ab-4c9367dc0958",
        event: "issues",
        action: "labeled",
        installationId: "67890",
        repositoryId: "123456",
        issueNumber: 42,
        issueNodeId: "I_kwDOPlayerReport42",
        issueState: "closed",
        issueStateReason: "completed",
        issueUpdatedAt: "2026-07-18T20:21:22.123Z",
        recognizedLabels: {
          statusLabels: ["player:shipped"],
          dispatch: true,
        },
        mapping: {
          ok: true,
          version: 1,
          status: "shipped",
          basis: "reserved_label",
        },
      },
    });
    const safeJson = JSON.stringify(result);
    expect(safeJson).not.toContain("Private repository title");
    expect(safeJson).not.toContain("Private issue prose");
    expect(safeJson).not.toContain("private-staff-login");
    expect(safeJson).not.toContain("private-security-triage");
  });

  it("authenticates before attempting to decode invalid JSON", () => {
    const invalidJson = Buffer.from("{ definitely not JSON", "utf8");
    const result = parse(invalidJson, {
      headers: headers(invalidJson, { "x-hub-signature-256": `sha256=${"0".repeat(64)}` }),
    });
    expect(result).toMatchObject({ ok: false, code: "invalid_signature" });
  });

  it.each([
    [
      "installation",
      (value: PayloadFixture) => {
        value.installation.id = 67_891;
      },
    ],
    [
      "repository id",
      (value: PayloadFixture) => {
        value.repository.id = 123_457;
      },
    ],
    [
      "repository name",
      (value: PayloadFixture) => {
        value.repository.full_name = "example/other";
      },
    ],
  ] as const)("rejects a webhook from the wrong %s", (_name, mutate) => {
    const body = payload(mutate);
    expect(parse(body)).toMatchObject({ ok: false, code: "wrong_authority" });
  });

  it("rejects pull requests even when GitHub sends them through the issues shape", () => {
    const body = payload((value) => {
      value.issue.pull_request = { url: "https://api.github.test/pulls/42" };
    });
    expect(parse(body)).toMatchObject({ ok: false, code: "invalid_payload" });
  });

  it.each([
    [
      "issue number",
      (value: PayloadFixture) => {
        value.issue.number = 0;
      },
    ],
    [
      "issue node",
      (value: PayloadFixture) => {
        value.issue.node_id = "bad node id";
      },
    ],
  ] as const)("rejects an invalid %s", (_name, mutate) => {
    const body = payload(mutate);
    expect(parse(body)).toMatchObject({ ok: false, code: "invalid_payload" });
  });

  it("keeps conflicting reserved labels in a fail-closed mapping", () => {
    const body = payload((value) => {
      value.issue.labels = [{ name: "player:shipped" }, { name: "player:declined" }];
    });
    expect(parse(body)).toMatchObject({
      ok: true,
      projection: {
        mapping: { ok: false, version: 1, code: "conflicting_status_labels" },
      },
    });
  });

  it("accepts the initial opened snapshot for webhook-before-link reconciliation", () => {
    const body = payload((value) => {
      value.action = "opened";
      value.issue.state = "open";
      value.issue.state_reason = null;
      value.issue.labels = [];
    });
    expect(parse(body)).toMatchObject({
      ok: true,
      projection: {
        action: "opened",
        mapping: { ok: true, status: "linked", basis: "issue_state" },
      },
    });
  });

  it("fails closed on unknown closed reasons without retaining their text", () => {
    const body = payload((value) => {
      value.issue.labels = [];
      value.issue.state_reason = "future_private_reason";
    });
    const result = parse(body);
    expect(result).toMatchObject({
      ok: true,
      projection: {
        issueStateReason: "unknown",
        mapping: { ok: false, version: 1, code: "unmapped_closed_state" },
      },
    });
    expect(JSON.stringify(result)).not.toContain("future_private_reason");
  });

  it("rejects unsupported event and action headers safely", () => {
    const body = payload();
    expect(
      parse(body, { headers: headers(body, { "x-github-event": "issue_comment" }) }),
    ).toMatchObject({ ok: false, code: "unsupported_event" });

    const unsupportedAction = payload((value) => {
      value.action = "assigned";
    });
    expect(parse(unsupportedAction)).toMatchObject({ ok: false, code: "unsupported_action" });
  });
});
