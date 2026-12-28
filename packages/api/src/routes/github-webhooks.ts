import type { FastifyInstance, FastifyReply } from "fastify";
import {
  MAX_GITHUB_WEBHOOK_BYTES,
  verifyAndParseGitHubIssueWebhook,
  verifyGitHubWebhookSignature,
  type ExpectedGitHubWebhookAuthority,
  type GitHubWebhookFailure,
  type GitHubWebhookHeaders,
} from "../reports/github-webhook.ts";
import type {
  GitHubIssueSyncProcessor,
  GitHubSyncOutcome,
} from "../reports/github-sync-service.ts";

export interface GitHubWebhookRouteDeps {
  secret: string;
  expected: ExpectedGitHubWebhookAuthority;
  sync: GitHubIssueSyncProcessor;
}

const DELIVERY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function header(headers: GitHubWebhookHeaders, name: string): string | null {
  const expected = name.toLocaleLowerCase("en-US");
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLocaleLowerCase("en-US") === expected) {
      return typeof value === "string" ? value : null;
    }
  }
  return null;
}

function failureReply(reply: FastifyReply, failure: GitHubWebhookFailure) {
  switch (failure.code) {
    case "body_too_large":
      return reply.code(413).send({ outcome: "rejected", code: failure.code });
    case "invalid_signature":
      return reply.code(401).send({ outcome: "rejected", code: failure.code });
    case "wrong_authority":
      return reply.code(403).send({ outcome: "rejected", code: failure.code });
    case "unsupported_event":
    case "unsupported_action":
      return reply.code(202).send({ outcome: "ignored", code: failure.code });
    case "invalid_configuration":
      return reply.code(503).send({ outcome: "unavailable", code: failure.code });
    default:
      return reply.code(400).send({ outcome: "rejected", code: failure.code });
  }
}

function syncReply(reply: FastifyReply, result: GitHubSyncOutcome) {
  if (result.securityConflict) {
    return reply.code(409).send({ outcome: result.outcome, code: result.code });
  }
  const statusCode = result.outcome === "duplicate" ? 200 : 202;
  return reply.code(statusCode).send({
    outcome: result.outcome,
    code: result.code,
    updatedItems: result.updatedItems,
    notifiedRecipients: result.notifiedRecipients,
    manualItems: result.manualItems,
  });
}

function pingReply(
  rawBody: Buffer,
  headers: GitHubWebhookHeaders,
  deps: GitHubWebhookRouteDeps,
  reply: FastifyReply,
) {
  const deliveryId = header(headers, "x-github-delivery");
  if (!deliveryId || !DELIVERY_ID.test(deliveryId)) {
    return reply.code(400).send({ outcome: "rejected", code: "invalid_headers" });
  }
  const verified = verifyGitHubWebhookSignature({
    rawBody,
    signature: header(headers, "x-hub-signature-256") ?? undefined,
    secret: deps.secret,
  });
  if (!verified.ok) return failureReply(reply, verified);
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return reply.code(400).send({ outcome: "rejected", code: "invalid_json" });
    }
  } catch {
    return reply.code(400).send({ outcome: "rejected", code: "invalid_json" });
  }
  return reply.code(200).send({ outcome: "pong" });
}

/**
 * Signed GitHub App webhook scope. The nested registration owns the raw JSON
 * parser, so calling this function directly cannot affect normal JSON routes.
 */
export function registerGitHubWebhookRoutes(
  app: FastifyInstance,
  deps: GitHubWebhookRouteDeps,
): void {
  app.register(async (scope) => {
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser(
      "application/json",
      { parseAs: "buffer", bodyLimit: MAX_GITHUB_WEBHOOK_BYTES },
      (_request, body, done) => done(null, body),
    );

    scope.post<{ Body: Buffer }>(
      "/webhooks/github/player-reports",
      { bodyLimit: MAX_GITHUB_WEBHOOK_BYTES },
      async (request, reply) => {
        if (!Buffer.isBuffer(request.body)) {
          return reply.code(400).send({ outcome: "rejected", code: "invalid_body" });
        }
        const headers = request.headers as GitHubWebhookHeaders;
        const event = header(headers, "x-github-event");
        if (event === "ping") return pingReply(request.body, headers, deps, reply);

        const parsed = verifyAndParseGitHubIssueWebhook({
          rawBody: request.body,
          headers,
          secret: deps.secret,
          expected: deps.expected,
        });
        if (!parsed.ok) return failureReply(reply, parsed);
        return syncReply(reply, await deps.sync.process(parsed.projection));
      },
    );
  });
}
