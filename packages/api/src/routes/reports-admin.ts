import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { and, eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../config.ts";
import {
  createGitHubAppIssueBridge,
  createIssueOperationKey,
  type GitHubAppIssueBridge,
} from "../reports/github-app.ts";
import {
  normalizeReportInboxQuery,
  renderReportDetail,
  renderReportInbox,
  reportBackQuery,
  type ReportAdminNoticeQuery,
  type ReportDetailRenderOptions,
  type ReportSubmittedForm,
} from "../reports/reports-admin-page.ts";
import {
  createReportTriageService,
  type ReportDetail,
  type ReportMutationResult,
  type ReportMutationSuccess,
  type ReportTriageService,
} from "../reports/triage-service.ts";
import { managerLayout, managerPageMessage } from "./manager/pages.ts";
import {
  classifyAssetRequest,
  prepareAssetHandoff,
  recordAssetLicenseReview,
  transitionAssetHandoff,
} from "../reports/asset-handoff-service.ts";
import {
  reporterReputation,
  setRoadmapEntry,
  undoRoadmapChange,
} from "../reports/report-boards.ts";
import type { FeedbackMediaService } from "../reports/feedback-media.ts";

interface ReportStaffRequest extends FastifyRequest {
  reportStaff: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
}

export interface ReportAdminRouteDeps {
  /** Test seams; production builds both dependencies from config + DB. */
  service?: ReportTriageService;
  githubBridge?: GitHubAppIssueBridge | null;
  feedbackMedia?: FeedbackMediaService | null;
}

type FormBody = Record<string, unknown>;

/** POST routes only ever read the whitelisted list-context param from the query. */
type BackQuery = { back?: unknown };

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "no-store");
}

function reportPageMessage(config: ApiConfig, title: string, message: string): string {
  return managerPageMessage(config, title, message, "reports");
}

function actorPlayerId(request: FastifyRequest): string {
  const actor = (request as ReportStaffRequest).reportStaff;
  if (!actor?.id) throw new Error("Report admin route escaped its authenticated staff scope.");
  return actor.id;
}

function actorLabel(request: FastifyRequest): string {
  const actor = (request as ReportStaffRequest).reportStaff;
  if (!actor?.authentikSub) {
    throw new Error("Report admin route escaped its authenticated staff scope.");
  }
  return actor.authentikSub;
}

function formString(body: FormBody | undefined, name: string, maxLength = 2_000): string {
  const value = body?.[name];
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function detailRedirect(
  reply: FastifyReply,
  id: string,
  query: string,
  back = "",
  anchor = "",
): FastifyReply {
  const params = new URLSearchParams(query);
  if (back) params.set("back", back);
  return noStore(reply).redirect(
    `/manager/reports/${encodeURIComponent(id)}?${params.toString()}${anchor}`,
  );
}

function mutationRedirect(
  reply: FastifyReply,
  id: string,
  notice: string,
  result: ReportMutationSuccess,
  back = "",
  extra: Record<string, string> = {},
): FastifyReply {
  const query = new URLSearchParams({
    [notice]: "1",
    auditId: result.auditId.toString(),
    ...extra,
  });
  return detailRedirect(reply, id, query.toString(), back);
}

function staffBacklink(config: ApiConfig, id: string): string {
  return new URL(`/manager/reports/${encodeURIComponent(id)}`, config.appExternalUrl).toString();
}

function createdIssueNumber(detail: ReportDetail): number | null {
  for (const entry of detail.audit) {
    if (entry.action !== "link_github_created") continue;
    const value = entry.newValue;
    if (
      value !== null &&
      typeof value === "object" &&
      Number.isSafeInteger((value as { issueNumber?: unknown }).issueNumber)
    ) {
      return (value as { issueNumber: number }).issueNumber;
    }
  }
  return null;
}

function pendingBacklinkIssueNumber(detail: ReportDetail): number | null {
  const linkedIssueNumber = detail.item.linkedIssueNumber;
  if (linkedIssueNumber === null) return null;
  const completed = detail.audit.some(
    (entry) =>
      entry.action === "github_backlink_posted" &&
      entry.newValue !== null &&
      typeof entry.newValue === "object" &&
      (entry.newValue as { issueNumber?: unknown }).issueNumber === linkedIssueNumber,
  );
  if (completed) return null;
  const linkStates = detail.audit.filter(
    (entry) =>
      (entry.action === "link_github_created" || entry.action === "link_github_existing") &&
      entry.newValue !== null &&
      typeof entry.newValue === "object" &&
      (entry.newValue as { issueNumber?: unknown }).issueNumber === linkedIssueNumber,
  );
  if (
    linkStates.some(
      (entry) => (entry.newValue as { backlinkPosted?: unknown }).backlinkPosted === true,
    )
  ) {
    return null;
  }
  return linkStates.some(
    (entry) => (entry.newValue as { backlinkPosted?: unknown }).backlinkPosted === false,
  )
    ? linkedIssueNumber
    : null;
}

function completedBacklinkIssueNumber(detail: ReportDetail): number | null {
  const linkedIssueNumber = detail.item.linkedIssueNumber;
  if (linkedIssueNumber === null) return null;
  return detail.audit.some(
    (entry) =>
      entry.action === "github_backlink_posted" &&
      entry.newValue !== null &&
      typeof entry.newValue === "object" &&
      (entry.newValue as { issueNumber?: unknown }).issueNumber === linkedIssueNumber,
  )
    ? linkedIssueNumber
    : null;
}

/**
 * Self-contained staff/GM scope. Mount this function at `/manager/reports`; all
 * route paths below are relative to that externally-owned prefix.
 */
export function registerReportAdminRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  deps: ReportAdminRouteDeps = {},
): void {
  const service = deps.service ?? createReportTriageService(db);
  const githubBridge =
    deps.githubBridge !== undefined
      ? deps.githubBridge
      : config.githubApp
        ? createGitHubAppIssueBridge(config.githubApp, {
            onBacklinkFailure: () => {
              app.log.warn("player-report GitHub issue backlink is pending");
            },
          })
        : null;
  const feedbackMedia = deps.feedbackMedia ?? null;

  const sendReportNotFound = (reply: FastifyReply): FastifyReply =>
    noStore(reply)
      .code(404)
      .type("text/html")
      .send(reportPageMessage(config, "Report not found", "No such player report."));

  /**
   * D1 failure contract: a 400/409 re-renders the SAME detail page against fresh
   * state, with the submitted values preserved in the form (or echoed when the
   * form is gone) plus a role="alert" err-note — never a dead-end message page
   * that discards typed input.
   */
  const sendDetailFailure = async (
    reply: FastifyReply,
    id: string,
    statusCode: number,
    error: { title: string; message: string },
    back: string,
    submitted?: ReportSubmittedForm,
  ): Promise<FastifyReply> => {
    const detail = await service.getReport(id);
    if (!detail) return sendReportNotFound(reply);
    const options: ReportDetailRenderOptions = { error, ...(submitted ? { submitted } : {}) };
    return noStore(reply)
      .code(statusCode)
      .type("text/html")
      .send(
        managerLayout(
          config,
          detail.item.title,
          renderReportDetail(detail, Boolean(githubBridge), back ? { back } : {}, options),
          { current: "reports" },
        ),
      );
  };

  const sendMutationFailure = (
    reply: FastifyReply,
    id: string,
    result: Exclude<ReportMutationResult, { ok: true }>,
    back: string,
    submitted?: ReportSubmittedForm,
  ): Promise<FastifyReply> =>
    sendDetailFailure(
      reply,
      id,
      result.statusCode,
      { title: result.title, message: result.message },
      back,
      submitted,
    );

  // Authentication, browser-origin trust, the duplicate-key-preserving form
  // parser, and the anti-framing headers all come from the enclosing manager
  // scope (registerManagerScopeGuards); this hook only projects the scope's
  // staffPlayer decoration into the shape these routes consume. Registering
  // this module outside those guards is a wiring bug, so fail closed.
  app.addHook("preHandler", async (request, reply) => {
    noStore(reply);
    const staff = request.staffPlayer;
    if (!staff) {
      request.log.error("report admin routes registered outside the manager scope guards");
      return reply.code(500).type("text/plain").send("Server misconfiguration");
    }
    (request as ReportStaffRequest).reportStaff = {
      id: staff.id,
      authentikSub: staff.authentikSub,
      isStaff: staff.isStaff,
      isGm: staff.isGm,
    };
  });

  app.get<{ Querystring: ReportAdminNoticeQuery }>("/", async (request, reply) => {
    const view = normalizeReportInboxQuery(request.query);
    const result = await service.listReports(view);
    return noStore(reply)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Player report inbox",
          renderReportInbox(result, view, request.query),
          { current: "reports" },
        ),
      );
  });

  app.get<{ Params: { id: string }; Querystring: ReportAdminNoticeQuery }>(
    "/:id",
    async (request, reply) => {
      const detail = await service.getReport(request.params.id);
      if (!detail) return sendReportNotFound(reply);
      return noStore(reply)
        .type("text/html")
        .send(
          managerLayout(
            config,
            detail.item.title,
            renderReportDetail(detail, Boolean(githubBridge), request.query),
            { current: "reports" },
          ),
        );
    },
  );

  app.get<{ Params: { id: string; attachmentId: string } }>(
    "/:id/evidence/:attachmentId.png",
    async (request, reply) => {
      if (!feedbackMedia) return noStore(reply).code(404).send({ error: "not found" });
      const [owned] = await db
        .select({ id: schema.feedbackAttachments.id })
        .from(schema.feedbackAttachments)
        .innerJoin(
          schema.feedbackCaptures,
          eq(schema.feedbackCaptures.id, schema.feedbackAttachments.captureId),
        )
        .where(
          and(
            eq(schema.feedbackAttachments.id, request.params.attachmentId),
            eq(schema.feedbackCaptures.itemId, request.params.id),
          ),
        )
        .limit(1);
      if (!owned) return noStore(reply).code(404).send({ error: "not found" });
      const result = await feedbackMedia.readForStaff(owned.id);
      if (!result.ok) {
        return noStore(reply)
          .code(result.reason === "expired" ? 410 : result.reason === "not_found" ? 404 : 503)
          .send({ error: result.reason });
      }
      return noStore(reply)
        .header("content-disposition", `inline; filename="report-evidence-${owned.id}.png"`)
        .header("content-security-policy", "sandbox; default-src 'none'")
        .header("cross-origin-resource-policy", "same-origin")
        .header("x-content-type-options", "nosniff")
        .type(result.contentType)
        .send(result.bytes);
    },
  );

  app.post<{
    Params: { id: string; attachmentId: string };
    Body: FormBody;
    Querystring: BackQuery;
  }>("/:id/evidence/:attachmentId/purge", async (request, reply) => {
    if (!feedbackMedia) return noStore(reply).code(404).send({ error: "not found" });
    const back = reportBackQuery(request.query.back);
    if (formString(request.body, "confirmPurge", 100) !== request.params.attachmentId) {
      return sendDetailFailure(
        reply,
        request.params.id,
        400,
        {
          title: "Purge confirmation required",
          message:
            "Confirm the displayed evidence purge checkbox before purging. Purged evidence cannot be recovered.",
        },
        back,
      );
    }
    const [owned] = await db
      .select({ id: schema.feedbackAttachments.id, state: schema.feedbackAttachments.state })
      .from(schema.feedbackAttachments)
      .innerJoin(
        schema.feedbackCaptures,
        eq(schema.feedbackCaptures.id, schema.feedbackAttachments.captureId),
      )
      .where(
        and(
          eq(schema.feedbackAttachments.id, request.params.attachmentId),
          eq(schema.feedbackCaptures.itemId, request.params.id),
        ),
      )
      .limit(1);
    if (!owned) return noStore(reply).code(404).send({ error: "not found" });
    const result = await feedbackMedia.purgeForStaff(owned.id);
    if (!result.ok) {
      return noStore(reply)
        .code(result.reason === "not_found" ? 404 : 503)
        .send({ error: result.reason });
    }
    await db.insert(schema.feedbackAudit).values({
      itemId: request.params.id,
      actor: actorLabel(request),
      action: "evidence_purged",
      field: "evidence",
      oldValue: { attachmentId: owned.id, state: owned.state },
      newValue: { attachmentId: owned.id, outcome: result.outcome },
    });
    return detailRedirect(reply, request.params.id, "evidencePurged=1", back, "#captures");
  });

  app.post<{ Params: { id: string }; Querystring: BackQuery }>(
    "/:id/approve",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const result = await service.approve(request.params.id, actorPlayerId(request));
      if (!result.ok) return sendMutationFailure(reply, request.params.id, result, back);
      return mutationRedirect(reply, request.params.id, "approved", result, back);
    },
  );

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/needs-info",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const reason = formString(request.body, "reason");
      const submitted: ReportSubmittedForm = { form: "needs_info", reason };
      const result = await service.needsInfo(request.params.id, actorPlayerId(request), reason);
      if (!result.ok) {
        return sendMutationFailure(reply, request.params.id, result, back, submitted);
      }
      return mutationRedirect(reply, request.params.id, "needsInfo", result, back);
    },
  );

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/dismiss",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const reason = formString(request.body, "reason");
      const submitted: ReportSubmittedForm = { form: "dismiss", reason };
      const result = await service.dismiss(request.params.id, actorPlayerId(request), reason);
      if (!result.ok) {
        return sendMutationFailure(reply, request.params.id, result, back, submitted);
      }
      return mutationRedirect(reply, request.params.id, "dismissed", result, back);
    },
  );

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/status",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const status = formString(request.body, "status", 20);
      const reason = formString(request.body, "reason");
      const submitted: ReportSubmittedForm = { form: "decline", reason };
      if (status !== "shipped" && status !== "declined") {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          { title: "Invalid status", message: "Choose Shipped or Declined." },
          back,
          submitted,
        );
      }
      const result = await service.setStatus(
        request.params.id,
        actorPlayerId(request),
        status,
        reason,
      );
      if (!result.ok) {
        return sendMutationFailure(
          reply,
          request.params.id,
          result,
          back,
          status === "declined" ? submitted : undefined,
        );
      }
      return mutationRedirect(reply, request.params.id, status, result, back);
    },
  );

  app.post<{ Params: { id: string }; Querystring: BackQuery }>(
    "/:id/github/resume",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const result = await service.resumeGitHubSync(request.params.id, actorPlayerId(request));
      if (!result.ok) return sendMutationFailure(reply, request.params.id, result, back);
      return mutationRedirect(reply, request.params.id, "githubSyncResumed", result, back);
    },
  );

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/roadmap",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const lane = formString(request.body, "lane", 30);
      const rank = formString(request.body, "rank", 20);
      const publicNote = formString(request.body, "publicNote", 500);
      const publishedValue = formString(request.body, "published", 10);
      const published =
        publishedValue === "on" || publishedValue === "true" || publishedValue === "1";
      const expectedUpdatedAt = formString(request.body, "expectedUpdatedAt", 64);
      const submitted: ReportSubmittedForm = {
        form: "roadmap",
        lane,
        rank,
        publicNote,
        published,
        expectedUpdatedAt,
      };
      if (lane !== "considering" && lane !== "planned" && lane !== "in_progress") {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          { title: "Invalid roadmap lane", message: "Choose a supported lane." },
          back,
          submitted,
        );
      }
      // Optimistic concurrency (route-level because the roadmap
      // repository is out of scope here): the hidden token must match the
      // current row's driver-surfaced millisecond timestamp — both sides read
      // through pg, so both compare ms-truncated values. Empty token = "the
      // form was rendered against no roadmap row".
      const [currentRow] = await db
        .select({ updatedAt: schema.feedbackRoadmapEntries.updatedAt })
        .from(schema.feedbackRoadmapEntries)
        .where(eq(schema.feedbackRoadmapEntries.itemId, request.params.id))
        .limit(1);
      const currentToken = currentRow?.updatedAt.toISOString() ?? "";
      if (expectedUpdatedAt !== currentToken) {
        return sendDetailFailure(
          reply,
          request.params.id,
          409,
          {
            title: "Roadmap changed",
            message:
              "Another roadmap change landed after this form loaded. Nothing was saved — the form below shows the fresh state with your submitted values; re-apply and save again.",
          },
          back,
          submitted,
        );
      }
      const result = await setRoadmapEntry(db, {
        itemId: request.params.id,
        lane,
        rank: Number(rank),
        publicNote: publicNote || null,
        published,
        actorId: actorPlayerId(request),
        actor: actorLabel(request),
      });
      if (!result.ok) {
        if (result.reason === "not_found") return sendReportNotFound(reply);
        return sendDetailFailure(
          reply,
          request.params.id,
          409,
          { title: "Roadmap update rejected", message: "This item is not roadmap-eligible." },
          back,
          submitted,
        );
      }
      return detailRedirect(
        reply,
        request.params.id,
        new URLSearchParams({
          roadmapUpdated: "1",
          auditId: result.auditId.toString(),
        }).toString(),
        back,
        "#roadmap",
      );
    },
  );

  app.post<{ Params: { id: string; auditId: string }; Querystring: BackQuery }>(
    "/:id/roadmap/audit/:auditId/undo",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      if (!/^[1-9][0-9]*$/.test(request.params.auditId)) {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          { title: "Invalid audit event", message: "Choose an undoable roadmap audit event." },
          back,
        );
      }
      const result = await undoRoadmapChange(
        db,
        request.params.id,
        BigInt(request.params.auditId),
        actorLabel(request),
      );
      if (!result.ok) {
        return sendDetailFailure(
          reply,
          request.params.id,
          result.reason === "not_found" ? 404 : 409,
          { title: "Roadmap undo rejected", message: result.reason },
          back,
        );
      }
      return detailRedirect(
        reply,
        request.params.id,
        "roadmapUndone=1",
        back,
        `#audit-${result.auditId.toString()}`,
      );
    },
  );

  app.get<{ Params: { id: string } }>("/:id/reputation", async (request, reply) => {
    const detail = await service.getReport(request.params.id);
    if (!detail) return noStore(reply).code(404).send({ error: "not found" });
    return noStore(reply).send(await reporterReputation(db, detail.item.reporterAuthentikSub));
  });

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/asset/classify",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const route = formString(request.body, "route", 30);
      const placementUse = formString(request.body, "placementUse", 1_000);
      const reason = formString(request.body, "reason");
      const submitted: ReportSubmittedForm = {
        form: "asset_classify",
        route,
        placementUse,
        reason,
      };
      if (route !== "avatar_layer" && route !== "world_prop") {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          { title: "Invalid asset route", message: "Choose Avatar layer or World prop." },
          back,
          submitted,
        );
      }
      const result = await classifyAssetRequest(db, {
        itemId: request.params.id,
        route,
        placementUse,
        reason,
        actor: { playerId: actorPlayerId(request), actor: actorLabel(request) },
      });
      if (!result.ok) {
        return sendDetailFailure(
          reply,
          request.params.id,
          result.reason === "not_found" ? 404 : 409,
          {
            title: "Asset classification rejected",
            message: result.issues?.join(" ") || result.reason,
          },
          back,
          submitted,
        );
      }
      return detailRedirect(reply, request.params.id, "assetClassified=1", back, "#asset-handoff");
    },
  );

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/asset/review",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const decision = formString(request.body, "decision", 20);
      const reason = formString(request.body, "reason");
      const actor = { playerId: actorPlayerId(request), actor: actorLabel(request) };
      let submitted: ReportSubmittedForm | undefined;
      let result;
      if (decision === "approved") {
        const reviewJson = formString(request.body, "reviewJson", 20_000);
        submitted = { form: "asset_review_approve", reviewJson, reason };
        let review: unknown;
        try {
          review = JSON.parse(reviewJson);
        } catch {
          return sendDetailFailure(
            reply,
            request.params.id,
            400,
            { title: "Invalid review JSON", message: "Enter a valid vetted review." },
            back,
            submitted,
          );
        }
        result = await recordAssetLicenseReview(db, {
          itemId: request.params.id,
          decision,
          review,
          reason,
          actor,
        });
      } else if (decision === "rejected") {
        const curatorBrief = formString(request.body, "curatorBrief");
        submitted = { form: "asset_review_reject", curatorBrief, reason };
        result = await recordAssetLicenseReview(db, {
          itemId: request.params.id,
          decision,
          curatorBrief,
          reason,
          actor,
        });
      } else {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          { title: "Invalid review decision", message: "Choose Approved or Rejected." },
          back,
        );
      }
      if (!result.ok) {
        return sendDetailFailure(
          reply,
          request.params.id,
          result.reason === "not_found" ? 404 : 409,
          { title: "Asset review rejected", message: result.issues?.join(" ") || result.reason },
          back,
          submitted,
        );
      }
      return detailRedirect(reply, request.params.id, "assetReviewed=1", back, "#asset-handoff");
    },
  );

  app.post<{ Params: { id: string }; Querystring: BackQuery }>(
    "/:id/asset/handoff",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const result = await prepareAssetHandoff(db, request.params.id, {
        playerId: actorPlayerId(request),
        actor: actorLabel(request),
      });
      if (!result.ok) {
        return sendDetailFailure(
          reply,
          request.params.id,
          result.reason === "not_found" ? 404 : 409,
          { title: "Asset handoff rejected", message: result.issues?.join(" ") || result.reason },
          back,
        );
      }
      return detailRedirect(
        reply,
        request.params.id,
        "assetHandoffPrepared=1",
        back,
        "#asset-handoff",
      );
    },
  );

  app.get<{ Params: { id: string; handoffId: string } }>(
    "/:id/asset/handoffs/:handoffId.json",
    async (request, reply) => {
      const [handoff] = await db
        .select()
        .from(schema.feedbackAssetHandoffs)
        .where(
          and(
            eq(schema.feedbackAssetHandoffs.id, request.params.handoffId),
            eq(schema.feedbackAssetHandoffs.itemId, request.params.id),
          ),
        )
        .limit(1);
      if (!handoff) return noStore(reply).code(404).send({ error: "not found" });
      return noStore(reply)
        .header("content-disposition", `attachment; filename="asset-handoff-${handoff.id}.json"`)
        .send({
          payload: handoff.payload,
          sha256: handoff.payloadSha256,
          idempotencyKey: handoff.idempotencyKey,
        });
    },
  );

  app.post<{
    Params: { id: string; handoffId: string };
    Body: FormBody;
    Querystring: BackQuery;
  }>("/:id/asset/handoffs/:handoffId/state", async (request, reply) => {
    const back = reportBackQuery(request.query.back);
    const next = formString(request.body, "state", 30);
    const reason = formString(request.body, "reason");
    const submitted: ReportSubmittedForm = {
      form: "handoff_state",
      handoffId: request.params.handoffId,
      state: next,
      reason,
    };
    if (next !== "claimed" && next !== "accepted" && next !== "rejected" && next !== "superseded") {
      return sendDetailFailure(
        reply,
        request.params.id,
        400,
        { title: "Invalid handoff state", message: "Choose an available handoff transition." },
        back,
        submitted,
      );
    }
    // D3: destructive/terminal transitions carry an audited reason, like
    // dismiss/decline. Progress states (claimed/accepted) keep it optional.
    if ((next === "rejected" || next === "superseded") && !reason) {
      return sendDetailFailure(
        reply,
        request.params.id,
        400,
        {
          title: "Handoff reason required",
          message: `Recording a ${next} handoff requires a reason for the audit trail.`,
        },
        back,
        submitted,
      );
    }
    const result = await transitionAssetHandoff(
      db,
      request.params.id,
      request.params.handoffId,
      next,
      actorLabel(request),
      reason || null,
    );
    if (!result.ok) {
      return sendDetailFailure(
        reply,
        request.params.id,
        result.reason === "not_found" ? 404 : 409,
        {
          title: "Asset handoff update rejected",
          message: result.issues?.join(" ") || result.reason,
        },
        back,
        submitted,
      );
    }
    return detailRedirect(
      reply,
      request.params.id,
      "assetHandoffUpdated=1",
      back,
      "#asset-handoff",
    );
  });

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/merge",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      const survivorId = formString(request.body, "survivorId", 100);
      const reason = formString(request.body, "reason");
      const submitted: ReportSubmittedForm = { form: "merge", survivorId, reason };
      if (!survivorId || formString(request.body, "confirmSurvivor", 100) !== survivorId) {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          {
            title: "Merge confirmation required",
            message: "Choose a suggested survivor and confirm its displayed title before merging.",
          },
          back,
          submitted,
        );
      }
      const before = await service.getReport(request.params.id);
      if (!before) return sendReportNotFound(reply);
      const candidate = before.mergeCandidates.find((entry) => entry.item.id === survivorId);
      if (!candidate) {
        return sendDetailFailure(
          reply,
          request.params.id,
          409,
          {
            title: "Survivor changed",
            message:
              "That report is no longer an active suggested survivor. Reload and review its title before merging.",
          },
          back,
          submitted,
        );
      }
      const result = await service.mergeDuplicate(
        request.params.id,
        survivorId,
        actorPlayerId(request),
        reason,
      );
      if (!result.ok) {
        return sendMutationFailure(reply, request.params.id, result, back, submitted);
      }
      return mutationRedirect(reply, request.params.id, "merged", result, back);
    },
  );

  app.post<{ Params: { id: string }; Querystring: BackQuery }>(
    "/:id/github/create",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      if (!githubBridge) {
        return noStore(reply)
          .code(503)
          .type("text/html")
          .send(
            reportPageMessage(
              config,
              "GitHub bridge unavailable",
              "The report remains in the DB and can still be triaged.",
            ),
          );
      }
      try {
        const before = await service.getReport(request.params.id);
        if (!before) return sendReportNotFound(reply);
        const priorCreatedIssue = createdIssueNumber(before);
        if (priorCreatedIssue !== null) {
          return sendDetailFailure(
            reply,
            request.params.id,
            409,
            {
              title: "Canonical issue already exists",
              message: `Undo retained GitHub issue #${priorCreatedIssue}. Relink that issue instead of creating another.`,
            },
            back,
          );
        }
        const createdIssue: {
          value: Awaited<ReturnType<GitHubAppIssueBridge["createIssue"]>> | null;
        } = { value: null };
        const result = await service.linkGitHubWith(
          request.params.id,
          actorPlayerId(request),
          { linkKind: "created" },
          async (item) => {
            createdIssue.value = await githubBridge.createIssue(
              item,
              staffBacklink(config, item.id),
              createIssueOperationKey(item.id),
            );
            return {
              number: createdIssue.value.number,
              nodeId: createdIssue.value.nodeId,
              linkKind: "created",
              backlinkPosted: createdIssue.value.backlinkPosted,
            };
          },
        );
        if (!result.ok) {
          return sendMutationFailure(reply, request.params.id, result, back);
        }
        if (!createdIssue.value) throw new Error("GitHub issue callback did not return an issue.");
        return mutationRedirect(
          reply,
          request.params.id,
          "linked",
          result,
          back,
          createdIssue.value.backlinkPosted ? {} : { backlinkPending: "1" },
        );
      } catch (error) {
        request.log.error(
          { err: error, reportId: request.params.id },
          "player-report GitHub create failed",
        );
        return noStore(reply)
          .code(502)
          .type("text/html")
          .send(
            reportPageMessage(
              config,
              "GitHub bridge failed",
              "The report is still safely stored in the DB. Retry the link later.",
            ),
          );
      }
    },
  );

  app.post<{ Params: { id: string }; Body: FormBody; Querystring: BackQuery }>(
    "/:id/github/link",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      if (!githubBridge) {
        return noStore(reply)
          .code(503)
          .type("text/html")
          .send(
            reportPageMessage(config, "GitHub bridge unavailable", "The App is not configured."),
          );
      }
      const submittedIssueNumber = formString(request.body, "issueNumber", 20);
      const submitted: ReportSubmittedForm = {
        form: "github_link",
        issueNumber: submittedIssueNumber,
      };
      const issueNumber = Number(submittedIssueNumber);
      if (!Number.isSafeInteger(issueNumber) || issueNumber < 1 || issueNumber > 2_147_483_647) {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          { title: "Invalid issue", message: "Enter a positive GitHub issue number." },
          back,
          submitted,
        );
      }
      const before = await service.getReport(request.params.id);
      if (!before) return sendReportNotFound(reply);
      const retainedIssueNumber = createdIssueNumber(before);
      if (retainedIssueNumber !== null && issueNumber !== retainedIssueNumber) {
        return sendDetailFailure(
          reply,
          request.params.id,
          409,
          {
            title: "Canonical issue already exists",
            message: `Undo retained GitHub issue #${retainedIssueNumber}. Relink that exact issue instead of abandoning it.`,
          },
          back,
          submitted,
        );
      }
      try {
        // Lookup verifies the issue belongs to the configured repository. The
        // idempotent marker check ensures one backlink for the first DB link and
        // no duplicate comments for later N:1 links.
        let backlinkPosted = true;
        const result = await service.linkGitHubWith(
          request.params.id,
          actorPlayerId(request),
          { linkKind: "existing", issueNumber },
          async () => {
            const issue = await githubBridge.linkExistingIssue(issueNumber);
            try {
              await githubBridge.ensureBacklink(
                issueNumber,
                staffBacklink(config, request.params.id),
              );
            } catch (error) {
              backlinkPosted = false;
              request.log.warn(
                { err: error, reportId: request.params.id, issueNumber },
                "player-report GitHub issue backlink is pending",
              );
            }
            return {
              number: issue.number,
              nodeId: issue.nodeId,
              linkKind: "existing",
              backlinkPosted,
            };
          },
        );
        if (!result.ok) {
          return sendMutationFailure(reply, request.params.id, result, back, submitted);
        }
        return mutationRedirect(
          reply,
          request.params.id,
          "linked",
          result,
          back,
          backlinkPosted ? {} : { backlinkPending: "1" },
        );
      } catch (error) {
        request.log.error(
          { err: error, reportId: request.params.id, issueNumber },
          "player-report GitHub lookup failed",
        );
        return noStore(reply)
          .code(502)
          .type("text/html")
          .send(
            reportPageMessage(
              config,
              "GitHub bridge failed",
              "The report remains unchanged in the DB. Retry the link later.",
            ),
          );
      }
    },
  );

  app.post<{ Params: { id: string }; Querystring: BackQuery }>(
    "/:id/github/backlink",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      if (!githubBridge) {
        return noStore(reply)
          .code(503)
          .type("text/html")
          .send(
            reportPageMessage(config, "GitHub bridge unavailable", "The App is not configured."),
          );
      }
      const detail = await service.getReport(request.params.id);
      if (!detail) return sendReportNotFound(reply);
      const issueNumber =
        pendingBacklinkIssueNumber(detail) ?? completedBacklinkIssueNumber(detail);
      if (issueNumber === null) {
        return sendDetailFailure(
          reply,
          request.params.id,
          409,
          { title: "Report changed", message: "No GitHub issue backlink is pending." },
          back,
        );
      }
      try {
        const result = await service.repairGitHubBacklinkWith(
          detail.item.id,
          actorPlayerId(request),
          issueNumber,
          () => githubBridge.ensureBacklink(issueNumber, staffBacklink(config, detail.item.id)),
        );
        if (!result.ok) return sendMutationFailure(reply, detail.item.id, result, back);
        return detailRedirect(reply, detail.item.id, "backlinkPosted=1", back);
      } catch (error) {
        request.log.error(
          { err: error, reportId: detail.item.id, issueNumber },
          "player-report GitHub backlink repair failed",
        );
        return noStore(reply)
          .code(502)
          .type("text/html")
          .send(
            reportPageMessage(
              config,
              "GitHub bridge failed",
              "The pending backlink remains durable; retry it later.",
            ),
          );
      }
    },
  );

  app.post<{ Params: { id: string; auditId: string }; Querystring: BackQuery }>(
    "/:id/audit/:auditId/undo",
    async (request, reply) => {
      const back = reportBackQuery(request.query.back);
      if (!/^[1-9][0-9]*$/.test(request.params.auditId)) {
        return sendDetailFailure(
          reply,
          request.params.id,
          400,
          { title: "Invalid audit event", message: "Choose an undoable audit event." },
          back,
        );
      }
      const result = await service.undo(
        request.params.id,
        BigInt(request.params.auditId),
        actorPlayerId(request),
      );
      if (!result.ok) return sendMutationFailure(reply, request.params.id, result, back);
      return detailRedirect(
        reply,
        request.params.id,
        "undone=1",
        back,
        `#audit-${result.auditId.toString()}`,
      );
    },
  );
}
