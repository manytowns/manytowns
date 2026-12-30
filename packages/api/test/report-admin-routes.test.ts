import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseUrl, eq, inArray, schema } from "@manytowns/db";
import { loadConfig } from "../src/config.ts";
import type { GitHubAppIssueBridge } from "../src/reports/github-app.ts";
import type { FeedbackMediaService } from "../src/reports/feedback-media.ts";
import { registerReportAdminRoutes } from "../src/routes/reports-admin.ts";
import { registerManagerScopeGuards } from "../src/routes/manager.ts";
import {
  TEST_ADMIN_API_TOKEN,
  TEST_PROXY_ASSERTION_HEADERS,
  TEST_REQUIRED_SECRETS,
} from "./internal-secret-fixture.ts";

const TEST_DB = "platform_test_report_admin_routes";
const STAFF_EMAIL = "report-admin@example.test";
const FOREIGN_STAFF_EMAIL = "foreign-report-admin@example.test";
let adminPool: pg.Pool;
let pool: pg.Pool;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof Fastify>;
const createIssue = vi.fn<GitHubAppIssueBridge["createIssue"]>();
const linkExistingIssue = vi.fn<GitHubAppIssueBridge["linkExistingIssue"]>();
const ensureBacklink = vi.fn<GitHubAppIssueBridge["ensureBacklink"]>();
const uploadOwnedBugCapture = vi.fn<FeedbackMediaService["uploadOwnedBugCapture"]>();
const readForStaff = vi.fn<FeedbackMediaService["readForStaff"]>();
const purgeForStaff = vi.fn<FeedbackMediaService["purgeForStaff"]>();
const reconcileExpired = vi.fn<FeedbackMediaService["reconcileExpired"]>();

const config = loadConfig({
  ...TEST_REQUIRED_SECRETS,
  ADMIN_API_TOKEN: TEST_ADMIN_API_TOKEN,
  APP_EXTERNAL_URL: "https://app.example.test",
  PLATFORM_ADMIN_EMAILS: `${STAFF_EMAIL},${FOREIGN_STAFF_EMAIL}`,
} as NodeJS.ProcessEnv);

const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "report-admin-sub",
  "x-authentik-email": STAFF_EMAIL,
  "x-authentik-username": "report-admin",
  origin: config.appExternalUrl,
};

function expectReportManagerChrome(body: string) {
  expect(body).toContain('<body class="page-admin">');
  expect(body).toContain('href="/manager/" aria-current="page">Manage</a>');
  const managerNav = body.match(
    /<nav class="account-strip manage-strip" aria-label="Manage sections">[\s\S]*?<\/nav>/u,
  )?.[0];
  expect(managerNav).toBeDefined();
  expect(managerNav).toContain('href="/manager/rooms">Rooms</a>');
  expect(managerNav).toContain('href="/manager/assets/avatars">Avatars</a>');
  expect(managerNav).toContain('href="/manager/assets/props">Props</a>');
  expect(managerNav).toContain('href="/manager/reports" aria-current="page">Reports</a>');
}

async function seedReport() {
  const [item] = await db
    .insert(schema.feedbackItems)
    .values({
      type: "bug",
      visibility: "staff",
      reporterAuthentikSub: "route-reporter-sub",
      persona: "Route Reporter",
      title: "Route bridge failure",
      body: "This report must survive a GitHub outage.",
      category: "world",
      userAgent: 'Route Browser <script>alert("x")</script>',
    })
    .returning();
  if (!item) throw new Error("test report insert failed");
  await db.insert(schema.feedbackReporters).values({
    itemId: item.id,
    authentikSub: item.reporterAuthentikSub,
    persona: item.persona,
  });
  await db.insert(schema.feedbackSubscriptions).values({
    itemId: item.id,
    authentikSub: item.reporterAuthentikSub,
  });
  return item;
}

async function seedInboxReport(input: {
  title: string;
  type?: "bug" | "feature" | "asset";
  status?: "new" | "triaged" | "linked" | "shipped" | "declined" | "duplicate";
  category?: string;
  occurrenceCount?: number;
  voteCount?: number;
  linkedIssueNumber?: number;
  linkedIssueNodeId?: string;
  mergedIntoId?: string;
  createdAt?: Date;
}) {
  const type = input.type ?? "bug";
  const status = input.status ?? "new";
  const createdAt = input.createdAt ?? new Date();
  const reporterAuthentikSub = `inbox-${crypto.randomUUID()}`;
  const [item] = await db
    .insert(schema.feedbackItems)
    .values({
      type,
      status,
      visibility: type === "bug" ? "staff" : "public",
      reporterAuthentikSub,
      persona: "Inbox Reporter",
      title: input.title,
      body: "Inbox fixture body.",
      category: input.category ?? "world",
      occurrenceCount: input.occurrenceCount ?? 1,
      voteCount: input.voteCount ?? 0,
      linkedIssueNumber: input.linkedIssueNumber,
      linkedIssueNodeId: input.linkedIssueNodeId,
      mergedIntoId: input.mergedIntoId,
      declineReason: status === "declined" ? "Not planned for this release." : null,
      shippedAt: status === "shipped" ? createdAt : null,
      createdAt,
      updatedAt: createdAt,
    })
    .returning();
  if (!item) throw new Error("inbox report insert failed");
  return item;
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
  const bridge: GitHubAppIssueBridge = {
    createIssue,
    linkExistingIssue,
    ensureBacklink,
  };
  const feedbackMedia: FeedbackMediaService = {
    uploadOwnedBugCapture,
    readForStaff,
    purgeForStaff,
    reconcileExpired,
  };
  app = Fastify();
  // Mirror production wiring: the admin routes ship inside the manager scope
  // and inherit its guards (staff gate, anti-framing headers, form parser), so
  // the harness registers the exact same guard function the app does.
  app.register(
    async (scope: FastifyInstance) => {
      registerManagerScopeGuards(scope, config, db);
      registerReportAdminRoutes(scope, config, db, { githubBridge: bridge, feedbackMedia });
    },
    { prefix: "/manager/reports" },
  );
  await app.ready();
});

beforeEach(() => {
  vi.resetAllMocks();
  ensureBacklink.mockResolvedValue(undefined);
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await adminPool?.query(`DROP DATABASE IF EXISTS ${TEST_DB}`);
  await adminPool?.end();
});

describe("report admin routes", () => {
  it("serves only item-bound staff evidence with inert response headers and explicit purge", async () => {
    const item = await seedReport();
    const now = new Date();
    const [capture] = await db
      .insert(schema.feedbackCaptures)
      .values({
        itemId: item.id,
        reporterAuthentikSub: item.reporterAuthentikSub,
        createdAt: now,
        screenshotUploadExpiresAt: new Date(now.getTime() + 15 * 60 * 1000),
      })
      .returning();
    if (!capture) throw new Error("capture insert failed");
    const [attachment] = await db
      .insert(schema.feedbackAttachments)
      .values({
        captureId: capture.id,
        state: "ready",
        storageKey: `${"a".repeat(64)}.bin`,
        plaintextSha256: "b".repeat(64),
        byteCount: 12,
        width: 2,
        height: 2,
        encryptionVersion: 1,
        expiresAt: new Date(now.getTime() + 60_000),
        createdAt: now,
        readyAt: now,
      })
      .returning();
    if (!attachment) throw new Error("attachment insert failed");
    const bytes = Buffer.from("sanitized-png");
    readForStaff.mockResolvedValueOnce({
      ok: true,
      contentType: "image/png",
      bytes,
      attachment: {
        id: attachment.id,
        captureId: capture.id,
        width: 2,
        height: 2,
        byteCount: bytes.byteLength,
        plaintextSha256: "b".repeat(64),
        expiresAt: new Date(now.getTime() + 60_000),
        readyAt: now,
      },
    });

    const response = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}/evidence/${attachment.id}.png`,
      headers: staffHeaders,
    });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(bytes);
    expect(response.headers["content-type"]).toContain("image/png");
    expect(response.headers["cache-control"]).toBe("no-store");
    // The route's inert media CSP survives the manager scope's onSend guard,
    // which appends the anti-framing directive instead of overwriting.
    expect(response.headers["content-security-policy"]).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
    expect(response.headers["x-content-type-options"]).toBe("nosniff");

    const wrongItem = await app.inject({
      method: "GET",
      url: `/manager/reports/00000000-0000-4000-8000-000000000000/evidence/${attachment.id}.png`,
      headers: staffHeaders,
    });
    expect(wrongItem.statusCode).toBe(404);
    expect(readForStaff).toHaveBeenCalledOnce();

    const detail = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain(`name="confirmPurge" value="${attachment.id}" required`);
    expect(detail.body).toContain('name="issueNumber" type="number" min="1" step="1" required');

    const unconfirmed = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/evidence/${attachment.id}/purge`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: "",
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect(unconfirmed.body).toContain("Purge confirmation required");
    expectReportManagerChrome(unconfirmed.body);
    expect(purgeForStaff).not.toHaveBeenCalled();
    const unconfirmedAudits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    expect(unconfirmedAudits.some((entry) => entry.action === "evidence_purged")).toBe(false);

    purgeForStaff.mockResolvedValueOnce({ ok: true, outcome: "purged" });
    const purged = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/evidence/${attachment.id}/purge`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ confirmPurge: attachment.id }).toString(),
    });
    expect(purged.statusCode).toBe(302);
    expect(purged.headers.location).toContain("evidencePurged=1");
    // D2: the redirect lands on the captures section the purge form lives in.
    expect(purged.headers.location).toContain("#captures");
    expect(purgeForStaff).toHaveBeenCalledWith(attachment.id);
    const audits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    expect(audits.filter((entry) => entry.action === "evidence_purged")).toHaveLength(1);
    expect(audits.find((entry) => entry.action === "evidence_purged")).toMatchObject({
      actor: "report-admin-sub",
      field: "evidence",
      oldValue: { attachmentId: attachment.id, state: "ready" },
      newValue: { attachmentId: attachment.id, outcome: "purged" },
    });

    const noticed = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}?evidencePurged=1`,
      headers: staffHeaders,
    });
    expect(noticed.statusCode).toBe(200);
    expect(noticed.body).toContain(
      "Evidence purged. The staff-only screenshot is permanently removed.",
    );
    expect(noticed.body).toContain("evidence_purged");
    expect(noticed.body).not.toContain(">Undo</button>");
  });

  it("uses asserted identity plus DB staff/GM authority and no-store SSR", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/manager/reports/" });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers["cache-control"]).toBe("no-store");
    expect(anonymous.body).not.toContain('href="/manager/"');
    expect(anonymous.body).not.toContain('aria-label="Manage sections"');

    const nonStaff = await app.inject({
      method: "GET",
      url: "/manager/reports/",
      headers: {
        ...TEST_PROXY_ASSERTION_HEADERS,
        "x-authentik-uid": "ordinary-player-sub",
        "x-authentik-email": "ordinary-player@example.test",
        "x-authentik-username": "ordinary-player",
      },
    });
    expect(nonStaff.statusCode).toBe(403);
    expect(nonStaff.body).toContain("Staff only");
    expect(nonStaff.body).not.toContain('href="/manager/"');
    expect(nonStaff.body).not.toContain('aria-label="Manage sections"');

    const staff = await app.inject({
      method: "GET",
      url: "/manager/reports",
      headers: staffHeaders,
    });
    expect(staff.statusCode).toBe(200);
    expect(staff.headers["cache-control"]).toBe("no-store");
    expect(staff.body).toContain("Bugs and ideas that players sent in.");
    expect(staff.body).toContain("<!doctype html>");
    expectReportManagerChrome(staff.body);

    const missing = await app.inject({
      method: "GET",
      url: "/manager/reports/00000000-0000-4000-8000-000000000000",
      headers: staffHeaders,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.body).toContain("Report not found");
    expectReportManagerChrome(missing.body);
  });

  it("keeps staff report form failures inside the Reports workspace", async () => {
    const item = await seedReport();
    const requests = [
      {
        url: `/manager/reports/${item.id}/roadmap/audit/not-an-audit/undo`,
        payload: "",
        message: "Invalid audit event",
      },
      {
        url: `/manager/reports/${item.id}/asset/classify`,
        payload: "route=unsupported",
        message: "Invalid asset route",
      },
      {
        url: `/manager/reports/${item.id}/asset/review`,
        payload: "decision=unsupported",
        message: "Invalid review decision",
      },
      {
        url: `/manager/reports/${item.id}/asset/handoffs/missing/state`,
        payload: "state=unsupported",
        message: "Invalid handoff state",
      },
      {
        url: `/manager/reports/${item.id}/asset/handoffs/missing/state`,
        payload: "state=claimed",
        message: "Asset handoff update rejected",
      },
      {
        url: `/manager/reports/${item.id}/evidence/${crypto.randomUUID()}/purge`,
        payload: "",
        message: "Purge confirmation required",
      },
    ];

    for (const request of requests) {
      const response = await app.inject({
        method: "POST",
        url: request.url,
        headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: request.payload,
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.body).toContain(request.message);
      expectReportManagerChrome(response.body);
    }
  });

  it("rejects an untrusted mutation before provisioning a bootstrap staff identity", async () => {
    const foreignSub = "foreign-report-admin-sub";
    const response = await app.inject({
      method: "POST",
      url: "/manager/reports/not-a-report/approve",
      headers: {
        ...TEST_PROXY_ASSERTION_HEADERS,
        "x-authentik-uid": foreignSub,
        "x-authentik-email": FOREIGN_STAFF_EMAIL,
        "x-authentik-username": "foreign-report-admin",
        origin: "https://attacker.example",
      },
    });
    expect(response.statusCode).toBe(403);
    expect(response.body).toBe("Forbidden");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(
      await db.select().from(schema.players).where(eq(schema.players.authentikSub, foreignSub)),
    ).toHaveLength(0);
  });

  it("rejects a non-staff mutation without changing the report", async () => {
    const item = await seedReport();
    const response = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/approve`,
      headers: {
        ...TEST_PROXY_ASSERTION_HEADERS,
        "x-authentik-uid": "ordinary-report-player-sub",
        "x-authentik-email": "ordinary-report-player@example.test",
        "x-authentik-username": "ordinary-report-player",
        origin: config.appExternalUrl,
      },
    });
    expect(response.statusCode).toBe(403);
    const [unchanged] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, item.id));
    expect(unchanged?.status).toBe("new");
    const audits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    expect(audits.some((entry) => entry.action === "approve")).toBe(false);
  });

  it("renders and records the one-way manual classification for a legacy asset row", async () => {
    const [item] = await db
      .insert(schema.feedbackItems)
      .values({
        type: "asset",
        visibility: "public",
        reporterAuthentikSub: `legacy-asset-${crypto.randomUUID()}`,
        persona: "Legacy Asset Reporter",
        title: "Legacy market stall request",
        body: "Please add a market stall decoration.",
        category: "legacy asset request",
      })
      .returning();
    if (!item) throw new Error("legacy asset fixture failed");
    await db.insert(schema.feedbackAssetRequests).values({ itemId: item.id });

    const before = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(before.statusCode).toBe(200);
    expect(before.body).toContain("Classify legacy request");
    expect(before.body).toContain("needs_manual_classification");

    const classified = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/classify`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        route: "world_prop",
        placementUse: "A walkable-room market stall prop.",
        reason: "Legacy wording clearly identifies the world-prop lane.",
      }).toString(),
    });
    expect(classified.statusCode).toBe(302);
    expect(classified.headers.location).toContain("assetClassified=1");

    const after = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(after.body).not.toContain("Classify legacy request");
    expect(after.body).toContain("Classification: classified");
    expect(after.body).toContain("route: world_prop");
    const audits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    expect(audits).toEqual(
      expect.arrayContaining([expect.objectContaining({ action: "asset_request_classified" })]),
    );

    const repeated = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/classify`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        route: "avatar_layer",
        placementUse: "Must not replace the existing classification.",
        reason: "Retry.",
      }).toString(),
    });
    expect(repeated.statusCode).toBe(409);
  });

  it("returns 502 on a GitHub outage while leaving the durable DB report unchanged", async () => {
    const item = await seedReport();
    createIssue.mockRejectedValueOnce(new Error("simulated GitHub outage"));
    const response = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/create`,
      headers: staffHeaders,
    });
    expect(response.statusCode).toBe(502);
    expect(response.body).toContain("still safely stored in the DB");
    expect(response.body).not.toContain("simulated GitHub outage");
    const [unchanged] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, item.id));
    expect(unchanged).toMatchObject({
      status: "new",
      linkedIssueNumber: null,
      linkedIssueNodeId: null,
    });
    const linkAudits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    expect(linkAudits.some((entry) => entry.action.startsWith("link_github_"))).toBe(false);
  });

  it("renders and idempotently completes a durable pending backlink repair", async () => {
    const item = await seedReport();
    createIssue.mockResolvedValueOnce({
      number: 801,
      nodeId: "I_pending",
      htmlUrl: "https://github.example.test/issues/801",
      backlinkPosted: false,
    });
    const created = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/create`,
      headers: staffHeaders,
    });
    expect(created.statusCode).toBe(302);
    expect(created.headers.location).toContain("backlinkPending=1");

    const pending = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(pending.statusCode).toBe(200);
    expect(pending.body).toContain("Retry staff backlink");
    expect(pending.body).toContain("issue #801");
    expect(pending.body).toContain("Route Browser &lt;script&gt;");
    expect(pending.body).not.toContain('<script>alert("x")</script>');

    const repaired = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/backlink`,
      headers: staffHeaders,
    });
    expect(repaired.statusCode).toBe(302);
    expect(repaired.headers.location).toContain("backlinkPosted=1");
    const repeated = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/backlink`,
      headers: staffHeaders,
    });
    expect(repeated.statusCode).toBe(302);
    expect(ensureBacklink).toHaveBeenCalledOnce();

    const complete = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(complete.body).not.toContain("Retry staff backlink");
    const audits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    expect(audits.filter((entry) => entry.action === "github_backlink_posted")).toHaveLength(1);
  });

  it("keeps an existing-issue link durable when its first backlink is pending", async () => {
    const item = await seedReport();
    linkExistingIssue.mockResolvedValueOnce({
      number: 804,
      nodeId: "I_existing_pending",
      htmlUrl: "https://github.example.test/issues/804",
      backlinkPosted: false,
    });
    ensureBacklink.mockRejectedValueOnce(new Error("simulated comment outage"));
    const linked = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/link`,
      headers: {
        ...staffHeaders,
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: "issueNumber=804",
    });
    expect(linked.statusCode).toBe(302);
    expect(linked.headers.location).toContain("backlinkPending=1");
    const [stored] = await db
      .select()
      .from(schema.feedbackItems)
      .where(eq(schema.feedbackItems.id, item.id));
    expect(stored).toMatchObject({ status: "linked", linkedIssueNumber: 804 });

    const pending = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(pending.body).toContain("Retry staff backlink");
    const repaired = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/backlink`,
      headers: staffHeaders,
    });
    expect(repaired.statusCode).toBe(302);
    expect(ensureBacklink).toHaveBeenCalledTimes(2);
  });

  it("links two DB reports N:1 while creating only one canonical issue", async () => {
    const first = await seedReport();
    const second = await seedReport();
    createIssue.mockResolvedValueOnce({
      number: 805,
      nodeId: "I_canonical",
      htmlUrl: "https://github.example.test/issues/805",
      backlinkPosted: true,
    });
    const created = await app.inject({
      method: "POST",
      url: `/manager/reports/${first.id}/github/create`,
      headers: staffHeaders,
    });
    expect(created.statusCode).toBe(302);
    linkExistingIssue.mockResolvedValueOnce({
      number: 805,
      nodeId: "I_canonical",
      htmlUrl: "https://github.example.test/issues/805",
      backlinkPosted: false,
    });
    const linked = await app.inject({
      method: "POST",
      url: `/manager/reports/${second.id}/github/link`,
      headers: {
        ...staffHeaders,
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: "issueNumber=805",
    });
    expect(linked.statusCode).toBe(302);
    expect(createIssue).toHaveBeenCalledOnce();
    expect(createIssue.mock.calls[0]?.[2]).toMatch(/^[0-9a-f]{64}$/);
    expect(linkExistingIssue).toHaveBeenCalledOnce();
    expect(ensureBacklink).toHaveBeenCalledOnce();
    const rows = await db
      .select()
      .from(schema.feedbackItems)
      .where(inArray(schema.feedbackItems.id, [first.id, second.id]));
    expect(rows).toHaveLength(2);
    expect(
      rows.every(
        (row) =>
          row.status === "linked" &&
          row.linkedIssueNumber === 805 &&
          row.linkedIssueNodeId === "I_canonical",
      ),
    ).toBe(true);
  });

  it("relinks the retained created issue after undo and rejects a different issue", async () => {
    const item = await seedReport();
    createIssue.mockResolvedValueOnce({
      number: 802,
      nodeId: "I_retained",
      htmlUrl: "https://github.example.test/issues/802",
      backlinkPosted: true,
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/manager/reports/${item.id}/github/create`,
          headers: staffHeaders,
        })
      ).statusCode,
    ).toBe(302);
    const audits = await db
      .select()
      .from(schema.feedbackAudit)
      .where(eq(schema.feedbackAudit.itemId, item.id));
    const createdAudit = audits.find((entry) => entry.action === "link_github_created");
    expect(createdAudit).toBeDefined();
    const undone = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/audit/${createdAudit!.id.toString()}/undo`,
      headers: staffHeaders,
    });
    expect(undone.statusCode).toBe(302);

    const detail = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(detail.body).toContain("creating a second issue is disabled");
    expect(detail.body).toContain(
      'name="issueNumber" type="number" min="1" step="1" value="802" required',
    );

    const wrong = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/link`,
      headers: {
        ...staffHeaders,
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: "issueNumber=803",
    });
    expect(wrong.statusCode).toBe(409);
    expect(linkExistingIssue).not.toHaveBeenCalled();

    linkExistingIssue.mockResolvedValueOnce({
      number: 802,
      nodeId: "I_retained",
      htmlUrl: "https://github.example.test/issues/802",
      backlinkPosted: false,
    });
    const relinked = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/github/link`,
      headers: {
        ...staffHeaders,
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: "issueNumber=802",
    });
    expect(relinked.statusCode).toBe(302);
    expect(linkExistingIssue).toHaveBeenCalledWith(802);
  });

  it("defaults the inbox to active reports and preserves status/type filters across pagination", async () => {
    const active = await seedInboxReport({
      title: `Active filter fixture ${crypto.randomUUID()}`,
      type: "feature",
      createdAt: new Date("2099-01-03T00:00:00.000Z"),
    });
    const declined = await seedInboxReport({
      title: `Declined filter fixture ${crypto.randomUUID()}`,
      type: "feature",
      status: "declined",
      createdAt: new Date("2099-01-04T00:00:00.000Z"),
    });
    const triaged = await seedInboxReport({
      title: `Triaged filter fixture ${crypto.randomUUID()}`,
      type: "feature",
      status: "triaged",
      createdAt: new Date("2099-01-05T00:00:00.000Z"),
    });
    const linked = await seedInboxReport({
      title: `Linked filter fixture ${crypto.randomUUID()}`,
      type: "feature",
      status: "linked",
      linkedIssueNumber: 9_899,
      linkedIssueNodeId: "I_filter_9899",
      createdAt: new Date("2099-01-06T00:00:00.000Z"),
    });
    const shipped = await seedInboxReport({
      title: `Shipped filter fixture ${crypto.randomUUID()}`,
      type: "feature",
      status: "shipped",
      createdAt: new Date("2099-01-07T00:00:00.000Z"),
    });
    const duplicate = await seedInboxReport({
      title: `Duplicate filter fixture ${crypto.randomUUID()}`,
      type: "feature",
      status: "duplicate",
      mergedIntoId: active.id,
      createdAt: new Date("2099-01-08T00:00:00.000Z"),
    });

    const defaultInbox = await app.inject({
      method: "GET",
      url: "/manager/reports",
      headers: staffHeaders,
    });
    expect(defaultInbox.statusCode).toBe(200);
    expectReportManagerChrome(defaultInbox.body);
    expect(defaultInbox.body).toContain(active.title);
    expect(defaultInbox.body).toContain(triaged.title);
    expect(defaultInbox.body).toContain(linked.title);
    expect(defaultInbox.body).not.toContain(declined.title);
    expect(defaultInbox.body).not.toContain(shipped.title);
    expect(defaultInbox.body).not.toContain(duplicate.title);
    // D4: the tabs are the ONE filter UI — the redundant select-based filter
    // form is gone, and the limit control lives in the same toolbar row.
    expect(defaultInbox.body).toContain('class="toolbar"');
    expect(defaultInbox.body).not.toContain('<select name="status">');
    expect(defaultInbox.body).not.toContain('<select name="type">');
    expect(defaultInbox.body).not.toContain("Apply filters");
    expect(defaultInbox.body).toContain('aria-label="Report status filters"');
    expect(defaultInbox.body).toContain('aria-label="Report type filters"');
    expect(defaultInbox.body).toContain(
      'href="/manager/reports?status=active&amp;limit=25&amp;offset=0" aria-current="page">Active</a>',
    );
    expect(defaultInbox.body).toContain(
      'href="/manager/reports?status=active&amp;limit=25&amp;offset=0" aria-current="page">All</a>',
    );
    expect(defaultInbox.body).toContain(".status-new {");
    expect(defaultInbox.body).toContain(".status-triaged {");
    expect(defaultInbox.body).toContain(".status-linked {");
    expect(defaultInbox.body).toContain(".status-shipped {");
    expect(defaultInbox.body).toContain(".status-declined {");
    expect(defaultInbox.body).toContain(".status-duplicate {");

    const declinedOnly = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=%20DECLINED%20&status=all&type=%20FEATURE%20&limit=25&offset=0",
      headers: staffHeaders,
    });
    expect(declinedOnly.statusCode).toBe(200);
    expect(declinedOnly.body).toContain(declined.title);
    expect(declinedOnly.body).not.toContain(active.title);
    expect(declinedOnly.body).toContain('<input type="hidden" name="status" value="declined">');
    expect(declinedOnly.body).toContain('<input type="hidden" name="type" value="feature">');
    expect(declinedOnly.body).toContain(
      'status=declined&amp;limit=25&amp;offset=0&amp;type=feature" aria-current="page">Declined</a>',
    );
    expect(declinedOnly.body).toContain(
      'status=declined&amp;limit=25&amp;offset=0&amp;type=feature" aria-current="page">Feature</a>',
    );

    const normalizedFallback = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=%20not-a-status%20&type=all&limit=50&offset=0",
      headers: staffHeaders,
    });
    expect(normalizedFallback.body).toContain(active.title);
    expect(normalizedFallback.body).not.toContain(declined.title);
    expect(normalizedFallback.body).toContain('aria-current="page">Active</a>');
    expect(normalizedFallback.body).toContain('aria-current="page">All</a>');

    const paged: Awaited<ReturnType<typeof seedInboxReport>>[] = [];
    for (let index = 0; index < 26; index += 1) {
      paged.push(
        await seedInboxReport({
          title: `Paged bug ${index.toString().padStart(2, "0")} ${crypto.randomUUID()}`,
          createdAt: new Date(Date.UTC(2100, 0, index + 1)),
        }),
      );
    }
    const older = paged[0]!;
    const newer = paged[25]!;
    const firstPage = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=all&type=bug&limit=25&offset=0",
      headers: staffHeaders,
    });
    expect(firstPage.body).toContain(newer.title);
    expect(firstPage.body).toContain(newer.id);
    expect(firstPage.body).not.toContain(older.title);
    expect(firstPage.body).toContain("Next");
    expect(firstPage.body).toContain("status=all&amp;limit=25&amp;offset=25&amp;type=bug");

    const secondPage = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=all&type=bug&limit=7&offset=26",
      headers: staffHeaders,
    });
    expect(secondPage.body).toContain(older.title);
    expect(secondPage.body).not.toContain(newer.title);
    expect(secondPage.body).toContain("Previous");
    expect(secondPage.body).toContain('<option value="25" selected>25</option>');

    const clamped = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=all&type=bug&limit=25&offset=1000001",
      headers: staffHeaders,
    });
    expect(clamped.statusCode).toBe(200);
    expect(clamped.body).not.toContain("Showing 1000001");
    expect(clamped.body).toMatch(/Showing [1-9][0-9]*–[1-9][0-9]* of [1-9][0-9]* matching reports/);
  });

  it("shows per-report occurrences and the linked-issue cluster aggregate", async () => {
    const issueNumber = 9_901;
    const first = await seedInboxReport({
      title: `Cluster first ${crypto.randomUUID()}`,
      status: "linked",
      occurrenceCount: 2,
      linkedIssueNumber: issueNumber,
      linkedIssueNodeId: "I_cluster_9901",
      createdAt: new Date("2101-01-02T00:00:00.000Z"),
    });
    await seedInboxReport({
      title: `Cluster second ${crypto.randomUUID()}`,
      status: "linked",
      occurrenceCount: 3,
      linkedIssueNumber: issueNumber,
      linkedIssueNodeId: "I_cluster_9901",
      createdAt: new Date("2101-01-01T00:00:00.000Z"),
    });

    const detail = await app.inject({
      method: "GET",
      url: `/manager/reports/${first.id}`,
      headers: staffHeaders,
    });
    expect(detail.statusCode).toBe(200);
    expectReportManagerChrome(detail.body);
    expect(detail.body).toContain('<a href="/manager/reports">← Reports</a>');
    expect(detail.body).toContain('<label class="flabel" for="report-id">Report ID</label>');
    expect(detail.body).toContain('<input id="report-id"');
    expect(detail.body).toContain(`value="${first.id}" readonly`);
    expect(detail.body).toContain("Occurrences <b>2</b>");
    expect(detail.body).toContain("Linked issue reports <b>2</b>");
    expect(detail.body).toContain("Linked issue occurrences <b>5</b>");
    expect(detail.body).toContain("2 reports · 5 occurrences");

    const inbox = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=linked&type=bug&limit=100&offset=0",
      headers: staffHeaders,
    });
    expect(inbox.body).toContain("#9901");
    expect(inbox.body).toContain("(2 reports, 5 occurrences)");
  });

  it("offers titled merge survivors, requires confirmation, and exposes immediate undo", async () => {
    const survivor = await seedInboxReport({
      title: `Broken fountain smoke ${crypto.randomUUID()}`,
      type: "feature",
      category: "world polish",
      createdAt: new Date("2102-01-02T00:00:00.000Z"),
    });
    const source = await seedInboxReport({
      title: survivor.title,
      type: "feature",
      category: "world polish",
      createdAt: new Date("2102-01-03T00:00:00.000Z"),
    });

    const before = await app.inject({
      method: "GET",
      url: `/manager/reports/${source.id}`,
      headers: staffHeaders,
    });
    expect(before.statusCode).toBe(200);
    expect(before.body).toContain(survivor.title);
    expect(before.body).toContain(survivor.id);
    expect(before.body).toContain("Suggested because: Same title");
    expect(before.body).toContain(`name="confirmSurvivor" value="${survivor.id}" required`);
    expect(before.body).toContain("Merge into this");
    expect(before.body).toContain(
      '<span class="flabel">Player-facing decline reason</span><textarea name="reason" maxlength="2000" required>',
    );

    const unconfirmed = await app.inject({
      method: "POST",
      url: `/manager/reports/${source.id}/merge`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        survivorId: survivor.id,
        reason: "Same player-visible request.",
      }).toString(),
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect(unconfirmed.body).toContain("Merge confirmation required");

    const merged = await app.inject({
      method: "POST",
      url: `/manager/reports/${source.id}/merge`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        survivorId: survivor.id,
        confirmSurvivor: survivor.id,
        reason: "Same player-visible request.",
      }).toString(),
    });
    expect(merged.statusCode).toBe(302);
    expect(merged.headers.location).toMatch(
      new RegExp(`/manager/reports/${source.id}\\?merged=1&auditId=[1-9][0-9]*$`),
    );
    const auditId = new URL(merged.headers.location!, config.appExternalUrl).searchParams.get(
      "auditId",
    );
    expect(auditId).toMatch(/^[1-9][0-9]*$/);

    const after = await app.inject({
      method: "GET",
      url: merged.headers.location!,
      headers: staffHeaders,
    });
    expect(after.statusCode).toBe(200);
    expect(after.body).toContain(
      "Duplicate merged; votes, subscribers, reporters, and wording were retained.",
    );
    expect(after.body).toContain(`>${survivor.title}</a>`);
    expect(after.body).toContain(`>${survivor.id}</code>`);
    expect(after.body).toContain(">Undo</button>");
    // D2: every audit row carries an id anchor for :target row highlighting.
    expect(after.body).toContain(`<tr id="audit-${auditId}">`);
    const undoPath = `/manager/reports/${source.id}/audit/${auditId}/undo`;
    expect(after.body.split(undoPath)).toHaveLength(3);

    const forged = await app.inject({
      method: "GET",
      url: `/manager/reports/${source.id}?merged=1&auditId=999999999999999999`,
      headers: staffHeaders,
    });
    expect(forged.body).toContain(
      "Duplicate merged; votes, subscribers, reporters, and wording were retained.",
    );
    expect(forged.body).not.toContain(
      `/manager/reports/${source.id}/audit/999999999999999999/undo`,
    );

    const mismatched = await app.inject({
      method: "GET",
      url: `/manager/reports/${source.id}?approved=1&auditId=${auditId}`,
      headers: staffHeaders,
    });
    expect(mismatched.body).toContain("Report approved for triage.");
    expect(mismatched.body.split(undoPath)).toHaveLength(2);

    const undone = await app.inject({
      method: "POST",
      url: undoPath,
      headers: staffHeaders,
    });
    expect(undone.statusCode).toBe(302);
    // D2: undo lands on the compensating audit row, not the top of the page.
    expect(undone.headers.location).toContain("undone=1");
    expect(undone.headers.location).toMatch(/#audit-[1-9][0-9]*$/);
    const staleNotice = await app.inject({
      method: "GET",
      url: merged.headers.location!,
      headers: staffHeaders,
    });
    expect(staleNotice.body).not.toContain(undoPath);
  });

  it("sorts the inbox by whitelisted vote/occurrence signals and rejects hostile sorts", async () => {
    const category = `sort fixture ${crypto.randomUUID()}`;
    const mostVotes = await seedInboxReport({
      title: `Sort votes high ${crypto.randomUUID()}`,
      category,
      voteCount: 990,
      occurrenceCount: 1,
      createdAt: new Date("2050-01-01T00:00:00.000Z"),
    });
    const mostOccurrences = await seedInboxReport({
      title: `Sort occurrences high ${crypto.randomUUID()}`,
      category,
      voteCount: 500,
      occurrenceCount: 980,
      createdAt: new Date("2050-01-02T00:00:00.000Z"),
    });
    const newest = await seedInboxReport({
      title: `Sort newest ${crypto.randomUUID()}`,
      category,
      voteCount: 1,
      occurrenceCount: 2,
      createdAt: new Date("2150-01-01T00:00:00.000Z"),
    });

    const byVotes = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=all&type=bug&limit=100&offset=0&sort=votes",
      headers: staffHeaders,
    });
    expect(byVotes.statusCode).toBe(200);
    expect(byVotes.body).toContain('<option value="votes" selected>');
    expect(byVotes.body.indexOf(mostVotes.title)).toBeGreaterThan(-1);
    expect(byVotes.body.indexOf(mostVotes.title)).toBeLessThan(
      byVotes.body.indexOf(mostOccurrences.title),
    );
    expect(byVotes.body.indexOf(mostOccurrences.title)).toBeLessThan(
      byVotes.body.indexOf(newest.title),
    );
    // D5: sort threads through the filter tabs and pagination hrefs.
    expect(byVotes.body).toContain(
      "status=all&amp;limit=100&amp;offset=0&amp;type=bug&amp;sort=votes",
    );

    const byOccurrences = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=all&type=bug&limit=100&offset=0&sort=occurrences",
      headers: staffHeaders,
    });
    expect(byOccurrences.statusCode).toBe(200);
    expect(byOccurrences.body).toContain('<option value="occurrences" selected>');
    expect(byOccurrences.body.indexOf(mostOccurrences.title)).toBeGreaterThan(-1);
    expect(byOccurrences.body.indexOf(mostOccurrences.title)).toBeLessThan(
      byOccurrences.body.indexOf(mostVotes.title),
    );

    const hostile = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=all&type=bug&limit=100&offset=0&sort=evil%20DESC",
      headers: staffHeaders,
    });
    expect(hostile.statusCode).toBe(200);
    expect(hostile.body).toContain('<option value="newest" selected>');
    expect(hostile.body).not.toContain("evil");
    expect(hostile.body.indexOf(newest.title)).toBeGreaterThan(-1);
    expect(hostile.body.indexOf(newest.title)).toBeLessThan(hostile.body.indexOf(mostVotes.title));
  });

  it("threads whitelisted list context through rows, the back link, and redirects", async () => {
    const item = await seedInboxReport({
      title: `Back context fixture ${crypto.randomUUID()}`,
      type: "feature",
      status: "new",
      createdAt: new Date("2151-01-01T00:00:00.000Z"),
    });
    const backContext = "status=all&limit=50&offset=0&type=feature&sort=votes";
    const encodedBack = encodeURIComponent(backContext);

    const inbox = await app.inject({
      method: "GET",
      url: "/manager/reports/?status=all&type=feature&limit=50&offset=0&sort=votes",
      headers: staffHeaders,
    });
    expect(inbox.statusCode).toBe(200);
    // Row links carry the serialized list state so the detail page can restore it.
    expect(inbox.body).toContain(`/manager/reports/${item.id}?back=${encodedBack}`);

    const detail = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}?back=${encodedBack}`,
      headers: staffHeaders,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain(
      '<a href="/manager/reports?status=all&amp;limit=50&amp;offset=0&amp;type=feature&amp;sort=votes">← Reports</a>',
    );
    // Forms thread the context back through their POST targets.
    expect(detail.body).toContain(`/manager/reports/${item.id}/approve?back=${encodedBack}`);

    // Hostile back values are round-tripped through the whitelist: foreign keys
    // and values are dropped, leaving only supported list state.
    const hostile = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}?back=${encodeURIComponent(
        "status=declined&evil=<script>alert(1)</script>&redirect=https://attacker.example&type=feature",
      )}`,
      headers: staffHeaders,
    });
    expect(hostile.statusCode).toBe(200);
    expect(hostile.body).toContain(
      '<a href="/manager/reports?status=declined&amp;limit=25&amp;offset=0&amp;type=feature">← Reports</a>',
    );
    expect(hostile.body).not.toContain("evil=");
    expect(hostile.body).not.toContain("attacker.example");

    const oversized = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}?back=${encodeURIComponent(`status=all&junk=${"x".repeat(600)}`)}`,
      headers: staffHeaders,
    });
    expect(oversized.body).toContain('<a href="/manager/reports">← Reports</a>');

    // Post-action redirects preserve the context so the back link survives PRG.
    const approved = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/approve?back=${encodedBack}`,
      headers: staffHeaders,
    });
    expect(approved.statusCode).toBe(302);
    expect(approved.headers.location).toContain("approved=1");
    expect(approved.headers.location).toContain(`back=${encodedBack}`);
  });

  it("re-renders mutation failures on the detail page with submitted values preserved", async () => {
    // Merge 409 (survivor changed): the longest-input destructive form keeps its
    // typed 2000-char reason even though the candidate form is gone.
    const survivor = await seedInboxReport({
      title: `Preserve merge survivor ${crypto.randomUUID()}`,
      type: "feature",
      createdAt: new Date("2152-01-01T00:00:00.000Z"),
    });
    const source = await seedInboxReport({
      title: survivor.title,
      type: "feature",
      createdAt: new Date("2152-01-02T00:00:00.000Z"),
    });
    const mergeReason = `Detailed merge rationale ${"lore ".repeat(300)}${crypto.randomUUID()}`;
    const ghostSurvivorId = crypto.randomUUID();
    const staleMerge = await app.inject({
      method: "POST",
      url: `/manager/reports/${source.id}/merge`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        survivorId: ghostSurvivorId,
        confirmSurvivor: ghostSurvivorId,
        reason: mergeReason,
      }).toString(),
    });
    expect(staleMerge.statusCode).toBe(409);
    expect(staleMerge.body).toContain('role="alert"');
    expect(staleMerge.body).toContain("Survivor changed");
    expect(staleMerge.body).toContain(mergeReason);
    expectReportManagerChrome(staleMerge.body);

    // Merge 400 (unconfirmed): the reason survives INSIDE the candidate form.
    const unconfirmed = await app.inject({
      method: "POST",
      url: `/manager/reports/${source.id}/merge`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        survivorId: survivor.id,
        reason: mergeReason,
      }).toString(),
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect(unconfirmed.body).toContain("Merge confirmation required");
    expect(unconfirmed.body).toContain(
      `<textarea name="reason" maxlength="2000" required>${mergeReason}</textarea>`,
    );

    // Decline 409 on a terminal report: the form is gone, so the typed reason is
    // echoed verbatim instead of being discarded.
    const terminal = await seedInboxReport({
      title: `Preserve decline fixture ${crypto.randomUUID()}`,
      status: "declined",
    });
    const declineReason = `Player-facing decline paragraph ${crypto.randomUUID()}`;
    const decline = await app.inject({
      method: "POST",
      url: `/manager/reports/${terminal.id}/status`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ status: "declined", reason: declineReason }).toString(),
    });
    expect(decline.statusCode).toBe(409);
    expect(decline.body).toContain('role="alert"');
    expect(decline.body).toContain(declineReason);

    // GitHub link 400: the typed issue number survives in the input.
    const linkTarget = await seedInboxReport({
      title: `Preserve issue fixture ${crypto.randomUUID()}`,
    });
    const badIssue = await app.inject({
      method: "POST",
      url: `/manager/reports/${linkTarget.id}/github/link`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: "issueNumber=0",
    });
    expect(badIssue.statusCode).toBe(400);
    expect(badIssue.body).toContain("Invalid issue");
    expect(badIssue.body).toContain(
      'name="issueNumber" type="number" min="1" step="1" value="0" required',
    );
  });

  it("preserves a 20k asset-review JSON across an invalid-JSON re-render", async () => {
    const [item] = await db
      .insert(schema.feedbackItems)
      .values({
        type: "asset",
        visibility: "public",
        reporterAuthentikSub: `review-preserve-${crypto.randomUUID()}`,
        persona: "Review Preserver",
        title: `Review preserve fixture ${crypto.randomUUID()}`,
        body: "Please add a weathered banner prop.",
        category: "asset request",
      })
      .returning();
    if (!item) throw new Error("asset review fixture failed");
    await db.insert(schema.feedbackAssetRequests).values({ itemId: item.id });

    const brokenJson = `{"approval": "approved", "unterminated": "${"x".repeat(500)}`;
    const reviewReason = `Provenance verified against upstream ${crypto.randomUUID()}`;
    const response = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/review`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        decision: "approved",
        reviewJson: brokenJson,
        reason: reviewReason,
      }).toString(),
    });
    expect(response.statusCode).toBe(400);
    expect(response.body).toContain('role="alert"');
    expect(response.body).toContain("Invalid review JSON");
    // The submitted JSON replaces the template in the re-rendered textarea.
    expect(response.body).toContain(`&quot;unterminated&quot;: &quot;${"x".repeat(500)}`);
    expect(response.body).toContain(reviewReason);
    expectReportManagerChrome(response.body);

    // Classification failures preserve both long inputs the same way.
    const placementUse = `Hang from the market scaffolding ${crypto.randomUUID()}`;
    const classifyReason = `Wording identifies the world-prop lane ${crypto.randomUUID()}`;
    const badClassify = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/classify`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        route: "unsupported",
        placementUse,
        reason: classifyReason,
      }).toString(),
    });
    expect(badClassify.statusCode).toBe(400);
    expect(badClassify.body).toContain("Invalid asset route");
    expect(badClassify.body).toContain(
      `<textarea name="placementUse" maxlength="1000" required>${placementUse}</textarea>`,
    );
    expect(badClassify.body).toContain(classifyReason);
  });

  it("guards the roadmap form with an updatedAt token and preserves values on 409", async () => {
    const item = await seedInboxReport({
      title: `Roadmap concurrency fixture ${crypto.randomUUID()}`,
      type: "feature",
      status: "new",
    });

    const fresh = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(fresh.statusCode).toBe(200);
    // No roadmap row yet: the token is the empty sentinel.
    expect(fresh.body).toContain('<input type="hidden" name="expectedUpdatedAt" value="">');

    const first = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/roadmap`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        lane: "planned",
        rank: "3",
        publicNote: "First projection note.",
        published: "on",
        expectedUpdatedAt: "",
      }).toString(),
    });
    expect(first.statusCode).toBe(302);
    expect(first.headers.location).toContain("roadmapUpdated=1");
    expect(first.headers.location).toContain("#roadmap");

    const [row] = await db
      .select()
      .from(schema.feedbackRoadmapEntries)
      .where(eq(schema.feedbackRoadmapEntries.itemId, item.id));
    expect(row).toBeDefined();
    const freshToken = row!.updatedAt.toISOString();

    const rendered = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(rendered.body).toContain(
      `<input type="hidden" name="expectedUpdatedAt" value="${freshToken}">`,
    );

    // A stale token (the pre-save empty sentinel) 409s and re-renders with the
    // submitted values preserved AND the fresh token, so resubmit can succeed.
    const staleNote = `Second attempt note ${crypto.randomUUID()}`;
    const stale = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/roadmap`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        lane: "in_progress",
        rank: "7",
        publicNote: staleNote,
        expectedUpdatedAt: "",
      }).toString(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body).toContain('role="alert"');
    expect(stale.body).toContain("Roadmap changed");
    expect(stale.body).toContain(
      `<textarea name="publicNote" maxlength="500">${staleNote}</textarea>`,
    );
    expect(stale.body).toContain('name="rank" type="number" min="0" value="7" required');
    expect(stale.body).toContain('<option value="in_progress" selected>');
    expect(stale.body).toContain(
      `<input type="hidden" name="expectedUpdatedAt" value="${freshToken}">`,
    );
    const [unchanged] = await db
      .select()
      .from(schema.feedbackRoadmapEntries)
      .where(eq(schema.feedbackRoadmapEntries.itemId, item.id));
    expect(unchanged!.publicNote).toBe("First projection note.");

    // Invalid lane 400 also preserves the submitted values.
    const badLane = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/roadmap`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        lane: "warp_speed",
        rank: "9",
        publicNote: staleNote,
        expectedUpdatedAt: freshToken,
      }).toString(),
    });
    expect(badLane.statusCode).toBe(400);
    expect(badLane.body).toContain("Invalid roadmap lane");
    expect(badLane.body).toContain(staleNote);

    // The matching token saves and advances the row.
    const second = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/roadmap`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        lane: "in_progress",
        rank: "7",
        publicNote: staleNote,
        published: "on",
        expectedUpdatedAt: freshToken,
      }).toString(),
    });
    expect(second.statusCode).toBe(302);
    const [updated] = await db
      .select()
      .from(schema.feedbackRoadmapEntries)
      .where(eq(schema.feedbackRoadmapEntries.itemId, item.id));
    expect(updated!.publicNote).toBe(staleNote);
    expect(updated!.lane).toBe("in_progress");
  });

  it("requires a reason for destructive handoff transitions behind a placeholder select", async () => {
    const [item] = await db
      .insert(schema.feedbackItems)
      .values({
        type: "asset",
        visibility: "public",
        reporterAuthentikSub: `handoff-guard-${crypto.randomUUID()}`,
        persona: "Handoff Guard",
        title: `Handoff guard fixture ${crypto.randomUUID()}`,
        body: "Please add a rusted signpost prop.",
        category: "asset request",
      })
      .returning();
    if (!item) throw new Error("handoff fixture failed");
    await db.insert(schema.feedbackAssetRequests).values({ itemId: item.id });

    const classify = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/classify`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        route: "world_prop",
        placementUse: "Roadside placement near the gate.",
        reason: "Clear world-prop request.",
      }).toString(),
    });
    expect(classify.statusCode).toBe(302);

    const review = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/review`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        decision: "approved",
        reviewJson: JSON.stringify({
          approval: "approved",
          route: "world_prop",
          curatorBrief: "Vetted signpost with confirmed CC-BY-4.0 provenance.",
          provenance: {
            sourceLane: "reference_only",
            sourceUrls: ["https://example.test/vetted-source"],
            offeredLicenseIds: ["CC-BY-4.0"],
            electedLicenseId: "CC-BY-4.0",
            licenseEvidenceUrls: ["https://creativecommons.org/licenses/by/4.0/"],
            authors: ["Verified Artist"],
            attributionUrls: ["https://example.test/vetted-credit"],
          },
        }),
        reason: "License evidence verified.",
      }).toString(),
    });
    expect(review.statusCode).toBe(302);

    const prepared = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/handoff`,
      headers: staffHeaders,
    });
    expect(prepared.statusCode).toBe(302);
    expect(prepared.headers.location).toContain("assetHandoffPrepared=1");
    expect(prepared.headers.location).toContain("#asset-handoff");
    const [handoff] = await db
      .select()
      .from(schema.feedbackAssetHandoffs)
      .where(eq(schema.feedbackAssetHandoffs.itemId, item.id));
    expect(handoff).toBeDefined();

    // D3: no default-selected one-click transition — the select opens on a
    // disabled placeholder so a misclick cannot record `claimed`.
    const detail = await app.inject({
      method: "GET",
      url: `/manager/reports/${item.id}`,
      headers: staffHeaders,
    });
    expect(detail.body).toContain('<select name="state" required');
    expect(detail.body).toContain('<option value="" disabled selected>choose…</option>');

    // Destructive transitions require a server-validated reason.
    const rejectedNoReason = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/handoffs/${handoff!.id}/state`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ state: "rejected" }).toString(),
    });
    expect(rejectedNoReason.statusCode).toBe(400);
    expect(rejectedNoReason.body).toContain('role="alert"');
    expect(rejectedNoReason.body).toContain("Handoff reason required");
    // The submitted choice survives the re-render: rejected is selected and the
    // placeholder no longer is.
    expect(rejectedNoReason.body).toContain('<option value="rejected" selected>rejected</option>');
    expect(rejectedNoReason.body).toContain('<option value="" disabled>choose…</option>');

    const supersededNoReason = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/handoffs/${handoff!.id}/state`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ state: "superseded" }).toString(),
    });
    expect(supersededNoReason.statusCode).toBe(400);
    expect(supersededNoReason.body).toContain("Handoff reason required");

    // Progress transitions stay reason-optional.
    const claimed = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/handoffs/${handoff!.id}/state`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ state: "claimed" }).toString(),
    });
    expect(claimed.statusCode).toBe(302);
    expect(claimed.headers.location).toContain("assetHandoffUpdated=1");
    expect(claimed.headers.location).toContain("#asset-handoff");

    const rejectedWithReason = await app.inject({
      method: "POST",
      url: `/manager/reports/${item.id}/asset/handoffs/${handoff!.id}/state`,
      headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        state: "rejected",
        reason: "Curator found the source license unverifiable.",
      }).toString(),
    });
    expect(rejectedWithReason.statusCode).toBe(302);
    const [rejected] = await db
      .select()
      .from(schema.feedbackAssetHandoffs)
      .where(eq(schema.feedbackAssetHandoffs.id, handoff!.id));
    expect(rejected!.state).toBe("rejected");
  });
});
