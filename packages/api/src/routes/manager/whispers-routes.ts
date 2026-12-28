/**
 * Staff whisper-evidence surface (PR-IC-3 follow-through).
 *
 * Two deliberately unequal capabilities:
 *
 *   - READ an already-unsealed thread. Staff can never unseal by their own
 *     authority; a thread becomes readable because a PARTICIPANT attached it
 *     to their report (/chat/whisper/attach-to-report). Sealed threads return
 *     nothing here — not an error hinting at content, just nothing.
 *   - BREAK-GLASS unseal, restricted to platform owners (PLATFORM_ADMIN_EMAILS)
 *     and requiring a typed reason. It leaves two permanent marks: the escrow
 *     row (unsealKind='break_glass' plus actor and timestamp, one-shot by
 *     migration 0039's trigger) and a moderation_audit row carrying the stated
 *     REASON, which outlives the whisper's own retention deletion. The ledger
 *     write happens BEFORE the unseal, so a failure can only over-record.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { eq, schema, type Db } from "@manytowns/db";
import type { ApiConfig } from "../../config.ts";
import type { WhisperEscrowService } from "../../chat/whisper-escrow.ts";
import type { ModerationAuditService } from "../../moderation-audit.ts";
import { isPlatformAdminEmail } from "../../platform-permissions.ts";
import { esc } from "../_layout.ts";
import { managerLayout } from "./pages.ts";

/** The manager scope decorates this; it carries no email, so owner identity
 * is resolved from the player row rather than assumed from staff status. */
interface StaffRequest extends FastifyRequest {
  staffPlayer?: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
}

function renderThread(
  threadKey: string,
  rows: Array<{ body: string; createdAt: Date; unsealKind: string }>,
  notice?: string,
): string {
  const rendered = rows.length
    ? `<div class="table-wrap"><table>
      <thead><tr><th scope="col">When</th><th scope="col">Unsealed by</th><th scope="col">Message</th></tr></thead>
      <tbody>${rows
        .map(
          (row) =>
            `<tr><td>${esc(row.createdAt.toISOString())}</td><td><span class="status ${
              row.unsealKind === "break_glass" ? "status-warn" : "status-active"
            }">${esc(row.unsealKind)}</span></td><td>${esc(row.body)}</td></tr>`,
        )
        .join("")}</tbody>
    </table></div>`
    : `<p class="dim">Nothing readable for this thread. Whispers are sealed unless a participant attached the conversation to their report — staff cannot unseal by their own authority.</p>`;
  return `${notice ? `<p class="ok-note">${esc(notice)}</p>` : ""}
  <div class="section-head"><h2>Whisper evidence</h2><p>Read-only. Sealed conversations are unreadable here and in the database.</p></div>
  <p class="dim">Thread <code>${esc(threadKey)}</code></p>
  ${rendered}`;
}

export function registerWhisperEvidenceRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  db: Db,
  escrow: WhisperEscrowService,
  moderationAudit: ModerationAuditService,
): void {
  const send = async (
    reply: FastifyReply,
    threadKey: string,
    notice?: string,
  ): Promise<FastifyReply> => {
    const rows = await escrow.readUnsealed(threadKey);
    return reply
      .header("cache-control", "private, no-store")
      .type("text/html")
      .send(
        managerLayout(config, "Whisper evidence", renderThread(threadKey, rows, notice), {
          current: "reports",
        }),
      );
  };

  app.get<{ Querystring: { thread?: string } }>("/whispers", async (request, reply) => {
    const threadKey = (request.query.thread ?? "").trim();
    if (!threadKey) {
      return reply
        .header("cache-control", "private, no-store")
        .type("text/html")
        .send(
          managerLayout(
            config,
            "Whisper evidence",
            `<div class="section-head"><h2>Whisper evidence</h2></div><p class="dim">Open a thread from a report's attached conversation.</p>`,
            { current: "reports" },
          ),
        );
    }
    return send(reply, threadKey);
  });

  app.post<{ Body: { thread?: unknown; reason?: unknown } }>(
    "/whispers/break-glass",
    async (request, reply) => {
      const staff = (request as StaffRequest).staffPlayer;
      // Owner-only: staff and GMs are NOT sufficient. Break-glass exists to be
      // rare and attributable, not convenient. The staff decoration carries no
      // email, so the owner check reads the player row.
      const actorEmail = staff
        ? ((
            await db
              .select({ email: schema.players.email })
              .from(schema.players)
              .where(eq(schema.players.id, staff.id))
              .limit(1)
          )[0]?.email ?? null)
        : null;
      if (!staff || !isPlatformAdminEmail(actorEmail, config)) {
        return reply
          .code(403)
          .type("text/html")
          .send(
            managerLayout(
              config,
              "Whisper evidence",
              `<p class="err-note" role="alert">Break-glass unseal is restricted to platform owners.</p>`,
              { current: "reports" },
            ),
          );
      }
      const threadKey = typeof request.body?.thread === "string" ? request.body.thread.trim() : "";
      const reason = typeof request.body?.reason === "string" ? request.body.reason.trim() : "";
      if (!threadKey || !reason || reason.length > 1000) {
        return send(reply.code(400), threadKey, undefined);
      }
      const at = new Date();
      // Audit FIRST: if the unseal landed but the ledger write failed, an
      // emergency read of private conversation would exist with no stated
      // reason anywhere. Recording first can only over-record.
      await moderationAudit.record({
        actorPlayerId: staff.id,
        action: "whisper_break_glass",
        subjectKind: "whisper_thread",
        subjectId: threadKey,
        reason,
      });
      // The escrow row carries the second, content-bound mark: breakGlass
      // stamps unsealKind='break_glass' with actor and timestamp, made
      // one-shot by migration 0039's trigger.
      const unsealed = await escrow.breakGlass({
        threadKey,
        actorPlayerId: staff.id,
        at,
      });
      request.log.warn(
        { threadKey, actorPlayerId: staff.id, unsealed, reason },
        "whisper break-glass unseal performed",
      );
      return send(
        reply,
        threadKey,
        `Break-glass unsealed ${unsealed} message${unsealed === 1 ? "" : "s"}. Recorded in the moderation ledger with your stated reason; each unsealed message also permanently records that it was opened this way.`,
      );
    },
  );
}
