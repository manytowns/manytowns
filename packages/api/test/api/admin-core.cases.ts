import { beforeAll, describe, expect, it, vi } from "vitest";
import { schema } from "@manytowns/db";
import { buildApp } from "../../src/app.ts";
import { createReadyCharacter } from "../support/api-fixtures.ts";
import { app, AVATAR_TOKEN, config, db, PLAY, TOKEN } from "../support/api-harness.ts";
import { testTown } from "../support/test-town.ts";

export function registerAdminCoreCases() {
  describe("/api/ice-servers", () => {
    it("falls back to configured STUN when issuance fails", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("provider unavailable", { status: 503 })),
      );
      const turnApp = buildApp({
        game: testTown,
        config: {
          ...config,
          stunServerUrls: ["stun:stun.cloudflare.com:3478"],
          cloudflareTurn: {
            keyId: "test-turn-key",
            apiToken: "test-turn-token",
            ttlSeconds: 3_600,
          },
        },
        db,
      });
      await turnApp.ready();

      try {
        const missingIdentifier = await turnApp.inject({
          method: "GET",
          url: "/api/ice-servers",
          headers: { authorization: TOKEN },
        });
        expect(missingIdentifier.statusCode).toBe(400);

        const fallback = await turnApp.inject({
          method: "GET",
          url: "/api/ice-servers?userIdentifier=player%40example.com",
          headers: { authorization: TOKEN },
        });
        expect(fallback.statusCode).toBe(200);
        expect(fallback.json()).toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);
      } finally {
        await turnApp.close();
      }
    });
  });

  describe("admin-api auth", () => {
    it("should reject calls without the raw token", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/map?playUri=x",
      });
      expect(response.statusCode).toBe(403);
    });

    it("should reject Bearer-prefixed tokens (the game sends the raw value)", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/map?playUri=x",
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      expect(response.statusCode).toBe(403);
    });
  });

  describe("avatar internal auth", () => {
    let avatarCharacterId: string;

    beforeAll(async () => {
      const [player] = await db
        .insert(schema.players)
        .values({
          authentikSub: `avatar-internal-${crypto.randomUUID()}`,
          email: "avatar-internal@example.test",
          displayName: "Avatar Internal",
        })
        .returning();
      avatarCharacterId = (await createReadyCharacter(player!.id, "Avatar Internal")).id;
    });

    it.each([
      ["missing", undefined],
      ["wrong", "wrong-avatar-token-000000000000000000"],
      ["admin", TOKEN],
      ["Bearer-prefixed", `Bearer ${AVATAR_TOKEN}`],
    ])("rejects %s credentials", async (_name, authorization) => {
      const response = await app.inject({
        method: "GET",
        url: `/internal/appearance/${avatarCharacterId}`,
        headers: authorization ? { authorization } : undefined,
      });
      expect(response.statusCode).toBe(403);
    });

    it("returns the authoritative appearance only to the avatar token", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/internal/appearance/${avatarCharacterId}`,
        headers: { authorization: AVATAR_TOKEN },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        characterId: avatarCharacterId,
        appearance: { body_type: "male", body_base: "human", skin: "light", layers: {} },
      });
    });

    it("does not let the avatar token call the game Admin API routes", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/api/map?playUri=x",
        headers: { authorization: AVATAR_TOKEN },
      });
      expect(response.statusCode).toBe(403);
    });
  });

  describe("/api/map", () => {
    const get = (playUri: string) =>
      app.inject({
        method: "GET",
        url: `/api/map?playUri=${encodeURIComponent(playUri)}`,
        headers: { authorization: TOKEN },
      });

    it("should derive mapUrl for public /_/ rooms like LocalAdmin does", async () => {
      const response = await get(`${PLAY}/_/global/maps.example.org/office.tmj`);
      const body = response.json();
      expect(body.mapUrl).toBe("http://maps.example.org/office.tmj");
      expect(body.authenticationMandatory).toBe(true);
      expect(body.group).toBeNull();
      expect(body.canReport).toBe(true);
      expect(body.provideDefaultWokaTexture).toBe("random");
      expect(body.skipCameraPage).toBe(true);
      expect(body.bypassPwa).toBe(true);
    });

    it("should serve map-storage /~/ rooms as editable wamUrl rooms", async () => {
      const response = await get(`${PLAY}/~/maps/settlement.wam`);
      const body = response.json();
      expect(body.wamUrl).toBe("http://play.manytowns.localhost/map-storage/maps/settlement.wam");
      expect(body.editable).toBe(true);
      expect(body.group).toBe("manytowns");
    });

    it("should redirect /~/*.tmj to its .wam form", async () => {
      const response = await get(`${PLAY}/~/maps/settlement.tmj`);
      expect(response.json()).toEqual({
        redirectUrl: `${PLAY}/~/maps/settlement.wam`,
      });
    });

    it("rejects a nested /~/ marker instead of resolving it as a local WAM", async () => {
      const response = await get(`${PLAY}/_/global/x/~/maps/zoo/lobby.wam`);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        status: "error",
        code: "UNSUPPORTED_URL_FORMAT",
      });
      expect(response.json()).not.toHaveProperty("wamUrl");
    });

    it("should redirect the bare domain into the start room", async () => {
      const response = await get(`${PLAY}/`);
      expect(response.json().redirectUrl).toBe(`${PLAY}/_/global/example.com/start.tmj`);
    });

    it("should return an ErrorApiData envelope with HTTP 200 for unsupported paths", async () => {
      const response = await get(`${PLAY}/bogus/path`);
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toMatchObject({
        status: "error",
        type: "error",
        code: "UNSUPPORTED_URL_FORMAT",
      });
      expect(typeof body.title).toBe("string");
      expect(typeof body.subtitle).toBe("string");
      expect(typeof body.details).toBe("string");
    });
  });

  describe("Game moderation contract", () => {
    let actorSub: string;
    let targetSub: string;
    let reporterSub: string;
    let actorGameUuid: string;
    let targetGameUuid: string;
    let reporterGameUuid: string;

    beforeAll(async () => {
      actorSub = `moderator-${crypto.randomUUID()}`;
      targetSub = `target-${crypto.randomUUID()}`;
      reporterSub = `reporter-${crypto.randomUUID()}`;
      actorGameUuid = `wa-moderator-${crypto.randomUUID()}`;
      targetGameUuid = `wa-target-${crypto.randomUUID()}`;
      reporterGameUuid = `wa-reporter-${crypto.randomUUID()}`;
      await db.insert(schema.players).values([
        {
          authentikSub: actorSub,
          gameUserUuid: actorGameUuid,
          email: `moderator-${crypto.randomUUID()}@example.test`,
          displayName: "Moderator",
          isStaff: true,
        },
        {
          authentikSub: targetSub,
          gameUserUuid: targetGameUuid,
          email: `target-${crypto.randomUUID()}@example.test`,
          displayName: "Target",
        },
        {
          authentikSub: reporterSub,
          gameUserUuid: reporterGameUuid,
          email: `reporter-${crypto.randomUUID()}@example.test`,
          displayName: "Reporter",
        },
      ]);
    });

    it("answers the pinned GET/POST ban shapes and denies the next room access", async () => {
      const roomUrl = `${PLAY}/_/global/example.com/test-room`;
      const before = await app.inject({
        method: "GET",
        url: `/api/ban?ipAddress=127.0.0.1&token=${encodeURIComponent(targetSub)}&roomUrl=${encodeURIComponent(roomUrl)}`,
        headers: { authorization: TOKEN },
      });
      expect(before.json()).toEqual({ is_banned: false, message: "" });

      const created = await app.inject({
        method: "POST",
        url: "/api/ban",
        headers: { authorization: TOKEN },
        payload: {
          uuidToBan: targetGameUuid,
          playUri: roomUrl,
          name: "Untrusted display label",
          message: "Repeated disruption",
          byUserUuid: actorGameUuid,
        },
      });
      expect(created.statusCode).toBe(200);
      expect(created.json()).toBe(true);

      const after = await app.inject({
        method: "GET",
        url: `/api/ban?ipAddress=127.0.0.1&token=${encodeURIComponent(targetSub)}&roomUrl=${encodeURIComponent(roomUrl)}`,
        headers: { authorization: TOKEN },
      });
      expect(after.json()).toMatchObject({ is_banned: true });
      expect(after.json().message).toContain("Repeated disruption");

      const access = await app.inject({
        method: "GET",
        url: `/api/room/access?userIdentifier=${encodeURIComponent(targetSub)}&playUri=${encodeURIComponent(roomUrl)}`,
        headers: { authorization: TOKEN },
      });
      expect(access.statusCode).toBe(200);
      expect(access.json()).toMatchObject({
        status: "error",
        type: "unauthorized",
        code: "PLAYER_BANNED",
      });
    });

    it("rejects non-moderator bans and stores player reports as structured audit", async () => {
      const roomUrl = `${PLAY}/_/global/example.com/report-room`;
      const forbidden = await app.inject({
        method: "POST",
        url: "/api/ban",
        headers: { authorization: TOKEN },
        payload: {
          uuidToBan: actorGameUuid,
          playUri: roomUrl,
          message: "Not allowed",
          byUserUuid: reporterGameUuid,
        },
      });
      expect(forbidden.statusCode).toBe(403);

      const report = await app.inject({
        method: "POST",
        url: "/api/report",
        headers: { authorization: TOKEN },
        payload: {
          reportedUserUuid: targetGameUuid,
          reportedUserComment: "In-world report details",
          reporterUserUuid: reporterGameUuid,
          reportWorldSlug: roomUrl,
        },
      });
      expect(report.statusCode).toBe(200);
      const audit = await db.query.playerAdminAudit.findFirst({
        where: (row, { eq }) => eq(row.action, "wa.player_report"),
      });
      expect(audit).toMatchObject({ reason: "In-world report details", outcome: "succeeded" });
      expect(audit?.after).toEqual({ roomUrl });

      const duplicate = await app.inject({
        method: "POST",
        url: "/api/report",
        headers: { authorization: TOKEN },
        payload: {
          reportedUserUuid: targetGameUuid,
          reportedUserComment: "In-world report details",
          reporterUserUuid: reporterGameUuid,
          reportWorldSlug: roomUrl,
        },
      });
      expect(duplicate.statusCode).toBe(429);

      for (let index = 2; index <= 5; index += 1) {
        const accepted = await app.inject({
          method: "POST",
          url: "/api/report",
          headers: { authorization: TOKEN },
          payload: {
            reportedUserUuid: targetGameUuid,
            reportedUserComment: `Distinct in-world report ${index}`,
            reporterUserUuid: reporterGameUuid,
            reportWorldSlug: roomUrl,
          },
        });
        expect(accepted.statusCode).toBe(200);
      }
      const limited = await app.inject({
        method: "POST",
        url: "/api/report",
        headers: { authorization: TOKEN },
        payload: {
          reportedUserUuid: targetGameUuid,
          reportedUserComment: "Sixth in-world report",
          reporterUserUuid: reporterGameUuid,
          reportWorldSlug: roomUrl,
        },
      });
      expect(limited.statusCode).toBe(429);
    });

    it("keeps game callback UUIDs distinct from current Authentik identifiers", async () => {
      const collision = `identity-domain-collision-${crypto.randomUUID()}`;
      const convergedSub = `identity-domain-converged-${crypto.randomUUID()}`;
      const currentWaUuid = `identity-domain-current-wa-${crypto.randomUUID()}`;
      await db.insert(schema.players).values([
        {
          authentikSub: convergedSub,
          gameUserUuid: collision,
          email: `identity-domain-converged-${crypto.randomUUID()}@example.test`,
          displayName: "Converged game identity",
        },
        {
          authentikSub: collision,
          gameUserUuid: currentWaUuid,
          email: `identity-domain-current-${crypto.randomUUID()}@example.test`,
          displayName: "Current Authentik identity",
        },
      ]);
      const roomUrl = `${PLAY}/_/global/example.com/identity-domain-room`;

      const created = await app.inject({
        method: "POST",
        url: "/api/ban",
        headers: { authorization: TOKEN },
        payload: {
          uuidToBan: collision,
          playUri: roomUrl,
          message: "game callback domain separation",
          byUserUuid: actorGameUuid,
        },
      });
      expect(created.statusCode).toBe(200);

      const currentLogin = await app.inject({
        method: "GET",
        url: `/api/ban?token=${encodeURIComponent(collision)}&roomUrl=${encodeURIComponent(roomUrl)}`,
        headers: { authorization: TOKEN },
      });
      expect(currentLogin.json()).toEqual({ is_banned: false, message: "" });

      const convergedLogin = await app.inject({
        method: "GET",
        url: `/api/ban?token=${encodeURIComponent(convergedSub)}&roomUrl=${encodeURIComponent(roomUrl)}`,
        headers: { authorization: TOKEN },
      });
      expect(convergedLogin.json()).toMatchObject({ is_banned: true });
    });
  });
}
