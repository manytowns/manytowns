import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  mapGitHubIssueStatus,
  recognizeGitHubLabels,
  type GitHubIssueState,
  type GitHubIssueStateReason,
  type GitHubStatusMappingResult,
  type RecognizedGitHubLabels,
} from "./github-status-map.ts";

export const MAX_GITHUB_WEBHOOK_BYTES = 1024 * 1024;

type HeaderValue = string | readonly string[] | undefined;
export type GitHubWebhookHeaders = Readonly<Record<string, HeaderValue>>;

export interface ExpectedGitHubWebhookAuthority {
  installationId: string;
  repositoryId: string;
  repositoryFullName: string;
}

export interface VerifyGitHubWebhookInput {
  rawBody: Uint8Array;
  signature: HeaderValue;
  secret: string;
}

export type GitHubWebhookFailureCode =
  | "body_too_large"
  | "invalid_signature"
  | "invalid_headers"
  | "unsupported_event"
  | "unsupported_action"
  | "invalid_configuration"
  | "invalid_json"
  | "invalid_payload"
  | "wrong_authority";

export interface GitHubWebhookFailure {
  ok: false;
  code: GitHubWebhookFailureCode;
  message: string;
}

export interface GitHubWebhookVerificationSuccess {
  ok: true;
  payloadSha256: string;
}

export type GitHubWebhookVerificationResult =
  GitHubWebhookVerificationSuccess | GitHubWebhookFailure;

export type SupportedGitHubIssueAction = "opened" | "closed" | "reopened" | "labeled" | "unlabeled";

/**
 * Whitelisted projection safe to persist in the collection layer. It contains
 * no issue prose, sender identity, or arbitrary private-repository labels.
 */
export interface SafeGitHubIssueWebhookProjection {
  deliveryId: string;
  payloadSha256: string;
  event: "issues";
  action: SupportedGitHubIssueAction;
  installationId: string;
  repositoryId: string;
  issueNumber: number;
  issueNodeId: string;
  issueState: GitHubIssueState;
  issueStateReason: GitHubIssueStateReason;
  issueUpdatedAt: string;
  recognizedLabels: RecognizedGitHubLabels;
  mapping: GitHubStatusMappingResult;
}

export interface VerifyAndParseGitHubIssueWebhookInput {
  rawBody: Uint8Array;
  headers: GitHubWebhookHeaders;
  secret: string;
  expected: ExpectedGitHubWebhookAuthority;
}

export type VerifyAndParseGitHubIssueWebhookResult =
  { ok: true; projection: SafeGitHubIssueWebhookProjection } | GitHubWebhookFailure;

const DELIVERY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DECIMAL_ID = /^[1-9][0-9]*$/;
const REPOSITORY_FULL_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const ISSUE_NODE_ID = /^[^\u0000-\u0020\u007f]{1,255}$/;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/;
const SUPPORTED_ACTIONS = new Set<SupportedGitHubIssueAction>([
  "opened",
  "closed",
  "reopened",
  "labeled",
  "unlabeled",
]);

function failure(code: GitHubWebhookFailureCode, message: string): GitHubWebhookFailure {
  return { ok: false, code, message };
}

function rawBuffer(rawBody: Uint8Array): Buffer {
  return Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
}

/** Verify the GitHub HMAC over the exact raw bytes before any JSON decoding. */
export function verifyGitHubWebhookSignature(
  input: VerifyGitHubWebhookInput,
): GitHubWebhookVerificationResult {
  const body = rawBuffer(input.rawBody);
  if (body.byteLength > MAX_GITHUB_WEBHOOK_BYTES) {
    return failure("body_too_large", "GitHub webhook payload exceeds the configured limit.");
  }
  if (typeof input.signature !== "string" || !input.secret) {
    return failure("invalid_signature", "GitHub webhook signature is invalid.");
  }
  const match = SIGNATURE.exec(input.signature);
  if (!match) return failure("invalid_signature", "GitHub webhook signature is invalid.");

  const expected = createHmac("sha256", input.secret).update(body).digest();
  const actual = Buffer.from(match[1]!, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return failure("invalid_signature", "GitHub webhook signature is invalid.");
  }
  return {
    ok: true,
    payloadSha256: createHash("sha256").update(body).digest("hex"),
  };
}

function header(headers: GitHubWebhookHeaders, name: string): string | null {
  const lowerName = name.toLocaleLowerCase("en-US");
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLocaleLowerCase("en-US") !== lowerName) continue;
    return typeof value === "string" ? value : null;
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function decimalId(value: unknown): string | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  return typeof value === "string" && DECIMAL_ID.test(value) ? value : null;
}

function labelNames(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 1_000) return null;
  const result: string[] = [];
  for (const entry of value) {
    const label = record(entry);
    const name = label?.name;
    if (
      typeof name !== "string" ||
      name.length < 1 ||
      name.length > 100 ||
      /[\u0000-\u001f\u007f]/.test(name)
    ) {
      return null;
    }
    result.push(name);
  }
  return result;
}

function stateReason(value: unknown): GitHubIssueStateReason | undefined {
  if (value === null || value === undefined) return null;
  if (value === "completed" || value === "not_planned") return value;
  return typeof value === "string" ? "unknown" : undefined;
}

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function validExpectedAuthority(expected: ExpectedGitHubWebhookAuthority): boolean {
  return (
    DECIMAL_ID.test(expected.installationId) &&
    DECIMAL_ID.test(expected.repositoryId) &&
    REPOSITORY_FULL_NAME.test(expected.repositoryFullName)
  );
}

/**
 * Authenticate, parse, authority-check, and reduce an issue webhook to the safe
 * projection used by the DB synchronizer. Signature verification always occurs
 * before UTF-8 decoding or JSON parsing.
 */
export function verifyAndParseGitHubIssueWebhook(
  input: VerifyAndParseGitHubIssueWebhookInput,
): VerifyAndParseGitHubIssueWebhookResult {
  const verification = verifyGitHubWebhookSignature({
    rawBody: input.rawBody,
    signature: header(input.headers, "x-hub-signature-256") ?? undefined,
    secret: input.secret,
  });
  if (!verification.ok) return verification;
  if (!validExpectedAuthority(input.expected)) {
    return failure("invalid_configuration", "GitHub webhook authority is not configured safely.");
  }

  const deliveryId = header(input.headers, "x-github-delivery");
  const event = header(input.headers, "x-github-event");
  if (!deliveryId || !DELIVERY_ID.test(deliveryId) || !event) {
    return failure("invalid_headers", "GitHub webhook delivery headers are invalid.");
  }
  if (event !== "issues") {
    return failure("unsupported_event", "GitHub webhook event is not supported.");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.rawBody));
  } catch {
    return failure("invalid_json", "GitHub webhook payload is not valid UTF-8 JSON.");
  }
  const body = record(payload);
  if (
    !body ||
    typeof body.action !== "string" ||
    !SUPPORTED_ACTIONS.has(body.action as SupportedGitHubIssueAction)
  ) {
    return failure("unsupported_action", "GitHub issue action is not supported.");
  }

  const installation = record(body.installation);
  const repository = record(body.repository);
  const issue = record(body.issue);
  if (!installation || !repository || !issue) {
    return failure("invalid_payload", "GitHub issue webhook payload is incomplete.");
  }
  if (Object.prototype.hasOwnProperty.call(issue, "pull_request")) {
    return failure("invalid_payload", "Pull requests cannot update player reports.");
  }

  const installationId = decimalId(installation.id);
  const repositoryId = decimalId(repository.id);
  const repositoryFullName = repository.full_name;
  if (
    !installationId ||
    !repositoryId ||
    typeof repositoryFullName !== "string" ||
    installationId !== input.expected.installationId ||
    repositoryId !== input.expected.repositoryId ||
    repositoryFullName.toLocaleLowerCase("en-US") !==
      input.expected.repositoryFullName.toLocaleLowerCase("en-US")
  ) {
    return failure("wrong_authority", "GitHub webhook authority does not match configuration.");
  }

  const issueNumber = issue.number;
  const issueNodeId = issue.node_id;
  const issueState = issue.state;
  const issueStateReason = stateReason(issue.state_reason);
  const issueUpdatedAt = timestamp(issue.updated_at);
  const labels = labelNames(issue.labels);
  if (
    typeof issueNumber !== "number" ||
    !Number.isSafeInteger(issueNumber) ||
    issueNumber < 1 ||
    issueNumber > 2_147_483_647 ||
    typeof issueNodeId !== "string" ||
    !ISSUE_NODE_ID.test(issueNodeId) ||
    (issueState !== "open" && issueState !== "closed") ||
    issueStateReason === undefined ||
    !issueUpdatedAt ||
    !labels
  ) {
    return failure("invalid_payload", "GitHub issue identity or state is invalid.");
  }

  const recognizedLabels = recognizeGitHubLabels(labels);
  return {
    ok: true,
    projection: {
      deliveryId,
      payloadSha256: verification.payloadSha256,
      event: "issues",
      action: body.action as SupportedGitHubIssueAction,
      installationId,
      repositoryId,
      issueNumber,
      issueNodeId,
      issueState,
      issueStateReason,
      issueUpdatedAt,
      recognizedLabels,
      mapping: mapGitHubIssueStatus({
        state: issueState,
        stateReason: issueStateReason,
        recognizedLabels,
      }),
    },
  };
}
