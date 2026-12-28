import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { eq, schema } from "@manytowns/db";
import { TEST_PROXY_ASSERTION_HEADERS } from "../internal-secret-fixture.ts";
import { app, config, db } from "../support/api-harness.ts";

function proxyJwt(sub: string, authTime: number): string {
  const payload = Buffer.from(JSON.stringify({ sub, auth_time: authTime }), "utf8").toString(
    "base64url",
  );
  return `header.${payload}.proxy-verified-signature`;
}

export function registerMeCases() {
  describe("player endpoints (forward-auth headers)", () => {
    it("should 401 without identity headers", async () => {
      const response = await app.inject({ method: "GET", url: "/me" });
      expect(response.statusCode).toBe(401);
    });

    it("should provision on first visit and converge with an email-keyed game row", async () => {
      // game admin-api path created this placeholder (sub = email)
      await db.insert(schema.players).values({
        authentikSub: "Converge@Example.com",
        email: "converge@example.com",
        displayName: "converge",
      });
      const response = await app.inject({
        method: "GET",
        url: "/me",
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": "real-oidc-sub-123",
          "x-authentik-email": "  converge@example.COM ",
          "x-authentik-username": "Converge",
        },
      });
      expect(response.statusCode).toBe(200);
      const rows = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.email, "converge@example.com"));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.authentikSub).toBe("real-oidc-sub-123");
      expect(rows[0]!.email).toBe("converge@example.com");
    });

    it("should use email before Authentik username for new account display fallback", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/me",
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": "email-display-sub",
          "x-authentik-email": "email-display@example.com",
          "x-authentik-username": "handle-only",
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().displayName).toBe("email-display@example.com");
    });

    it("clears a revocation hold only with Authentik authentication newer than the cutoff", async () => {
      const reauthAfter = new Date("2026-07-22T12:00:00.500Z");
      const [active] = await db
        .insert(schema.players)
        .values({
          authentikSub: "trusted-reauth-sub",
          email: "trusted-reauth@example.com",
          displayName: "Trusted Reauth",
          roomTokenVersion: 4,
          roomTokenReauthRequired: true,
          roomTokenReauthAfter: reauthAfter,
        })
        .returning();
      const staleResponse = await app.inject({
        method: "GET",
        url: "/me",
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": active!.authentikSub,
          "x-authentik-email": active!.email,
          "x-authentik-jwt": proxyJwt(active!.authentikSub, 1_784_721_600),
        },
      });
      expect(staleResponse.statusCode).toBe(200);
      expect(
        await db.query.players.findFirst({ where: eq(schema.players.id, active!.id) }),
      ).toMatchObject({
        identityActive: true,
        roomTokenVersion: 4,
        roomTokenReauthRequired: true,
        roomTokenReauthAfter: reauthAfter,
      });

      const freshResponse = await app.inject({
        method: "GET",
        url: "/me",
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": active!.authentikSub,
          "x-authentik-email": active!.email,
          "x-authentik-jwt": proxyJwt(active!.authentikSub, 1_784_721_602),
        },
      });
      expect(freshResponse.statusCode).toBe(200);
      expect(
        await db.query.players.findFirst({ where: eq(schema.players.id, active!.id) }),
      ).toMatchObject({
        identityActive: true,
        roomTokenVersion: 4,
        roomTokenReauthRequired: false,
        roomTokenReauthAfter: null,
      });

      const [inactive] = await db
        .insert(schema.players)
        .values({
          authentikSub: "inactive-reauth-sub",
          email: "inactive-reauth@example.com",
          displayName: "Inactive Reauth",
          identityActive: false,
          roomTokenVersion: 2,
          roomTokenReauthRequired: true,
          roomTokenReauthAfter: reauthAfter,
        })
        .returning();
      await app.inject({
        method: "GET",
        url: "/me",
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": inactive!.authentikSub,
          "x-authentik-email": inactive!.email,
          "x-authentik-jwt": proxyJwt(inactive!.authentikSub, 1_784_721_602),
        },
      });
      expect(
        await db.query.players.findFirst({ where: eq(schema.players.id, inactive!.id) }),
      ).toMatchObject({
        identityActive: false,
        roomTokenVersion: 2,
        roomTokenReauthRequired: true,
        roomTokenReauthAfter: reauthAfter,
      });
    });

    it("should hide other players' characters", async () => {
      const [owner] = await db
        .insert(schema.players)
        .values({
          authentikSub: "owner-sub",
          email: "owner@example.com",
          displayName: "Owner",
        })
        .returning();
      const [character] = await db
        .insert(schema.characters)
        .values({ playerId: owner!.id, name: "Private Character" })
        .returning();
      const response = await app.inject({
        method: "GET",
        url: `/me/characters/${character!.id}`,
        headers: {
          ...TEST_PROXY_ASSERTION_HEADERS,
          "x-authentik-uid": "someone-else-sub",
          "x-authentik-email": "else@example.com",
        },
      });
      expect(response.statusCode).toBe(404);
    });
  });
}
