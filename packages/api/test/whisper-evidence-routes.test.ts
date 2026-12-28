/**
 * Whisper evidence surface (PR-IC-3 follow-through): the two authority
 * boundaries that carry the privacy promise.
 *   1. Staff can READ an unsealed thread but have NO route that unseals.
 *   2. Break-glass is owner-only (PLATFORM_ADMIN_EMAILS), not staff/GM.
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiConfig } from "../src/config.ts";
import { parseManagerForm } from "../src/routes/manager.ts";
import { registerWhisperEvidenceRoutes } from "../src/routes/manager/whispers-routes.ts";
import type { WhisperEscrowService } from "../src/chat/whisper-escrow.ts";

const OWNER = "owner@example.test";
const STAFF = "staffer@example.test";

const config = {
  brandName: "Manytowns",
  appExternalUrl: "http://app.manytowns.localhost",
  playUrl: "http://play.manytowns.localhost",
  authentikPublicUrl: "https://auth.example.invalid",
  platformAdminEmails: [OWNER],
} as ApiConfig;

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function escrowStub(overrides: Partial<WhisperEscrowService> = {}): WhisperEscrowService {
  return {
    record: async () => {},
    readOwnPrivate: async () => [],
    readPair: async () => [],
    unsealForReport: async () => 0,
    breakGlass: async () => 1,
    readUnsealed: async () => [
      {
        senderPlayerId: "p1",
        recipientPlayerId: "p2",
        body: "the unsealed line",
        createdAt: new Date("2026-08-12T10:00:00.000Z"),
        unsealKind: "report",
      },
    ],
    sweepExpired: async () => 0,
    ...overrides,
  };
}

/** `email` is the DB row the route looks up for the owner check. */
async function evidenceApp(
  escrow: WhisperEscrowService,
  email: string,
  recordAudit: (entry: unknown) => Promise<void> = async () => {},
): Promise<FastifyInstance> {
  const app = Fastify();
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_req, body, done) => done(null, parseManagerForm(body as string)),
  );
  app.addHook("preHandler", async (request) => {
    (
      request as FastifyRequest & {
        staffPlayer: { id: string; authentikSub: string; isStaff: boolean; isGm: boolean };
      }
    ).staffPlayer = { id: "staff-1", authentikSub: "sub-1", isStaff: true, isGm: true };
  });
  const db = {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ email }] }) }),
    }),
  } as never;
  registerWhisperEvidenceRoutes(app, config, db, escrow, {
    record: recordAudit as never,
    list: async () => [],
  });
  await app.ready();
  apps.push(app);
  return app;
}

describe("whisper evidence surface", () => {
  it("shows an unsealed thread and offers staff no unseal route", async () => {
    const breakGlass = vi.fn(async () => 1);
    const app = await evidenceApp(escrowStub({ breakGlass }), STAFF);
    const res = await app.inject({ method: "GET", url: "/whispers?thread=p1|p2|2026-08-12" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("the unsealed line");
    // Reading never unseals.
    expect(breakGlass).not.toHaveBeenCalled();
  });

  it("says nothing at all for a sealed thread — no content, no hint", async () => {
    const app = await evidenceApp(escrowStub({ readUnsealed: async () => [] }), STAFF);
    const res = await app.inject({
      method: "GET",
      url: "/whispers?thread=sealed|thread|2026-08-12",
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("staff cannot unseal by their own authority");
    expect(res.body).not.toContain("the unsealed line");
  });

  it("refuses break-glass for a staff/GM who is not a platform owner", async () => {
    const breakGlass = vi.fn(async () => 1);
    const app = await evidenceApp(escrowStub({ breakGlass }), STAFF);
    const res = await app.inject({
      method: "POST",
      url: "/whispers/break-glass",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ thread: "p1|p2|2026-08-12", reason: "emergency" }).toString(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.body).toContain("restricted to platform owners");
    expect(breakGlass).not.toHaveBeenCalled();
  });

  it("records the reason in the moderation ledger BEFORE unsealing", async () => {
    // Audit-first: if the ledger write fails, nothing is unsealed — an
    // emergency read must never exist without its stated reason.
    const order: string[] = [];
    const app = await evidenceApp(
      escrowStub({
        breakGlass: async () => {
          order.push("unseal");
          return 1;
        },
      }),
      OWNER,
      async (entry) => {
        order.push("audit");
        expect(entry).toMatchObject({
          action: "whisper_break_glass",
          subjectKind: "whisper_thread",
          subjectId: "p1|p2|2026-08-12",
          reason: "safety escalation",
        });
      },
    );
    const res = await app.inject({
      method: "POST",
      url: "/whispers/break-glass",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        thread: "p1|p2|2026-08-12",
        reason: "safety escalation",
      }).toString(),
    });
    expect(res.statusCode).toBe(200);
    expect(order).toEqual(["audit", "unseal"]);
  });

  it("does not unseal when the ledger write fails", async () => {
    const breakGlass = vi.fn(async () => 1);
    const app = await evidenceApp(escrowStub({ breakGlass }), OWNER, async () => {
      throw new Error("ledger unavailable");
    });
    const res = await app.inject({
      method: "POST",
      url: "/whispers/break-glass",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ thread: "p1|p2|2026-08-12", reason: "why" }).toString(),
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect(breakGlass).not.toHaveBeenCalled();
  });

  it("allows an owner's break-glass and requires a typed reason", async () => {
    const breakGlass = vi.fn(async () => 2);
    const app = await evidenceApp(escrowStub({ breakGlass }), OWNER);

    const noReason = await app.inject({
      method: "POST",
      url: "/whispers/break-glass",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ thread: "p1|p2|2026-08-12", reason: "  " }).toString(),
    });
    expect(noReason.statusCode).toBe(400);
    expect(breakGlass).not.toHaveBeenCalled();

    const ok = await app.inject({
      method: "POST",
      url: "/whispers/break-glass",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        thread: "p1|p2|2026-08-12",
        reason: "safety escalation 2026-08-12",
      }).toString(),
    });
    expect(ok.statusCode).toBe(200);
    expect(breakGlass).toHaveBeenCalledWith(
      expect.objectContaining({ threadKey: "p1|p2|2026-08-12", actorPlayerId: "staff-1" }),
    );
    expect(ok.body).toContain("Recorded in the moderation ledger with your stated reason");
  });
});
