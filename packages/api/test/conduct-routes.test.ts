/**
 * Conduct triage through the exact production manager gate and a real Postgres.
 * This covers the seam mocks cannot: the route's audit-first write, the
 * service's transaction-local actor setting, and the database authority guard
 * all have to agree for a transition to land.
 */
import { fileURLToPath } from "node:url";
import { Writable } from "node:stream";

import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl, eq, schema } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import { createModerationAuditService } from "../src/moderation-audit.ts";
import { createPlayerBan, liftPlayerBan } from "../src/player-management/moderation.ts";
import { PlotClaimLifecycleError } from "../src/plot-claim-lifecycle.ts";
import { createConductReportService } from "../src/reports/conduct-service.ts";
import { registerManagerScopeGuards } from "../src/routes/manager.ts";
import { registerConductRoutes } from "../src/routes/manager/conduct-routes.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";

const TEST_DB = "platform_test_conduct_routes";
const STAFF_EMAIL = "conduct-staff@example.test";
const STAFF_SUB = "conduct-route-staff";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: FastifyInstance;
let staffPlayerId: string;
let reporterPlayerId: string;
let subjectPlayerId: string;
let routeOrder: string[] = [];
let rejectNextAudit = false;
let nextBanError: Error | null = null;
let logOutput = "";

const logStream = new Writable({
  write(chunk, _encoding, callback) {
    logOutput += chunk.toString();
    callback();
  },
});

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  APP_EXTERNAL_URL: "https://app.example.test",
  PLATFORM_ADMIN_EMAILS: STAFF_EMAIL,
} as NodeJS.ProcessEnv);

const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": STAFF_SUB,
  "x-authentik-email": STAFF_EMAIL,
  "x-authentik-username": "conduct-staff",
  origin: config.appExternalUrl,
};

const nonStaffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "conduct-route-player",
  "x-authentik-email": "conduct-player@example.test",
  "x-authentik-username": "conduct-player",
  origin: config.appExternalUrl,
};

async function createPlayer(input: {
  sub: string;
  email: string;
  name: string;
  isStaff?: boolean;
}): Promise<string> {
  const [player] = await db
    .insert(schema.players)
    .values({
      authentikSub: input.sub,
      email: input.email,
      displayName: input.name,
      isStaff: input.isStaff ?? false,
    })
    .returning({ id: schema.players.id });
  if (!player) throw new Error("conduct route player fixture failed");
  return player.id;
}

async function fileReport(input: {
  body?: string;
  category?: "harassment" | "impersonation" | "cheating" | "other";
  at?: Date;
}) {
  return createConductReportService(db as never).create({
    reporterPlayerId,
    subjectPlayerId,
    category: input.category ?? "harassment",
    body: input.body ?? "They kept following me after I asked them to stop.",
    at: input.at ?? new Date(),
  });
}

function form(values: Record<string, string>): string {
  return new URLSearchParams(values).toString();
}

function transitionForm(
  report: { status: string; updatedAt: Date },
  values: Record<string, string>,
): string {
  return form({
    ...values,
    expectedStatus: report.status,
    expectedUpdatedAt: report.updatedAt.toISOString(),
  });
}

beforeAll(async () => {
  const adminUrl = databaseUrl();
  adminPool = new pg.Pool({ connectionString: adminUrl });
  await adminPool.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool.query(`CREATE DATABASE ${TEST_DB}`);
  const testUrl = new URL(adminUrl);
  testUrl.pathname = `/${TEST_DB}`;
  pool = new pg.Pool({ connectionString: testUrl.toString() });
  db = drizzle(pool, { schema });
  await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../db/migrations/engine", import.meta.url)),
  });
  staffPlayerId = await createPlayer({
    sub: STAFF_SUB,
    email: STAFF_EMAIL,
    name: "Staff <Moderator>",
    isStaff: true,
  });
  reporterPlayerId = await createPlayer({
    sub: "conduct-route-reporter",
    email: "conduct-reporter@example.test",
    name: "Reporter & Contact",
  });
  subjectPlayerId = await createPlayer({
    sub: "conduct-route-subject",
    email: "conduct-subject@example.test",
    name: "Reported Player",
  });
  app = Fastify({ logger: { level: "error", stream: logStream } });
  const conduct = createConductReportService(db as never);
  const moderationAudit = createModerationAuditService(db as never);
  app.register(
    async (scope) => {
      registerManagerScopeGuards(scope, config, db as never);
      registerConductRoutes(
        scope,
        config,
        db as never,
        {
          ...conduct,
          transition: async (input) => {
            routeOrder.push("transition");
            return conduct.transition(input);
          },
          addNote: async (input) => {
            routeOrder.push("note");
            return conduct.addNote(input);
          },
        },
        {
          ...moderationAudit,
          record: async (entry) => {
            routeOrder.push("audit");
            if (rejectNextAudit) {
              rejectNextAudit = false;
              throw new Error(`Failed query: moderation audit; params: ${entry.reason}`);
            }
            return moderationAudit.record(entry);
          },
        },
        {
          createBan: async (input) => {
            routeOrder.push("ban");
            if (nextBanError) {
              const error = nextBanError;
              nextBanError = null;
              throw error;
            }
            return createPlayerBan(db as never, input, async () => async (_tx, releaseInput) => ({
              released: [],
              releasedAt: releaseInput.now ?? new Date(),
              furniturePolicy: "preserve",
            }));
          },
          liftBan: async (banId, actorId, reason, now, correlationId) => {
            routeOrder.push("lift");
            return liftPlayerBan(db as never, banId, actorId, reason, now, correlationId);
          },
        },
      );
    },
    { prefix: "/manager" },
  );
  await app.ready();
}, 120_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("conduct manager routes", () => {
  it("keeps the entire queue behind the manager staff gate", async () => {
    const report = await fileReport({ body: "Gate fixture" });
    const anonymous = await app.inject({ method: "GET", url: "/manager/conduct" });
    const nonStaffResponses = await Promise.all([
      app.inject({ method: "GET", url: "/manager/conduct", headers: nonStaffHeaders }),
      app.inject({
        method: "GET",
        url: `/manager/conduct/${report.id}`,
        headers: nonStaffHeaders,
      }),
      app.inject({
        method: "POST",
        url: `/manager/conduct/${report.id}/transition`,
        headers: { ...nonStaffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: form({ status: "reviewing", note: "forged triage" }),
      }),
      app.inject({
        method: "POST",
        url: `/manager/conduct/${report.id}/note`,
        headers: { ...nonStaffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: form({ note: "forged note" }),
      }),
      app.inject({
        method: "POST",
        url: `/manager/conduct/${report.id}/ban`,
        headers: { ...nonStaffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: form({ scope: "world", reason: "forged ban", confirm: "BAN" }),
      }),
      app.inject({
        method: "POST",
        url: `/manager/conduct/${report.id}/bans/${crypto.randomUUID()}/lift`,
        headers: { ...nonStaffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: form({ reason: "forged lift", confirm: "UNBAN" }),
      }),
    ]);

    expect(anonymous.statusCode).toBe(401);
    expect(nonStaffResponses.map((response) => response.statusCode)).toEqual([
      403, 403, 403, 403, 403, 403,
    ]);
    expect((await createConductReportService(db as never).get(report.id))?.status).toBe("new");
    expect(
      await db
        .select()
        .from(schema.moderationAudit)
        .where(eq(schema.moderationAudit.subjectId, report.id)),
    ).toHaveLength(0);
  });

  it("renders the newest-first queue and filters by conduct status", async () => {
    const older = await fileReport({
      body: `Older queue fixture ${crypto.randomUUID()}`,
      at: new Date("2090-01-01T00:00:00.000Z"),
    });
    const newer = await fileReport({
      body: `Newer queue fixture ${crypto.randomUUID()}`,
      category: "cheating",
      at: new Date("2090-01-02T00:00:00.000Z"),
    });
    await createConductReportService(db as never).transition({
      reportId: older.id,
      to: "reviewing",
      expectedStatus: "new",
      expectedUpdatedAt: older.updatedAt,
      actorPlayerId: staffPlayerId,
      note: "Review began",
      at: new Date("2090-01-03T00:00:00.000Z"),
    });

    const all = await app.inject({
      method: "GET",
      url: "/manager/conduct",
      headers: staffHeaders,
    });
    expect(all.statusCode).toBe(200);
    expect(all.headers["cache-control"]).toContain("no-store");
    expect(all.body).toContain('href="/manager/conduct" aria-current="page">Conduct</a>');
    expect(all.body.indexOf(newer.id)).toBeLessThan(all.body.indexOf(older.id));
    expect(all.body).toContain("Reporter &amp; Contact");
    expect(all.body).toContain("Reported Player");

    const reviewing = await app.inject({
      method: "GET",
      url: "/manager/conduct?status=reviewing",
      headers: staffHeaders,
    });
    expect(reviewing.statusCode).toBe(200);
    expect(reviewing.body).toContain(older.id);
    expect(reviewing.body).not.toContain(newer.id);

    const pageMarker = crypto.randomUUID();
    const pagedReports = await db
      .insert(schema.conductReports)
      .values(
        Array.from({ length: 101 }, (_, index) => {
          const at = new Date(Date.UTC(2095, 0, 1, 0, 0, index));
          return {
            reporterPlayerId,
            subjectPlayerId,
            category: "other" as const,
            body: `Pagination fixture ${pageMarker}-${index}`,
            createdAt: at,
            updatedAt: at,
          };
        }),
      )
      .returning({ id: schema.conductReports.id });
    const firstPage = await app.inject({
      method: "GET",
      url: "/manager/conduct",
      headers: staffHeaders,
    });
    const secondPage = await app.inject({
      method: "GET",
      url: "/manager/conduct?page=2",
      headers: staffHeaders,
    });
    expect(firstPage.body).toContain(pagedReports[100]!.id);
    expect(firstPage.body).not.toContain(pagedReports[0]!.id);
    expect(firstPage.body).toContain('rel="next" href="/manager/conduct?page=2"');
    expect(secondPage.body).toContain(pagedReports[0]!.id);
    expect(secondPage.body).toContain('rel="prev" href="/manager/conduct"');
  });

  it("records audit intent before an atomic transition and note", async () => {
    const report = await fileReport({ body: `Transition fixture ${crypto.randomUUID()}` });
    routeOrder = [];
    const response = await app.inject({
      method: "POST",
      url: `/manager/conduct/${report.id}/transition`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: transitionForm(report, {
        status: "actioned",
        note: "Seven-day platform ban applied.",
        notifiedSubject: "true",
      }),
    });
    expect(response.statusCode).toBe(303);
    expect(routeOrder).toEqual(["audit", "transition"]);

    const reloaded = await createConductReportService(db as never).get(report.id);
    expect(reloaded?.status).toBe("actioned");
    expect(reloaded?.subjectNotifiedAt).not.toBeNull();
    const notes = await createConductReportService(db as never).notes(report.id);
    expect(notes).toEqual([
      expect.objectContaining({
        authorPlayerId: staffPlayerId,
        body: "Seven-day platform ban applied.",
        statusAtNote: "actioned",
      }),
    ]);
    const audit = await db
      .select()
      .from(schema.moderationAudit)
      .where(eq(schema.moderationAudit.subjectId, report.id));
    expect(audit).toEqual([
      expect.objectContaining({
        actorPlayerId: staffPlayerId,
        action: "conduct_report_status_changed",
        subjectKind: "conduct_report",
        reason: "Seven-day platform ban applied.",
        details: expect.objectContaining({
          observedStatus: "new",
          observedUpdatedAt: report.updatedAt.toISOString(),
          toStatus: "actioned",
          subjectPlayerId,
          notifiedSubject: true,
        }),
      }),
    ]);

    const terminal = await app.inject({
      method: "POST",
      url: `/manager/conduct/${report.id}/transition`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: transitionForm(reloaded!, {
        status: "reviewing",
        note: "Attempted reopening",
      }),
    });
    expect(terminal.statusCode).toBe(409);
    expect(await createConductReportService(db as never).notes(report.id)).toHaveLength(1);
    expect(
      await db
        .select()
        .from(schema.moderationAudit)
        .where(eq(schema.moderationAudit.subjectId, report.id)),
    ).toHaveLength(1);
  });

  it("refuses a stale browser decision after the report status cycles", async () => {
    const report = await fileReport({ body: `Stale form fixture ${crypto.randomUUID()}` });
    const service = createConductReportService(db as never);
    const reviewing = await service.transition({
      reportId: report.id,
      to: "reviewing",
      expectedStatus: report.status,
      expectedUpdatedAt: report.updatedAt,
      actorPlayerId: staffPlayerId,
      note: "Initial review",
      at: new Date(report.updatedAt.getTime() + 1_000),
    });
    const stalePage = await app.inject({
      method: "GET",
      url: `/manager/conduct/${report.id}`,
      headers: staffHeaders,
    });
    expect(stalePage.body).toContain('name="expectedUpdatedAt"');
    expect(stalePage.body).toContain(`value="${reviewing.updatedAt.toISOString()}"`);

    const needsInfo = await service.transition({
      reportId: report.id,
      to: "needs_info",
      expectedStatus: reviewing.status,
      expectedUpdatedAt: reviewing.updatedAt,
      actorPlayerId: staffPlayerId,
      note: "Asked for more context",
      at: new Date(reviewing.updatedAt.getTime() + 1_000),
    });
    const reviewingAgain = await service.transition({
      reportId: report.id,
      to: "reviewing",
      expectedStatus: needsInfo.status,
      expectedUpdatedAt: needsInfo.updatedAt,
      actorPlayerId: staffPlayerId,
      note: "Context arrived",
      at: new Date(needsInfo.updatedAt.getTime() + 1_000),
    });

    routeOrder = [];
    const response = await app.inject({
      method: "POST",
      url: `/manager/conduct/${report.id}/transition`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: transitionForm(reviewing, {
        status: "declined",
        note: "Decision made against stale evidence",
      }),
    });

    expect(response.statusCode).toBe(409);
    expect(response.body).toContain("report changed after it was loaded");
    expect(routeOrder).toEqual(["audit", "transition"]);
    expect((await service.get(report.id))?.updatedAt).toEqual(reviewingAgain.updatedAt);
    expect((await service.notes(report.id)).map((note) => note.body)).not.toContain(
      "Decision made against stale evidence",
    );
    const [attempt] = await db
      .select()
      .from(schema.moderationAudit)
      .where(eq(schema.moderationAudit.subjectId, report.id));
    expect(attempt?.details).toEqual(
      expect.objectContaining({
        observedStatus: "reviewing",
        observedUpdatedAt: reviewing.updatedAt.toISOString(),
        toStatus: "declined",
      }),
    );
  });

  it("does not mutate when the audit-first transition intent cannot be recorded", async () => {
    const report = await fileReport({ body: `Audit outage fixture ${crypto.randomUUID()}` });
    const secretNote = `private-reporter-detail-${crypto.randomUUID()}`;
    routeOrder = [];
    logOutput = "";
    rejectNextAudit = true;
    const response = await app.inject({
      method: "POST",
      url: `/manager/conduct/${report.id}/transition`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: transitionForm(report, { status: "reviewing", note: secretNote }),
    });

    expect(response.statusCode).toBe(503);
    expect(routeOrder).toEqual(["audit"]);
    expect(logOutput).toContain("conduct transition failed");
    expect(logOutput).not.toContain(secretNote);
    expect((await createConductReportService(db as never).get(report.id))?.status).toBe("new");
    expect(await createConductReportService(db as never).notes(report.id)).toHaveLength(0);
    expect(
      await db
        .select()
        .from(schema.moderationAudit)
        .where(eq(schema.moderationAudit.subjectId, report.id)),
    ).toHaveLength(0);
  });

  it("records an audit-first note without changing report status", async () => {
    const report = await fileReport({ body: `Note fixture ${crypto.randomUUID()}` });
    routeOrder = [];
    const response = await app.inject({
      method: "POST",
      url: `/manager/conduct/${report.id}/note`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: form({ note: "Reporter contacted for a timestamp." }),
    });
    expect(response.statusCode).toBe(303);
    expect(routeOrder).toEqual(["audit", "note"]);
    expect((await createConductReportService(db as never).get(report.id))?.status).toBe("new");
    expect(await createConductReportService(db as never).notes(report.id)).toEqual([
      expect.objectContaining({ body: "Reporter contacted for a timestamp.", statusAtNote: null }),
    ]);
    expect(
      await db
        .select()
        .from(schema.moderationAudit)
        .where(eq(schema.moderationAudit.subjectId, report.id)),
    ).toEqual([expect.objectContaining({ action: "conduct_report_note_added" })]);
  });

  it("uses the existing platform-ban machinery and records its audit intent", async () => {
    const report = await fileReport({ body: `Ban fixture ${crypto.randomUUID()}` });
    routeOrder = [];
    const response = await app.inject({
      method: "POST",
      url: `/manager/conduct/${report.id}/ban`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: form({
        scope: "world",
        reason: "Repeated targeted harassment after warning.",
        confirm: "BAN",
      }),
    });
    expect(response.statusCode).toBe(303);
    expect(routeOrder).toEqual(["audit", "ban"]);
    const bans = await db
      .select()
      .from(schema.playerBans)
      .where(eq(schema.playerBans.playerId, subjectPlayerId));
    const ban = bans.find((candidate) => candidate.reason.includes("conduct-policy violation"));
    expect(ban).toMatchObject({
      playerId: subjectPlayerId,
      issuedByPlayerId: staffPlayerId,
      scope: "world",
      reason: "Access suspended for a conduct-policy violation.",
    });
    expect(ban?.reason).not.toContain("targeted harassment");
    const intents = await db
      .select()
      .from(schema.moderationAudit)
      .where(eq(schema.moderationAudit.subjectId, report.id));
    expect(intents).toEqual([
      expect.objectContaining({
        action: "conduct_report_ban_requested",
        reason: "Repeated targeted harassment after warning.",
        details: expect.objectContaining({
          subjectPlayerId,
          scope: "world",
          publicReason: "Access suspended for a conduct-policy violation.",
        }),
      }),
    ]);
    const banDetails = intents[0]!.details as Record<string, unknown>;
    const adminAudit = await db
      .select()
      .from(schema.playerAdminAudit)
      .where(eq(schema.playerAdminAudit.targetPlayerId, subjectPlayerId));
    expect(adminAudit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "player.ban",
          outcome: "succeeded",
          correlationId: banDetails.correlationId,
          reason: "Access suspended for a conduct-policy violation.",
        }),
      ]),
    );

    routeOrder = [];
    const lifted = await app.inject({
      method: "POST",
      url: `/manager/conduct/${report.id}/bans/${ban!.id}/lift`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: form({ reason: "Safety plan complete.", confirm: "UNBAN" }),
    });
    expect(lifted.statusCode).toBe(303);
    expect(routeOrder).toEqual(["audit", "lift"]);
    const [reloadedBan] = await db
      .select()
      .from(schema.playerBans)
      .where(eq(schema.playerBans.id, ban!.id));
    expect(reloadedBan).toMatchObject({
      liftedByPlayerId: staffPlayerId,
      liftedReason: "Safety plan complete.",
    });
    expect(reloadedBan?.liftedAt).not.toBeNull();
    expect(
      await db
        .select()
        .from(schema.moderationAudit)
        .where(eq(schema.moderationAudit.subjectId, report.id)),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "conduct_report_ban_requested" }),
        expect.objectContaining({ action: "conduct_report_ban_lift_requested" }),
      ]),
    );
  });

  it.each([
    [
      "changed",
      new PlotClaimLifecycleError("claim_owner_changed", 409, "sensitive owner detail"),
      409,
      "property ownership changed",
    ],
    [
      "unavailable",
      new PlotClaimLifecycleError("plot_release_unavailable", 503, "sensitive map-storage detail"),
      503,
      "properties could not be released safely",
    ],
  ])(
    "maps a %s housing-ban failure without exposing internals",
    async (_label, error, status, copy) => {
      const report = await fileReport({ body: `Housing failure fixture ${crypto.randomUUID()}` });
      routeOrder = [];
      logOutput = "";
      nextBanError = error;

      const response = await app.inject({
        method: "POST",
        url: `/manager/conduct/${report.id}/ban`,
        headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: form({
          scope: "world",
          reason: "Remove access and return housing safely.",
          confirm: "BAN",
        }),
      });

      expect(response.statusCode).toBe(status);
      expect(routeOrder).toEqual(["audit", "ban"]);
      expect(response.body).toContain(copy);
      expect(response.body).not.toContain(error.message);
      expect(logOutput).not.toContain(error.message);
    },
  );
});
