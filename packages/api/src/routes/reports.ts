import { createHmac } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import { nameForOthers } from "../identity.ts";
import { roomTokenMatchesPlayer, verifyRoomToken } from "../room-token.ts";
import {
  createPlayerReport,
  findSimilarPublicReports,
  listMyReports,
  listPlayerNotifications,
  listPublicReports,
  markPlayerNotificationRead,
  parsePlayerReportInput,
  reportUserAgent,
  voteForReport,
  type PublicReportView,
} from "../reports/player-service.ts";
import { listDispatches, listRoadmap } from "../reports/report-boards.ts";
import { createReportRateLimitService } from "../reports/report-rate-limit.ts";
import {
  createFeedbackMediaService,
  FEEDBACK_MEDIA_MAX_INPUT_BYTES,
  type FeedbackMediaService,
} from "../reports/feedback-media.ts";

export interface ReportRoutePlayer {
  id: string;
  authentikSub: string;
  email: string;
  displayName?: string | null;
  identityActive: boolean;
  roomTokenVersion: number;
  roomTokenReauthRequired: boolean;
}

export interface ReportRouteDeps {
  resolvePlayer(request: FastifyRequest): Promise<ReportRoutePlayer | null>;
  resolvePersona(playerId: string): Promise<{ name: string }>;
  /** Test seam. Undefined builds the configured production service. */
  feedbackMedia?: FeedbackMediaService | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROOM_TOKEN_HEADER = "x-room-token";

function publicJson(item: PublicReportView) {
  return { ...item, createdAt: item.createdAt.toISOString() };
}

function boundedLimit(value: unknown, fallback: number): number {
  const parsed = typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isInteger(parsed) ? Math.min(100, Math.max(1, parsed)) : fallback;
}

function signedReportContext(
  request: FastifyRequest,
  config: ApiConfig,
  player: ReportRoutePlayer,
): { roomId: string | null; buildId: string | null } {
  const payload = verifyRoomToken(
    request.headers[ROOM_TOKEN_HEADER],
    config.roomTokenSecret,
    Date.now(),
  );
  // A first-party staff/player cookie and a room token can coexist. Never attach
  // one player's signed room context to a different forward-auth identity.
  if (!payload || payload.uid !== player.authentikSub || !roomTokenMatchesPlayer(payload, player)) {
    return { roomId: null, buildId: null };
  }
  return { roomId: payload.roomId ?? null, buildId: payload.buildId ?? null };
}

/**
 * Player-facing collection routes. They live under the existing public /chat
 * Traefik scope, but every data route resolves chatPlayer first and returns 401
 * without the forward-auth identity or signed room token.
 */
export function registerReportRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: ReportRouteDeps,
): void {
  const player = async (request: FastifyRequest) => deps.resolvePlayer(request);
  const rateLimits = createReportRateLimitService(db, {
    // Domain separation gives this pseudonymization boundary an independent
    // sub-key without adding a second room-auth authority to deployment.
    actorKeySecret: createHmac("sha256", config.roomTokenSecret)
      .update("player-reports-rate-limit/v1")
      .digest("hex"),
  });
  const feedbackMedia =
    deps.feedbackMedia !== undefined
      ? deps.feedbackMedia
      : config.feedbackMedia
        ? createFeedbackMediaService(db, config.feedbackMedia)
        : null;
  const screenshotActors = new WeakMap<FastifyRequest, ReportRoutePlayer>();

  // The browser accepts PNG/JPEG/WebP for convenience, draws the decoded image
  // through its redaction canvas, and always uploads normalized PNG bytes. Keep
  // this server boundary deliberately PNG-only so original metadata/encodings
  // never bypass the media sanitizer.
  app.addContentTypeParser(
    "image/png",
    { parseAs: "buffer", bodyLimit: FEEDBACK_MEDIA_MAX_INPUT_BYTES },
    (_request, body, done) => done(null, body),
  );

  if (feedbackMedia) {
    let initialReconciliation: NodeJS.Immediate | null = null;
    let reconciliationTimer: NodeJS.Timeout | null = null;
    let reconciliationActive = false;
    const reconcileMedia = async () => {
      if (reconciliationActive) return;
      reconciliationActive = true;
      try {
        const result = await feedbackMedia.reconcileExpired();
        if (result.failed > 0) {
          app.log.warn(
            { examined: result.examined, failed: result.failed },
            "player-report media expiry reconciliation was incomplete",
          );
        }
      } catch (err) {
        // Media is optional evidence. Intake and the API must remain live when
        // its volume is unavailable; the next bounded pass retries safely.
        app.log.warn({ err }, "player-report media expiry reconciliation failed");
      } finally {
        reconciliationActive = false;
      }
    };
    app.addHook("onReady", () => {
      initialReconciliation = setImmediate(() => {
        initialReconciliation = null;
        void reconcileMedia();
      });
      initialReconciliation.unref();
      reconciliationTimer = setInterval(() => void reconcileMedia(), 60 * 60 * 1_000);
      reconciliationTimer.unref();
    });
    app.addHook("onClose", () => {
      if (initialReconciliation) clearImmediate(initialReconciliation);
      if (reconciliationTimer) clearInterval(reconciliationTimer);
      initialReconciliation = null;
      reconciliationTimer = null;
    });
  }

  app.get("/chat/reports/dispatches", async (request, reply) => {
    const actor = await player(request);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const items = await listDispatches(db, 50, config.githubApp?.webhook?.repositoryId);
    return reply.header("cache-control", "no-store").send({
      items: items.map((item) => ({
        ...item,
        publishedAt: item.publishedAt.toISOString(),
      })),
    });
  });

  app.get("/chat/reports/roadmap", async (request, reply) => {
    const actor = await player(request);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const items = await listRoadmap(db);
    return reply.header("cache-control", "no-store").send({
      items: items.map((item) => ({ ...item, publishedAt: item.publishedAt.toISOString() })),
    });
  });

  app.get<{ Querystring: { limit?: string } }>("/chat/reports/mine", async (request, reply) => {
    const actor = await player(request);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const items = await listMyReports(
      db,
      actor.authentikSub,
      boundedLimit(request.query.limit, 50),
    );
    return reply.header("cache-control", "no-store").send({
      items: items.map((item) => ({ ...item, updatedAt: item.updatedAt.toISOString() })),
    });
  });

  app.get<{ Querystring: { limit?: string } }>("/chat/reports", async (request, reply) => {
    const actor = await player(request);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const items = await listPublicReports(
      db,
      actor.authentikSub,
      boundedLimit(request.query.limit, 50),
    );
    return reply.header("cache-control", "no-store").send({ items: items.map(publicJson) });
  });

  app.get<{ Querystring: { type?: string; q?: string } }>(
    "/chat/reports/similar",
    async (request, reply) => {
      const actor = await player(request);
      if (!actor) return reply.code(401).send({ error: "unauthenticated" });
      const type = request.query.type;
      // Bugs are staff-only. Never leak even their titles through a similarity
      // endpoint; exact same-build occurrences are folded silently on submit.
      if (type !== "feature" && type !== "asset") {
        return reply.header("cache-control", "no-store").send({ items: [] });
      }
      const query = typeof request.query.q === "string" ? request.query.q : "";
      const items = await findSimilarPublicReports(db, actor.authentikSub, type, query);
      return reply.header("cache-control", "no-store").send({ items: items.map(publicJson) });
    },
  );

  app.post<{ Body: unknown }>("/chat/reports", async (request, reply) => {
    const actor = await player(request);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const allowance = await rateLimits.consume("reports", actor.authentikSub);
    if (!allowance.allowed) {
      return reply
        .code(429)
        .header("retry-after", String(allowance.retryAfterSeconds))
        .send({ error: "report rate limit reached" });
    }
    const parsed = parsePlayerReportInput(request.body);
    if (!parsed.ok) return reply.code(400).send({ error: parsed.error });

    let persona = nameForOthers({ ...actor, displayName: actor.displayName ?? "" }) ?? "Somebody";
    try {
      const resolved = await deps.resolvePersona(actor.id);
      if (resolved.name.trim()) persona = resolved.name.trim().slice(0, 160);
    } catch (err) {
      // Durable intake wins over optional character lookup. The account display
      // name remains server-derived; no request-body persona is ever consulted.
      request.log.warn({ err, playerId: actor.id }, "report persona lookup failed");
    }

    const result = await createPlayerReport(
      db,
      { authentikSub: actor.authentikSub, persona },
      parsed.value,
      {
        ...signedReportContext(request, config, actor),
        userAgent: reportUserAgent(request.headers["user-agent"]),
      },
    );
    if (result.kind === "similar") {
      return reply.code(409).send({
        error: "possible duplicate request",
        suggestions: result.suggestions.map(publicJson),
      });
    }
    return reply
      .code(result.deduplicated ? 200 : 201)
      .header("cache-control", "no-store")
      .send({
        id: result.item.id,
        captureId: result.captureId,
        type: result.item.type,
        status: result.item.status,
        occurrenceCount: result.item.occurrenceCount,
        deduplicated: result.deduplicated,
      });
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/chat/reports/:id/vote",
    async (request, reply) => {
      const actor = await player(request);
      if (!actor) return reply.code(401).send({ error: "unauthenticated" });
      const allowance = await rateLimits.consume("votes", actor.authentikSub);
      if (!allowance.allowed) {
        return reply
          .code(429)
          .header("retry-after", String(allowance.retryAfterSeconds))
          .send({ error: "vote rate limit reached" });
      }
      if (!UUID.test(request.params.id)) return reply.code(404).send({ error: "not found" });
      const result = await voteForReport(db, request.params.id, actor.authentikSub);
      if (!result.ok) {
        if (result.reason === "not_found") return reply.code(404).send({ error: "not found" });
        if (result.reason === "already_voted") {
          return reply.code(409).send({ error: "already voted", voteCount: result.voteCount });
        }
        return reply.code(409).send({ error: "report is not votable" });
      }
      return reply
        .header("cache-control", "no-store")
        .send({ voted: true, inserted: result.inserted, voteCount: result.voteCount });
    },
  );

  app.put<{ Params: { captureId: string }; Body: Buffer }>(
    "/chat/reports/captures/:captureId/screenshot",
    {
      bodyLimit: FEEDBACK_MEDIA_MAX_INPUT_BYTES,
      async preParsing(request, reply, payload) {
        const actor = await player(request);
        if (!actor) {
          reply.code(401).send({ error: "unauthenticated" });
          return;
        }
        if (!feedbackMedia) {
          reply.code(503).send({ error: "screenshot evidence is unavailable" });
          return;
        }
        if (!UUID.test(request.params.captureId)) {
          reply.code(404).send({ error: "not found" });
          return;
        }
        const allowance = await rateLimits.consume("screenshots", actor.authentikSub);
        if (!allowance.allowed) {
          reply
            .code(429)
            .header("retry-after", String(allowance.retryAfterSeconds))
            .send({ error: "screenshot rate limit reached" });
          return;
        }
        screenshotActors.set(request, actor);
        return payload;
      },
    },
    async (request, reply) => {
      const actor = screenshotActors.get(request);
      if (!actor) return reply.code(401).send({ error: "unauthenticated" });
      if (!feedbackMedia) {
        return reply.code(503).send({ error: "screenshot evidence is unavailable" });
      }
      const result = await feedbackMedia.uploadOwnedBugCapture({
        captureId: request.params.captureId,
        reporterAuthentikSub: actor.authentikSub,
        bytes: request.body,
      });
      if (!result.ok) {
        const statusCode =
          result.reason === "not_found_or_forbidden"
            ? 404
            : result.reason === "upload_expired"
              ? 410
              : result.reason === "upload_in_progress"
                ? 409
                : result.reason === "payload_too_large"
                  ? 413
                  : result.reason === "invalid_image"
                    ? 400
                    : 503;
        return reply.code(statusCode).send({ error: result.reason });
      }
      return reply
        .code(result.outcome === "stored" ? 201 : 200)
        .header("cache-control", "no-store")
        .send({
          attachmentId: result.attachment.id,
          outcome: result.outcome,
          expiresAt: result.attachment.expiresAt.toISOString(),
        });
    },
  );

  app.get("/chat/reports/notifications", async (request, reply) => {
    const actor = await player(request);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const items = await listPlayerNotifications(db, actor.authentikSub);
    return reply.header("cache-control", "no-store").send({
      items: items.map((item) => ({
        ...item,
        createdAt: item.createdAt.toISOString(),
        readAt: item.readAt?.toISOString() ?? null,
      })),
    });
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    "/chat/reports/notifications/:id/read",
    async (request, reply) => {
      const actor = await player(request);
      if (!actor) return reply.code(401).send({ error: "unauthenticated" });
      if (!UUID.test(request.params.id)) return reply.code(404).send({ error: "not found" });
      const changed = await markPlayerNotificationRead(db, request.params.id, actor.authentikSub);
      return changed ? reply.code(204).send() : reply.code(404).send({ error: "not found" });
    },
  );

  app.post("/chat/reports/presence", async (request, reply) => {
    const actor = await player(request);
    if (!actor) return reply.code(401).send({ error: "unauthenticated" });
    const now = new Date();
    await db
      .insert(schema.feedbackPlayerPresence)
      .values({ playerId: actor.id, lastSeenAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: schema.feedbackPlayerPresence.playerId,
        set: { lastSeenAt: now, updatedAt: now },
      });
    return reply.code(204).send();
  });

  // The staff triage inbox (/manager/reports) is registered by the manager
  // scope (routes/manager/routes.ts) so it inherits the shared staff gate,
  // anti-framing headers, and form parser; only player-facing intake lives here.
}
