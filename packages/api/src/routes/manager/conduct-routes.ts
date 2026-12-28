import { randomUUID } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { desc, eq, inArray, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import type { ModerationAuditService } from "../../moderation-audit.ts";
import type { PeopleRules } from "../../game/people.ts";
import { playedAround } from "../../npc-plays.ts";
import { PlotClaimLifecycleError } from "../../plot-claim-lifecycle.ts";
import {
  canonicalRoomUrl,
  ModerationCommitUnconfirmedError,
  normalizeModerationReason,
  type CreateBanInput,
  type PlayerBan,
} from "../../player-management/moderation.ts";
import {
  allowedConductTransitions,
  ConductReportError,
  parseConductStatus,
  type ConductReportRow,
  type ConductReportService,
} from "../../reports/conduct-service.ts";
import {
  renderConductDetail,
  renderConductList,
  type ConductActiveBanView,
  type ConductDetailDrafts,
  type ConductListItem,
  type ConductNoteView,
  type ConductPersonView,
} from "./conduct-page.ts";
import { managerLayout, managerPageMessage } from "./pages.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const SAFE_ERROR_TOKEN = /^[a-z0-9_.-]{1,64}$/iu;
const MAX_NOTE_LENGTH = 4_000;
const CONDUCT_PAGE_SIZE = 100;
const CONDUCT_BAN_PUBLIC_REASON = "Access suspended for a conduct-policy violation.";
const TRANSITION_INPUT_ERROR =
  "Choose an allowed status and enter a note. Subject notification can be " +
  "recorded only when action is taken.";
const TRANSITION_ATTEMPT_ERROR =
  "The transition did not complete. Its attempted action is in the moderation " +
  "ledger; review it before retrying.";
const NOTE_ATTEMPT_ERROR =
  "The note did not complete. Its attempted action is in the moderation ledger; " +
  "review it before retrying.";
const BAN_INPUT_ERROR =
  "The platform ban was not applied. Check the confirmation, scope, room URL, " +
  "expiry, and reason.";
const BAN_UNCERTAIN_ERROR =
  "The platform ban outcome is unconfirmed. Stop and reconcile the moderation " +
  "audit before any retry.";
const BAN_ATTEMPT_ERROR =
  "The platform ban was not applied. The attempted action remains in the " + "moderation ledger.";
const BAN_HOUSING_CONFLICT_ERROR =
  "The platform ban was not applied because property ownership changed. The attempted action " +
  "remains in the moderation ledger; reload before retrying.";
const BAN_HOUSING_UNAVAILABLE_ERROR =
  "The platform ban was not applied because properties could not be released safely. The " +
  "attempted action remains in the moderation ledger; check map-storage health before retrying.";
const LIFT_UNCERTAIN_ERROR =
  "The platform-ban lift outcome is unconfirmed. Stop and reconcile the " +
  "moderation audit before any retry.";
const LIFT_ATTEMPT_ERROR =
  "The platform ban was not lifted. The attempted action remains in the " + "moderation ledger.";

interface ConductListQuery {
  status?: unknown;
  page?: unknown;
}

interface ConductDetailQuery {
  notice?: unknown;
}

interface ConductModerationActions {
  createBan(input: CreateBanInput): Promise<PlayerBan>;
  liftBan(
    banId: string,
    actorPlayerId: string,
    reason: string,
    now: Date,
    correlationId: string,
  ): Promise<PlayerBan>;
}

interface ConductDetailRenderOptions {
  error?: string;
  notice?: string;
  statusCode?: number;
  drafts?: ConductDetailDrafts;
}

function noStore(reply: FastifyReply): FastifyReply {
  return reply.header("Cache-Control", "private, no-store");
}

function actorPlayerId(request: FastifyRequest): string {
  const staff = request.staffPlayer;
  if (!staff?.id) {
    throw new Error("conduct routes must be registered inside the manager scope");
  }
  return staff.id;
}

/** Drizzle query errors include bound parameters in their messages. Conduct
 * inputs are private, so logs receive only bounded identifiers that cannot
 * carry a note, allegation, or moderation rationale. */
function safeErrorMetadata(error: unknown): {
  kind: string;
  code?: string;
  causeCode?: string;
} {
  const shaped = typeof error === "object" && error !== null ? error : null;
  const rawName = shaped && "name" in shaped ? (shaped as { name?: unknown }).name : undefined;
  const kind =
    typeof rawName === "string" && SAFE_ERROR_TOKEN.test(rawName) ? rawName : "UnknownError";
  const rawCode = shaped && "code" in shaped ? (shaped as { code?: unknown }).code : undefined;
  const code = typeof rawCode === "string" && SAFE_ERROR_TOKEN.test(rawCode) ? rawCode : undefined;
  const cause = shaped && "cause" in shaped ? (shaped as { cause?: unknown }).cause : undefined;
  const causeCodeValue =
    typeof cause === "object" && cause !== null && "code" in cause
      ? (cause as { code?: unknown }).code
      : undefined;
  const causeCode =
    typeof causeCodeValue === "string" && SAFE_ERROR_TOKEN.test(causeCodeValue)
      ? causeCodeValue
      : undefined;
  return { kind, ...(code ? { code } : {}), ...(causeCode ? { causeCode } : {}) };
}

/** Manager form parsing preserves duplicate keys. Scalar controls use the last
 * submitted value, matching the manager scope's established hidden+checkbox
 * convention without ever stringifying an attacker-supplied object. */
function formText(value: unknown): string {
  const selected = Array.isArray(value) ? value.at(-1) : value;
  return typeof selected === "string" ? selected : "";
}

/** A security-significant checkbox is true only when every supplied value is
 * affirmative. Mixed duplicate values fail closed. */
function checked(value: unknown): boolean {
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return (
    values.length > 0 &&
    values.every((entry) => typeof entry === "string" && ["1", "true", "on"].includes(entry.trim()))
  );
}

function parseExpiry(value: unknown, now: Date): Date | null | "invalid" {
  const raw = formText(value).trim();
  if (!raw) return null;
  const parsed = new Date(/(?:Z|[+-]\d\d:\d\d)$/u.test(raw) ? raw : `${raw}Z`);
  return Number.isFinite(parsed.getTime()) && parsed > now ? parsed : "invalid";
}

function noticeText(value: unknown): string | undefined {
  switch (formText(value)) {
    case "transitioned":
      return "Conduct report status updated and the triage note was recorded.";
    case "noted":
      return "Staff note added to the triage history.";
    case "banned":
      return "Platform ban recorded. Access checks enforce it immediately.";
    case "lifted":
      return "Platform ban lifted. Access checks reflect the change immediately.";
    default:
      return undefined;
  }
}

function conductPageNumber(value: unknown): number | null {
  const raw = formText(value).trim();
  if (!raw) return 1;
  if (!/^[1-9][0-9]*$/u.test(raw)) return null;
  const page = Number(raw);
  const offset = (page - 1) * CONDUCT_PAGE_SIZE;
  return Number.isSafeInteger(page) && Number.isSafeInteger(offset) ? page : null;
}

function exactIsoTimestamp(value: unknown): Date | null {
  const raw = formText(value).trim();
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === raw ? parsed : null;
}

function personView(
  playerId: string,
  names: ReadonlyMap<string, string | null>,
): ConductPersonView {
  return { id: playerId, displayName: names.get(playerId) ?? null };
}

async function loadPeople(
  db: Db,
  playerIds: readonly string[],
): Promise<Map<string, string | null>> {
  const ids = [...new Set(playerIds)];
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.players.id, displayName: schema.players.displayName })
    .from(schema.players)
    .where(inArray(schema.players.id, ids));
  return new Map(rows.map((row) => [row.id, row.displayName]));
}

async function loadActiveBans(db: Db, playerId: string, now: Date): Promise<PlayerBan[]> {
  const rows = await db
    .select()
    .from(schema.playerBans)
    .where(eq(schema.playerBans.playerId, playerId))
    .orderBy(desc(schema.playerBans.issuedAt));
  return rows.filter((ban) => !ban.liftedAt && (!ban.expiresAt || ban.expiresAt > now));
}

function banView(ban: PlayerBan): ConductActiveBanView {
  return {
    id: ban.id,
    scope: ban.scope,
    roomUrl: ban.roomUrl,
    reason: ban.reason,
    issuedAt: ban.issuedAt,
    expiresAt: ban.expiresAt,
  };
}

function detailPath(reportId: string, notice?: string): string {
  const suffix = notice ? `?notice=${encodeURIComponent(notice)}` : "";
  return `/manager/conduct/${encodeURIComponent(reportId)}${suffix}`;
}

function housingBanFailureStatus(error: unknown): 409 | 503 | null {
  if (error instanceof Error && error.message === "plot_claim_lifecycle_required") return 503;
  if (!(error instanceof PlotClaimLifecycleError)) return null;
  return error.statusCode === 403 || error.statusCode === 404 || error.statusCode === 409
    ? 409
    : 503;
}

export function registerConductRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  conduct: ConductReportService,
  moderationAudit: ModerationAuditService,
  moderation: ConductModerationActions,
  disguises?: PeopleRules["disguises"],
): void {
  const sendDetail = async (
    reply: FastifyReply,
    reportId: string,
    options: ConductDetailRenderOptions = {},
  ): Promise<FastifyReply> => {
    if (!UUID.test(reportId)) {
      return noStore(reply)
        .code(404)
        .type("text/html")
        .send(managerPageMessage(config, "Conduct report not found", "No such report.", "conduct"));
    }
    const report = await conduct.get(reportId);
    if (!report) {
      return noStore(reply)
        .code(404)
        .type("text/html")
        .send(managerPageMessage(config, "Conduct report not found", "No such report.", "conduct"));
    }
    const now = new Date();
    const at = report.occurredAt ?? report.createdAt;
    const [notes, activeBans, played, disguised] = await Promise.all([
      conduct.notes(report.id),
      loadActiveBans(db, report.subjectPlayerId, now),
      playedAround(db, report.subjectPlayerId, at),
      disguises?.around(report.subjectPlayerId, at),
    ]);
    const names = await loadPeople(db, [
      report.reporterPlayerId,
      report.subjectPlayerId,
      ...notes.map((note) => note.authorPlayerId),
    ]);
    const renderedNotes: ConductNoteView[] = notes.map((note) => ({
      ...note,
      author: personView(note.authorPlayerId, names),
    }));
    return noStore(reply)
      .code(options.statusCode ?? 200)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Conduct report",
          renderConductDetail(report, {
            reporter: personView(report.reporterPlayerId, names),
            subject: personView(report.subjectPlayerId, names),
            notes: renderedNotes,
            activeBans: activeBans.map(banView),
            played,
            disguised,
            allowedTransitions: allowedConductTransitions(report.status),
            now,
            ...(options.error ? { error: options.error } : {}),
            ...(options.notice ? { notice: options.notice } : {}),
            ...(options.drafts ? { drafts: options.drafts } : {}),
          }),
          { current: "conduct" },
        ),
      );
  };

  const requireReport = async (
    reply: FastifyReply,
    reportId: string,
  ): Promise<ConductReportRow | FastifyReply> => {
    if (!UUID.test(reportId)) {
      return sendDetail(reply, reportId);
    }
    const report = await conduct.get(reportId);
    return report ?? sendDetail(reply, reportId);
  };

  app.get<{ Querystring: ConductListQuery }>("/conduct", async (request, reply) => {
    const rawStatus = formText(request.query.status).trim();
    const status = rawStatus ? parseConductStatus(rawStatus) : null;
    const page = conductPageNumber(request.query.page);
    if (rawStatus && !status) {
      return noStore(reply)
        .code(400)
        .type("text/html")
        .send(
          managerPageMessage(
            config,
            "Invalid conduct filter",
            "Choose a known conduct-report status.",
            "conduct",
          ),
        );
    }
    if (!page) {
      return noStore(reply)
        .code(400)
        .type("text/html")
        .send(
          managerPageMessage(
            config,
            "Invalid conduct page",
            "Choose a positive queue page number.",
            "conduct",
          ),
        );
    }
    const reports = await conduct.list({
      ...(status ? { status } : {}),
      limit: CONDUCT_PAGE_SIZE + 1,
      offset: (page - 1) * CONDUCT_PAGE_SIZE,
    });
    const visibleReports = reports.slice(0, CONDUCT_PAGE_SIZE);
    const names = await loadPeople(
      db,
      visibleReports.flatMap((report) => [report.reporterPlayerId, report.subjectPlayerId]),
    );
    const items: ConductListItem[] = visibleReports.map((report) => ({
      report,
      reporter: personView(report.reporterPlayerId, names),
      subject: personView(report.subjectPlayerId, names),
    }));
    return noStore(reply)
      .type("text/html")
      .send(
        managerLayout(
          config,
          "Conduct",
          renderConductList(items, {
            ...(status ? { status } : {}),
            now: new Date(),
            page,
            hasNext: reports.length > CONDUCT_PAGE_SIZE,
          }),
          { current: "conduct" },
        ),
      );
  });

  app.get<{ Params: { id: string }; Querystring: ConductDetailQuery }>(
    "/conduct/:id",
    async (request, reply) =>
      sendDetail(reply, request.params.id, { notice: noticeText(request.query.notice) }),
  );

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/conduct/:id/transition",
    async (request, reply) => {
      const report = await requireReport(reply, request.params.id);
      if ("send" in report) return report;
      const to = parseConductStatus(formText(request.body?.status).trim());
      const expectedStatus = parseConductStatus(formText(request.body?.expectedStatus).trim());
      const expectedUpdatedAt = exactIsoTimestamp(request.body?.expectedUpdatedAt);
      const note = formText(request.body?.note).trim();
      const notifiedSubject = checked(request.body?.notifiedSubject);
      if (
        !to ||
        !expectedStatus ||
        !expectedUpdatedAt ||
        !note ||
        note.length > MAX_NOTE_LENGTH ||
        !allowedConductTransitions(expectedStatus).includes(to) ||
        (notifiedSubject && to !== "actioned")
      ) {
        return sendDetail(reply, report.id, {
          error: TRANSITION_INPUT_ERROR,
          statusCode:
            expectedStatus && allowedConductTransitions(expectedStatus).length === 0 ? 409 : 400,
          drafts: {
            transition: { ...(to ? { status: to } : {}), note, notifiedSubject },
          },
        });
      }
      const at = new Date();
      let auditRecorded = false;
      try {
        // Audit FIRST. If the transition later refuses or fails, the durable
        // record can only over-report an attempted action; it can never hide one.
        await moderationAudit.record({
          actorPlayerId: actorPlayerId(request),
          action: "conduct_report_status_changed",
          subjectKind: "conduct_report",
          subjectId: report.id,
          reason: note,
          details: {
            observedStatus: expectedStatus,
            observedUpdatedAt: expectedUpdatedAt.toISOString(),
            toStatus: to,
            subjectPlayerId: report.subjectPlayerId,
            notifiedSubject,
          },
        });
        auditRecorded = true;
        await conduct.transition({
          reportId: report.id,
          to,
          expectedStatus,
          expectedUpdatedAt,
          actorPlayerId: actorPlayerId(request),
          note,
          notifiedSubject,
          at,
        });
      } catch (error) {
        request.log.error(
          { failure: safeErrorMetadata(error), reportId: report.id },
          "conduct transition failed",
        );
        const conductError = error instanceof ConductReportError;
        const message = conductError
          ? error.message
          : auditRecorded
            ? TRANSITION_ATTEMPT_ERROR
            : "The moderation ledger was unavailable. Nothing changed; try again when it recovers.";
        return sendDetail(reply, report.id, {
          error: message,
          statusCode: conductError ? 409 : 503,
          drafts: { transition: { status: to, note, notifiedSubject } },
        });
      }
      return noStore(reply).code(303).redirect(detailPath(report.id, "transitioned"));
    },
  );

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/conduct/:id/note",
    async (request, reply) => {
      const report = await requireReport(reply, request.params.id);
      if ("send" in report) return report;
      const note = formText(request.body?.note).trim();
      if (!note || note.length > MAX_NOTE_LENGTH) {
        return sendDetail(reply, report.id, {
          error: "Enter a staff note of 4,000 characters or fewer.",
          statusCode: 400,
          drafts: { note },
        });
      }
      let auditRecorded = false;
      try {
        await moderationAudit.record({
          actorPlayerId: actorPlayerId(request),
          action: "conduct_report_note_added",
          subjectKind: "conduct_report",
          subjectId: report.id,
          reason: note,
          details: { subjectPlayerId: report.subjectPlayerId },
        });
        auditRecorded = true;
        await conduct.addNote({
          reportId: report.id,
          authorPlayerId: actorPlayerId(request),
          body: note,
          at: new Date(),
        });
      } catch (error) {
        request.log.error(
          { failure: safeErrorMetadata(error), reportId: report.id },
          "conduct note failed",
        );
        return sendDetail(reply, report.id, {
          error: auditRecorded
            ? NOTE_ATTEMPT_ERROR
            : "The moderation ledger was unavailable. Nothing changed; try again when it recovers.",
          statusCode: 503,
          drafts: { note },
        });
      }
      return noStore(reply).code(303).redirect(detailPath(report.id, "noted"));
    },
  );

  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>(
    "/conduct/:id/ban",
    async (request, reply) => {
      const report = await requireReport(reply, request.params.id);
      if ("send" in report) return report;
      const now = new Date();
      const scope = formText(request.body?.scope);
      const reasonValue = formText(request.body?.reason);
      const reason = normalizeModerationReason(reasonValue);
      const expiresAt = parseExpiry(request.body?.expiresAt, now);
      const roomUrlValue = formText(request.body?.roomUrl);
      const expiresAtValue = formText(request.body?.expiresAt);
      const roomUrl = scope === "room" ? canonicalRoomUrl(roomUrlValue) : null;
      const actorId = actorPlayerId(request);
      if (
        formText(request.body?.confirm) !== "BAN" ||
        (scope !== "world" && scope !== "room") ||
        !reason ||
        expiresAt === "invalid" ||
        (scope === "room" && !roomUrl) ||
        actorId === report.subjectPlayerId
      ) {
        return sendDetail(reply, report.id, {
          error: BAN_INPUT_ERROR,
          statusCode: 400,
          drafts: {
            ban: {
              ...(scope === "world" || scope === "room" ? { scope } : {}),
              roomUrl: roomUrlValue,
              expiresAt: expiresAtValue,
              reason: reasonValue,
            },
          },
        });
      }
      const correlationId = randomUUID();
      let auditRecorded = false;
      try {
        await moderationAudit.record({
          actorPlayerId: actorId,
          action: "conduct_report_ban_requested",
          subjectKind: "conduct_report",
          subjectId: report.id,
          reason,
          details: {
            correlationId,
            subjectPlayerId: report.subjectPlayerId,
            scope,
            roomUrl,
            expiresAt: expiresAt?.toISOString() ?? null,
            publicReason: CONDUCT_BAN_PUBLIC_REASON,
          },
        });
        auditRecorded = true;
        await moderation.createBan({
          playerId: report.subjectPlayerId,
          actorPlayerId: actorId,
          scope,
          roomUrl,
          // player_bans.reason is returned verbatim to the subject by access
          // enforcement. Keep the staff rationale only in moderation_audit.
          reason: CONDUCT_BAN_PUBLIC_REASON,
          expiresAt,
          now,
          correlationId,
        });
      } catch (error) {
        request.log.error(
          { failure: safeErrorMetadata(error), reportId: report.id, correlationId },
          "conduct platform ban failed",
        );
        const uncertain = error instanceof ModerationCommitUnconfirmedError;
        const housingFailureStatus = housingBanFailureStatus(error);
        return sendDetail(reply, report.id, {
          error:
            housingFailureStatus === 409
              ? BAN_HOUSING_CONFLICT_ERROR
              : housingFailureStatus === 503
                ? BAN_HOUSING_UNAVAILABLE_ERROR
                : uncertain
                  ? BAN_UNCERTAIN_ERROR
                  : auditRecorded
                    ? BAN_ATTEMPT_ERROR
                    : "The moderation ledger was unavailable. No platform ban was attempted.",
          statusCode: housingFailureStatus ?? (uncertain || !auditRecorded ? 503 : 400),
          drafts: {
            ban: {
              scope,
              roomUrl: roomUrlValue,
              expiresAt: expiresAtValue,
              reason: reasonValue,
            },
          },
        });
      }
      return noStore(reply).code(303).redirect(detailPath(report.id, "banned"));
    },
  );

  app.post<{ Params: { id: string; banId: string }; Body: Record<string, unknown> }>(
    "/conduct/:id/bans/:banId/lift",
    async (request, reply) => {
      const report = await requireReport(reply, request.params.id);
      if ("send" in report) return report;
      const reasonValue = formText(request.body?.reason);
      const reason = normalizeModerationReason(reasonValue);
      const [ban] = UUID.test(request.params.banId)
        ? await db
            .select()
            .from(schema.playerBans)
            .where(eq(schema.playerBans.id, request.params.banId))
            .limit(1)
        : [];
      if (
        formText(request.body?.confirm) !== "UNBAN" ||
        !reason ||
        !ban ||
        ban.playerId !== report.subjectPlayerId ||
        ban.liftedAt ||
        (ban.expiresAt && ban.expiresAt <= new Date())
      ) {
        return sendDetail(reply, report.id, {
          error: "That active platform ban could not be lifted. Reload the report and try again.",
          statusCode: 409,
          drafts: { lift: { banId: request.params.banId, reason: reasonValue } },
        });
      }
      const actorId = actorPlayerId(request);
      const now = new Date();
      const correlationId = randomUUID();
      let auditRecorded = false;
      try {
        await moderationAudit.record({
          actorPlayerId: actorId,
          action: "conduct_report_ban_lift_requested",
          subjectKind: "conduct_report",
          subjectId: report.id,
          reason,
          details: {
            correlationId,
            subjectPlayerId: report.subjectPlayerId,
            banId: ban.id,
          },
        });
        auditRecorded = true;
        await moderation.liftBan(ban.id, actorId, reason, now, correlationId);
      } catch (error) {
        request.log.error(
          { failure: safeErrorMetadata(error), reportId: report.id, correlationId },
          "conduct platform ban lift failed",
        );
        const uncertain = error instanceof ModerationCommitUnconfirmedError;
        return sendDetail(reply, report.id, {
          error: uncertain
            ? LIFT_UNCERTAIN_ERROR
            : auditRecorded
              ? LIFT_ATTEMPT_ERROR
              : "The moderation ledger was unavailable. No platform-ban lift was attempted.",
          statusCode: uncertain || !auditRecorded ? 503 : 409,
          drafts: { lift: { banId: ban.id, reason: reasonValue } },
        });
      }
      return noStore(reply).code(303).redirect(detailPath(report.id, "lifted"));
    },
  );
}
