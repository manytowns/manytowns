/**
 * Conduct reports: filing, triage, and staff notes.
 *
 * The service owns the rules the database cannot express — chiefly that a
 * whisper conversation is unsealed by the REPORTER'S OWN consent and by nothing
 * else. `attachWhisperThread` therefore takes the escrow's unseal function as a
 * dependency and calls it with the reporter's id, so the escrow can refuse a
 * non-participant on its own authority rather than trusting this caller.
 *
 * Everything structural — immutable allegations, one-shot thread attachment,
 * append-only notes, non-deletable reports — is enforced by triggers in
 * migration 0045 as well, so a bug here cannot quietly erode it.
 */
import { and, desc, eq, schema, sql, type Db } from "@manytowns/db";

export type ConductCategory = "harassment" | "impersonation" | "cheating" | "other";
export type ConductStatus = "new" | "reviewing" | "needs_info" | "actioned" | "declined";

export const CONDUCT_CATEGORIES: readonly ConductCategory[] = [
  "harassment",
  "impersonation",
  "cheating",
  "other",
];

export const CONDUCT_STATUSES: readonly ConductStatus[] = [
  "new",
  "reviewing",
  "needs_info",
  "actioned",
  "declined",
];

export const MAX_CONDUCT_BODY = 4000;
export const SYSTEM_ACTOR_CONDUCT_REPORT_ERROR =
  "a system actor cannot be the subject of a conduct report";

/**
 * Which transitions triage may make.
 *
 * `actioned` and `declined` are terminal on purpose: reopening would let a
 * decision be walked back without a trace, and the honest alternative — a new
 * report referencing the old one — leaves both visible.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<ConductStatus, readonly ConductStatus[]>> = {
  new: ["reviewing", "needs_info", "actioned", "declined"],
  reviewing: ["needs_info", "actioned", "declined"],
  needs_info: ["reviewing", "actioned", "declined"],
  actioned: [],
  declined: [],
};

/** Return the service-owned transition choices for the report's current state. */
export function allowedConductTransitions(status: ConductStatus): readonly ConductStatus[] {
  return ALLOWED_TRANSITIONS[status];
}

export class ConductReportError extends Error {}

function errorChainIncludes(error: unknown, message: string): boolean {
  const seen = new Set<unknown>();
  let current = error;
  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if (String((current as { message?: unknown }).message ?? "").includes(message)) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export interface ConductReportRow {
  id: string;
  reporterPlayerId: string;
  subjectPlayerId: string;
  category: ConductCategory;
  body: string;
  roomUrl: string | null;
  occurredAt: Date | null;
  status: ConductStatus;
  whisperThreadKey: string | null;
  subjectNotifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConductReportService {
  create(input: {
    reporterPlayerId: string;
    subjectPlayerId: string;
    category: ConductCategory;
    body: string;
    roomUrl?: string | null;
    occurredAt?: Date | null;
    at: Date;
  }): Promise<ConductReportRow>;
  /**
   * Attach a whisper conversation to a report the reporter themselves filed,
   * and unseal exactly that thread. Returns how many messages were unsealed.
   *
   * Refuses when the caller is not the report's reporter: the consent that
   * justifies an unseal belongs to a participant, and only the reporter's own
   * report can carry it.
   */
  attachWhisperThread(input: {
    reportId: string;
    reporterPlayerId: string;
    threadKey: string;
    at: Date;
  }): Promise<number>;
  transition(input: {
    reportId: string;
    to: ConductStatus;
    /** Status the caller observed before asking for this transition. */
    expectedStatus: ConductStatus;
    /** Row version the caller observed, so a status cycle cannot hide a stale decision. */
    expectedUpdatedAt: Date;
    actorPlayerId: string;
    note: string;
    /** Set when this transition was communicated to the subject. */
    notifiedSubject?: boolean;
    at: Date;
  }): Promise<ConductReportRow>;
  addNote(input: {
    reportId: string;
    authorPlayerId: string;
    body: string;
    at: Date;
  }): Promise<void>;
  list(input?: {
    status?: ConductStatus;
    reporterPlayerId?: string;
    limit?: number;
    offset?: number;
  }): Promise<ConductReportRow[]>;
  get(reportId: string): Promise<ConductReportRow | null>;
  notes(reportId: string): Promise<
    Array<{
      authorPlayerId: string;
      body: string;
      statusAtNote: ConductStatus | null;
      createdAt: Date;
    }>
  >;
}

/** The escrow capability this service needs, narrowed to what it may do. */
export interface ConductWhisperUnsealer {
  unsealForReport(input: {
    reporterPlayerId: string;
    threadKey: string;
    reportId: string;
    at: Date;
  }): Promise<number>;
}

/**
 * A FACTORY rather than an instance, so the unseal can be bound to the same
 * transaction as the attachment that authorises it. An escrow holding its own
 * connection would commit the unseal independently, and a rolled-back consent
 * would leave a permanently unsealed conversation behind it.
 */
export type ConductWhisperUnsealerFactory = (db: Db) => ConductWhisperUnsealer;

export function createConductReportService(
  db: Db,
  whisperEscrow?: ConductWhisperUnsealerFactory,
): ConductReportService {
  const row = (record: typeof schema.conductReports.$inferSelect): ConductReportRow => ({
    id: record.id,
    reporterPlayerId: record.reporterPlayerId,
    subjectPlayerId: record.subjectPlayerId,
    category: record.category as ConductCategory,
    body: record.body,
    roomUrl: record.roomUrl,
    occurredAt: record.occurredAt,
    status: record.status as ConductStatus,
    whisperThreadKey: record.whisperThreadKey,
    subjectNotifiedAt: record.subjectNotifiedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });

  const load = async (reportId: string): Promise<ConductReportRow | null> => {
    const [found] = await db
      .select()
      .from(schema.conductReports)
      .where(eq(schema.conductReports.id, reportId))
      .limit(1);
    return found ? row(found) : null;
  };

  return {
    async create({ reporterPlayerId, subjectPlayerId, category, body, roomUrl, occurredAt, at }) {
      const trimmed = body.trim().slice(0, MAX_CONDUCT_BODY);
      if (!trimmed) throw new ConductReportError("a conduct report needs a body");
      if (reporterPlayerId === subjectPlayerId) {
        // Also a check constraint. Refused here too so the caller gets a
        // legible error rather than a database exception — and because
        // self-reporting would be a route to unsealing one's own whispers.
        throw new ConductReportError("a player cannot report themselves");
      }
      return await db.transaction(async (tx) => {
        // Hold the subject identity stable through the insert. Otherwise a
        // concurrent system-actor designation could race this service guard.
        const [subject] = await tx
          .select({ isNpc: schema.players.isNpc })
          .from(schema.players)
          .where(eq(schema.players.id, subjectPlayerId))
          .limit(1)
          // FK checks take KEY SHARE locks on both player rows. NO KEY UPDATE
          // still blocks an isNpc change without deadlocking reciprocal reports.
          .for("no key update");
        if (subject?.isNpc) {
          throw new ConductReportError(SYSTEM_ACTOR_CONDUCT_REPORT_ERROR);
        }
        const [created] = await tx
          .insert(schema.conductReports)
          .values({
            reporterPlayerId,
            subjectPlayerId,
            category,
            body: trimmed,
            roomUrl: roomUrl ?? null,
            occurredAt: occurredAt ?? null,
            createdAt: at,
            updatedAt: at,
          })
          .returning();
        return row(created!);
      });
    },

    async attachWhisperThread({ reportId, reporterPlayerId, threadKey, at }) {
      if (!whisperEscrow) throw new ConductReportError("whisper escrow is not configured");
      // ONE transaction, because consent and the act it authorises must not be
      // separable. The attachment is written FIRST — migration 0046's guard
      // checks an unseal against the report's own reporter, thread, and
      // counterparty pair, so the report must already name the thread, and the
      // ordering is the honest one regardless: written consent precedes the
      // act. If the unseal then refuses, throwing rolls the attachment back,
      // so a failed consent act leaves no record of consent. A compensating
      // UPDATE could not do this — 0045 forbids changing an attached thread
      // once set, deliberately, so there is no clearing it afterwards.
      return await db.transaction(async (tx) => {
        const [found] = await tx
          .select()
          .from(schema.conductReports)
          .where(eq(schema.conductReports.id, reportId))
          .limit(1)
          .for("update");
        if (!found) throw new ConductReportError("no such report");
        const report = row(found);
        if (report.reporterPlayerId !== reporterPlayerId) {
          // Attaching is a consent act. Only the person who filed the report can
          // perform it, and only for a thread they were in — which the escrow
          // verifies separately below.
          throw new ConductReportError("only the reporter may attach a conversation");
        }
        if (report.whisperThreadKey) {
          throw new ConductReportError("this report already has a conversation attached");
        }
        await tx
          .update(schema.conductReports)
          .set({ whisperThreadKey: threadKey, updatedAt: at })
          .where(eq(schema.conductReports.id, reportId));
        let unsealed: number;
        try {
          unsealed = await whisperEscrow(tx as unknown as Db).unsealForReport({
            reporterPlayerId,
            threadKey,
            reportId,
            at,
          });
        } catch (error) {
          // These database guards are expected consent refusals, not outages.
          // Preserve the driver error as the cause for tests/operator evidence,
          // while giving the route a stable application error it can expose.
          if (errorChainIncludes(error, "does not match conduct-report consent")) {
            throw new ConductReportError("the conversation does not match the reported player", {
              cause: error,
            });
          }
          if (errorChainIncludes(error, "expired whisper escrow cannot be unsealed")) {
            throw new ConductReportError("the selected conversation has expired", {
              cause: error,
            });
          }
          throw error;
        }
        if (unsealed === 0) {
          // Not a participant, or nothing sealed in that thread.
          throw new ConductReportError("no sealed conversation matched that thread");
        }
        return unsealed;
      });
    },

    async transition({
      reportId,
      to,
      expectedStatus,
      expectedUpdatedAt,
      actorPlayerId,
      note,
      notifiedSubject,
      at,
    }) {
      const trimmedNote = note.trim();
      if (!trimmedNote) throw new ConductReportError("a transition needs a note");
      if (notifiedSubject && to !== "actioned") {
        throw new ConductReportError("the subject may be notified only when a report is actioned");
      }
      return db.transaction(async (tx) => {
        // This must be the first SQL in the transaction. The database guards
        // read this LOCAL setting when either the note or report update lands;
        // transaction scope prevents pooled connections from lending one
        // request's authority to the next.
        await tx.execute(
          sql`SELECT set_config('manytowns.conduct_actor_player_id', ${actorPlayerId}, true)`,
        );
        const [found] = await tx
          .select()
          .from(schema.conductReports)
          .where(eq(schema.conductReports.id, reportId))
          .limit(1)
          .for("update");
        if (!found) throw new ConductReportError("no such report");
        const report = row(found);
        if (report.status !== expectedStatus) {
          throw new ConductReportError(
            `report changed from ${expectedStatus} to ${report.status}; reload before deciding`,
          );
        }
        if (report.updatedAt.getTime() !== expectedUpdatedAt.getTime()) {
          throw new ConductReportError(
            "report changed after it was loaded; reload before deciding",
          );
        }
        const allowed = ALLOWED_TRANSITIONS[report.status];
        if (!allowed.includes(to)) {
          throw new ConductReportError(
            allowed.length === 0
              ? `report is ${report.status}, which is terminal`
              : `cannot move a ${report.status} report to ${to}`,
          );
        }
        // The note lands before the update, but both commit together. A status
        // change can therefore never survive without its recorded reasoning.
        await tx.insert(schema.conductReportNotes).values({
          reportId,
          authorPlayerId: actorPlayerId,
          body: trimmedNote,
          statusAtNote: to,
          createdAt: at,
        });
        const [updated] = await tx
          .update(schema.conductReports)
          .set({
            status: to,
            updatedAt: at,
            // Only ever set, never cleared: the subject cannot be un-told.
            ...(notifiedSubject ? { subjectNotifiedAt: at } : {}),
          })
          .where(eq(schema.conductReports.id, reportId))
          .returning();
        return row(updated!);
      });
    },

    async addNote({ reportId, authorPlayerId, body, at }) {
      const trimmed = body.trim();
      if (!trimmed) throw new ConductReportError("a note needs a body");
      await db.transaction(async (tx) => {
        // Keep actor attribution local and make it the first transaction SQL,
        // exactly as in transition above.
        await tx.execute(
          sql`SELECT set_config('manytowns.conduct_actor_player_id', ${authorPlayerId}, true)`,
        );
        const [report] = await tx
          .select({ id: schema.conductReports.id })
          .from(schema.conductReports)
          .where(eq(schema.conductReports.id, reportId))
          .limit(1)
          .for("update");
        if (!report) throw new ConductReportError("no such report");
        await tx.insert(schema.conductReportNotes).values({
          reportId,
          authorPlayerId,
          body: trimmed,
          createdAt: at,
        });
      });
    },

    async list({ status, reporterPlayerId, limit, offset } = {}) {
      const size = Math.max(1, Math.min(200, Math.floor(limit ?? 50)));
      const skip =
        typeof offset === "number" && Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
      const filter =
        status && reporterPlayerId
          ? and(
              eq(schema.conductReports.status, status),
              eq(schema.conductReports.reporterPlayerId, reporterPlayerId),
            )
          : status
            ? eq(schema.conductReports.status, status)
            : reporterPlayerId
              ? eq(schema.conductReports.reporterPlayerId, reporterPlayerId)
              : sql`true`;
      const rows = await db
        .select()
        .from(schema.conductReports)
        .where(filter)
        .orderBy(desc(schema.conductReports.createdAt), desc(schema.conductReports.id))
        .limit(size)
        .offset(skip);
      return rows.map(row);
    },

    get: load,

    async notes(reportId) {
      const rows = await db
        .select()
        .from(schema.conductReportNotes)
        .where(eq(schema.conductReportNotes.reportId, reportId))
        .orderBy(desc(schema.conductReportNotes.createdAt));
      return rows.map((record) => ({
        authorPlayerId: record.authorPlayerId,
        body: record.body,
        statusAtNote: (record.statusAtNote as ConductStatus | null) ?? null,
        createdAt: record.createdAt,
      }));
    },
  };
}

/** Narrow an untrusted string to a category, or null. */
export function parseConductCategory(value: unknown): ConductCategory | null {
  return typeof value === "string" && CONDUCT_CATEGORIES.includes(value as ConductCategory)
    ? (value as ConductCategory)
    : null;
}

/** Narrow an untrusted string to a status, or null. */
export function parseConductStatus(value: unknown): ConductStatus | null {
  return typeof value === "string" && CONDUCT_STATUSES.includes(value as ConductStatus)
    ? (value as ConductStatus)
    : null;
}
