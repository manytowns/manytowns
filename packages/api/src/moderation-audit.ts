/**
 * Append-only moderation ledger (the durable home for "why"). The escrow row
 * records who unsealed a whisper and by which authority; this records the
 * stated reason and survives the content's own retention deletion.
 *
 * Writes are audit-FIRST by contract: callers record the intent before taking
 * the action, so a failure can only ever over-record (an audited attempt that
 * then failed) rather than leave an unaudited exposure of private content.
 */
import { desc, eq, schema, type Db } from "@manytowns/db";

export interface ModerationAuditEntry {
  actorPlayerId: string;
  action: string;
  subjectKind: string;
  subjectId: string;
  reason: string;
  details?: Record<string, unknown>;
}

export interface ModerationAuditRow {
  action: string;
  subjectKind: string;
  subjectId: string;
  reason: string;
  actorName: string | null;
  createdAt: Date;
}

export interface ModerationAuditService {
  record(entry: ModerationAuditEntry): Promise<void>;
  list(limit?: number): Promise<ModerationAuditRow[]>;
}

export function createModerationAuditService(db: Db): ModerationAuditService {
  return {
    async record(entry) {
      await db.insert(schema.moderationAudit).values({
        actorPlayerId: entry.actorPlayerId,
        action: entry.action,
        subjectKind: entry.subjectKind,
        subjectId: entry.subjectId,
        reason: entry.reason,
        details: entry.details ?? null,
      });
    },

    async list(limit = 100) {
      const rows = await db
        .select({
          action: schema.moderationAudit.action,
          subjectKind: schema.moderationAudit.subjectKind,
          subjectId: schema.moderationAudit.subjectId,
          reason: schema.moderationAudit.reason,
          actorName: schema.players.displayName,
          createdAt: schema.moderationAudit.createdAt,
        })
        .from(schema.moderationAudit)
        .leftJoin(schema.players, eq(schema.players.id, schema.moderationAudit.actorPlayerId))
        .orderBy(desc(schema.moderationAudit.createdAt))
        .limit(Math.max(1, Math.min(500, limit)));
      return rows;
    },
  };
}
