import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { eq, schema, sql, type Db } from "@manytowns/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSettingInquiryService } from "../../src/setting-inquiries.ts";
import { registerManagerScopeGuards } from "../../src/routes/manager.ts";
import { registerSettingInquiryManagerRoutes } from "../../src/routes/manager/setting-inquiries-routes.ts";
import { TEST_PROXY_ASSERTION_HEADERS } from "../internal-secret-fixture.ts";
import { config as plain, db } from "../support/api-harness.ts";

const config = {
  ...plain,
  setting: undefined,
  worldLists: { keepsList: true },
  platformAdminEmails: [...plain.platformAdminEmails, "inquiry-staff@example.com"],
};
const input = () => ({
  id: randomUUID(),
  setting: "inquiry-town",
  settingName: "A riverside town",
  purpose: "pilot" as const,
  groupName: "River chapter",
  role: "Chapter runner",
  replyEmail: "runner@example.com",
  message: "We want to try one scene with our staff.",
});
const staffHeaders = {
  ...TEST_PROXY_ASSERTION_HEADERS,
  "x-authentik-uid": "inquiry-staff",
  "x-authentik-email": "inquiry-staff@example.com",
  "x-authentik-username": "inquiry-staff",
};

export function registerSettingInquiryCases() {
  describe("private setting inquiry storage and staff inbox", () => {
    const apps: FastifyInstance[] = [];
    beforeEach(async () => {
      await db.delete(schema.settingInquiries);
      await db
        .insert(schema.listedSettings)
        .values({ setting: "inquiry-town", name: "A riverside town" })
        .onConflictDoNothing();
    });
    afterEach(async () => {
      await Promise.all(apps.splice(0).map((app) => app.close()));
      await db.delete(schema.settingInquiries);
      await db
        .delete(schema.listedSettings)
        .where(eq(schema.listedSettings.setting, "inquiry-town"));
    });
    const manager = async () => {
      const app = Fastify();
      apps.push(app);
      await app.register(
        async (scope) => {
          registerManagerScopeGuards(scope, config, db);
          registerSettingInquiryManagerRoutes(scope, config, db);
        },
        { prefix: "/manager" },
      );
      await app.ready();
      return app;
    };

    it("keeps a single request across retries and preserves it if its setting is removed", async () => {
      const service = createSettingInquiryService(db);
      const one = input();
      await service.receive(one);
      await Promise.all([
        service.receive(one),
        service.receive({ ...one, replyEmail: "changed@example.com" }),
      ]);
      expect(await service.list("new")).toHaveLength(1);
      expect(await service.find(one.id)).toMatchObject({
        replyEmail: one.replyEmail,
        status: "new",
      });
      const summary = (await service.list("new"))[0]!;
      expect(summary).not.toHaveProperty("replyEmail");
      expect(summary).not.toHaveProperty("message");
      await db.delete(schema.listedSettings).where(eq(schema.listedSettings.setting, one.setting!));
      expect(await service.find(one.id)).toMatchObject({
        setting: null,
        settingName: one.settingName,
      });
    });

    it("submits and retries through the real service with only the runtime column grants", async () => {
      const one = input();
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE manytowns_api_runtime`);
        expect(await tx.execute(sql`SELECT current_user`)).toMatchObject({
          rows: [{ current_user: "manytowns_api_runtime" }],
        });
        // Keep every service operation on the same runtime-restricted connection.
        const service = createSettingInquiryService(tx as unknown as Db);
        await service.receive(one);
        await service.receive({ ...one, replyEmail: "changed@example.com" });
        expect(await service.list("new")).toHaveLength(1);
        expect(await service.find(one.id)).toMatchObject({
          ...one,
          status: "new",
          createdAt: expect.any(Date),
          updatedAt: expect.any(Date),
        });
        expect(await service.setStatus(one.id, "in-progress")).toBe(true);
        expect(await service.find(one.id)).toMatchObject({
          replyEmail: one.replyEmail,
          status: "in-progress",
        });
      });
    });

    it("changes only staff triage status and lists that status", async () => {
      const service = createSettingInquiryService(db);
      const one = input();
      await service.receive(one);
      expect(await service.setStatus(one.id, "in-progress")).toBe(true);
      expect(await service.list("new")).toEqual([]);
      expect(await service.list("in-progress")).toHaveLength(1);
      expect(await service.find(one.id)).toMatchObject({ ...one, status: "in-progress" });
      expect(await service.setStatus(randomUUID(), "closed")).toBe(false);
    });

    it("keeps contact details behind verified manager staff identity", async () => {
      const service = createSettingInquiryService(db);
      const one = { ...input(), groupName: "River <chapter>", message: "<script>bad()</script>" };
      await service.receive(one);
      const app = await manager();
      const detail = `/manager/setting-inquiries/${one.id}`;
      const publicResponse = await app.inject({ url: detail });
      expect(publicResponse.statusCode).toBe(401);
      const spoofed = await app.inject({
        url: detail,
        headers: {
          "x-authentik-uid": "inquiry-staff",
          "x-authentik-email": "inquiry-staff@example.com",
        },
      });
      expect(spoofed.statusCode).toBe(401);
      const player = await app.inject({
        url: detail,
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": "inquiry-player",
          "x-authentik-email": "inquiry-player@example.com",
        },
      });
      expect(player.statusCode).toBe(403);
      for (const response of [publicResponse, spoofed, player]) {
        expect(response.body).not.toContain(one.replyEmail);
        expect(response.body).not.toContain(one.message);
        expect(response.headers["cache-control"]).toBe("no-store");
      }
      const inbox = await app.inject({ url: "/manager/setting-inquiries", headers: staffHeaders });
      expect(inbox.statusCode).toBe(200);
      expect(inbox.body).toContain("River &lt;chapter&gt;");
      expect(inbox.body).not.toContain(one.replyEmail);
      const response = await app.inject({ url: detail, headers: staffHeaders });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(one.replyEmail);
      expect(response.body).toContain("&lt;script&gt;bad()&lt;/script&gt;");
      expect(response.body).not.toContain(one.message);
      expect(response.headers["x-frame-options"]).toBe("DENY");
    });

    it("checks browser origin before provisioning or updating staff state", async () => {
      const service = createSettingInquiryService(db);
      const one = input();
      await service.receive(one);
      const app = await manager();
      const url = `/manager/setting-inquiries/${one.id}/status`;
      const rejectedSub = "inquiry-origin-rejected";
      const rejected = await app.inject({
        method: "POST",
        url,
        headers: {
          ...staffHeaders,
          "x-authentik-uid": rejectedSub,
          origin: "https://other.example.com",
          "content-type": "application/x-www-form-urlencoded",
        },
        payload: "status=closed",
      });
      expect(rejected.statusCode).toBe(403);
      expect(
        await db.query.players.findFirst({ where: eq(schema.players.authentikSub, rejectedSub) }),
      ).toBeUndefined();
      expect((await service.find(one.id))?.status).toBe("new");
      const missing = await app.inject({
        method: "POST",
        url,
        headers: { ...staffHeaders, "content-type": "application/x-www-form-urlencoded" },
        payload: "status=closed",
      });
      expect(missing.statusCode).toBe(403);
      const changed = await app.inject({
        method: "POST",
        url,
        headers: {
          ...staffHeaders,
          origin: config.appExternalUrl,
          "content-type": "application/x-www-form-urlencoded",
        },
        payload: "status=in-progress",
      });
      expect(changed.statusCode).toBe(303);
      expect(changed.headers.location).toBe(`/manager/setting-inquiries/${one.id}`);
      expect((await service.find(one.id))?.status).toBe("in-progress");
      const repeated = await app.inject({
        method: "POST",
        url,
        headers: {
          ...staffHeaders,
          origin: config.appExternalUrl,
          "content-type": "application/x-www-form-urlencoded",
        },
        payload: "status=closed&status=new",
      });
      expect(repeated.statusCode).toBe(400);
      expect((await service.find(one.id))?.status).toBe("in-progress");
    });
  });
}
